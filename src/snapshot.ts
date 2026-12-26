import type { ManualWindState } from "./manualWind.js";

/** Which weather the flight uses. Manual makes no requests. */
export type WeatherMode = "manual" | "live" | "date";

/** JSBSim MIL-F-8785C severity: 0 off, 3 light, 4 moderate, 6 severe. */
export type TurbulenceSeverity = 0 | 3 | 4 | 6;

/** The credits the interface must show while the snapshot is in use. */
export type WeatherCredit = "open-meteo" | "copernicus";

/** Manual mode's turbulence choice; Off is the default. */
export type ManualTurbulence = "off" | "light" | "moderate" | "severe";

export const MANUAL_TURBULENCE_CHOICES: readonly ManualTurbulence[] = ["off", "light", "moderate", "severe"];

const KNOT_MPS = 1852 / 3600;

/**
 * The specification's reference 20 ft winds for light, moderate and severe
 * turbulence (15, 30 and 45 kt), as JSBSim's MIL-F-8785C model takes them.
 */
export const MANUAL_TURBULENCE: Readonly<Record<ManualTurbulence, Readonly<{ windAt20ftMps: number; severity: TurbulenceSeverity }>>> =
  Object.freeze({
    off: Object.freeze({ windAt20ftMps: 0, severity: 0 as const }),
    light: Object.freeze({ windAt20ftMps: 15 * KNOT_MPS, severity: 3 as const }),
    moderate: Object.freeze({ windAt20ftMps: 30 * KNOT_MPS, severity: 4 as const }),
    severe: Object.freeze({ windAt20ftMps: 45 * KNOT_MPS, severity: 6 as const }),
  });

export interface WindProfile {
  /**
   * Level heights above mean sea level, ascending. Level 0 is the 10 m wind,
   * 10 m above the data's ground; levels at or below it are removed.
   */
  readonly heightsMeters: Float32Array;
  /** Wind toward north and east in m/s at each level, for the two hours in `hoursMs`. */
  readonly north: readonly [Float32Array, Float32Array];
  readonly east: readonly [Float32Array, Float32Array];
  /** The two hours, in ms since the epoch; equal when there is one. */
  readonly hoursMs: readonly [number, number];
  /**
   * Roughness length of the log law below level 0. Zero means the same wind
   * at every height, as Manual mode has always had.
   */
  readonly roughnessMeters: number;
}

export interface CloudLayer {
  /** Above mean sea level. */
  readonly baseMeters: number;
  readonly topMeters: number;
  /** 0 to 1. */
  readonly cover: number;
  /** The wind at the base, toward north and east, in m/s. */
  readonly windNorthMps: number;
  readonly windEastMps: number;
}

export interface SnowGrid {
  readonly centreLatDeg: number;
  readonly centreLonDeg: number;
  /**
   * Grid spacing in degrees. Longitude's is latitude's times a power of two
   * near 1/cos(latitude), so points stay 0.66 to 1.5 times as far apart
   * east–west as north–south.
   */
  readonly spacingLatDeg: number;
  readonly spacingLonDeg: number;
  /** 5 × 5 depths in centimetres, row-major from the south-west, clamped to 255. */
  readonly depthCm: Uint8Array;
  /** Each point's ground height above mean sea level, in the data's model. */
  readonly elevationsMeters: Float32Array;
  /** The snow line above mean sea level, or null when every point or none has snow. */
  readonly snowLineMeters: number | null;
}

export interface WeatherPrecipitation {
  /** Including the water in snowfall. */
  readonly mmPerHour: number;
  readonly phase: "none" | "rain" | "snow";
  /** Above mean sea level. */
  readonly freezingLevelMeters: number;
}

/** One weather state. Replaced, never mutated; `revision` increases with each replacement. */
export interface WeatherSnapshot {
  readonly revision: number;
  readonly mode: WeatherMode;
  /** The 0.25° grid point the data was requested for; null in Manual mode. */
  readonly cell: { readonly latDeg: number; readonly lonDeg: number } | null;
  /** The data model's ground height at the cell, above mean sea level. */
  readonly groundMeters: number;
  readonly wind: WindProfile;
  /** JSBSim MIL-F-8785C inputs. */
  readonly turbulence: { readonly windAt20ftMps: number; readonly severity: TurbulenceSeverity };
  /** At most two, lowest first. */
  readonly cloudLayers: readonly CloudLayer[];
  readonly precipitation: WeatherPrecipitation;
  /** Infinity when the data has none. */
  readonly visibilityMeters: number;
  /** Height of the boundary layer above the ground. */
  readonly boundaryLayerMeters: number;
  readonly snow: SnowGrid | null;
  readonly credits: readonly WeatherCredit[];
}

/** The log law's roughness length for open ground. */
export const OPEN_GROUND_ROUGHNESS_METERS = 0.03;
/** The log law holds its value below this height above ground. */
export const LOG_LAW_FLOOR_METERS = 1;

const NO_PRECIPITATION: WeatherPrecipitation = Object.freeze({ mmPerHour: 0, phase: "none" as const, freezingLevelMeters: Number.POSITIVE_INFINITY });
const NO_LAYERS: readonly CloudLayer[] = Object.freeze([]);
const NO_CREDITS: readonly WeatherCredit[] = Object.freeze([]);

