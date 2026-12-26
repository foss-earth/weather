/**
 * Derivations from Open-Meteo hourly values to a weather snapshot, as the
 * weather research's sections 5 to 9 describe them.
 */
import { levelVariable, PRESSURE_LEVELS_HPA, type GridPoint, type HourlySeries } from "./openMeteo.js";
import {
  OPEN_GROUND_ROUGHNESS_METERS, sampleWind,
  type CloudLayer, type SnowGrid, type TurbulenceSeverity, type WeatherCredit, type WeatherPrecipitation,
  type WeatherSnapshot, type WindProfile,
} from "./snapshot.js";

/** Cover at which a run of levels counts as a cloud layer. */
export const CLOUD_LAYER_MIN_COVER_PERCENT = 20;
/** Lifted condensation level per kelvin of dew-point depression. */
export const CONDENSATION_METERS_PER_KELVIN = 125;
/** σu = 0.193·W₂₀ at 20 ft in MIL-F-8785C, so a 2.5 peak factor gives W₂₀ = (gust − u₁₀)/(2.5·0.193). */
export const GUST_EXCESS_TO_W20 = 2.07;
/** The log law's 20 ft (6.1 m) wind over open ground, as a share of the 10 m wind. */
export const W20_PER_U10 = 0.91;
/** Visibility inside a cloud layer. */
export const IN_CLOUD_VISIBILITY_METERS = 150;
/** Snow depth that counts as snow on the ground. */
export const SNOW_LINE_MIN_DEPTH_CM = 1;
/** A layer at least this covered is cloud an aircraft within it flies in; below this it flies between clouds. */
export const IN_CLOUD_LEAST_COVER = 0.5;
/** Vertical band over which in-cloud fog ramps in at a layer's base and out at its top, m. */
export const IN_CLOUD_TRANSITION_METERS = 80;
/** Haze thins with height over the boundary layer's height, held within these (research §9). */
export const FOG_SCALE_HEIGHT_LEAST_METERS = 200;
export const FOG_SCALE_HEIGHT_MOST_METERS = 2000;

const DEG = Math.PI / 180;

/** Fallback cloud decks before 2022: low at the condensation level, mid and high at standard heights above ground. */
const REANALYSIS_DECKS = Object.freeze([
  { variable: "cloud_cover_low", baseAboveGroundMeters: null, depthMeters: 800 },
  { variable: "cloud_cover_mid", baseAboveGroundMeters: 3000, depthMeters: 1200 },
  { variable: "cloud_cover_high", baseAboveGroundMeters: 8000, depthMeters: 1500 },
] as const);

/** Heights above ground of the power-law profile built from the 10 m and 100 m winds. */
const POWER_LAW_HEIGHTS_METERS = [30, 100, 300, 1000] as const;

/** Index of the hour at or before `timeMs`, and the next, clamped to the series. */
export function hourPair(timesMs: Float64Array, timeMs: number): readonly [number, number] {
  const n = timesMs.length;
  if (n <= 1) return [0, 0];
  let i = 0;
  while (i < n - 2 && timesMs[i + 1]! <= timeMs) i++;
  return [i, i + 1];
}

/** A value at `timeMs`, linear between the two hours and held outside them; NaN if both are missing. */
function at(series: HourlySeries, name: string, pair: readonly [number, number], timeMs: number): number {
  const values = series.values.get(name);
  if (!values || values.length === 0) return Number.NaN;
  const [i, j] = pair;
  const a = values[i]!;
  const b = values[j]!;
  if (Number.isNaN(a)) return b;
  if (Number.isNaN(b) || i === j) return a;
  const t0 = series.timesMs[i]!;
  const t1 = series.timesMs[j]!;
  let w = t1 > t0 ? (timeMs - t0) / (t1 - t0) : 0;
  if (!(w > 0)) w = 0;
  else if (w > 1) w = 1;
  return a + w * (b - a);
}

