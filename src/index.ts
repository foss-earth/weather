export { CALM_MANUAL_WIND, MANUAL_WIND_BOUNDS, type ManualWindState } from "./manualWind.js";
export {
  LOG_LAW_FLOOR_METERS, MANUAL_TURBULENCE, MANUAL_TURBULENCE_CHOICES, OPEN_GROUND_ROUGHNESS_METERS,
  manualWeatherSnapshot, sampleWind,
  type CloudLayer, type ManualTurbulence, type SnowGrid, type TurbulenceSeverity, type WeatherCredit, type WeatherMode,
  type WeatherPrecipitation, type WeatherSnapshot, type WindProfile,
} from "./snapshot.js";
export {
  CLOUD_LAYER_MIN_COVER_PERCENT, CONDENSATION_METERS_PER_KELVIN, FOG_SCALE_HEIGHT_LEAST_METERS, FOG_SCALE_HEIGHT_MOST_METERS,
  GUST_EXCESS_TO_W20, IN_CLOUD_LEAST_COVER, IN_CLOUD_TRANSITION_METERS, IN_CLOUD_VISIBILITY_METERS, SNOW_LINE_MIN_DEPTH_CM, W20_PER_U10,
  buildSnapshot, cloudImmersionAt, condensationLevelAboveGround, fogScaleHeightMeters, hourPair, inCloudAt, snowGrid, snowLine, turbulenceSeverity,
  visibilityAt, windAt20ftFromGust,
  type SnapshotInput,
} from "./derive.js";
export {
  EARLIEST_WEATHER_DATE, FORECAST_DAYS_AHEAD, HISTORICAL_FORECAST_FIRST_DATE, LIVE_PROFILE_HOURS, OPEN_METEO_CELL_DEG,
  PRESSURE_LEVELS_HPA, PRESSURE_LEVEL_VARIABLES, PROFILE_SURFACE_VARIABLES, REANALYSIS_DELAY_DAYS, REANALYSIS_VARIABLES,
  cellOf, isIsoDate, isServableDate, isoDateOf, parseHourlySeries, parseHourlySeriesList, profileRequest, profileSourceForDate,
  profileVariables, snowRequest, snowSourceForDate, wrapLongitude,
  type GridPoint, type HourlySeries, type OpenMeteoRequest, type OpenMeteoSource,
} from "./openMeteo.js";
export {
  PROFILE_REFRESH_DISTANCE_METERS, PROFILE_REFRESH_MS, SNAPSHOT_STEP_MS, SNOW_GRID_SPACING_DEG, SNOW_REFRESH_MS,
  createWeatherSource,
  type WeatherFetch, type WeatherSource, type WeatherSourceConfig, type WeatherSourceOptions, type WeatherStatus,
  type WeatherStatusState,
} from "./source.js";

/** The credit lines a host shows while Live or Date data is in use (CC BY 4.0). */
export const WEATHER_CREDITS = Object.freeze({
  "open-meteo": Object.freeze({
    text: "Weather data by Open-Meteo.com",
    url: "https://open-meteo.com/",
    licence: "CC BY 4.0",
    licenceUrl: "https://creativecommons.org/licenses/by/4.0/",
  }),
  copernicus: Object.freeze({
    text: "Generated using Copernicus Climate Change Service information 2022",
    url: "https://open-meteo.com/en/docs/historical-weather-api",
    licence: null,
    licenceUrl: null,
  }),
});
