import { createSettingsRegistry, type ParameterSpec } from "@g-ai/tabs-ui/settings";
import { describe, expect, it } from "vitest";
import {
  WEATHER_PARAMETERS, WEATHER_SECTION_TITLES, WEATHER_SETTING_IDS, WEATHER_TAB, readWeatherSettings,
} from "../src/settings.js";

const ids = WEATHER_SETTING_IDS;

function spec(id: string): ParameterSpec {
  return WEATHER_PARAMETERS.find(parameter => parameter.id === id)!;
}

function registry(query = "") {
  const settings = createSettingsRegistry({ searchParams: new URLSearchParams(query) });
  settings.register(WEATHER_PARAMETERS);
  return settings;
}

describe("the weather settings", () => {
  it("turn nothing on by default: Manual, no consent, smooth air, no snow, no fog, no clouds, no precipitation", () => {
    const settings = registry();
    expect(readWeatherSettings(id => settings.get(id), id => settings.inspect(id).provenance)).toEqual({
      mode: "manual", dateIso: "2026-04-20", consent: false, manualTurbulence: "off", turbulence: false,
      snow: false, fog: false, clouds: false, precipitation: false,
    });
    for (const parameter of WEATHER_PARAMETERS) expect(settings.inspect(parameter.id).note).toBeNull();
  });

  it("read the defaults for anything missing or malformed", () => {
    const values: Record<string, unknown> = {
      [ids.mode]: "storm", [ids.date]: 20_260_420, [ids.consent]: "true", [ids.manualTurbulence]: "extreme", [ids.turbulence]: 1,
      [ids.snow]: "on", [ids.fog]: "on", [ids.clouds]: "on", [ids.precipitation]: "on",
    };
    expect(readWeatherSettings(id => values[id])).toEqual({
      mode: "manual", dateIso: "2026-04-20", consent: false, manualTurbulence: "off", turbulence: false,
      snow: false, fog: false, clouds: false, precipitation: false,
    });
    expect(readWeatherSettings(() => undefined)).toEqual(readWeatherSettings(id => registry().get(id)));
  });

  it("read what the pilot chose", () => {
    const settings = registry();
    expect(settings.setMany({
      [ids.mode]: "date", [ids.date]: "1995-01-15", [ids.consent]: true, [ids.manualTurbulence]: "moderate", [ids.turbulence]: true,
      [ids.snow]: true, [ids.fog]: true, [ids.clouds]: true, [ids.precipitation]: true,
    })).toEqual({ ok: true });
    expect(readWeatherSettings(id => settings.get(id), id => settings.inspect(id).provenance)).toEqual({
      mode: "date", dateIso: "1995-01-15", consent: true, manualTurbulence: "moderate", turbulence: true,
      snow: true, fog: true, clouds: true, precipitation: true,
    });
    expect(settings.set(ids.mode, "storm")).toMatchObject({ ok: false });
  });

  it("do not take consent from a link", () => {
    const settings = registry(`set.${ids.mode}=live&set.${ids.consent}=on`);
    expect(settings.get(ids.consent)).toBe(true);
    expect(settings.inspect(ids.consent).provenance).toBe("url");
    const read = readWeatherSettings(id => settings.get(id), id => settings.inspect(id).provenance);
    expect(read.mode).toBe("live");
    expect(read.consent).toBe(false);
    // Given in the panel, it counts.
    settings.set(ids.consent, true);
    expect(settings.inspect(ids.consent).provenance).toBe("user");
    expect(readWeatherSettings(id => settings.get(id), id => settings.inspect(id).provenance).consent).toBe(true);
  });

  it("show the date only in A date, and Manual's turbulence only in Manual", () => {
    expect(spec(ids.date).visibleWhen).toEqual({ id: ids.mode, value: "date" });
    expect(spec(ids.manualTurbulence).visibleWhen).toEqual({ id: ids.mode, value: "manual" });
    expect(spec(ids.consent).visibleWhen).toBeUndefined();
    expect(spec(ids.turbulence).visibleWhen).toBeUndefined();
    expect(spec(ids.snow).visibleWhen).toBeUndefined();
    expect(spec(ids.fog).visibleWhen).toBeUndefined();
    expect(spec(ids.clouds).visibleWhen).toBeUndefined();
    expect(spec(ids.precipitation).visibleWhen).toBeUndefined();
  });

  it("live in the Weather tab, every section titled, every id the package's", () => {
    const sections = new Set(WEATHER_SECTION_TITLES.map(([tab, section]) => `${tab}/${section}`));
    for (const parameter of WEATHER_PARAMETERS) {
      expect(parameter.id.startsWith("weather.")).toBe(true);
      expect(parameter.home.tab).toBe(WEATHER_TAB);
      expect(sections.has(`${parameter.home.tab}/${parameter.home.section}`)).toBe(true);
      expect(parameter.appliesLive).toBe(true);
      expect(parameter.defaultReason.length).toBeGreaterThan(0);
    }
    expect(new Set(WEATHER_PARAMETERS.map(parameter => parameter.id)).size).toBe(WEATHER_PARAMETERS.length);
    expect(Object.values(ids).sort()).toEqual(WEATHER_PARAMETERS.map(parameter => parameter.id).sort());
  });
});