/** A value at one hour, NaN if missing. */
function hourValue(series: HourlySeries, name: string, index: number): number {
  const values = series.values.get(name);
  return values && index < values.length ? values[index]! : Number.NaN;
}

/** W₂₀ for JSBSim: the larger of the log-law 20 ft wind and the intensity that reproduces the gust excess. */
export function windAt20ftFromGust(u10Mps: number, gustMps: number): number {
  const u10 = Number.isFinite(u10Mps) && u10Mps > 0 ? u10Mps : 0;
  const excess = Number.isFinite(gustMps) ? Math.max(0, gustMps - u10) : 0;
  return Math.max(W20_PER_U10 * u10, GUST_EXCESS_TO_W20 * excess);
}

/** Severity above 1,000 ft: light, moderate with CAPE ≥ 1,000 J/kg or showers, severe with thunderstorm codes 95–99. */
export function turbulenceSeverity(capeJPerKg: number, showersMm: number, weatherCode: number): TurbulenceSeverity {
  if (weatherCode >= 95 && weatherCode <= 99) return 6;
  if (capeJPerKg >= 1000 || showersMm > 0) return 4;
  return 3;
}

/** Height of the lifted condensation level above ground, from the 2 m temperature and dew point. */
export function condensationLevelAboveGround(temperatureC: number, dewPointC: number): number {
  if (!Number.isFinite(temperatureC) || !Number.isFinite(dewPointC)) return Number.NaN;
  return CONDENSATION_METERS_PER_KELVIN * Math.max(0, temperatureC - dewPointC);
}

/** The snow line: halfway between the highest snow-free point and the lowest point with snow; null if all or none have snow. */
export function snowLine(depthCm: ArrayLike<number>, elevationsMeters: ArrayLike<number>): number | null {
  let highestBare = Number.NEGATIVE_INFINITY;
  let lowestSnow = Number.POSITIVE_INFINITY;
  for (let i = 0; i < depthCm.length; i++) {
    const elevation = elevationsMeters[i]!;
    if (!Number.isFinite(elevation)) continue;
    if (depthCm[i]! >= SNOW_LINE_MIN_DEPTH_CM) lowestSnow = Math.min(lowestSnow, elevation);
    else highestBare = Math.max(highestBare, elevation);
  }
  if (!Number.isFinite(highestBare) || !Number.isFinite(lowestSnow)) return null;
  return (highestBare + lowestSnow) / 2;
}

/**
 * Whether a height above mean sea level is within a cloud layer at least half
 * covered. Allocates nothing, so a host may ask every frame.
 */
export function inCloudAt(snapshot: Pick<WeatherSnapshot, "cloudLayers">, altitudeMslMeters: number): boolean {
  const layers = snapshot.cloudLayers;
  for (let index = 0; index < layers.length; index++) {
    const layer = layers[index]!;
    if (layer.cover >= IN_CLOUD_LEAST_COVER && altitudeMslMeters >= layer.baseMeters && altitudeMslMeters <= layer.topMeters) return true;
  }
  return false;
}

/**
 * Smooth immersion in [0, 1] inside any cloud layer at least half covered:
 * 0 outside, ramping over IN_CLOUD_TRANSITION_METERS from the base and top
 * (clamped to half a thin layer's thickness) to 1 in the interior. Allocates nothing.
 */
export function cloudImmersionAt(snapshot: Pick<WeatherSnapshot, "cloudLayers">, altitudeMslMeters: number): number {
  const layers = snapshot.cloudLayers;
  let best = 0;
  for (let index = 0; index < layers.length; index++) {
    const layer = layers[index]!;
    if (layer.cover < IN_CLOUD_LEAST_COVER) continue;
    const fromBase = altitudeMslMeters - layer.baseMeters;
    const fromTop = layer.topMeters - altitudeMslMeters;
    if (fromBase <= 0 || fromTop <= 0) continue;
    const band = Math.min(IN_CLOUD_TRANSITION_METERS, 0.5 * (layer.topMeters - layer.baseMeters));
    const edge = fromBase < fromTop ? fromBase : fromTop;
    const t = band > 0 ? Math.min(1, edge / band) : 1;
    const smooth = t * t * (3 - 2 * t);
    if (smooth > best) best = smooth;
  }
  return best;
}

