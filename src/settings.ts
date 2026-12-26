import type { ParameterProvenance, ParameterSpec } from "@g-ai/tabs-ui/settings";
import { MANUAL_TURBULENCE_CHOICES, type ManualTurbulence, type WeatherMode } from "./snapshot.js";

/** The Weather tab. */
export const WEATHER_TAB = "weather";

export const WEATHER_SETTING_IDS = Object.freeze({
  mode: "weather.mode",
  date: "weather.date",
  consent: "weather.consent",
  manualTurbulence: "weather.manual.turbulence",
  turbulence: "weather.turbulence",
  snow: "weather.snow",
  fog: "weather.fog",
  clouds: "weather.clouds",
  precipitation: "weather.precipitation",
} as const);

export const WEATHER_SECTION_TITLES: ReadonlyArray<readonly [string, string, string]> = [
  [WEATHER_TAB, "data", "Weather data"],
  [WEATHER_TAB, "turbulence", "Turbulence"],
  [WEATHER_TAB, "effects", "Effects"],
];

/** Where hosts read these settings, as the settings registry links it. */
const SOURCE = "@foss-earth/weather/src/settings.ts";
const WEATHER_MODES: readonly WeatherMode[] = ["manual", "live", "date"];

/**
 * Every weather feature is off until chosen: Manual makes no request, and
 * Live and A date send nothing until the pilot allows it.
 */
export const WEATHER_PARAMETERS: readonly ParameterSpec[] = [
  {
    id: WEATHER_SETTING_IDS.mode,
    label: "Weather",
    description: "Where the weather comes from. Manual sets one wind at every height and sends nothing. Live uses the current forecast, and A date the archived weather of that day; both send the aircraft's position, rounded to 0.25°, to Open-Meteo once allowed.",
    unit: "none",
    kind: "choice",
    choices: [
      { id: "manual", label: "Manual", description: "One wind at every height, set by hand. No requests." },
      { id: "live", label: "Live", description: "Open-Meteo's forecast for now: wind at every height, gusts, cloud, rain and snow." },
      { id: "date", label: "A date", description: "Open-Meteo's archive for a chosen day: forecasts with winds aloft from 2022, the ERA5 reanalysis before." },
    ],
    default: "manual",
    defaultReason: "Manual costs nothing, makes no requests and leaves every existing flight as it was.",
    home: { tab: WEATHER_TAB, section: "data", level: "main" },
    appliesLive: true,
    source: SOURCE,
  },
  {
    id: WEATHER_SETTING_IDS.date,
    label: "Date (UTC)",
    description: "The day whose weather A date uses, as year-month-day, at the simulation's time of day. From 1950 to 15 days ahead.",
    unit: "none",
    kind: "text",
    default: "2026-04-20",
    defaultReason: "The day of the sky's set time, so the weather and the light describe the same day.",
    home: { tab: WEATHER_TAB, section: "data", level: "main" },
    visibleWhen: { id: WEATHER_SETTING_IDS.mode, value: "date" },
    appliesLive: true,
    source: SOURCE,
  },
  {
    id: WEATHER_SETTING_IDS.consent,
    label: "Send the position to Open-Meteo",
    description: "Lets Live and A date send the aircraft's position, rounded to 0.25° (about 28 km), to Open-Meteo, which keeps server logs for 90 days. Nothing else is sent, and nothing at all in Manual.",
    unit: "none",
    kind: "boolean",
    default: false,
    defaultReason: "Nothing leaves the device until the pilot allows it.",
    home: { tab: WEATHER_TAB, section: "data", level: "all" },
    appliesLive: true,
    source: SOURCE,
  },
  {
    id: WEATHER_SETTING_IDS.manualTurbulence,
    label: "Turbulence",
    description: "Manual mode's turbulence, as the MIL-F-8785C reference winds at 20 ft.",
    unit: "none",
    kind: "choice",
    choices: MANUAL_TURBULENCE_CHOICES.map(id => ({
      id,
      label: id === "off" ? "Off" : id[0]!.toUpperCase() + id.slice(1),
      description: id === "off" ? "Smooth air." : id === "light" ? "15 kt at 20 ft." : id === "moderate" ? "30 kt at 20 ft." : "45 kt at 20 ft.",
    })),
    default: "off",
    defaultReason: "Existing and saved flights fly in smooth air, as they always have.",
    home: { tab: WEATHER_TAB, section: "turbulence", level: "main" },
    visibleWhen: { id: WEATHER_SETTING_IDS.mode, value: "manual" },
    appliesLive: true,
    source: SOURCE,
  },
  {
    id: WEATHER_SETTING_IDS.turbulence,
    label: "Turbulence from the forecast",
    description: "In Live and A date, sizes turbulence from the forecast's gusts, stronger with showers, instability and storms. Off keeps the air smooth.",
    unit: "none",
    kind: "boolean",
    default: false,
    defaultReason: "Turbulence changes how every aircraft flies, so the pilot opts in.",
    home: { tab: WEATHER_TAB, section: "turbulence", level: "main" },
    appliesLive: true,
    source: SOURCE,
  },
  {
    id: WEATHER_SETTING_IDS.snow,
    label: "Snow on the ground",
    description: "In Live and A date, whitens the terrain where Open-Meteo reports snow on the ground, from a 5 × 5 grid of snow depths around the aircraft and the snow line between them. Steep slopes stay bare. The depths are a further request: once, then only the new row or column as the aircraft moves on, and again every 3 hours in Live. Manual has no snow.",
    unit: "none",
    kind: "boolean",
    default: false,
    defaultReason: "Snow adds a shader to the terrain and requests to Open-Meteo, so the pilot opts in; off, it adds neither.",
    home: { tab: WEATHER_TAB, section: "effects", level: "main" },
    appliesLive: true,
    source: SOURCE,
  },
  {
    id: WEATHER_SETTING_IDS.fog,
    label: "Haze and fog",
    description: "In Live and A date, fades distant terrain into haze from the forecast's visibility, thickest in the boundary layer near the ground, and blends the sky's horizon to the same colour. Inside a cloud layer, visibility drops to 150 m. Uses the data already fetched: no further request.",
    unit: "none",
    kind: "boolean",
    default: false,
    defaultReason: "Fog adds a step to the terrain shader, so the pilot opts in; off, the shader is as before.",
    home: { tab: WEATHER_TAB, section: "effects", level: "main" },
    appliesLive: true,
    source: SOURCE,
  },
  {
    id: WEATHER_SETTING_IDS.clouds,
    label: "Clouds",
    description: "In Live and A date, draws up to two curved cloud decks at the forecast's layer bases, drifting with the wind aloft and dimming direct sunlight under overcast. Uses the data already fetched: no further request.",
    unit: "none",
    kind: "boolean",
    default: false,
    defaultReason: "Cloud layers add transparent passes over the sky, so the pilot opts in; off, nothing is created or drawn.",
    home: { tab: WEATHER_TAB, section: "effects", level: "main" },
    appliesLive: true,
    source: SOURCE,
  },
  {
    id: WEATHER_SETTING_IDS.precipitation,
    label: "Rain and snowfall",
    description: "In Live and A date, draws velocity-stretched rain streaks or falling snow around the aircraft below cloud base, switching phase at the freezing level. Uses the data already fetched: no further request.",
    unit: "none",
    kind: "boolean",
    default: false,
    defaultReason: "Precipitation adds a transparent pass around the camera, so the pilot opts in; off, nothing is created or drawn.",
    home: { tab: WEATHER_TAB, section: "effects", level: "main" },
    appliesLive: true,
    source: SOURCE,
  },
];

