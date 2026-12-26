import { describe, expect, it } from "vitest";
import {
  OPEN_METEO_CELL_DEG, cellOf, isIsoDate, isServableDate, parseHourlySeries, parseHourlySeriesList, profileRequest,
  profileSourceForDate, profileVariables, snowRequest, snowSourceForDate,
} from "../src/openMeteo.js";
import { KMSP_ERA5_LAND_SNOW_1995, fixtureSeriesList } from "./helpers.js";

const TODAY = "2026-12-07";
const ALLOWED_PARAMETERS = new Set([
  "latitude", "longitude", "hourly", "forecast_hours", "start_date", "end_date", "models", "wind_speed_unit", "timeformat",
]);

function parameters(url: string): URLSearchParams {
  return new URL(url).searchParams;
}

describe("grid cells", () => {
  it("rounds positions to the 0.25° grid", () => {
    expect(cellOf(44.887924, -93.23039)).toEqual({ latDeg: 45, lonDeg: -93.25 });
    expect(cellOf(44.87, -93.12)).toEqual({ latDeg: 44.75, lonDeg: -93 });
    expect(cellOf(-0.1, -0.1)).toEqual({ latDeg: 0, lonDeg: 0 });
    expect(Object.is(cellOf(-0.1, -0.1).latDeg, -0)).toBe(false);
  });

  it("wraps longitude into [-180, 180) and clamps latitude", () => {
    expect(cellOf(10, 179.9)).toEqual({ latDeg: 10, lonDeg: -180 });
    expect(cellOf(10, -180.1)).toEqual({ latDeg: 10, lonDeg: -180 });
    expect(cellOf(10, 541)).toEqual({ latDeg: 10, lonDeg: -179 });
    expect(cellOf(95, 0).latDeg).toBe(90);
  });
});

describe("request URLs", () => {
  const cell = cellOf(44.887924, -93.23039);

  it("carry the position rounded to 0.25° and nothing that identifies the user or the flight", () => {
    const requests = [
      profileRequest(cell, "live", null, TODAY),
      profileRequest(cell, "date", "2025-01-15", TODAY),
      profileRequest(cell, "date", "1995-01-15", TODAY),
      snowRequest([cell, { latDeg: 45.25, lonDeg: -93.25 }], "live", null, TODAY),
      snowRequest([cell], "date", "1995-01-15", TODAY),
    ];
    for (const request of requests) {
      const url = new URL(request.url);
      expect(url.protocol).toBe("https:");
      expect(url.hash).toBe("");
      for (const key of url.searchParams.keys()) expect(ALLOWED_PARAMETERS.has(key), key).toBe(true);
      for (const value of url.searchParams.get("latitude")!.split(",")) expect(Number.isInteger(Number(value) / OPEN_METEO_CELL_DEG)).toBe(true);
      for (const value of url.searchParams.get("longitude")!.split(",")) expect(Number.isInteger(Number(value) / OPEN_METEO_CELL_DEG)).toBe(true);
      expect(url.searchParams.get("wind_speed_unit")).toBe("ms");
      expect(url.searchParams.get("timeformat")).toBe("unixtime");
    }
    expect(parameters(requests[0]!.url).get("latitude")).toBe("45.00");
    expect(parameters(requests[0]!.url).get("longitude")).toBe("-93.25");
  });

  it("ask each archive for its own variables", () => {
    const live = profileRequest(cell, "live", null, TODAY);
    expect(live.source).toBe("forecast");
    expect(live.url.startsWith("https://api.open-meteo.com/v1/forecast?")).toBe(true);
    expect(parameters(live.url).get("forecast_hours")).toBe("3");
    expect(live.variables).toBe(54);
    expect(parameters(live.url).get("hourly")!.split(",")).toEqual(profileVariables("forecast"));

    const archived = profileRequest(cell, "date", "2025-01-15", TODAY);
    expect(archived.source).toBe("historical-forecast");
    expect(archived.url.startsWith("https://historical-forecast-api.open-meteo.com/v1/forecast?")).toBe(true);
    expect([parameters(archived.url).get("start_date"), parameters(archived.url).get("end_date")]).toEqual(["2025-01-15", "2025-01-15"]);

    const reanalysis = profileRequest(cell, "date", "1995-01-15", TODAY);
    expect(reanalysis.source).toBe("era5");
    expect(reanalysis.url.startsWith("https://archive-api.open-meteo.com/v1/archive?")).toBe(true);
    expect(parameters(reanalysis.url).get("models")).toBe("era5");
    expect(reanalysis.variables).toBe(14);

    const snow = snowRequest([cell], "date", "1995-01-15", TODAY);
    expect(snow.source).toBe("era5-land");
    expect(parameters(snow.url).get("models")).toBe("era5_land");
    expect(parameters(snow.url).get("hourly")).toBe("snow_depth");
  });

  it("count calls by the fractional rule, each location once", () => {
    expect(profileRequest(cell, "live", null, TODAY).countedCalls).toBeCloseTo(5.4, 10);
    expect(profileRequest(cell, "date", "1995-01-15", TODAY).countedCalls).toBeCloseTo(1.4, 10);
    expect(snowRequest(Array.from({ length: 5 }, () => cell), "live", null, TODAY).countedCalls).toBe(5);
    expect(snowRequest(Array.from({ length: 25 }, () => cell), "live", null, TODAY).countedCalls).toBe(25);
  });

  it("refuse dates outside 1950 to 15 days ahead", () => {
    expect(() => profileRequest(cell, "date", "1949-12-31", TODAY)).toThrow(/1950/);
    expect(() => profileRequest(cell, "date", "2026-12-23", TODAY)).toThrow();
    expect(() => profileRequest(cell, "date", "2026-02-30", TODAY)).toThrow();
    expect(() => profileRequest(cell, "date", null, TODAY)).toThrow();
    expect(profileRequest(cell, "date", "2026-12-22", TODAY).source).toBe("forecast");
  });
});