/**
 * The visibility at a height above mean sea level: 150 m within a cloud layer
 * at least half covered, the data's elsewhere (Infinity where it has none).
 * Allocates nothing, so a host may ask every frame.
 */
export function visibilityAt(snapshot: Pick<WeatherSnapshot, "cloudLayers" | "visibilityMeters">, altitudeMslMeters: number): number {
  return inCloudAt(snapshot, altitudeMslMeters) ? IN_CLOUD_VISIBILITY_METERS : snapshot.visibilityMeters;
}

/** The height over which haze thins by a factor e: the boundary layer's, within 200 to 2,000 m. */
export function fogScaleHeightMeters(snapshot: Pick<WeatherSnapshot, "boundaryLayerMeters">): number {
  const height = snapshot.boundaryLayerMeters;
  if (!Number.isFinite(height)) return FOG_SCALE_HEIGHT_MOST_METERS;
  return Math.min(FOG_SCALE_HEIGHT_MOST_METERS, Math.max(FOG_SCALE_HEIGHT_LEAST_METERS, height));
}

/** A 5×5 snow grid from depths in metres and elevations, row-major from the south-west. */
export function snowGrid(centre: GridPoint, spacingLatDeg: number, spacingLonDeg: number, depthMeters: ArrayLike<number>,
  elevationsMeters: ArrayLike<number>): SnowGrid {
  const depthCm = new Uint8Array(25);
  const elevations = new Float32Array(25);
  for (let i = 0; i < 25; i++) {
    const cm = depthMeters[i]! * 100;
    depthCm[i] = Number.isFinite(cm) ? Math.min(255, Math.max(0, Math.round(cm))) : 0;
    elevations[i] = elevationsMeters[i]!;
  }
  return Object.freeze({
    centreLatDeg: centre.latDeg,
    centreLonDeg: centre.lonDeg,
    spacingLatDeg,
    spacingLonDeg,
    depthCm,
    elevationsMeters: elevations,
    snowLineMeters: snowLine(depthCm, elevations),
  });
}

interface Level {
  height: number;
  north0: number;
  east0: number;
  north1: number;
  east1: number;
  /** Cloud cover in percent at `timeMs`, NaN without data. */
  cover: number;
}

function components(speed: number, fromDeg: number): [number, number] {
  // Meteorological direction: where the wind comes from.
  return [-Math.cos(fromDeg * DEG) * speed, -Math.sin(fromDeg * DEG) * speed];
}

/** Levels at or below this height above ground are dropped: the 10 m wind is level 0. */
const LOWEST_LEVEL_ABOVE_GROUND_METERS = 10;

function pressureLevels(series: HourlySeries, ground: number, pair: readonly [number, number], timeMs: number): Level[] {
  const [i, j] = pair;
  const levels: Level[] = [];
  let previousHeight = ground + LOWEST_LEVEL_ABOVE_GROUND_METERS;
  for (const hpa of PRESSURE_LEVELS_HPA) {
    const height = hourValue(series, levelVariable("geopotential_height", hpa), i);
    if (!(height > previousHeight)) continue;
    const speed0 = hourValue(series, levelVariable("wind_speed", hpa), i);
    const from0 = hourValue(series, levelVariable("wind_direction", hpa), i);
    if (!Number.isFinite(speed0) || !Number.isFinite(from0)) continue;
    let speed1 = hourValue(series, levelVariable("wind_speed", hpa), j);
    let from1 = hourValue(series, levelVariable("wind_direction", hpa), j);
    if (!Number.isFinite(speed1) || !Number.isFinite(from1)) { speed1 = speed0; from1 = from0; }
    const [north0, east0] = components(speed0, from0);
    const [north1, east1] = components(speed1, from1);
    levels.push({ height, north0, east0, north1, east1, cover: at(series, levelVariable("cloud_cover", hpa), pair, timeMs) });
    previousHeight = height;
  }
  return levels;
}