export interface WeatherSettingsValues {
  readonly mode: WeatherMode;
  readonly dateIso: string;
  readonly consent: boolean;
  readonly manualTurbulence: ManualTurbulence;
  readonly turbulence: boolean;
  /** Whether snow cover is fetched and drawn. */
  readonly snow: boolean;
  /** Whether haze and fog are drawn. */
  readonly fog: boolean;
  /** Whether cloud decks are drawn. */
  readonly clouds: boolean;
  /** Whether rain and snowfall are drawn. */
  readonly precipitation: boolean;
}

/**
 * Reads the weather settings through a host's getter, with the defaults for
 * anything missing or malformed. Given where each value came from, consent set
 * by a link (`?set.weather.consent=`) does not count: the pilot gives it here.
 */
export function readWeatherSettings(
  get: (id: string) => unknown,
  provenance?: (id: string) => ParameterProvenance,
): WeatherSettingsValues {
  const mode = get(WEATHER_SETTING_IDS.mode);
  const date = get(WEATHER_SETTING_IDS.date);
  const manualTurbulence = get(WEATHER_SETTING_IDS.manualTurbulence);
  return {
    mode: WEATHER_MODES.includes(mode as WeatherMode) ? (mode as WeatherMode) : "manual",
    dateIso: typeof date === "string" ? date : "2026-04-20",
    consent: get(WEATHER_SETTING_IDS.consent) === true && provenance?.(WEATHER_SETTING_IDS.consent) !== "url",
    manualTurbulence: MANUAL_TURBULENCE_CHOICES.includes(manualTurbulence as ManualTurbulence) ? (manualTurbulence as ManualTurbulence) : "off",
    turbulence: get(WEATHER_SETTING_IDS.turbulence) === true,
    snow: get(WEATHER_SETTING_IDS.snow) === true,
    fog: get(WEATHER_SETTING_IDS.fog) === true,
    clouds: get(WEATHER_SETTING_IDS.clouds) === true,
    precipitation: get(WEATHER_SETTING_IDS.precipitation) === true,
  };
}
