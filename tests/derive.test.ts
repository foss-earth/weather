import { describe, expect, it } from "vitest";
import {
  FOG_SCALE_HEIGHT_LEAST_METERS, FOG_SCALE_HEIGHT_MOST_METERS, IN_CLOUD_TRANSITION_METERS, IN_CLOUD_VISIBILITY_METERS,
  buildSnapshot, cloudImmersionAt, condensationLevelAboveGround, fogScaleHeightMeters, hourPair, inCloudAt, snowGrid, snowLine, turbulenceSeverity,
  visibilityAt, windAt20ftFromGust, type SnapshotInput,
} from "../src/derive.js";
import { parseHourlySeries, type HourlySeries } from "../src/openMeteo.js";
import { sampleWind } from "../src/snapshot.js";
import {
  KMSP_ERA5_1995, KMSP_FORECAST, KMSP_HISTORICAL_FORECAST_2025, KMSP_SAMPLE_MS, fixtureBody, fixtureSeries, speedAndFrom,
  syntheticSeries,
} from "./helpers.js";

const HOUR = 3_600_000;
const KMSP_CELL = { latDeg: 45, lonDeg: -93.25 };

function snapshotOf(series: HourlySeries, timeMs: number, overrides: Partial<SnapshotInput> = {}) {
  return buildSnapshot({ revision: 1, mode: "live", cell: KMSP_CELL, series, timeMs, turbulence: true, snow: null, ...overrides });
}

function windAt(snapshot: ReturnType<typeof snapshotOf>, heightMeters: number, timeMs: number) {
  const out = { north: 0, east: 0 };
  sampleWind(snapshot, heightMeters, timeMs, out);
  return speedAndFrom(out);
}

/** The KMSP fixture with values replaced at one hour, for cases the probes did not cover. */
function kmspWith(hourIndex: number, values: Record<string, number>): HourlySeries {
  const body = structuredClone(fixtureBody(KMSP_FORECAST)) as { hourly: Record<string, (number | null)[]> };
  for (const [name, value] of Object.entries(values)) body.hourly[name]![hourIndex] = value;
  return parseHourlySeries(body);
}