/** Before 2022: a power law fitted to the 10 m and 100 m winds up to 1 km, held above. */
function powerLawLevels(series: HourlySeries, ground: number, pair: readonly [number, number]): Level[] {
  const [i, j] = pair;
  const hour = (index: number) => {
    const u10 = hourValue(series, "wind_speed_10m", index);
    const u100 = hourValue(series, "wind_speed_100m", index);
    const from10 = hourValue(series, "wind_direction_10m", index);
    const from100 = hourValue(series, "wind_direction_100m", index);
    return { u10, u100, from10, from100 };
  };
  const a = hour(i);
  const b = hour(j);
  if (![a.u10, a.u100, a.from10, a.from100].every(Number.isFinite)) return [];
  const bOk = [b.u10, b.u100, b.from10, b.from100].every(Number.isFinite);
  const levelAt = (h: { u10: number; u100: number; from10: number; from100: number }, z: number): [number, number] => {
    const exponent = h.u10 > 0.1 && h.u100 > 0 ? Math.min(0.6, Math.max(0, Math.log(h.u100 / h.u10) / Math.LN10)) : 0;
    const speed = h.u10 > 0.1 ? h.u10 * Math.pow(z / 10, exponent) : h.u100;
    // Direction turns from the 10 m wind to the 100 m wind, then holds.
    const f = Math.min(1, Math.max(0, Math.log(z / 10) / Math.LN10));
    const [n10, e10] = components(1, h.from10);
    const [n100, e100] = components(1, h.from100);
    const n = n10 + f * (n100 - n10);
    const e = e10 + f * (e100 - e10);
    const length = Math.hypot(n, e) || 1;
    return [(n / length) * speed, (e / length) * speed];
  };
  return POWER_LAW_HEIGHTS_METERS.map(z => {
    const [north0, east0] = levelAt(a, z);
    const [north1, east1] = bOk ? levelAt(b, z) : [north0, east0];
    return { height: ground + z, north0, east0, north1, east1, cover: Number.NaN };
  });
}

/** Runs of levels with at least 20% cover; base and top where the cover crosses 20%; cover the run's maximum. */
function layersFromLevels(levels: readonly Level[], ground: number): { base: number; top: number; cover: number }[] {
  const layers: { base: number; top: number; cover: number }[] = [];
  const threshold = CLOUD_LAYER_MIN_COVER_PERCENT;
  let k = 0;
  while (k < levels.length) {
    if (!(levels[k]!.cover >= threshold)) { k++; continue; }
    const start = k;
    let maxCover = 0;
    while (k < levels.length && levels[k]!.cover >= threshold) { maxCover = Math.max(maxCover, levels[k]!.cover); k++; }
    const first = levels[start]!;
    const last = levels[k - 1]!;
    let base = first.height;
    if (start > 0) {
      const below = levels[start - 1]!;
      base = crossing(below.height, below.cover, first.height, first.cover, threshold);
    } else {
      base = ground;
    }
    let top = last.height;
    if (k < levels.length) {
      const above = levels[k]!;
      top = crossing(last.height, last.cover, above.height, above.cover, threshold);
    }
    layers.push({ base, top, cover: Math.min(1, maxCover / 100) });
  }
  return layers;
}

function crossing(h0: number, c0: number, h1: number, c1: number, threshold: number): number {
  if (!Number.isFinite(c0) || !Number.isFinite(c1) || c1 === c0) return (h0 + h1) / 2;
  const f = Math.min(1, Math.max(0, (threshold - c0) / (c1 - c0)));
  return h0 + f * (h1 - h0);
}

