/**
 * Live and Date weather from Open-Meteo. The host calls `update` with the
 * aircraft's position about once a second; the source owns no timer and
 * sends nothing without consent. At most one request is in flight, and a mode
 * or date change aborts it. Responses are parsed when the page is idle.
 */
import { buildSnapshot, snowGrid } from "./derive.js";
import {
  cellOf, dateStartMs, isServableDate, isoDateOf, OPEN_METEO_CELL_DEG, parseHourlySeries, parseHourlySeriesList,
  profileRequest, snowRequest, wrapLongitude, EARLIEST_WEATHER_DATE, FORECAST_DAYS_AHEAD,
  type GridPoint, type HourlySeries, type OpenMeteoRequest,
} from "./openMeteo.js";
import type { SnowGrid, WeatherSnapshot } from "./snapshot.js";

/** A profile older than this is fetched again in Live mode. */
export const PROFILE_REFRESH_MS = 30 * 60_000;
/** Moving this far from where the profile was requested fetches it again. */
export const PROFILE_REFRESH_DISTANCE_METERS = 50_000;
/** The snow grid is fetched again after this long in Live mode. */
export const SNOW_REFRESH_MS = 3 * 3_600_000;
/** A snapshot is rebuilt as time passes, at this step. */
export const SNAPSHOT_STEP_MS = 15 * 60_000;
/**
 * Snow-grid latitude spacing. Each new row or column costs 5 counted calls,
 * so above 250 kt ground speed the grid doubles its spacing to stay within
 * 300 counted calls an hour on any heading; it returns to 0.25° below 200 kt.
 * Longitude spacing is this times a power of two near 1/cos(latitude).
 */
export const SNOW_GRID_SPACING_DEG = Object.freeze({ fine: OPEN_METEO_CELL_DEG, coarse: 2 * OPEN_METEO_CELL_DEG });
const KNOT_MPS = 1852 / 3600;
const SNOW_COARSE_ABOVE_MPS = 250 * KNOT_MPS;
const SNOW_FINE_BELOW_MPS = 200 * KNOT_MPS;
/** The longitude factor changes once log2(1/cos(latitude)) is this far from its own log2: about 41° and 49° for the first step. */
const LONGITUDE_FACTOR_HYSTERESIS = 0.6;
const LONGITUDE_FACTOR_MAX = 32;
/** Time constant of the ground-speed average. */
const SPEED_SMOOTHING_MS = 60_000;
/** A move this long between two updates is a reposition, not flight. */
const REPOSITION_METERS = 20_000;
const FIRST_RETRY_MS = 30_000;
const LAST_RETRY_MS = 30 * 60_000;
const CACHE_ENTRIES = 24;
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const SNOW_GRID_SIDE = 5;

export interface WeatherSourceConfig {
  readonly mode: "live" | "date";
  /** YYYY-MM-DD, used in Date mode. */
  readonly dateIso: string | null;
  /** Whether the pilot allowed positions to be sent to Open-Meteo. */
  readonly consent: boolean;
  /** Turbulence from the data's gusts, which the pilot opts into. */
  readonly turbulence: boolean;
  /** Whether the snow grid is wanted; nothing fetches it otherwise. */
  readonly snow: boolean;
}

export type WeatherStatusState = "needs-consent" | "waiting" | "loading" | "ready" | "error";

export interface WeatherStatus {
  readonly state: WeatherStatusState;
  /** The grid point of the data in use. */
  readonly cell: GridPoint | null;
  /** When the data in use arrived, in ms since the epoch. */
  readonly updatedAtMs: number | null;
  /** The instant the snapshot describes. */
  readonly dataTimeMs: number | null;
  /** Why the state is what it is, when that needs saying. */
  readonly message: string | null;
  /** Totals since the source was made, for the request budget. */
  readonly requests: number;
  readonly countedCalls: number;
  readonly bytes: number;
}

