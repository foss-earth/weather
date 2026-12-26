import { describe, expect, it } from "vitest";
import {
  PROFILE_REFRESH_DISTANCE_METERS, SNOW_GRID_SPACING_DEG, createWeatherSource, type WeatherFetch,
  type WeatherSourceConfig,
} from "../src/source.js";
import { KMSP_ERA5_1995, KMSP_FORECAST, fixtureBody } from "./helpers.js";

const HOUR = 3_600_000;
const KNOT = 1852 / 3600;
const START = Date.UTC(2026, 11, 6, 21, 10);
const LIVE: WeatherSourceConfig = { mode: "live", dateIso: null, consent: true, turbulence: false, snow: false };

interface Sent {
  readonly url: URL;
  readonly signal: AbortSignal;
  respond(body?: unknown): void;
  fail(status: number): void;
}

type Hourly = Record<string, (number | null)[]>;

/** Open-Meteo's answers, shaped like the real ones: the KMSP fixtures with their hours moved to the request's. */
function answer(url: URL, nowMs: number): unknown {
  const params = url.searchParams;
  const lats = params.get("latitude")!.split(",").map(Number);
  const lons = params.get("longitude")!.split(",").map(Number);
  const start = params.has("forecast_hours") ? Math.floor(nowMs / HOUR) * HOUR : Date.parse(`${params.get("start_date")}T00:00:00Z`);
  const hours = params.has("forecast_hours") ? Number(params.get("forecast_hours")) : 24;
  const time = Array.from({ length: hours }, (_, k) => (start + k * HOUR) / 1000);
  if (params.get("hourly") === "snow_depth") {
    const points = lats.map((lat, k) => ({
      latitude: lat, longitude: lons[k], generationtime_ms: 0.1, utc_offset_seconds: 0, timezone: "GMT", timezone_abbreviation: "GMT",
      elevation: Math.round(200 + 100 * Math.abs(Math.sin(lat * 7 + lons[k]! * 3))), ...(k > 0 ? { location_id: k } : {}),
      hourly_units: { time: "unixtime", snow_depth: "m" },
      hourly: { time, snow_depth: time.map(() => (lat > 45 ? 0.05 : 0)) },
    }));
    return points.length === 1 ? points[0] : points;
  }
  const fixture = structuredClone(fixtureBody(params.get("models") === "era5" ? KMSP_ERA5_1995 : KMSP_FORECAST)) as { hourly: Hourly };
  // Live: the KMSP sample hour (22:00) and the hours after it, held at the fixture's last. Date: the fixture's whole day.
  const source = (k: number) => (hours === 24 ? k : Math.min(23, 22 + k));
  for (const [name, values] of Object.entries(fixture.hourly)) fixture.hourly[name] = time.map((_, k) => values[source(k)] ?? null);
  fixture.hourly.time = time;
  return fixture;
}

function harness(options: { auto?: boolean; start?: number } = {}) {
  const clock = { now: options.start ?? START };
  const sent: Sent[] = [];
  let open = 0;
  let mostOpen = 0;
  let revision = 0;
  let changes = 0;
  const fetch: WeatherFetch = (url, init) => {
    expect(init.credentials).toBe("omit");
    expect(init.referrerPolicy).toBe("no-referrer");
    open += 1;
    mostOpen = Math.max(mostOpen, open);
    return new Promise((resolve, reject) => {
      let settled = false;
      const settle = () => { if (settled) return false; settled = true; open -= 1; return true; };
      init.signal.addEventListener("abort", () => { if (settle()) reject(new DOMException("Aborted", "AbortError")); }, { once: true });
      const entry: Sent = {
        url: new URL(url),
        signal: init.signal,
        respond: body => {
          if (!settle()) return;
          const text = JSON.stringify(body ?? answer(entry.url, clock.now));
          resolve({ ok: true, status: 200, text: async () => text });
        },
        fail: status => { if (settle()) resolve({ ok: false, status, text: async () => "" }); },
      };
      sent.push(entry);
      if (options.auto) entry.respond();
    });
  };
  const source = createWeatherSource({
    fetch,
    nowMs: () => clock.now,
    scheduleIdle: task => task(),
    nextRevision: () => ++revision,
    onChange: () => { changes += 1; },
  });
  return { source, sent, clock, mostOpen: () => mostOpen, changes: () => changes };
}

