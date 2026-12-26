import { WEATHER_CREDITS } from "./index.js";
import type { WeatherCredit, WeatherMode } from "./snapshot.js";
import type { WeatherStatus } from "./source.js";

export interface WeatherDataPanelProps {
  mode: WeatherMode;
  /** Whether the pilot allowed positions to be sent. */
  consent: boolean;
  /** The source's status; null while there is no source. */
  status: WeatherStatus | null;
  /** The credits of the data in use: the snapshot's. */
  credits: readonly WeatherCredit[];
  /** The pilot allowed sending; the host records the consent. */
  onAllow(): void;
}

function formatCell(cell: { latDeg: number; lonDeg: number }): string {
  const lat = `${Math.abs(cell.latDeg).toFixed(2)}° ${cell.latDeg < 0 ? "S" : "N"}`;
  const lon = `${Math.abs(cell.lonDeg).toFixed(2)}° ${cell.lonDeg < 0 ? "W" : "E"}`;
  return `${lat}, ${lon}`;
}

function formatUtc(timeMs: number, withDate: boolean): string {
  const iso = new Date(timeMs).toISOString();
  return `${withDate ? `${iso.slice(0, 10)} ` : ""}${iso.slice(11, 16)} UTC`;
}

function statusText(mode: WeatherMode, status: WeatherStatus | null): string {
  if (!status || status.state === "waiting") return "Waiting for the aircraft's position.";
  if (status.state === "needs-consent") return "Nothing is sent until you allow it.";
  if (status.state === "error") return status.message ?? "The weather could not be fetched.";
  const where = status.cell ? ` for ${formatCell(status.cell)}` : "";
  if (status.state === "loading") return `Fetching the weather${where}…`;
  const what = mode === "date" && status.dataTimeMs !== null ? `Weather of ${formatUtc(status.dataTimeMs, true)}` : "Forecast";
  const when = status.updatedAtMs !== null ? `, updated ${formatUtc(status.updatedAtMs, false)}` : "";
  return `${what}${where}${when}.`;
}

/**
 * What Live and A date need beyond their settings: the opt-in notice until the
 * pilot allows sending, then a status line and the data's credits. Renders
 * nothing in Manual, which sends nothing.
 */
export function WeatherDataPanel({ mode, consent, status, credits, onAllow }: WeatherDataPanelProps) {
  if (mode === "manual") return null;
  if (!consent) {
    return (
      <div className="foss-earth-weather-data" role="group" aria-label="Weather data">
        <p className="foss-earth-weather-data__notice">
          {mode === "live" ? "Live" : "A date"} sends the aircraft's position, rounded to 0.25° (about 28 km), to
          {" "}<a href={WEATHER_CREDITS["open-meteo"].url} target="_blank" rel="noreferrer">Open-Meteo</a>, which keeps
          server logs for 90 days. Nothing else is sent, and nothing until you allow it.
        </p>
        <button className="foss-earth-weather-data__command" type="button" onClick={onAllow}>Allow</button>
      </div>
    );
  }
  return (
    <div className="foss-earth-weather-data" role="group" aria-label="Weather data">
      <p className="foss-earth-weather-data__status" role="status" data-state={status?.state ?? "waiting"}>{statusText(mode, status)}</p>
      {credits.length > 0 && (
        <p className="foss-earth-weather-data__credits">
          {credits.map(id => {
            const credit = WEATHER_CREDITS[id];
            return (
              <span key={id}>
                <a href={credit.url} target="_blank" rel="noreferrer">{credit.text}</a>
                {credit.licence !== null && credit.licenceUrl !== null && (
                  <> (<a href={credit.licenceUrl} target="_blank" rel="noreferrer">{credit.licence}</a>)</>
                )}
              </span>
            );
          })}
        </p>
      )}
    </div>
  );
}