export type WeatherFetch = (url: string, init: { signal: AbortSignal; credentials: "omit"; referrerPolicy: "no-referrer" }) =>
  Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

export interface WeatherSourceOptions {
  /** Defaults to the global fetch. */
  readonly fetch?: WeatherFetch;
  readonly nowMs?: () => number;
  /** Runs parsing when the page is idle; defaults to requestIdleCallback with a 1 s timeout. */
  readonly scheduleIdle?: (task: () => void) => void;
  /** The next snapshot revision; the host shares one sequence with its Manual snapshots. */
  readonly nextRevision: () => number;
  /** Called after the snapshot or the status changes. */
  readonly onChange?: () => void;
}

export interface WeatherSource {
  configure(config: WeatherSourceConfig): void;
  /** Checks what is due. Costs a few comparisons when nothing is. */
  update(latDeg: number, lonDeg: number, simTimeMs: number): void;
  /**
   * The instant the data describes at a simulation time, as `sampleWind`
   * takes it: now in Live; the chosen date at the simulation's time of day in
   * A date.
   */
  dataTimeMs(simTimeMs: number): number;
  /** Null until data arrives. */
  readonly snapshot: WeatherSnapshot | null;
  readonly status: WeatherStatus;
  dispose(): void;
}

interface CachedProfile {
  readonly series: HourlySeries;
  readonly cell: GridPoint;
  readonly receivedAtMs: number;
}

interface InFlight {
  readonly controller: AbortController;
  readonly kind: "profile" | "snow";
}

interface PendingSnow {
  readonly centre: GridPoint;
  readonly spacingLat: number;
  readonly spacingLon: number;
  readonly depthMeters: Float32Array;
  readonly elevations: Float32Array;
  /** Grid indices the request asks for, in request order. */
  readonly missing: readonly number[];
}

const defaultScheduleIdle = (task: () => void): void => {
  const idle = (globalThis as { requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number }).requestIdleCallback;
  if (typeof idle === "function") idle(task, { timeout: 1000 });
  else setTimeout(task, 0);
};

function distanceMeters(a: GridPoint, latDeg: number, lonDeg: number): number {
  const dLat = (latDeg - a.latDeg) * 111_320;
  const dLon = wrapLongitude(lonDeg - a.lonDeg) * 111_320 * Math.cos(((latDeg + a.latDeg) / 2) * (Math.PI / 180));
  return Math.hypot(dLat, dLon);
}

function sameCell(a: GridPoint | null, b: GridPoint | null): boolean {
  return a !== null && b !== null && a.latDeg === b.latDeg && a.lonDeg === b.lonDeg;
}

/** The latitude and longitude of the grid point nearest a position, at a spacing that is a whole number of 0.25° steps. */
function snapLatitude(latDeg: number, spacingDeg: number): number {
  return Math.min(90, Math.max(-90, Math.round(latDeg / spacingDeg) * spacingDeg)) + 0;
}

function snapLongitude(lonDeg: number, spacingDeg: number): number {
  const lon = Math.round(wrapLongitude(lonDeg) / spacingDeg) * spacingDeg;
  return (lon >= 180 ? lon - 360 : lon) + 0;
}

function gridPoint(centre: GridPoint, index: number, spacingLatDeg: number, spacingLonDeg: number): GridPoint {
  const row = Math.floor(index / SNOW_GRID_SIDE) - 2;
  const column = (index % SNOW_GRID_SIDE) - 2;
  const lat = Math.min(90, Math.max(-90, centre.latDeg + row * spacingLatDeg));
  let lon = wrapLongitude(centre.lonDeg + column * spacingLonDeg);
  if (lon >= 180) lon -= 360;
  return { latDeg: lat + 0, lonDeg: lon + 0 };
}

/** The power of two the longitude spacing is multiplied by at a latitude, kept until the latitude is well past the next step. */
function longitudeFactor(current: number, latDeg: number): number {
  const ideal = Math.log2(1 / Math.max(1e-3, Math.cos(latDeg * (Math.PI / 180))));
  if (Math.abs(ideal - Math.log2(current)) <= LONGITUDE_FACTOR_HYSTERESIS) return current;
  return Math.min(LONGITUDE_FACTOR_MAX, 2 ** Math.max(0, Math.round(ideal)));
}

