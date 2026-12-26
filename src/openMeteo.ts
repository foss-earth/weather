/**
 * Open-Meteo requests and responses. Builds URLs and parses bodies; it never
 * touches the network. A URL carries a position rounded to the 0.25° grid,
 * the variables, the dates and the units, and nothing that identifies the
 * user or the flight.
 */

/** Grid spacing of requests: about 28 km north–south. */
export const OPEN_METEO_CELL_DEG = 0.25;

const FORECAST_URL = "https://api.open-meteo.com/v1/forecast";
const HISTORICAL_FORECAST_URL = "https://historical-forecast-api.open-meteo.com/v1/forecast";
const ARCHIVE_URL = "https://archive-api.open-meteo.com/v1/archive";

/** Pressure levels of the wind and cloud profile, from the ground up. */
export const PRESSURE_LEVELS_HPA = Object.freeze([1000, 925, 850, 700, 600, 500, 400, 300, 250, 200] as const);

/** Surface variables of a profile request. */
export const PROFILE_SURFACE_VARIABLES = Object.freeze([
  "temperature_2m", "dew_point_2m", "wind_speed_10m", "wind_direction_10m", "wind_gusts_10m",
  "precipitation", "rain", "showers", "snowfall", "weather_code", "cape", "visibility",
  "freezing_level_height", "boundary_layer_height",
] as const);

/** Variables at each pressure level. */
export const PRESSURE_LEVEL_VARIABLES = Object.freeze(["wind_speed", "wind_direction", "geopotential_height", "cloud_cover"] as const);

/** ERA5 has no pressure levels; the 100 m wind and three cloud decks stand in for them. */
export const REANALYSIS_VARIABLES = Object.freeze([
  "temperature_2m", "dew_point_2m", "wind_speed_10m", "wind_direction_10m", "wind_gusts_10m",
  "wind_speed_100m", "wind_direction_100m", "cloud_cover_low", "cloud_cover_mid", "cloud_cover_high",
  "precipitation", "rain", "snowfall", "weather_code",
] as const);

/** Pressure-level archives start in 2022; ERA5 serves earlier dates. */
export const HISTORICAL_FORECAST_FIRST_DATE = "2022-01-01";
/** ERA5-Land, the source of historical snow depth, starts in 1950. */
export const EARLIEST_WEATHER_DATE = "1950-01-01";
/** Days the reanalysis runs behind. */
export const REANALYSIS_DELAY_DAYS = 5;
/** Days ahead the forecast reaches. */
export const FORECAST_DAYS_AHEAD = 15;

export type OpenMeteoSource = "forecast" | "historical-forecast" | "era5" | "era5-land";

export interface GridPoint {
  readonly latDeg: number;
  readonly lonDeg: number;
}

export interface OpenMeteoRequest {
  readonly url: string;
  readonly source: OpenMeteoSource;
  readonly locations: number;
  readonly variables: number;
  readonly days: number;
  /**
   * Calls as Open-Meteo's terms count them: more than 10 variables or more
   * than 2 weeks counts as more than one, fractionally. Each location counts
   * once, the cautious reading of terms that do not say.
   */
  readonly countedCalls: number;
}

/** The 0.25° grid point nearest a position. Longitude wraps into [-180, 180). */
export function cellOf(latDeg: number, lonDeg: number): GridPoint {
  const lat = Math.min(90, Math.max(-90, Math.round(latDeg / OPEN_METEO_CELL_DEG) * OPEN_METEO_CELL_DEG));
  let lon = Math.round(wrapLongitude(lonDeg) / OPEN_METEO_CELL_DEG) * OPEN_METEO_CELL_DEG;
  if (lon >= 180) lon -= 360;
  return { latDeg: lat + 0, lonDeg: lon + 0 };
}

export function wrapLongitude(lonDeg: number): number {
  return ((((lonDeg + 180) % 360) + 360) % 360) - 180;
}