/**
 * Manual mode's snapshot: the same wind at every height, as the controls have
 * always set it, the chosen turbulence and nothing else.
 */
export function manualWeatherSnapshot(revision: number, wind: ManualWindState, turbulence: ManualTurbulence = "off"): WeatherSnapshot {
  const speedMps = wind.windSpeedKts * KNOT_MPS;
  const fromRad = (wind.windDirectionDeg * Math.PI) / 180;
  // The wind blows from its direction, so it moves toward the opposite one.
  const north = new Float32Array([-Math.cos(fromRad) * speedMps]);
  const east = new Float32Array([-Math.sin(fromRad) * speedMps]);
  return Object.freeze({
    revision,
    mode: "manual" as const,
    cell: null,
    groundMeters: 0,
    wind: Object.freeze({
      heightsMeters: new Float32Array([0]),
      north: Object.freeze([north, north] as const),
      east: Object.freeze([east, east] as const),
      hoursMs: Object.freeze([0, 0] as const),
      roughnessMeters: 0,
    }),
    turbulence: MANUAL_TURBULENCE[turbulence] ?? MANUAL_TURBULENCE.off,
    cloudLayers: NO_LAYERS,
    precipitation: NO_PRECIPITATION,
    visibilityMeters: Number.POSITIVE_INFINITY,
    boundaryLayerMeters: 1000,
    snow: null,
    credits: NO_CREDITS,
  });
}

/**
 * Writes the wind at a height above mean sea level and a time into `out`, in
 * m/s toward north and east. Allocation-free.
 *
 * - Below level 0 (10 m above ground): the log law, clamped at 1 m.
 * - From 10 m to the next level: linear in the logarithm of height.
 * - Between levels: linear in height, on the components.
 * - Above the top level: held.
 * - Between the two hours: linear in time, held outside them.
 */
export function sampleWind(snapshot: WeatherSnapshot, heightMeters: number, timeMs: number,
  out: { north: number; east: number }): void {
  const wind = snapshot.wind;
  const heights = wind.heightsMeters;
  const n = heights.length;
  if (n === 0) {
    out.north = 0;
    out.east = 0;
    return;
  }
  const t0 = wind.hoursMs[0];
  const t1 = wind.hoursMs[1];
  let w = t1 > t0 ? (timeMs - t0) / (t1 - t0) : 0;
  if (!(w > 0)) w = 0;
  else if (w > 1) w = 1;
  const north0 = wind.north[0], north1 = wind.north[1], east0 = wind.east[0], east1 = wind.east[1];

  const z0 = wind.roughnessMeters;
  if (z0 <= 0 || n === 1) {
    // Uniform, or one level: hold level 0 everywhere, with the log law below it if any.
    let scale = 1;
    if (z0 > 0) scale = logLawScale(heightMeters - snapshot.groundMeters, z0);
    out.north = scale * (north0[0]! + w * (north1[0]! - north0[0]!));
    out.east = scale * (east0[0]! + w * (east1[0]! - east0[0]!));
    return;
  }

  const ground = snapshot.groundMeters;
  const z = heightMeters - ground;
  if (heightMeters <= heights[0]!) {
    const scale = logLawScale(z, z0);
    out.north = scale * (north0[0]! + w * (north1[0]! - north0[0]!));
    out.east = scale * (east0[0]! + w * (east1[0]! - east0[0]!));
    return;
  }
  const top = n - 1;
  if (heightMeters >= heights[top]!) {
    out.north = north0[top]! + w * (north1[top]! - north0[top]!);
    out.east = east0[top]! + w * (east1[top]! - east0[top]!);
    return;
  }
  let k = 0;
  while (k < top - 1 && heightMeters >= heights[k + 1]!) k++;
  const ha = heights[k]!;
  const hb = heights[k + 1]!;
  let f: number;
  if (k === 0) {
    // From the 10 m wind to the first level: linear in the logarithm of height above ground.
    const za = ha - ground;
    const zb = hb - ground;
    f = za > 0 && zb > za ? Math.log(z / za) / Math.log(zb / za) : (heightMeters - ha) / (hb - ha);
  } else {
    f = (heightMeters - ha) / (hb - ha);
  }
  const na = north0[k]! + w * (north1[k]! - north0[k]!);
  const nb = north0[k + 1]! + w * (north1[k + 1]! - north0[k + 1]!);
  const ea = east0[k]! + w * (east1[k]! - east0[k]!);
  const eb = east0[k + 1]! + w * (east1[k + 1]! - east0[k + 1]!);
  out.north = na + f * (nb - na);
  out.east = ea + f * (eb - ea);
}

/** u(z)/u(10 m) under the log law with roughness `z0`, z clamped at 1 m and at most 10 m. */
function logLawScale(heightAboveGroundMeters: number, z0: number): number {
  let z = heightAboveGroundMeters;
  if (!(z > LOG_LAW_FLOOR_METERS)) z = LOG_LAW_FLOOR_METERS;
  if (z >= 10) return 1;
  return Math.log(z / z0) / Math.log(10 / z0);
}
