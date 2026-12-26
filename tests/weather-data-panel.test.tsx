// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WeatherDataPanel, type WeatherDataPanelProps } from "../src/react.js";
import type { WeatherStatus } from "../src/index.js";

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const READY: WeatherStatus = {
  state: "ready", cell: { latDeg: 45, lonDeg: -93.25 }, updatedAtMs: Date.UTC(2026, 11, 6, 21, 14), dataTimeMs: Date.UTC(2026, 11, 6, 21, 15),
  message: null, requests: 2, countedCalls: 30.4, bytes: 11_000,
};

function render(props: Partial<WeatherDataPanelProps>) {
  const onAllow = vi.fn();
  act(() => root.render(<WeatherDataPanel mode="live" consent status={READY} credits={["open-meteo"]} onAllow={onAllow} {...props} />));
  return onAllow;
}

describe("the weather data panel", () => {
  it("draws nothing in Manual", () => {
    render({ mode: "manual", consent: false, status: null, credits: [] });
    expect(container.innerHTML).toBe("");
  });

  it("asks before anything is sent, and reports the pilot's answer", () => {
    const onAllow = render({ consent: false, status: { ...READY, state: "needs-consent", cell: null } });
    expect(container.textContent).toMatch(/rounded to 0\.25°.*Open-Meteo.*nothing until you allow it/);
    expect(container.querySelector("[role=status]")).toBeNull();
    const allow = container.querySelector<HTMLButtonElement>("button")!;
    expect(allow.textContent).toBe("Allow");
    act(() => allow.click());
    expect(onAllow).toHaveBeenCalledOnce();
  });

  it("gives the cell, the update time and the credit once the data arrives", () => {
    render({});
    expect(container.querySelector("[role=status]")!.textContent).toBe("Forecast for 45.00° N, 93.25° W, updated 21:14 UTC.");
    const links = [...container.querySelectorAll<HTMLAnchorElement>(".foss-earth-weather-data__credits a")];
    expect(links.map(link => [link.textContent, link.href])).toEqual([
      ["Weather data by Open-Meteo.com", "https://open-meteo.com/"],
      ["CC BY 4.0", "https://creativecommons.org/licenses/by/4.0/"],
    ]);
    for (const link of links) expect(link.rel).toBe("noreferrer");
  });

  it("names the day in A date, with the reanalysis credit", () => {
    render({ mode: "date", status: { ...READY, dataTimeMs: Date.UTC(1995, 0, 15, 12) }, credits: ["open-meteo", "copernicus"] });
    expect(container.querySelector("[role=status]")!.textContent).toBe("Weather of 1995-01-15 12:00 UTC for 45.00° N, 93.25° W, updated 21:14 UTC.");
    expect(container.querySelector(".foss-earth-weather-data__credits")!.textContent).toMatch(/Copernicus Climate Change Service/);
  });

  it("reports loading and errors", () => {
    render({ status: { ...READY, state: "loading", cell: { latDeg: -33.75, lonDeg: 151.25 } }, credits: [] });
    expect(container.querySelector("[role=status]")!.textContent).toBe("Fetching the weather for 33.75° S, 151.25° E…");
    expect(container.querySelector(".foss-earth-weather-data__credits")).toBeNull();
    render({ status: { ...READY, state: "error", message: "Open-Meteo's request limit was reached." } });
    const status = container.querySelector<HTMLElement>("[role=status]")!;
    expect(status.textContent).toBe("Open-Meteo's request limit was reached.");
    expect(status.dataset.state).toBe("error");
  });
});