/** Whether `iso` is a real calendar date written YYYY-MM-DD. */
export function isIsoDate(iso: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false;
  const ms = Date.parse(`${iso}T00:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === iso;
}

/** YYYY-MM-DD of an instant, in UTC. */
export function isoDateOf(timeMs: number): string {
  return new Date(timeMs).toISOString().slice(0, 10);
}

/** Midnight UTC of a YYYY-MM-DD date. */
export function dateStartMs(iso: string): number {
  return Date.parse(`${iso}T00:00:00Z`);
}

const DAY_MS = 86_400_000;

function addDays(iso: string, days: number): string {
  return isoDateOf(dateStartMs(iso) + days * DAY_MS);
}

/** Whether Date mode can be served for `dateIso`, given today's date. */
export function isServableDate(dateIso: string, todayIso: string): boolean {
  return isIsoDate(dateIso) && dateIso >= EARLIEST_WEATHER_DATE && dateIso <= addDays(todayIso, FORECAST_DAYS_AHEAD);
}

/** The profile's archive for a date: the forecast for recent and coming days, archived forecasts from 2022, ERA5 before. */
export function profileSourceForDate(dateIso: string, todayIso: string): OpenMeteoSource {
  if (dateIso >= addDays(todayIso, -2)) return "forecast";
  if (dateIso >= HISTORICAL_FORECAST_FIRST_DATE) return "historical-forecast";
  return "era5";
}

/** Snow depth's archive for a date: ERA5-Land once it covers the date, otherwise the forecasts. */
export function snowSourceForDate(dateIso: string, todayIso: string): OpenMeteoSource {
  if (dateIso <= addDays(todayIso, -(REANALYSIS_DELAY_DAYS + 1))) return "era5-land";
  return profileSourceForDate(dateIso, todayIso) === "forecast" ? "forecast" : "historical-forecast";
}

/** Every profile variable name for a source. */
export function profileVariables(source: OpenMeteoSource): readonly string[] {
  if (source === "era5" || source === "era5-land") return REANALYSIS_VARIABLES;
  const names: string[] = [...PROFILE_SURFACE_VARIABLES];
  for (const level of PRESSURE_LEVELS_HPA) {
    for (const variable of PRESSURE_LEVEL_VARIABLES) names.push(`${variable}_${level}hPa`);
  }
  return names;
}

/** The variable name of a pressure-level quantity. */
export function levelVariable(variable: (typeof PRESSURE_LEVEL_VARIABLES)[number], levelHpa: number): string {
  return `${variable}_${levelHpa}hPa`;
}

function coordinate(value: number): string {
  return (value + 0).toFixed(2);
}

function countedCalls(locations: number, variables: number, days: number): number {
  return locations * Math.max(1, variables / 10) * Math.max(1, days / 14);
}

function build(source: OpenMeteoSource, points: readonly GridPoint[], variables: readonly string[],
  window: { forecastHours: number } | { dateIso: string }): OpenMeteoRequest {
  if (points.length === 0) throw new Error("An Open-Meteo request needs at least one location.");
  const base = source === "forecast" ? FORECAST_URL : source === "historical-forecast" ? HISTORICAL_FORECAST_URL : ARCHIVE_URL;
  const parts = [
    `latitude=${points.map(point => coordinate(point.latDeg)).join(",")}`,
    `longitude=${points.map(point => coordinate(point.lonDeg)).join(",")}`,
    `hourly=${variables.join(",")}`,
  ];
  if ("forecastHours" in window) parts.push(`forecast_hours=${window.forecastHours}`);
  else parts.push(`start_date=${window.dateIso}`, `end_date=${window.dateIso}`);
  if (source === "era5") parts.push("models=era5");
  else if (source === "era5-land") parts.push("models=era5_land");
  parts.push("wind_speed_unit=ms", "timeformat=unixtime");
  return {
    url: `${base}?${parts.join("&")}`,
    source,
    locations: points.length,
    variables: variables.length,
    days: 1,
    countedCalls: countedCalls(points.length, variables.length, 1),
  };
}

/** Hours a Live profile covers: the current hour and two more, beyond the 30-minute refresh. */
export const LIVE_PROFILE_HOURS = 3;

/**
 * The profile request at one grid point: Live asks the forecast for the
 * coming hours; Date asks the archive for that whole day.
 */
export function profileRequest(cell: GridPoint, mode: "live" | "date", dateIso: string | null, todayIso: string): OpenMeteoRequest {
  if (mode === "live") return build("forecast", [cell], profileVariables("forecast"), { forecastHours: LIVE_PROFILE_HOURS });
  if (dateIso === null || !isServableDate(dateIso, todayIso)) throw new Error("Date mode needs a date from 1950 to 15 days ahead.");
  const source = profileSourceForDate(dateIso, todayIso);
  return build(source, [cell], profileVariables(source), { dateIso });
}

/** Snow depth at grid points: Live from the forecast's current hour, Date from that day's archive. */
export function snowRequest(points: readonly GridPoint[], mode: "live" | "date", dateIso: string | null, todayIso: string): OpenMeteoRequest {
  if (mode === "live") return build("forecast", points, ["snow_depth"], { forecastHours: 1 });
  if (dateIso === null || !isServableDate(dateIso, todayIso)) throw new Error("Date mode needs a date from 1950 to 15 days ahead.");
  return build(snowSourceForDate(dateIso, todayIso), points, ["snow_depth"], { dateIso });
}

/** One location's hourly values. */
export interface HourlySeries {
  /** The model grid point the response describes. */
  readonly latitudeDeg: number;
  readonly longitudeDeg: number;
  /** Ground height of the model at that point, above mean sea level; NaN if absent. */
  readonly elevationMeters: number;
  readonly timesMs: Float64Array;
  /** Each variable's values, NaN where the response has null. */
  readonly values: ReadonlyMap<string, Float32Array>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/** Parses one location of a response made with `timeformat=unixtime`. */
export function parseHourlySeries(body: unknown): HourlySeries {
  if (!isRecord(body)) throw new Error("Open-Meteo: the response is not an object.");
  if (body.error === true) throw new Error(`Open-Meteo: ${typeof body.reason === "string" ? body.reason.slice(0, 200) : "request refused"}`);
  const hourly = body.hourly;
  if (!isRecord(hourly) || !Array.isArray(hourly.time)) throw new Error("Open-Meteo: the response has no hourly times.");
  const time = hourly.time as unknown[];
  const timesMs = new Float64Array(time.length);
  for (let i = 0; i < time.length; i++) {
    const seconds = time[i];
    if (typeof seconds !== "number" || !Number.isFinite(seconds)) throw new Error("Open-Meteo: hourly times are not Unix seconds.");
    timesMs[i] = seconds * 1000;
  }
  const values = new Map<string, Float32Array>();
  for (const [name, raw] of Object.entries(hourly)) {
    if (name === "time" || !Array.isArray(raw) || raw.length !== time.length) continue;
    const series = new Float32Array(raw.length);
    for (let i = 0; i < raw.length; i++) {
      const value = raw[i];
      series[i] = typeof value === "number" ? value : Number.NaN;
    }
    values.set(name, series);
  }
  return {
    latitudeDeg: finiteOr(body.latitude, Number.NaN),
    longitudeDeg: finiteOr(body.longitude, Number.NaN),
    elevationMeters: finiteOr(body.elevation, Number.NaN),
    timesMs,
    values,
  };
}

/** Parses a response for one or several locations, in request order. */
export function parseHourlySeriesList(body: unknown): HourlySeries[] {
  if (Array.isArray(body)) return body.map(parseHourlySeries);
  return [parseHourlySeries(body)];
}