describe("wind profile from the KMSP sample (2026-12-06 22:00 UTC)", () => {
  const snapshot = snapshotOf(fixtureSeries(KMSP_FORECAST), KMSP_SAMPLE_MS);

  it("drops pressure levels below the ground and starts at the 10 m wind", () => {
    expect(snapshot.groundMeters).toBe(250);
    const heights = [...snapshot.wind.heightsMeters];
    // 1000 hPa sat at 98 m, 152 m below the model's ground.
    expect(heights).toHaveLength(10);
    expect(heights[0]).toBe(260);
    expect(heights.slice(1, 6)).toEqual([727, 1396, 2906, 4064, 5394]);
    expect(heights[9]).toBeCloseTo(11597.67, 1);
    for (let k = 1; k < heights.length; k++) expect(heights[k]!).toBeGreaterThan(heights[k - 1]!);
  });

  it("gives each level's wind at its height and holds the top level above it", () => {
    const surface = windAt(snapshot, 260, KMSP_SAMPLE_MS);
    expect(surface.speed).toBeCloseTo(5.64, 4);
    expect(surface.fromDeg).toBeCloseTo(326, 3);
    const at925 = windAt(snapshot, 727, KMSP_SAMPLE_MS);
    expect(at925.speed).toBeCloseTo(15.62, 4);
    expect(at925.fromDeg).toBeCloseTo(330, 3);
    const at250 = windAt(snapshot, 10131.43, KMSP_SAMPLE_MS);
    expect(at250.speed).toBeCloseTo(34.45, 3);
    expect(at250.fromDeg).toBeCloseTo(244, 2);
    const above = windAt(snapshot, 15_000, KMSP_SAMPLE_MS);
    expect(above.speed).toBeCloseTo(31.45, 4);
    expect(above.fromDeg).toBeCloseTo(252, 3);
  });

  it("follows the log law below 10 m and holds it below 1 m", () => {
    const u10 = 5.64;
    const logLaw = (z: number) => Math.log(z / 0.03) / Math.log(10 / 0.03);
    expect(windAt(snapshot, 255, KMSP_SAMPLE_MS).speed).toBeCloseTo(u10 * logLaw(5), 4);
    expect(windAt(snapshot, 251, KMSP_SAMPLE_MS).speed).toBeCloseTo(u10 * logLaw(1), 4);
    expect(windAt(snapshot, 250.5, KMSP_SAMPLE_MS).speed).toBeCloseTo(u10 * logLaw(1), 4);
    expect(windAt(snapshot, 0, KMSP_SAMPLE_MS).speed).toBeCloseTo(u10 * logLaw(1), 4);
  });

  it("interpolates from 10 m to the first level in the logarithm of height", () => {
    const out = { north: 0, east: 0 };
    sampleWind(snapshot, 350, KMSP_SAMPLE_MS, out);
    const f = Math.log(100 / 10) / Math.log(477 / 10);
    const surface = { north: 0, east: 0 };
    const level = { north: 0, east: 0 };
    sampleWind(snapshot, 260, KMSP_SAMPLE_MS, surface);
    sampleWind(snapshot, 727, KMSP_SAMPLE_MS, level);
    expect(out.north).toBeCloseTo(surface.north + f * (level.north - surface.north), 4);
    expect(out.east).toBeCloseTo(surface.east + f * (level.east - surface.east), 4);
  });

  it("interpolates between the two hours and holds the 10 m wind where the next hour is missing", () => {
    const half = KMSP_SAMPLE_MS + HOUR / 2;
    const a = { north: 0, east: 0 };
    const b = { north: 0, east: 0 };
    const mid = { north: 0, east: 0 };
    sampleWind(snapshot, 727, KMSP_SAMPLE_MS, a);
    sampleWind(snapshot, 727, KMSP_SAMPLE_MS + HOUR, b);
    sampleWind(snapshot, 727, half, mid);
    expect(mid.north).toBeCloseTo((a.north + b.north) / 2, 4);
    expect(mid.east).toBeCloseTo((a.east + b.east) / 2, 4);
    expect(speedAndFrom(b).speed).toBeCloseTo(16.73, 4);
    expect(windAt(snapshot, 260, half).speed).toBeCloseTo(5.64, 4);
  });

  it("reads the surface values", () => {
    expect(snapshot.mode).toBe("live");
    expect(snapshot.cell).toEqual(KMSP_CELL);
    expect(snapshot.visibilityMeters).toBe(21400);
    expect(snapshot.boundaryLayerMeters).toBe(655);
    expect(snapshot.precipitation).toEqual({ mmPerHour: 0, phase: "none", freezingLevelMeters: 600 });
    expect(snapshot.cloudLayers).toEqual([]);
    expect(snapshot.credits).toEqual(["open-meteo"]);
    expect(snapshotOf(fixtureSeries(KMSP_FORECAST), KMSP_SAMPLE_MS, { mode: "date" }).credits).toEqual(["open-meteo", "copernicus"]);
    expect(Object.isFrozen(snapshot)).toBe(true);
  });
});

