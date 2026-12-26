# Open-Meteo fixtures

Weather data by [Open-Meteo.com](https://open-meteo.com/), licensed
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The ERA5 and
ERA5-Land files are "Generated using Copernicus Climate Change Service
information 2022".

All four are for the grid point nearest Minneapolis–St Paul (KMSP), the sample
location of the
[weather research](https://github.com/foss-earth/research/blob/main/docs/proposals/research/weather-research.html).

| File | What it is |
| --- | --- |
| `kmsp-2026-12-06-forecast.json` | Built from the research's probes of 2026-12-06: 24 hours of the ten pressure levels, CAPE, freezing level and boundary layer as returned; surface values at 22:00 only, from the probes' current values (2 m temperature and dew point from 22:15); `null` where no probe asked. Its `_note` field says the same. |
| `kmsp-2025-01-15-historical-forecast.json` | The response to the package's own Date-mode profile request for 2025-01-15 (Historical Forecast API, 54 variables), fetched 2026-12-07. |
| `kmsp-1995-01-15-era5.json` | The response to the package's own Date-mode profile request for 1995-01-15 (ERA5, no pressure levels), fetched 2026-12-07. |
| `kmsp-1995-01-15-era5-land-snow.json` | The response to a three-point snow request for 1995-01-15 (ERA5-Land), fetched 2026-12-07. |

The files are data. Tests read them with `JSON.parse`.