/** Lets fetch's promise chain run. */
async function settle(): Promise<void> {
  await new Promise(resolve => setImmediate(resolve));
}

interface Track {
  readonly knots: number;
  readonly headingDeg: number;
  readonly hours: number;
  readonly latDeg?: number;
  readonly lonDeg?: number;
}

/** Flies a straight track, updating the source once a second, as the host does. */
async function fly(h: ReturnType<typeof harness>, track: Track): Promise<{ latDeg: number; lonDeg: number }> {
  const speed = track.knots * KNOT;
  const heading = (track.headingDeg * Math.PI) / 180;
  let lat = track.latDeg ?? 44.88;
  let lon = track.lonDeg ?? -93.22;
  const start = h.clock.now;
  for (let second = 0; second <= track.hours * 3600; second++) {
    h.clock.now = start + second * 1000;
    if (second > 0) {
      lat += (speed * Math.cos(heading)) / 111_320;
      lon += (speed * Math.sin(heading)) / (111_320 * Math.cos((lat * Math.PI) / 180));
    }
    const before = h.sent.length;
    h.source.update(lat, lon, h.clock.now);
    if (h.sent.length !== before) await settle();
  }
  return { latDeg: lat, lonDeg: lon };
}

describe("consent", () => {
  it("sends nothing without it, however long the flight", async () => {
    const h = harness({ auto: true });
    h.source.configure({ ...LIVE, consent: false, snow: true, turbulence: true });
    await fly(h, { knots: 450, headingDeg: 90, hours: 0.5 });
    expect(h.sent).toHaveLength(0);
    expect(h.source.snapshot).toBeNull();
    expect(h.source.status.state).toBe("needs-consent");
  });

  it("sends nothing before it is configured", async () => {
    const h = harness({ auto: true });
    h.source.update(44.88, -93.22, START);
    await settle();
    expect(h.sent).toHaveLength(0);
  });

  it("aborts the request in flight when withdrawn", () => {
    const h = harness();
    h.source.configure(LIVE);
    h.source.update(44.88, -93.22, START);
    h.source.configure({ ...LIVE, consent: false });
    expect(h.sent[0]!.signal.aborted).toBe(true);
    expect(h.source.status.state).toBe("needs-consent");
  });

  it("drops the data and the cache when withdrawn", async () => {
    const h = harness({ auto: true });
    h.source.configure(LIVE);
    h.source.update(44.88, -93.22, START);
    await settle();
    expect(h.source.snapshot).not.toBeNull();
    h.clock.now += 5 * 60_000;
    h.source.configure({ ...LIVE, consent: false });
    expect(h.source.snapshot).toBeNull();
    h.source.configure(LIVE);
    h.source.update(44.88, -93.22, h.clock.now);
    // The same hour and cell, 5 minutes later: a cache would have served it.
    expect(h.sent).toHaveLength(2);
  });
});