describe("turbulence", () => {
  it("gives W20 = 16.5 m/s from the KMSP gust excess", () => {
    expect(windAt20ftFromGust(5.64, 13.6)).toBeCloseTo(2.07 * 7.96, 6);
    expect(windAt20ftFromGust(5.64, 13.6)).toBeCloseTo(16.5, 1);
    const snapshot = snapshotOf(fixtureSeries(KMSP_FORECAST), KMSP_SAMPLE_MS);
    expect(snapshot.turbulence.windAt20ftMps).toBeCloseTo(16.48, 2);
    expect(snapshot.turbulence.severity).toBe(3);
  });

  it("uses the log-law 20 ft wind when gusts are small or missing", () => {
    expect(windAt20ftFromGust(10, 10.5)).toBeCloseTo(9.1, 6);
    expect(windAt20ftFromGust(10, Number.NaN)).toBeCloseTo(9.1, 6);
    expect(windAt20ftFromGust(Number.NaN, Number.NaN)).toBe(0);
  });

  it("follows CAPE, showers and thunderstorm codes", () => {
    expect(turbulenceSeverity(0, 0, 0)).toBe(3);
    expect(turbulenceSeverity(999, 0, 3)).toBe(3);
    expect(turbulenceSeverity(1000, 0, 0)).toBe(4);
    expect(turbulenceSeverity(0, 0.1, 80)).toBe(4);
    expect(turbulenceSeverity(0, 0, 95)).toBe(6);
    expect(turbulenceSeverity(3000, 5, 99)).toBe(6);
    expect(turbulenceSeverity(Number.NaN, Number.NaN, Number.NaN)).toBe(3);
  });

  it("is off unless the pilot opts in", () => {
    const snapshot = snapshotOf(fixtureSeries(KMSP_FORECAST), KMSP_SAMPLE_MS, { turbulence: false });
    expect(snapshot.turbulence).toEqual({ windAt20ftMps: 0, severity: 0 });
  });
});

describe("cloud layers", () => {
  // 12:00 at KMSP: 925 hPa 76%, 850 and 700 hPa 100%, 600 hPa clear.
  const noon = Date.UTC(2026, 11, 6, 12);

  it("joins levels with at least 20% cover into a layer topped where the cover crosses 20%", () => {
    const snapshot = snapshotOf(fixtureSeries(KMSP_FORECAST), noon);
    expect(snapshot.cloudLayers).toHaveLength(1);
    const layer = snapshot.cloudLayers[0]!;
    // Cloud at the lowest level and no surface data: from the ground.
    expect(layer.baseMeters).toBe(250);
    expect(layer.topMeters).toBeCloseTo(2952 + 0.8 * (4146 - 2952), 3);
    expect(layer.cover).toBe(1);
  });

  it("raises the lowest base to the condensation level", () => {
    // The research's 22:15 values, 1.7 °C over −2.1 °C: 475 m above ground.
    expect(condensationLevelAboveGround(1.7, -2.1)).toBeCloseTo(475, 6);
    const series = kmspWith(12, { temperature_2m: 1.7, dew_point_2m: -2.1 });
    const layer = snapshotOf(series, noon).cloudLayers[0]!;
    expect(layer.baseMeters).toBeCloseTo(725, 4);
    expect(layer.topMeters).toBeCloseTo(3907.2, 3);
  });

  it("keeps a layer's depth when the condensation level is above its top", () => {
    const series = kmspWith(12, { temperature_2m: 30, dew_point_2m: -10 });
    const layer = snapshotOf(series, noon).cloudLayers[0]!;
    expect(layer.baseMeters).toBeCloseTo(250 + 5000, 4);
    expect(layer.topMeters - layer.baseMeters).toBeCloseTo(3907.2 - 250, 3);
  });

  it("keeps the two layers with most cover, lowest first", () => {
    const levels: Record<string, number[]> = {};
    const heights = [500, 1000, 1500, 2000, 3000, 4000, 5000, 6000, 7000, 8000];
    const covers = [0, 30, 0, 90, 0, 0, 60, 0, 0, 0];
    [1000, 925, 850, 700, 600, 500, 400, 300, 250, 200].forEach((hpa, k) => {
      levels[`geopotential_height_${hpa}hPa`] = [heights[k]!];
      levels[`cloud_cover_${hpa}hPa`] = [covers[k]!];
      levels[`wind_speed_${hpa}hPa`] = [10];
      levels[`wind_direction_${hpa}hPa`] = [270];
    });
    const series = syntheticSeries([0], { wind_speed_10m: [5], wind_direction_10m: [270], ...levels }, 100);
    const layers = snapshotOf(series, 0).cloudLayers;
    expect(layers.map(layer => layer.cover)).toEqual([0.9, 0.6]);
    expect(layers[0]!.baseMeters).toBeLessThan(layers[1]!.baseMeters);
    // The wind at the base, from the profile.
    expect(speedAndFrom({ north: layers[1]!.windNorthMps, east: layers[1]!.windEastMps }).speed).toBeCloseTo(10, 4);
  });
});

