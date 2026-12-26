import { readFileSync } from "node:fs";
import { parseHourlySeries, parseHourlySeriesList, type HourlySeries } from "../src/openMeteo.js";

const FIXTURES = new URL("./fixtures/open-meteo/", import.meta.url);

export function fixtureBody(name: string): unknown {
  return JSON.parse(readFileSync(new URL(name, FIXTURES), "utf8")) as unknown;
}

export function fixtureSeries(name: string): HourlySeries {
  return parseHourlySeries(fixtureBody(name));
}

export function fixtureSeriesList(name: string): HourlySeries[] {
  return parseHourlySeriesList(fixtureBody(name));
}

/** The research's KMSP sample hour, 2026-12-06 22:00 UTC. */
export const KMSP_SAMPLE_MS = Date.UTC(2026, 11, 6, 22);
export const KMSP_FORECAST = "kmsp-2026-12-06-forecast.json";
export const KMSP_ERA5_1995 = "kmsp-1995-01-15-era5.json";
export const KMSP_ERA5_LAND_SNOW_1995 = "kmsp-1995-01-15-era5-land-snow.json";
export const KMSP_HISTORICAL_FORECAST_2025 = "kmsp-2025-01-15-historical-forecast.json";

/** A series made from plain arrays, for cases no fixture covers. */
export function syntheticSeries(timesMs: readonly number[], values: Record<string, readonly (number | null)[]>,
  elevationMeters = 0): HourlySeries {
  const map = new Map<string, Float32Array>();
  for (const [name, list] of Object.entries(values)) map.set(name, Float32Array.from(list, value => value ?? Number.NaN));
  return { latitudeDeg: 0, longitudeDeg: 0, elevationMeters, timesMs: Float64Array.from(timesMs), values: map };
}

/** Speed and the direction the wind comes from, from components toward north and east. */
export function speedAndFrom(wind: { north: number; east: number }): { speed: number; fromDeg: number } {
  const speed = Math.hypot(wind.north, wind.east);
  const fromDeg = ((Math.atan2(-wind.east, -wind.north) * 180) / Math.PI + 360) % 360;
  return { speed, fromDeg };
}