describe("requests", () => {
  it("keeps at most one in flight and aborts it when the mode changes", async () => {
    const h = harness();
    h.source.configure(LIVE);
    h.source.update(44.88, -93.22, START);
    h.source.update(44.88, -93.22, START + 1000);
    expect(h.sent).toHaveLength(1);
    expect(h.source.status.state).toBe("loading");
    h.source.configure({ ...LIVE, mode: "date", dateIso: "2025-01-15" });
    expect(h.sent[0]!.signal.aborted).toBe(true);
    // A late answer to the aborted request changes nothing.
    h.sent[0]!.respond(answer(h.sent[0]!.url, h.clock.now));
    await settle();
    expect(h.source.snapshot).toBeNull();
    h.source.update(44.88, -93.22, START + 2000);
    expect(h.sent).toHaveLength(2);
    expect(h.sent[1]!.url.searchParams.get("start_date")).toBe("2025-01-15");
    h.sent[1]!.respond();
    await settle();
    expect(h.source.snapshot?.mode).toBe("date");
    expect(h.source.status).toMatchObject({ state: "ready", cell: { latDeg: 45, lonDeg: -93.25 }, requests: 2 });
  });

  it("aborts on a date change and on dispose", () => {
    const h = harness();
    h.source.configure({ ...LIVE, mode: "date", dateIso: "2025-01-15" });
    h.source.update(44.88, -93.22, START);
    h.source.configure({ ...LIVE, mode: "date", dateIso: "2025-01-16" });
    expect(h.sent[0]!.signal.aborted).toBe(true);
    h.source.update(44.88, -93.22, START);
    h.source.dispose();
    expect(h.sent[1]!.signal.aborted).toBe(true);
    h.source.update(44.88, -93.22, START + 60_000);
    expect(h.sent).toHaveLength(2);
  });

  it("refuses a date it cannot serve without sending anything", () => {
    const h = harness();
    h.source.configure({ ...LIVE, mode: "date", dateIso: "1900-01-01" });
    h.source.update(44.88, -93.22, START);
    expect(h.sent).toHaveLength(0);
    expect(h.source.status.state).toBe("error");
    expect(h.source.status.message).toMatch(/1950-01-01/);
  });

  it("backs off after a failure: 30 s, then 60 s", async () => {
    const h = harness();
    h.source.configure(LIVE);
    h.source.update(44.88, -93.22, START);
    h.sent[0]!.fail(503);
    await settle();
    expect(h.source.status).toMatchObject({ state: "error", message: "Open-Meteo answered 503." });
    h.clock.now = START + 29_000;
    h.source.update(44.88, -93.22, h.clock.now);
    expect(h.sent).toHaveLength(1);
    h.clock.now = START + 30_000;
    h.source.update(44.88, -93.22, h.clock.now);
    expect(h.sent).toHaveLength(2);
    h.sent[1]!.fail(429);
    await settle();
    expect(h.source.status.message).toMatch(/limit/);
    h.clock.now += 59_000;
    h.source.update(44.88, -93.22, h.clock.now);
    expect(h.sent).toHaveLength(2);
    h.clock.now += 1_000;
    h.source.update(44.88, -93.22, h.clock.now);
    expect(h.sent).toHaveLength(3);
  });

  it("reports a malformed body as an error", async () => {
    const h = harness();
    h.source.configure(LIVE);
    h.source.update(44.88, -93.22, START);
    h.sent[0]!.respond({ error: true, reason: "Cannot initialize WeatherVariable from invalid String value" });
    await settle();
    expect(h.source.status).toMatchObject({ state: "error", message: expect.stringMatching(/^Open-Meteo: Cannot initialize/) });
    expect(h.source.snapshot).toBeNull();
  });

  it("serves a cell flown back to from the cache in Date mode", async () => {
    const h = harness({ auto: true });
    h.source.configure({ ...LIVE, mode: "date", dateIso: "2025-01-15" });
    h.source.update(44.88, -93.22, START);
    await settle();
    h.source.update(44.88, -92.0, START + 1000);
    await settle();
    h.source.update(44.88, -93.22, START + 2000);
    await settle();
    expect(h.sent).toHaveLength(2);
    expect(h.source.status.cell).toEqual({ latDeg: 45, lonDeg: -93.25 });
  });
});

describe("snapshots", () => {
  it("rebuild every 15 minutes of data time, with a new revision", async () => {
    const h = harness({ auto: true });
    h.source.configure(LIVE);
    h.source.update(44.88, -93.22, START);
    await settle();
    const first = h.source.snapshot!;
    h.clock.now = START + 60_000;
    h.source.update(44.88, -93.22, h.clock.now);
    expect(h.source.snapshot).toBe(first);
    h.clock.now = START + 15 * 60_000;
    h.source.update(44.88, -93.22, h.clock.now);
    expect(h.source.snapshot!.revision).toBeGreaterThan(first.revision);
  });

  it("follow the simulation's time of day in Date mode", async () => {
    const h = harness({ auto: true });
    h.source.configure({ ...LIVE, mode: "date", dateIso: "1995-01-15" });
    h.source.update(44.88, -93.22, Date.UTC(2026, 3, 20, 12));
    await settle();
    expect(h.source.status.dataTimeMs).toBe(Date.UTC(1995, 0, 15, 12));
    expect(h.source.snapshot!.credits).toEqual(["open-meteo", "copernicus"]);
    expect(h.source.snapshot!.cloudLayers).toHaveLength(2);
    // The instant to sample at, for the host: the date at the simulation's time of day.
    expect(h.source.dataTimeMs(Date.UTC(2026, 3, 20, 18, 30))).toBe(Date.UTC(1995, 0, 15, 18, 30));
    h.source.configure(LIVE);
    expect(h.source.dataTimeMs(Date.UTC(1995, 0, 15, 18, 30))).toBe(h.clock.now);
  });

  it("carry turbulence only once the pilot opts in", async () => {
    const h = harness({ auto: true, start: Date.UTC(2026, 11, 6, 22) });
    h.source.configure(LIVE);
    h.source.update(44.88, -93.22, h.clock.now);
    await settle();
    expect(h.source.snapshot!.turbulence.severity).toBe(0);
    h.source.configure({ ...LIVE, turbulence: true });
    expect(h.source.snapshot!.turbulence.windAt20ftMps).toBeCloseTo(16.48, 2);
    expect(h.sent).toHaveLength(1);
  });
});