describe("before 2022: the ERA5 fallbacks (KMSP, 1995-01-15 12:00)", () => {
  const noon1995 = Date.UTC(1995, 0, 15, 12);
  const check = (series: HourlySeries) => {
    const snapshot = snapshotOf(series, noon1995, { mode: "date" });
    expect(snapshot.groundMeters).toBe(260);
    // A power law through the 10 m and 100 m winds, up to 1 km.
    expect([...snapshot.wind.heightsMeters]).toEqual([270, 290, 360, 560, 1260]);
    const exponent = Math.log10(2.55 / 1.84);
    expect(windAt(snapshot, 360, noon1995).speed).toBeCloseTo(2.55, 3);
    expect(windAt(snapshot, 1260, noon1995).speed).toBeCloseTo(1.84 * 100 ** exponent, 3);
    expect(windAt(snapshot, 1260, noon1995).fromDeg).toBeCloseTo(64, 3);
    expect(windAt(snapshot, 5000, noon1995).speed).toBeCloseTo(1.84 * 100 ** exponent, 3);
    // Low cloud at the condensation level, 125 m × 3.7 K; mid at 3,000 m; high (4%) too thin.
    expect(snapshot.cloudLayers.map(layer => [layer.baseMeters, layer.topMeters, layer.cover])).toEqual([
      [expect.closeTo(722.5, 3), expect.closeTo(1522.5, 3), expect.closeTo(0.93, 6)],
      [3260, 4460, expect.closeTo(0.85, 6)],
    ]);
    expect(snapshot.credits).toEqual(["open-meteo", "copernicus"]);
  };

  it("builds the profile from the 10 m and 100 m winds when there are no pressure levels", () => {
    check(fixtureSeries(KMSP_ERA5_1995));
  });

  it("falls back the same way when the pressure levels are present but null, as ERA5 returns them", () => {
    const body = structuredClone(fixtureBody(KMSP_ERA5_1995)) as { hourly: Record<string, unknown[]> };
    const hours = body.hourly.time!.length;
    for (const hpa of [1000, 925, 850, 700, 600, 500, 400, 300, 250, 200]) {
      for (const name of ["wind_speed", "wind_direction", "geopotential_height", "cloud_cover"]) {
        body.hourly[`${name}_${hpa}hPa`] = Array.from({ length: hours }, () => null);
      }
    }
    check(parseHourlySeries(body));
  });
});

describe("wind directions across north", () => {
  it("does not pass through calm between hours (350° to 10°)", () => {
    const series = syntheticSeries([0, HOUR], { wind_speed_10m: [10, 10], wind_direction_10m: [350, 10] });
    const snapshot = snapshotOf(series, 0);
    const mid = windAt(snapshot, 10, HOUR / 2);
    expect(mid.speed).toBeCloseTo(10 * Math.cos((10 * Math.PI) / 180), 4);
    expect(Math.min(mid.fromDeg, 360 - mid.fromDeg)).toBeCloseTo(0, 3);
  });

  it("does not pass through calm between heights (350° to 10°)", () => {
    const series = syntheticSeries([0], {
      wind_speed_10m: [10], wind_direction_10m: [350],
      wind_speed_925hPa: [10], wind_direction_925hPa: [10], geopotential_height_925hPa: [1000], cloud_cover_925hPa: [0],
    });
    const snapshot = snapshotOf(series, 0);
    // Halfway in the logarithm of height between 10 m and 1,000 m.
    const mid = windAt(snapshot, 10 * Math.sqrt(100), 0);
    expect(mid.speed).toBeCloseTo(10 * Math.cos((10 * Math.PI) / 180), 4);
    expect(Math.min(mid.fromDeg, 360 - mid.fromDeg)).toBeCloseTo(0, 3);
  });
});

