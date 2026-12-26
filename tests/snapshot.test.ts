import { PerformanceObserver, performance } from "node:perf_hooks";
import { getHeapSpaceStatistics } from "node:v8";
import { describe, expect, it } from "vitest";
import { buildSnapshot } from "../src/derive.js";
import { MANUAL_TURBULENCE, manualWeatherSnapshot, sampleWind, type WeatherSnapshot } from "../src/snapshot.js";
import { KMSP_FORECAST, KMSP_SAMPLE_MS, fixtureSeries, speedAndFrom } from "./helpers.js";

const KNOT = 1852 / 3600;

function windAt(snapshot: WeatherSnapshot, heightMeters: number, timeMs = 0) {
  const out = { north: 0, east: 0 };
  sampleWind(snapshot, heightMeters, timeMs, out);
  return out;
}

describe("Manual mode's snapshot", () => {
  it("has the same wind at every height and time, as the controls have always set it", () => {
    const snapshot = manualWeatherSnapshot(7, { windDirectionDeg: 270, windSpeedKts: 20 });
    for (const height of [-100, 0, 1, 10, 1000, 12_000]) {
      for (const time of [0, KMSP_SAMPLE_MS]) {
        const wind = windAt(snapshot, height, time);
        // From the west: toward the east.
        expect(wind.east).toBeCloseTo(20 * KNOT, 6);
        expect(wind.north).toBeCloseTo(0, 6);
      }
    }
    expect(speedAndFrom(windAt(snapshot, 500)).fromDeg).toBeCloseTo(270, 6);
  });

  it("is calm, smooth and empty by default", () => {
    const snapshot = manualWeatherSnapshot(1, { windDirectionDeg: 0, windSpeedKts: 0 });
    const wind = windAt(snapshot, 1000);
    expect(Math.hypot(wind.north, wind.east)).toBe(0);
    expect(snapshot.turbulence).toEqual({ windAt20ftMps: 0, severity: 0 });
    expect(snapshot).toMatchObject({
      revision: 1, mode: "manual", cell: null, cloudLayers: [], snow: null, credits: [],
      visibilityMeters: Number.POSITIVE_INFINITY,
      precipitation: { mmPerHour: 0, phase: "none" },
    });
    expect(Object.isFrozen(snapshot)).toBe(true);
  });

  it("carries the chosen turbulence as the specification's reference 20 ft winds", () => {
    expect(manualWeatherSnapshot(1, { windDirectionDeg: 0, windSpeedKts: 0 }, "light").turbulence).toEqual({ windAt20ftMps: 15 * KNOT, severity: 3 });
    expect(MANUAL_TURBULENCE.moderate).toEqual({ windAt20ftMps: 30 * KNOT, severity: 4 });
    expect(MANUAL_TURBULENCE.severe).toEqual({ windAt20ftMps: 45 * KNOT, severity: 6 });
  });
});

describe("the sampler", () => {
  const snapshot = buildSnapshot({
    revision: 1, mode: "live", cell: { latDeg: 45, lonDeg: -93.25 }, series: fixtureSeries(KMSP_FORECAST),
    timeMs: KMSP_SAMPLE_MS, turbulence: false, snow: null,
  });

  it("holds the time weight outside the two hours", () => {
    expect(windAt(snapshot, 727, KMSP_SAMPLE_MS - 3_600_000)).toEqual(windAt(snapshot, 727, KMSP_SAMPLE_MS));
    expect(windAt(snapshot, 727, KMSP_SAMPLE_MS + 7_200_000)).toEqual(windAt(snapshot, 727, KMSP_SAMPLE_MS + 3_600_000));
  });

  it("writes calm for an empty profile", () => {
    const empty = { ...snapshot, wind: { ...snapshot.wind, heightsMeters: new Float32Array(0) } };
    expect(windAt(empty, 1000)).toEqual({ north: 0, east: 0 });
  });

  it("takes under 1 µs a sample", () => {
    const out = { north: 0, east: 0 };
    const sink = new Float64Array(1);
    const run = (count: number) => {
      for (let i = 0; i < count; i++) {
        sampleWind(snapshot, 240.5 + (i % 12_500), KMSP_SAMPLE_MS + (i % 3600) * 1000.5, out);
        sink[0]! += out.north;
      }
    };
    run(200_000);
    const start = performance.now();
    run(1_000_000);
    expect((performance.now() - start) / 1000).toBeLessThan(1);
    expect(Number.isFinite(sink[0])).toBe(true);
  });

  it("allocates nothing over 10⁶ calls", async () => {
    // Small-integer arguments, so the calls themselves box nothing: what is measured is the sampler. (A caller
    // passing a fractional time or height to a call that is not inlined boxes it, 16 bytes, in its own frame.)
    const shifted: WeatherSnapshot = { ...snapshot, wind: { ...snapshot.wind, hoursMs: [0, 3_600_000] } };
    const out = { north: 0, east: 0 };
    const sink = new Float64Array(1);
    const run = (count: number) => {
      for (let i = 0; i < count; i++) {
        sampleWind(shifted, 240 + (i % 12_500), (i % 3600) * 1000, out);
        sink[0]! += out.north;
      }
    };
    run(300_000);
    run(300_000);
    // 16 bytes a call would be 16 MB: several young-generation collections.
    const collections: number[] = [];
    const observer = new PerformanceObserver(list => { for (const entry of list.getEntries()) collections.push(entry.startTime); });
    observer.observe({ entryTypes: ["gc"] });
    const youngBytes = () => getHeapSpaceStatistics().find(space => space.space_name === "new_space")!.space_used_size;
    const before = youngBytes();
    const from = performance.now();
    run(1_000_000);
    const to = performance.now();
    const growth = youngBytes() - before;
    await new Promise(resolve => setTimeout(resolve, 20));
    observer.disconnect();
    expect(collections.filter(time => time >= from && time <= to)).toEqual([]);
    // About 55 KB of fixed overhead from the observer and the statistics themselves, against 16 MB for 16 bytes a call.
    expect(growth).toBeLessThan(256 * 1024);
    expect(Number.isFinite(sink[0])).toBe(true);
  });
});