function nearestHour(timesMs: Float64Array, timeMs: number): number {
  let best = 0;
  for (let i = 1; i < timesMs.length; i++) {
    if (Math.abs(timesMs[i]! - timeMs) < Math.abs(timesMs[best]! - timeMs)) best = i;
  }
  return best;
}

export function createWeatherSource(options: WeatherSourceOptions): WeatherSource {
  const fetchFn: WeatherFetch | null = options.fetch
    ?? (typeof globalThis.fetch === "function" ? (globalThis.fetch.bind(globalThis) as unknown as WeatherFetch) : null);
  const nowMs = options.nowMs ?? (() => Date.now());
  const scheduleIdle = options.scheduleIdle ?? defaultScheduleIdle;

  let config: WeatherSourceConfig | null = null;
  let epoch = 0;
  let disposed = false;
  let inFlight: InFlight | null = null;
  let failures = 0;
  let retryAtMs = 0;
  let requests = 0;
  let countedCalls = 0;
  let bytes = 0;

  let profile: CachedProfile | null = null;
  /** Where and when the profile in use was requested. */
  let profileAsked: { latDeg: number; lonDeg: number; atMs: number } | null = null;
  const cache = new Map<string, CachedProfile>();

  let snow: SnowGrid | null = null;
  let snowAskedAtMs = 0;
  let pendingSnow: PendingSnow | null = null;
  let snowSpacing: number = SNOW_GRID_SPACING_DEG.fine;
  let snowLongitudeFactor = 1;

  /**
   * Ground speed over real time, averaged; it sizes the snow grid, since
   * requests are counted per real hour. NaN until two fixes measure it, so a
   * flight that starts at cruise asks for its first grid at the right spacing.
   */
  let speedMps = Number.NaN;
  const lastFix = { latDeg: 0, lonDeg: 0, atMs: Number.NaN };

  let snapshot: WeatherSnapshot | null = null;
  let snapshotStep = Number.NaN;
  let lastTimeMs = 0;
  let lastSimTimeMs = 0;
  let status: WeatherStatus = makeStatus("waiting", null);

  function makeStatus(state: WeatherStatusState, message: string | null): WeatherStatus {
    return Object.freeze({
      state,
      cell: profile?.cell ?? null,
      updatedAtMs: profile?.receivedAtMs ?? null,
      dataTimeMs: snapshot ? lastTimeMs : null,
      message,
      requests,
      countedCalls,
      bytes,
    });
  }

  function setStatus(state: WeatherStatusState, message: string | null): void {
    const next = makeStatus(state, message);
    const same = next.state === status.state && next.message === status.message && next.updatedAtMs === status.updatedAtMs
      && next.requests === status.requests && sameCell(next.cell, status.cell) && next.dataTimeMs === status.dataTimeMs;
    status = next;
    if (!same) options.onChange?.();
  }

  /** The instant the data describes: now in Live mode; the chosen date at the simulation's time of day in Date mode. */
  function dataTime(simTimeMs: number): number {
    if (!config || config.mode === "live" || config.dateIso === null) return nowMs();
    const timeOfDay = ((simTimeMs % DAY_MS) + DAY_MS) % DAY_MS;
    return dateStartMs(config.dateIso) + timeOfDay;
  }

  function cacheKey(cell: GridPoint, atMs: number): string {
    const block = config?.mode === "live" ? `live:${Math.floor(atMs / HOUR_MS)}` : `date:${config?.dateIso ?? ""}`;
    return `${block}|${cell.latDeg}|${cell.lonDeg}`;
  }

  function remember(key: string, entry: CachedProfile): void {
    cache.delete(key);
    cache.set(key, entry);
    while (cache.size > CACHE_ENTRIES) cache.delete(cache.keys().next().value!);
  }

  function rebuild(timeMs: number): void {
    if (!profile || !config) return;
    lastTimeMs = timeMs;
    snapshotStep = Math.floor(timeMs / SNAPSHOT_STEP_MS);
    snapshot = buildSnapshot({
      revision: options.nextRevision(),
      mode: config.mode,
      cell: profile.cell,
      series: profile.series,
      timeMs,
      turbulence: config.turbulence,
      snow: config.snow ? snow : null,
    });
  }

  function fail(message: string, retryable = true): void {
    failures += 1;
    retryAtMs = retryable ? nowMs() + Math.min(LAST_RETRY_MS, FIRST_RETRY_MS * 2 ** (failures - 1)) : Number.POSITIVE_INFINITY;
    setStatus("error", message);
  }

  function abortInFlight(): void {
    inFlight?.controller.abort();
    inFlight = null;
    pendingSnow = null;
  }

  function send(request: OpenMeteoRequest, kind: InFlight["kind"], onBody: (body: unknown) => void): void {
    if (!fetchFn) { fail("This browser cannot fetch weather data.", false); return; }
    const controller = new AbortController();
    const requestEpoch = epoch;
    inFlight = { controller, kind };
    requests += 1;
    countedCalls += request.countedCalls;
    if (kind === "profile") setStatus("loading", null);
    // Sent now; a fetch that throws rejects the chain instead of escaping into the host's frame.
    new Promise<Awaited<ReturnType<WeatherFetch>>>(resolve => {
      resolve(fetchFn(request.url, { signal: controller.signal, credentials: "omit", referrerPolicy: "no-referrer" }));
    })
      .then(async response => {
        if (!response.ok) throw new Error(response.status === 429 ? "Open-Meteo's request limit was reached." : `Open-Meteo answered ${response.status}.`);
        return response.text();
      })
      .then(text => {
        if (requestEpoch !== epoch || disposed) return;
        bytes += text.length;
        scheduleIdle(() => {
          if (requestEpoch !== epoch || disposed || inFlight?.controller !== controller) return;
          inFlight = null;
          try {
            onBody(JSON.parse(text) as unknown);
            failures = 0;
            retryAtMs = 0;
          } catch (error) {
            fail(error instanceof Error ? error.message : "Open-Meteo's response could not be read.");
          }
        });
      })
      .catch((error: unknown) => {
        if (requestEpoch !== epoch || disposed || controller.signal.aborted) return;
        if (inFlight?.controller === controller) inFlight = null;
        fail(error instanceof Error && error.message.startsWith("Open-Meteo") ? error.message : "Weather data could not be fetched.");
      });
  }

  function requestProfile(cell: GridPoint, latDeg: number, lonDeg: number, timeMs: number): void {
    if (!config) return;
    const now = nowMs();
    const key = cacheKey(cell, now);
    profileAsked = { latDeg, lonDeg, atMs: now };
    const cached = cache.get(key);
    if (cached && (config.mode === "date" || now - cached.receivedAtMs < PROFILE_REFRESH_MS)) {
      profile = cached;
      rebuild(timeMs);
      setStatus("ready", null);
      return;
    }
    let request: OpenMeteoRequest;
    try {
      request = profileRequest(cell, config.mode, config.dateIso, isoDateOf(now));
    } catch (error) {
      fail(error instanceof Error ? error.message : "The weather request could not be made.", false);
      return;
    }
    send(request, "profile", body => {
      const series = parseHourlySeries(body);
      if (series.timesMs.length === 0) throw new Error("Open-Meteo's response has no hours.");
      const entry: CachedProfile = { series, cell, receivedAtMs: nowMs() };
      remember(key, entry);
      profile = entry;
      rebuild(dataTime(lastSimTimeMs));
      setStatus("ready", null);
    });
  }

  /**
   * Follows the ground speed between updates. A paused flight, which does not
   * move, keeps its speed; a reposition forgets it.
   */
  function trackSpeed(latDeg: number, lonDeg: number, now: number): void {
    const dt = now - lastFix.atMs;
    if (dt < 1000) return;
    const meters = distanceMeters(lastFix, latDeg, lonDeg);
    const first = Number.isNaN(dt);
    lastFix.latDeg = latDeg;
    lastFix.lonDeg = lonDeg;
    lastFix.atMs = now;
    if (first || meters === 0) return;
    if (meters > REPOSITION_METERS) {
      speedMps = Number.NaN;
      snowSpacing = SNOW_GRID_SPACING_DEG.fine;
      return;
    }
    const measured = (meters * 1000) / dt;
    speedMps = Number.isNaN(speedMps) ? measured : speedMps + (1 - Math.exp(-dt / SPEED_SMOOTHING_MS)) * (measured - speedMps);
    if (snowSpacing === SNOW_GRID_SPACING_DEG.fine && speedMps > SNOW_COARSE_ABOVE_MPS) snowSpacing = SNOW_GRID_SPACING_DEG.coarse;
    else if (snowSpacing === SNOW_GRID_SPACING_DEG.coarse && speedMps < SNOW_FINE_BELOW_MPS) snowSpacing = SNOW_GRID_SPACING_DEG.fine;
  }

  function requestSnow(cell: GridPoint, spacingLat: number, spacingLon: number, timeMs: number): void {
    if (!config) return;
    const now = nowMs();
    const depthMeters = new Float32Array(SNOW_GRID_SIDE * SNOW_GRID_SIDE);
    const elevations = new Float32Array(SNOW_GRID_SIDE * SNOW_GRID_SIDE);
    const missing: number[] = [];
    const reuse = snow !== null && snow.spacingLatDeg === spacingLat && snow.spacingLonDeg === spacingLon
      && !(config.mode === "live" && now - snowAskedAtMs >= SNOW_REFRESH_MS);
    const rowShift = reuse ? Math.round((cell.latDeg - snow!.centreLatDeg) / spacingLat) : 0;
    const columnShift = reuse ? Math.round(wrapLongitude(cell.lonDeg - snow!.centreLonDeg) / spacingLon) : 0;
    for (let index = 0; index < depthMeters.length; index++) {
      const row = Math.floor(index / SNOW_GRID_SIDE) + rowShift;
      const column = (index % SNOW_GRID_SIDE) + columnShift;
      if (reuse && row >= 0 && row < SNOW_GRID_SIDE && column >= 0 && column < SNOW_GRID_SIDE) {
        const old = row * SNOW_GRID_SIDE + column;
        depthMeters[index] = snow!.depthCm[old]! / 100;
        elevations[index] = snow!.elevationsMeters[old]!;
      } else {
        missing.push(index);
      }
    }
    if (missing.length === 0) {
      snow = snowGrid(cell, spacingLat, spacingLon, depthMeters, elevations);
      rebuild(timeMs);
      return;
    }
    let request: OpenMeteoRequest;
    try {
      request = snowRequest(missing.map(index => gridPoint(cell, index, spacingLat, spacingLon)), config.mode, config.dateIso,
        isoDateOf(now));
    } catch (error) {
      fail(error instanceof Error ? error.message : "The snow request could not be made.", false);
      return;
    }
    const pending: PendingSnow = { centre: cell, spacingLat, spacingLon, depthMeters, elevations, missing };
    pendingSnow = pending;
    if (missing.length === depthMeters.length) snowAskedAtMs = now;
    send(request, "snow", body => {
      const points = parseHourlySeriesList(body);
      if (points.length !== pending.missing.length) throw new Error("Open-Meteo's snow response has the wrong number of points.");
      const when = dataTime(lastSimTimeMs);
      points.forEach((point, k) => {
        const index = pending.missing[k]!;
        const depths = point.values.get("snow_depth");
        const hour = nearestHour(point.timesMs, when);
        pending.depthMeters[index] = depths && hour < depths.length && Number.isFinite(depths[hour]!) ? depths[hour]! : 0;
        pending.elevations[index] = point.elevationMeters;
      });
      pendingSnow = null;
      snow = snowGrid(pending.centre, pending.spacingLat, pending.spacingLon, pending.depthMeters, pending.elevations);
      rebuild(when);
      setStatus("ready", null);
    });
  }

  return {
    configure(next) {
      if (disposed) return;
      const previous = config;
      config = Object.freeze({ ...next });
      // A new mode or date, or consent withdrawn, drops the data in use: the host falls back to Manual.
      const sourceChanged = !previous || previous.mode !== next.mode || previous.dateIso !== next.dateIso
        || previous.consent !== next.consent;
      if (sourceChanged) {
        epoch += 1;
        abortInFlight();
        failures = 0;
        retryAtMs = 0;
        profile = null;
        profileAsked = null;
        snow = null;
        snapshot = null;
        snapshotStep = Number.NaN;
        if (!next.consent) cache.clear();
      }
      if (!next.consent) {
        setStatus("needs-consent", null);
        return;
      }
      if (next.mode === "date" && (next.dateIso === null || !isServableDate(next.dateIso, isoDateOf(nowMs())))) {
        const last = isoDateOf(nowMs() + FORECAST_DAYS_AHEAD * DAY_MS);
        fail(`Choose a date from ${EARLIEST_WEATHER_DATE} to ${last}.`, false);
        return;
      }
      if (!next.snow) {
        if (inFlight?.kind === "snow") abortInFlight();
        snow = null;
      }
      if (profile && previous && (previous.turbulence !== next.turbulence || previous.snow !== next.snow)) {
        rebuild(lastTimeMs);
        options.onChange?.();
      }
      if (!profile && status.state !== "loading") setStatus("waiting", null);
    },

    dataTimeMs: dataTime,

    update(latDeg, lonDeg, simTimeMs) {
      if (disposed || !config || !config.consent || !Number.isFinite(latDeg) || !Number.isFinite(lonDeg)) return;
      lastSimTimeMs = simTimeMs;
      const now = nowMs();
      if (config.snow) trackSpeed(latDeg, lonDeg, now);
      const timeMs = dataTime(simTimeMs);
      if (profile && Math.floor(timeMs / SNAPSHOT_STEP_MS) !== snapshotStep) {
        rebuild(timeMs);
        options.onChange?.();
      }
      if (inFlight) return;
      if (now < retryAtMs) return;
      const profileDue = !profile || !profileAsked
        || (config.mode === "live" && now - profileAsked.atMs >= PROFILE_REFRESH_MS)
        || distanceMeters(profileAsked, latDeg, lonDeg) >= PROFILE_REFRESH_DISTANCE_METERS;
      if (profileDue) {
        requestProfile(cellOf(latDeg, lonDeg), latDeg, lonDeg, timeMs);
        return;
      }
      if (!config.snow || pendingSnow) return;
      snowLongitudeFactor = longitudeFactor(snowLongitudeFactor, latDeg);
      const spacingLon = snowSpacing * snowLongitudeFactor;
      const centreLat = snapLatitude(latDeg, snowSpacing);
      const centreLon = snapLongitude(lonDeg, spacingLon);
      const snowDue = !snow || snow.spacingLatDeg !== snowSpacing || snow.spacingLonDeg !== spacingLon
        || snow.centreLatDeg !== centreLat || snow.centreLonDeg !== centreLon
        || (config.mode === "live" && now - snowAskedAtMs >= SNOW_REFRESH_MS);
      if (snowDue) requestSnow({ latDeg: centreLat, lonDeg: centreLon }, snowSpacing, spacingLon, timeMs);
    },

    get snapshot() { return snapshot; },
    get status() { return status; },

    dispose() {
      if (disposed) return;
      disposed = true;
      epoch += 1;
      abortInFlight();
      cache.clear();
    },
  };
}