describe("precipitation, visibility and boundary layer", () => {
  const series = (values: Record<string, (number | null)[]>, elevation = 100) =>
    syntheticSeries([0, HOUR], { wind_speed_10m: [0, 0], wind_direction_10m: [0, 0], ...values }, elevation);

  it("takes the phase from the hour ending after the instant", () => {
    const snow = snapshotOf(series({ precipitation: [0, 1], rain: [0, 0], showers: [0, 0], snowfall: [0, 0.7] }), 0);
    expect(snow.precipitation.phase).toBe("snow");
    expect(snow.precipitation.mmPerHour).toBe(1);
    const rain = snapshotOf(series({ precipitation: [0, 2], rain: [0, 1.5], showers: [0, 0.5], snowfall: [0, 0] }), 0);
    expect(rain.precipitation.phase).toBe("rain");
    const sleet = snapshotOf(series({ precipitation: [0, 1], rain: [0, 0.5], showers: [0, 0], snowfall: [0, 0.3] }), 0);
    expect(sleet.precipitation.phase).toBe("rain");
    const trace = snapshotOf(series({ precipitation: [0, 0.04], rain: [0, 0.04] }), 0);
    expect(trace.precipitation.phase).toBe("none");
  });

  it("falls back to a standard lapse rate without a freezing level, and to defaults without visibility", () => {
    const snapshot = snapshotOf(series({ temperature_2m: [6.5, 6.5] }), 0);
    expect(snapshot.precipitation.freezingLevelMeters).toBeCloseTo(100 + 1000, 6);
    expect(snapshot.visibilityMeters).toBe(Number.POSITIVE_INFINITY);
    expect(snapshot.boundaryLayerMeters).toBe(1000);
  });
});

describe("snow", () => {
  it("puts the snow line halfway between the highest bare point and the lowest snowy one", () => {
    expect(snowLine([0, 0, 5, 10], [200, 300, 400, 500])).toBe(350);
    expect(snowLine([5, 5], [200, 300])).toBeNull();
    expect(snowLine([0, 0], [200, 300])).toBeNull();
    expect(snowLine([0, 5, 0], [200, 400, Number.NaN])).toBe(300);
  });

  it("stores depths in whole centimetres, clamped to a byte", () => {
    const depth = new Float32Array(25);
    depth[0] = 0.06;
    depth[1] = 3;
    depth[2] = Number.NaN;
    const grid = snowGrid({ latDeg: 45, lonDeg: -93.25 }, 0.25, 0.25, depth, new Float32Array(25).fill(260));
    expect([...grid.depthCm.slice(0, 3)]).toEqual([6, 255, 0]);
    // Flat ground with and without snow: the line sits at the ground.
    expect(grid.snowLineMeters).toBe(260);
    expect(grid.spacingLatDeg).toBe(0.25);
  });
});

describe("a full 54-variable response (Historical Forecast, 2025-01-15)", () => {
  it("parses and derives a finite snapshot at every hour", () => {
    const series = fixtureSeries(KMSP_HISTORICAL_FORECAST_2025);
    expect(series.values.size).toBe(54);
    expect(series.timesMs).toHaveLength(24);
    for (let hour = 0; hour < 24; hour++) {
      const snapshot = snapshotOf(series, series.timesMs[hour]!, { mode: "date" });
      expect(snapshot.wind.heightsMeters.length).toBeGreaterThan(5);
      for (const height of [snapshot.groundMeters, 500, 1500, 3000, 6000, 12_000]) {
        const wind = windAt(snapshot, height, series.timesMs[hour]!);
        expect(Number.isFinite(wind.speed)).toBe(true);
      }
      expect(Number.isFinite(snapshot.turbulence.windAt20ftMps)).toBe(true);
      expect(snapshot.cloudLayers.length).toBeLessThanOrEqual(2);
    }
  });

  it("finds each instant's hours, held at both ends", () => {
    const times = Float64Array.from([0, HOUR, 2 * HOUR]);
    expect(hourPair(times, -1)).toEqual([0, 1]);
    expect(hourPair(times, HOUR / 2)).toEqual([0, 1]);
    expect(hourPair(times, HOUR)).toEqual([1, 2]);
    expect(hourPair(times, 5 * HOUR)).toEqual([1, 2]);
    expect(hourPair(Float64Array.from([0]), 5)).toEqual([0, 0]);
  });
});