describe("archives by date", () => {
  it("chooses the profile's archive", () => {
    expect(profileSourceForDate("2026-12-05", TODAY)).toBe("forecast");
    expect(profileSourceForDate("2026-12-04", TODAY)).toBe("historical-forecast");
    expect(profileSourceForDate("2022-01-01", TODAY)).toBe("historical-forecast");
    expect(profileSourceForDate("2021-12-31", TODAY)).toBe("era5");
  });

  it("takes snow depth from ERA5-Land once its 5-day delay has passed", () => {
    expect(snowSourceForDate("2026-12-01", TODAY)).toBe("era5-land");
    expect(snowSourceForDate("2026-12-02", TODAY)).toBe("historical-forecast");
    expect(snowSourceForDate("2026-12-06", TODAY)).toBe("forecast");
    expect(snowSourceForDate("1995-01-15", TODAY)).toBe("era5-land");
  });

  it("validates dates", () => {
    expect(isIsoDate("2024-02-29")).toBe(true);
    expect(isIsoDate("2023-02-29")).toBe(false);
    expect(isIsoDate("2024-2-29")).toBe(false);
    expect(isServableDate("1950-01-01", TODAY)).toBe(true);
    expect(isServableDate("2026-12-22", TODAY)).toBe(true);
    expect(isServableDate("2026-12-23", TODAY)).toBe(false);
  });
});

describe("responses", () => {
  it("parse several locations in request order, with their elevations", () => {
    const points = fixtureSeriesList(KMSP_ERA5_LAND_SNOW_1995);
    expect(points.map(point => point.elevationMeters)).toEqual([260, 273, 311]);
    expect(points.map(point => point.values.get("snow_depth")![12])).toEqual([
      expect.closeTo(0.06, 6), expect.closeTo(0.09, 6), expect.closeTo(0.06, 6),
    ]);
    expect(points[0]!.timesMs[0]).toBe(Date.UTC(1995, 0, 15));
  });

  it("turn null into NaN and skip arrays of the wrong length", () => {
    const series = parseHourlySeries({ elevation: 12, hourly: { time: [0, 3600], a: [1, null], b: [1] } });
    expect([...series.values.get("a")!]).toEqual([1, Number.NaN]);
    expect(series.values.has("b")).toBe(false);
    expect(series.elevationMeters).toBe(12);
    expect(Number.isNaN(series.latitudeDeg)).toBe(true);
  });

  it("report Open-Meteo's refusals and malformed bodies", () => {
    expect(() => parseHourlySeries({ error: true, reason: "Parameter 'x' is invalid" })).toThrow(/Parameter 'x'/);
    expect(() => parseHourlySeries({ error: true, reason: "x".repeat(500) })).toThrow(/^Open-Meteo: x{200}$/);
    expect(() => parseHourlySeries([])).toThrow(/not an object/);
    expect(() => parseHourlySeries({ hourly: {} })).toThrow(/no hourly times/);
    expect(() => parseHourlySeries({ hourly: { time: ["2026-12-06T22:00"] } })).toThrow(/Unix seconds/);
    expect(parseHourlySeriesList({ hourly: { time: [] } })).toHaveLength(1);
  });
});