describe("the snow grid", () => {
  it("is fetched only when wanted, and then whole", async () => {
    const h = harness({ auto: true });
    h.source.configure(LIVE);
    await fly(h, { knots: 0, headingDeg: 0, hours: 0.01 });
    expect(h.sent.every(entry => entry.url.searchParams.get("hourly") !== "snow_depth")).toBe(true);
    h.source.configure({ ...LIVE, snow: true });
    h.source.update(44.88, -93.22, h.clock.now);
    await settle();
    const snow = h.sent.at(-1)!;
    expect(snow.url.searchParams.get("latitude")!.split(",")).toHaveLength(25);
    expect(h.source.snapshot!.snow).toMatchObject({ centreLatDeg: 45, centreLonDeg: -93.25, spacingLatDeg: 0.25, spacingLonDeg: 0.25 });
  });

  it("fetches only the new row on entering the next cell north", async () => {
    const h = harness({ auto: true });
    h.source.configure({ ...LIVE, snow: true });
    h.source.update(44.88, -93.22, START);
    await settle();
    h.source.update(44.88, -93.22, START + 1000);
    await settle();
    expect(h.sent).toHaveLength(2);
    h.source.update(45.2, -93.22, START + 2000);
    await settle();
    expect(h.sent).toHaveLength(3);
    const row = h.sent[2]!.url.searchParams;
    expect(row.get("latitude")!.split(",")).toEqual(["45.75", "45.75", "45.75", "45.75", "45.75"]);
    expect(row.get("longitude")!.split(",")).toEqual(["-93.75", "-93.50", "-93.25", "-93.00", "-92.75"]);
    const grid = h.source.snapshot!.snow!;
    expect(grid.centreLatDeg).toBe(45.25);
    // Row 4 (north) is new and has snow north of 45°; row 3 came from the old grid's row 4.
    expect([...grid.depthCm.slice(20, 25)]).toEqual([5, 5, 5, 5, 5]);
    expect([...grid.depthCm.slice(15, 20)]).toEqual([5, 5, 5, 5, 5]);
    expect([...grid.depthCm.slice(0, 5)]).toEqual([0, 0, 0, 0, 0]);
  });

  it("widens its longitude spacing toward the poles", async () => {
    const h = harness({ auto: true });
    h.source.configure({ ...LIVE, snow: true });
    h.source.update(70, 20, START);
    await settle();
    h.source.update(70, 20, START + 1000);
    await settle();
    // 1/cos 70° is 2.9: four times the spacing, 38 km east–west.
    expect(h.source.snapshot!.snow).toMatchObject({ spacingLatDeg: 0.25, spacingLonDeg: 1 });
  });

  it("doubles its spacing above 250 kt and returns below 200 kt", async () => {
    const h = harness({ auto: true });
    h.source.configure({ ...LIVE, snow: true });
    const end = await fly(h, { knots: 300, headingDeg: 90, hours: 0.1 });
    expect(h.source.snapshot!.snow!.spacingLatDeg).toBe(SNOW_GRID_SPACING_DEG.coarse);
    await fly(h, { knots: 150, headingDeg: 90, hours: 0.1, latDeg: end.latDeg, lonDeg: end.lonDeg });
    expect(h.source.snapshot!.snow!.spacingLatDeg).toBe(SNOW_GRID_SPACING_DEG.fine);
  });

  it("asks for its first grid at the spacing of a flight that starts at cruise", async () => {
    const h = harness({ auto: true });
    h.source.configure({ ...LIVE, snow: true });
    await fly(h, { knots: 450, headingDeg: 45, hours: 0.2 });
    const grids = h.sent.filter(entry => entry.url.searchParams.get("latitude")!.split(",").length === 25);
    expect(grids).toHaveLength(1);
    expect(h.source.snapshot!.snow!.spacingLatDeg).toBe(SNOW_GRID_SPACING_DEG.coarse);
  });

  it("forgets the speed on a reposition, so a parked aircraft gets the fine grid", async () => {
    const h = harness({ auto: true });
    h.source.configure({ ...LIVE, snow: true });
    await fly(h, { knots: 450, headingDeg: 90, hours: 0.05 });
    expect(h.source.snapshot!.snow!.spacingLatDeg).toBe(SNOW_GRID_SPACING_DEG.coarse);
    await fly(h, { knots: 0, headingDeg: 0, hours: 0.01, latDeg: 47.45, lonDeg: -122.31 });
    expect(h.source.snapshot!.snow).toMatchObject({ spacingLatDeg: SNOW_GRID_SPACING_DEG.fine, centreLatDeg: 47.5, centreLonDeg: -122.25 });
  });
});