describe("visibility and haze height", () => {
  const layers = [
    { baseMeters: 600, topMeters: 1400, cover: 0.9, windNorthMps: 0, windEastMps: 0 },
    { baseMeters: 3000, topMeters: 3500, cover: 0.3, windNorthMps: 0, windEastMps: 0 },
  ];

  it("is 150 m inside a layer at least half covered, and the data's above, below and between", () => {
    const snapshot = { cloudLayers: layers, visibilityMeters: 12_000 };
    expect(visibilityAt(snapshot, 599)).toBe(12_000);
    expect(visibilityAt(snapshot, 600)).toBe(IN_CLOUD_VISIBILITY_METERS);
    expect(visibilityAt(snapshot, 1400)).toBe(IN_CLOUD_VISIBILITY_METERS);
    expect(visibilityAt(snapshot, 1401)).toBe(12_000);
    // Scattered cloud: the aircraft flies between the clouds.
    expect(visibilityAt(snapshot, 3200)).toBe(12_000);
    expect(visibilityAt({ cloudLayers: [], visibilityMeters: Number.POSITIVE_INFINITY }, 0)).toBe(Number.POSITIVE_INFINITY);
    expect([599, 600, 1000, 1400, 1401, 3200].map(altitude => inCloudAt({ cloudLayers: layers }, altitude)))
      .toEqual([false, true, true, true, false, false]);
    expect(inCloudAt({ cloudLayers: [] }, 0)).toBe(false);
  });

  it("ramps cloud immersion smoothly from 0 at base/top to 1 in the interior", () => {
    const half = IN_CLOUD_TRANSITION_METERS / 2;
    expect(cloudImmersionAt({ cloudLayers: layers }, 600)).toBe(0);
    expect(cloudImmersionAt({ cloudLayers: layers }, 600 + half)).toBeCloseTo(0.5, 6);
    expect(cloudImmersionAt({ cloudLayers: layers }, 600 + IN_CLOUD_TRANSITION_METERS)).toBe(1);
    expect(cloudImmersionAt({ cloudLayers: layers }, 1000)).toBe(1);
    expect(cloudImmersionAt({ cloudLayers: layers }, 1400 - half)).toBeCloseTo(0.5, 6);
    expect(cloudImmersionAt({ cloudLayers: layers }, 1400)).toBe(0);
    // Scattered layer (< 50% cover) stays 0.
    expect(cloudImmersionAt({ cloudLayers: layers }, 3250)).toBe(0);
  });

  it("holds the boundary layer's height within 200 to 2,000 m", () => {
    expect(fogScaleHeightMeters({ boundaryLayerMeters: 50 })).toBe(FOG_SCALE_HEIGHT_LEAST_METERS);
    expect(fogScaleHeightMeters({ boundaryLayerMeters: 850 })).toBe(850);
    expect(fogScaleHeightMeters({ boundaryLayerMeters: 3500 })).toBe(FOG_SCALE_HEIGHT_MOST_METERS);
    expect(fogScaleHeightMeters({ boundaryLayerMeters: Number.NaN })).toBe(FOG_SCALE_HEIGHT_MOST_METERS);
  });

  it("reads the KMSP sample's visibility and boundary layer", () => {
    const snapshot = snapshotOf(fixtureSeries(KMSP_FORECAST), KMSP_SAMPLE_MS);
    expect(Number.isFinite(snapshot.visibilityMeters)).toBe(true);
    expect(visibilityAt(snapshot, snapshot.groundMeters + 2)).toBe(snapshot.visibilityMeters);
    expect(fogScaleHeightMeters(snapshot)).toBeGreaterThanOrEqual(FOG_SCALE_HEIGHT_LEAST_METERS);
  });
});