export interface SnapshotInput {
  readonly revision: number;
  readonly mode: "live" | "date";
  readonly cell: GridPoint;
  readonly series: HourlySeries;
  /** The instant the snapshot is for: now in Live mode, the chosen date's time of day in Date mode. */
  readonly timeMs: number;
  /** Turbulence from the data, which the pilot opts into; otherwise severity 0. */
  readonly turbulence: boolean;
  readonly snow: SnowGrid | null;
}

/** Builds the snapshot of a profile response at one instant. */
export function buildSnapshot(input: SnapshotInput): WeatherSnapshot {
  const { series, timeMs } = input;
  const pair = hourPair(series.timesMs, timeMs);
  const ground = Number.isFinite(series.elevationMeters) ? series.elevationMeters : 0;
  const [i, j] = pair;

  // Level 0: the 10 m wind.
  let speed0 = hourValue(series, "wind_speed_10m", i);
  let from0 = hourValue(series, "wind_direction_10m", i);
  if (!Number.isFinite(speed0) || !Number.isFinite(from0)) { speed0 = 0; from0 = 0; }
  let speed1 = hourValue(series, "wind_speed_10m", j);
  let from1 = hourValue(series, "wind_direction_10m", j);
  if (!Number.isFinite(speed1) || !Number.isFinite(from1)) { speed1 = speed0; from1 = from0; }
  const [surfaceNorth0, surfaceEast0] = components(speed0, from0);
  const [surfaceNorth1, surfaceEast1] = components(speed1, from1);
  const surface: Level = { height: ground + LOWEST_LEVEL_ABOVE_GROUND_METERS, north0: surfaceNorth0, east0: surfaceEast0,
    north1: surfaceNorth1, east1: surfaceEast1, cover: Number.NaN };

  let aloft = pressureLevels(series, ground, pair, timeMs);
  const fromPressureLevels = aloft.length > 0;
  if (!fromPressureLevels) aloft = powerLawLevels(series, ground, pair);
  const levels = [surface, ...aloft];

  const n = levels.length;
  const heightsMeters = new Float32Array(n);
  const north0 = new Float32Array(n);
  const north1 = new Float32Array(n);
  const east0 = new Float32Array(n);
  const east1 = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    const level = levels[k]!;
    heightsMeters[k] = level.height;
    north0[k] = level.north0;
    north1[k] = level.north1;
    east0[k] = level.east0;
    east1[k] = level.east1;
  }
  const wind: WindProfile = Object.freeze({
    heightsMeters,
    north: Object.freeze([north0, north1] as const),
    east: Object.freeze([east0, east1] as const),
    hoursMs: Object.freeze([series.timesMs[i] ?? timeMs, series.timesMs[j] ?? timeMs] as const),
    roughnessMeters: OPEN_GROUND_ROUGHNESS_METERS,
  });

  // Turbulence, sized by the gust excess.
  const u10 = at(series, "wind_speed_10m", pair, timeMs);
  const gust = at(series, "wind_gusts_10m", pair, timeMs);
  const nearest = Math.abs(timeMs - (series.timesMs[i] ?? 0)) <= Math.abs((series.timesMs[j] ?? 0) - timeMs) ? i : j;
  const cape = hourValue(series, "cape", nearest);
  const showers = hourValue(series, "showers", j);
  const weatherCode = hourValue(series, "weather_code", nearest);
  const turbulence = input.turbulence
    ? Object.freeze({ windAt20ftMps: windAt20ftFromGust(u10, gust), severity: turbulenceSeverity(cape, showers, weatherCode) })
    : Object.freeze({ windAt20ftMps: 0, severity: 0 as const });

  // Cloud layers.
  const temperature = at(series, "temperature_2m", pair, timeMs);
  const dewPoint = at(series, "dew_point_2m", pair, timeMs);
  const lcl = condensationLevelAboveGround(temperature, dewPoint);
  let layers: { base: number; top: number; cover: number }[];
  if (fromPressureLevels) {
    layers = layersFromLevels(levels.slice(1), ground);
  } else {
    layers = [];
    for (const deck of REANALYSIS_DECKS) {
      const cover = at(series, deck.variable, pair, timeMs);
      if (!(cover >= CLOUD_LAYER_MIN_COVER_PERCENT)) continue;
      const base = ground + (deck.baseAboveGroundMeters ?? (Number.isFinite(lcl) ? lcl : 1000));
      layers.push({ base, top: base + deck.depthMeters, cover: Math.min(1, cover / 100) });
    }
  }
  if (layers.length > 0 && Number.isFinite(lcl)) {
    // The lowest layer's base rises to the condensation level when that is
    // higher; a layer lifted past its top keeps its depth.
    let lowest = layers[0]!;
    for (const layer of layers) if (layer.base < lowest.base) lowest = layer;
    const raised = Math.max(lowest.base, ground + lcl);
    if (raised > lowest.top) lowest.top = raised + (lowest.top - lowest.base);
    lowest.base = raised;
  }
  const kept = layers
    .map((layer, order) => ({ layer, order }))
    .sort((a, b) => b.layer.cover - a.layer.cover || a.order - b.order)
    .slice(0, 2)
    .sort((a, b) => a.layer.base - b.layer.base);
  const sampleOut = { north: 0, east: 0 };
  const partial = { groundMeters: ground, wind } as WeatherSnapshot;
  const cloudLayers: CloudLayer[] = kept.map(({ layer }) => {
    sampleWind(partial, layer.base, timeMs, sampleOut);
    return Object.freeze({ baseMeters: layer.base, topMeters: layer.top, cover: layer.cover, windNorthMps: sampleOut.north, windEastMps: sampleOut.east });
  });

  // Precipitation: hourly values are the preceding hour's sums, so the hour ending after `timeMs` holds its rate.
  const precipitationMm = Math.max(0, finiteOr(hourValue(series, "precipitation", j), 0));
  const rain = Math.max(0, finiteOr(hourValue(series, "rain", j), 0));
  const showerMm = Math.max(0, finiteOr(showers, 0));
  const snowfall = Math.max(0, finiteOr(hourValue(series, "snowfall", j), 0));
  let freezingLevel = at(series, "freezing_level_height", pair, timeMs);
  if (!Number.isFinite(freezingLevel)) {
    // Without a model freezing level: the standard lapse rate from the 2 m temperature.
    freezingLevel = ground + (Number.isFinite(temperature) ? Math.max(0, temperature) / 0.0065 : 0);
  }
  const phase: WeatherPrecipitation["phase"] = precipitationMm < 0.05 ? "none"
    : snowfall > 0 && rain + showerMm === 0 ? "snow" : "rain";
  const precipitation: WeatherPrecipitation = Object.freeze({ mmPerHour: precipitationMm, phase, freezingLevelMeters: freezingLevel });

  const visibility = at(series, "visibility", pair, timeMs);
  const boundaryLayer = at(series, "boundary_layer_height", pair, timeMs);
  const credits: readonly WeatherCredit[] = input.mode === "date" ? Object.freeze(["open-meteo", "copernicus"] as const) : Object.freeze(["open-meteo"] as const);

  return Object.freeze({
    revision: input.revision,
    mode: input.mode,
    cell: Object.freeze({ latDeg: input.cell.latDeg, lonDeg: input.cell.lonDeg }),
    groundMeters: ground,
    wind,
    turbulence,
    cloudLayers: Object.freeze(cloudLayers),
    precipitation,
    visibilityMeters: Number.isFinite(visibility) && visibility > 0 ? visibility : Number.POSITIVE_INFINITY,
    boundaryLayerMeters: Number.isFinite(boundaryLayer) && boundaryLayer > 0 ? boundaryLayer : 1000,
    snow: input.snow,
    credits,
  });
}

function finiteOr(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}