describe("the request budget (E6, simulated): at most 300 counted calls and 1 MB an hour at 450 kt", () => {
  const cases: (Track & { snow: boolean; maxCallsPerHour: number })[] = [
    { knots: 450, headingDeg: 90, hours: 2, snow: false, maxCallsPerHour: 100 },
    { knots: 450, headingDeg: 90, hours: 2, snow: true, maxCallsPerHour: 300 },
    { knots: 450, headingDeg: 45, hours: 2, snow: true, maxCallsPerHour: 300 },
    // Toward the narrowest columns: 0.5° of longitude at 48.7°, where the longitude factor is about to double.
    { knots: 450, headingDeg: 57, hours: 2, latDeg: 44.5, snow: true, maxCallsPerHour: 300 },
    { knots: 450, headingDeg: 0, hours: 2, snow: true, maxCallsPerHour: 300 },
    { knots: 450, headingDeg: 80, hours: 2, latDeg: 68, lonDeg: -40, snow: true, maxCallsPerHour: 300 },
    { knots: 110, headingDeg: 90, hours: 2, snow: false, maxCallsPerHour: 30 },
    { knots: 110, headingDeg: 45, hours: 2, snow: true, maxCallsPerHour: 120 },
  ];
  for (const track of cases) {
    const name = `${track.knots} kt on ${track.headingDeg}° from ${track.latDeg ?? 44.88}°, snow ${track.snow ? "on" : "off"}`;
    it(name, async () => {
      const h = harness({ auto: true });
      h.source.configure({ ...LIVE, snow: track.snow });
      // Each hour on its own, so the first grid's cost is not averaged away.
      let position = { latDeg: track.latDeg ?? 44.88, lonDeg: track.lonDeg ?? -93.22 };
      let before = { countedCalls: 0, bytes: 0 };
      for (let hour = 0; hour < track.hours; hour++) {
        position = await fly(h, { ...track, hours: 1, ...position });
        const status = h.source.status;
        expect(status.countedCalls - before.countedCalls, `hour ${hour + 1}`).toBeLessThanOrEqual(track.maxCallsPerHour);
        expect(status.bytes - before.bytes, `hour ${hour + 1}`).toBeLessThan(1_000_000);
        before = { countedCalls: status.countedCalls, bytes: status.bytes };
      }
      const status = h.source.status;
      expect(h.mostOpen()).toBe(1);
      expect(status.state).toBe("ready");
      // A profile at least every 50 km and every 30 minutes.
      const profiles = h.sent.filter(entry => entry.url.searchParams.get("hourly") !== "snow_depth").length;
      const distance = track.knots * KNOT * track.hours * 3600;
      expect(profiles).toBeGreaterThanOrEqual(Math.max(Math.floor(distance / PROFILE_REFRESH_DISTANCE_METERS), 2 * track.hours));
    });
  }
});

describe("idle cost", () => {
  it("does not allocate a request or a snapshot while nothing is due", async () => {
    const h = harness({ auto: true });
    h.source.configure({ ...LIVE, snow: true });
    h.source.update(44.88, -93.22, START);
    await settle();
    h.source.update(44.88, -93.22, START + 1000);
    await settle();
    const snapshot = h.source.snapshot;
    const requests = h.sent.length;
    // From 21:10 to 21:14: no request due and no 15-minute step crossed.
    for (let second = 2; second < 240; second++) {
      h.clock.now = START + second * 1000;
      h.source.update(44.88, -93.22, h.clock.now);
    }
    expect(h.sent).toHaveLength(requests);
    expect(h.source.snapshot).toBe(snapshot);
  });
});

