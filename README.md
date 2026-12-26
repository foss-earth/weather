# @foss-earth/weather

Weather for FOSS Earth hosts. By default it is Manual wind, as before: one
wind at every height, set by hand, with no network request. Live and A date
are opt-in. They bring Open-Meteo's forecast or archive: wind by height,
turbulence from gusts, cloud layers, precipitation, visibility and snow depth.

The package owns the data, its derivations and the panels. The host applies
the snapshot to physics and rendering. No flight code is imported or
duplicated here.

| Export | Contents |
| --- | --- |
| `@foss-earth/weather` | Manual wind (`ManualWindState`, `MANUAL_WIND_BOUNDS`, `CALM_MANUAL_WIND`). The snapshot (`WeatherSnapshot`, `manualWeatherSnapshot`, `sampleWind`). Derivations (`buildSnapshot`, `snowGrid`, `windAt20ftFromGust`, `visibilityAt`, `inCloudAt`, `cloudImmersionAt`, `fogScaleHeightMeters`, …). Open-Meteo requests and parsers (`profileRequest`, `snowRequest`, `parseHourlySeries`, …). The source (`createWeatherSource`) and `WEATHER_CREDITS`. Pure, dependency-free, and touches no browser global at import. |
| `@foss-earth/weather/settings` | `WEATHER_PARAMETERS` and `WEATHER_SECTION_TITLES` for a host's settings registry (Weather tab), and `readWeatherSettings`. Types come from the optional peer `@g-ai/tabs-ui`. |
| `@foss-earth/weather/react` | The controlled `ManualWindPanel({value, onChange, headingIcon?})`, the legacy `LegacyManualWindPanel`, and `WeatherDataPanel` (consent notice, status line, credits). React is an optional peer dependency (^19.2.4). |
| `@foss-earth/weather/styles.css` | Panel styling: controls at their own width, wrapping as a paragraph grid. The host decides where the panels sit (tab or window). |

## Defaults: everything off

| Setting | Default | Effect |
| --- | --- | --- |
| `weather.mode` | Manual | One wind at every height. No request, timer, texture or shader change. |
| `weather.consent` | off | Live and A date send nothing until the pilot allows it. |
| `weather.manual.turbulence` | Off | Smooth air, as before. |
| `weather.turbulence` | off | Live and A date keep the air smooth unless the pilot opts in. |
| `weather.date` | 2026-04-20 | The day A date uses: the sky's set day. |
| `weather.snow` | off | No snow request, texture or shader define. Draws only in Live and A date with sending allowed. |
| `weather.fog` | off | No shader define, uniform or work in the frame. Draws only in Live and A date with sending allowed. |
| `weather.clouds` | off | No cloud meshes, materials or noise texture. Draws up to two curved decks only in Live and A date with sending allowed. |
| `weather.precipitation` | off | No drop mesh or shader. Draws velocity-stretched rain or snow below cloud base only in Live and A date with sending allowed. |

The source does nothing until the host configures it. Snow depth is fetched
only while a host feature asks for it (`snow: true`). A host that does not
create a source pays nothing for it.

## Wind state (Manual)

- `windDirectionDeg` is the meteorological FROM direction, clockwise from
  north, 0 through 359.
- `windSpeedKts` is the speed in knots, 0 through 50.
- The calm value is direction 0, speed 0.

These are the bounds of the existing controls. Both controls use
`step="any"` and keep fractional values. `manualWeatherSnapshot` turns them
into a snapshot with the same wind at every height and time.

## Snapshot and sampler

A `WeatherSnapshot` is replaced, never mutated, and `revision` increases with
each replacement. A host can compare revisions instead of contents. It holds:

- wind components at 10 m and up to ten pressure levels, as heights above
  mean sea level, for the two data hours around the snapshot's time;
- turbulence as MIL-F-8785C's 20 ft wind and severity;
- at most two cloud layers;
- precipitation and its phase, freezing level, visibility and boundary-layer
  height;
- the snow grid, when asked for;
- the credits of the data in use.

`sampleWind(snapshot, heightMeters, timeMs, out)` writes north and east
components in m/s into `out`. It interpolates the components, not speed and
direction, so a 350° to 10° turn does not pass through calm. Between levels
it is linear in height; from 10 m to the first level, linear in the logarithm
of height above ground; between the two hours, linear in time. Below 10 m it
follows the log law over open ground (z₀ = 0.03 m), held below 1 m above
ground. It allocates nothing and takes well under 1 µs a call; tests check
both.

## Live and A date

`createWeatherSource({fetch?, nowMs?, scheduleIdle?, nextRevision, onChange?})`
returns a source. The host calls `configure(config)` when settings change and
`update(latDeg, lonDeg, simTimeMs)` about once a second. When nothing is due,
`update` costs a few comparisons and allocates nothing. `dataTimeMs(simTimeMs)`
gives the instant to pass to `sampleWind`: now in Live, the chosen date at the
simulation's time of day in A date.

- **Archives.** Live uses the Forecast API: the current hour and the two
  after it. A date uses the Historical Forecast API from 2022, and ERA5 before
  that, with a power-law wind and low, mid and high cloud decks where ERA5 has
  no pressure levels. Snow depth comes from ERA5-Land once its 5-day delay has
  passed. Dates run from 1950-01-01 to 15 days ahead. A date follows the
  simulation's time of day.
- **Refresh.** A profile is fetched at the aircraft's 0.25° cell every 30
  minutes in Live, and after every 50 km. The snapshot is rebuilt every 15
  minutes of data time.
- **Discipline.**
  - At most one request is in flight. Changing the mode or date, withdrawing
    consent, or disposing aborts it, and a late answer is ignored.
  - Responses are parsed in `requestIdleCallback`, with a 1 s timeout.
  - Failures back off from 30 s, doubling to 30 minutes.
  - Profiles are cached in memory by mode, date, cell and hour (24 entries).
    Withdrawing consent clears the cache.

### Snow cover

The snow grid is 5×5 points around the aircraft's cell, with the depth and
ground height at each point. Its snow line is halfway between the highest
bare point and the lowest point with snow, when it has both. Depth comes
from:

| Mode | Date | Archive |
| --- | --- | --- |
| Live | now | Forecast API, the current hour |
| A date | from 5 days ago into the coming days | Forecast API, or the Historical Forecast API before 2 days ago |
| A date | 6 days ago and earlier | ERA5-Land |

This choice is provisional. Gate E4 of the plan compares forecast and
ERA5-Land depth with GHCN-Daily station depth on about 10 station-days and
may change it.

The engine draws the grid (`setTerrainSnow` on the globe runtime, in
`@foss-earth/engine`). Each grid point gets a snow line: below its ground
height when it has snow, above it when it has none. The line is blended
across the grid, so snow follows the terrain between points. Steep slopes
and water stay bare. A new snapshot asks for no frame.

### Haze and fog

The profile already carries visibility and the boundary layer's height, so
haze adds no request. Three derivations give a host what to draw:

- `visibilityAt(snapshot, altitudeMslMeters)` is the data's visibility, or
  150 m inside a cloud layer at least half covered.
- `inCloudAt(snapshot, altitudeMslMeters)` says whether the height is inside
  such a layer. Below half cover the aircraft flies between the clouds.
- `cloudImmersionAt(snapshot, altitudeMslMeters)` returns a smooth `[0, 1]`
  immersion ramping over `IN_CLOUD_TRANSITION_METERS` (80 m) at layer base and top.
- `fogScaleHeightMeters(snapshot)` is the height over which the haze thins by
  a factor e: the boundary layer's height, held within 200 to 2,000 m.

All three allocate nothing, so a host may call them every frame.

The sky draws the haze (`setFog` on the sky runtime, in `@foss-earth/sky`).
Visibility V gives an extinction of 3/V at the ground (Koschmieder: 5%
contrast is left at V). Only the part beyond the clear air the atmosphere
model already draws (3/30 km) is added. Above the ground the extinction falls
off as e^(−h/H). The terrain's shader integrates this along each pixel's path
in closed form, including the Earth's curvature, and blends toward the sky's
horizon colour. The sky dome thickens toward the horizon by the same optical
depth. Inside a cloud the fog is 150 m and as thick at every height.

Turning fog on or off builds the shaders again at the next frame. A change of
visibility, height or ground changes uniforms only. Until the data arrives the
air is as clear as the sky draws anyway, so the shaders change only with the
setting. Nothing asks for a frame.

### Clouds and precipitation

Cloud layers (`snapshot.cloudLayers`, up to two decks) and precipitation
(`snapshot.precipitation`, rate, phase and freezing level) come from the same
hourly profile with no further request.

- `@foss-earth/sky` draws up to two camera-centred curved cloud shells via
  `setClouds`, anchored in double-precision geodetic coordinates (floating-origin
  invariant), drifting with wind aloft in simulation time, fading smoothly near
  each layer base, and dimming direct sunlight under overcast while preserving
  ambient sky light.
- `@foss-earth/sky` draws rain streaks and falling snow via `setPrecipitation`
  using a single static 1,500-quad mesh (scaled by `subMesh.indexCount`),
  double-precision box wrapping, 3 m near-eye clearance, and axial velocity-stretched
  ribbons switching phase at `freezingLevelMeters` below the lowest cloud base.
- Both are opt-in (`weather.clouds`, `weather.precipitation`, off by default),
  create zero GPU resources while off, and never call `requestRender`.

### Privacy and consent

Nothing is sent without consent, and nothing at all in Manual. A request
carries the position rounded to 0.25° (about 28 km) and the variable list,
nothing else. Requests omit credentials and send no referrer. Open-Meteo keeps
server logs for 90 days. `readWeatherSettings(get, provenance)` ignores
consent set by a link (`?set.weather.consent=`); the pilot gives it in the
panel.

### Request budget

Open-Meteo's free tier counts a request as locations × max(1, variables/10) ×
max(1, days/14) calls. A profile is 54 variables (5.4 calls; ERA5's is 14
variables, 1.4 calls). Each snow-grid point is one call. The budget is at most
300 counted calls and 1 MB an hour at 450 kt (experiment E6 of the
[plan](docs/proposals/weather-optimized-plan.html#budgets)).

The plan fetched the 5×5 snow grid at 0.25° and refetched the row or column
the aircraft entered. At 450 kt on a diagonal that alone is about 345 calls
an hour, and more toward the poles. This package therefore deviates from the
plan in how it spaces the grid:

- Latitude spacing is 0.25°. It doubles to 0.5° above 250 kt ground speed
  and returns below 200 kt. Ground speed is averaged over a minute of real
  time, since calls are counted per real hour. The average starts from the
  first measured speed, and a jump of more than 20 km resets it.
- Longitude spacing is the latitude spacing times a power of two near
  1/cos(latitude), up to 32. The factor changes only once log₂(1/cos) is 0.6
  past it, so points stay 0.66 to 1.5 times as far apart east–west as
  north–south.

The simulated 2-hour tracks in `tests/source.test.ts` replay recorded responses
and check every hour on its own:

| Track (from 44.9° N unless given) | Busiest hour, counted calls | Busiest hour, bytes |
| --- | --- | --- |
| 450 kt east, no snow | 92 | 42 KB |
| 450 kt on 45°, snow | 262 | 87 KB |
| 450 kt on 57° from 44.5° N, snow | 247 | 83 KB |
| 450 kt north, snow | 217 | 75 KB |
| 450 kt on 80° from 68° N, snow | 232 | 79 KB |
| 110 kt east, no snow | 27 | 12 KB |
| 110 kt on 45°, snow | 117 | 36 KB |

A 10-minute flight at 450 kt against the real API, on 2026-12-07, confirmed
the sizes. A Live profile is 3.75 KB, a 25-point snow grid 7.3 KB, and a
5-point row 1.45 KB.

### Credits

While Live or A date data is in use, the host shows
`WEATHER_CREDITS["open-meteo"]`: "Weather data by Open-Meteo.com", under
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). For ERA5 and
ERA5-Land dates it also shows `WEATHER_CREDITS.copernicus`: "Generated using
Copernicus Climate Change Service information 2022". The snapshot lists the
credits that apply, and `WeatherDataPanel` draws them.

## Panels

`ManualWindPanel` is controlled. It displays the `value` the host supplies.
Each edit calls `onChange` with a new object that keeps the other field;
"Clear wind" requests 0/0. The host decides whether to accept the change and
passes the accepted value back. Rendering calls no action, mutates no host
record and installs no global input handler. Native range controls keep their
own keys, and unused keys and gestures pass to the host's input handling. The
optional `headingIcon` is supplied by the host, so the panel needs no icon
library.

`LegacyManualWindPanel({initialWeather, onWeatherChange, headingIcon?})` keeps
the earlier behavior: it seeds local state from `initialWeather`, reports each
change immediately through `onWeatherChange`, and ignores later changes to
`initialWeather`. Remount it to reseed. Use `ManualWindPanel` for new code.

`WeatherDataPanel({mode, consent, status, credits, onAllow})` draws nothing in
Manual. In Live and A date it shows the opt-in notice with Allow until the
pilot allows sending. After that it shows a status line (the cell and the time
of the last update, or what went wrong) and the credits.

The settings registry draws the mode, date, consent and turbulence controls
from `WEATHER_PARAMETERS`. The host composes the Weather tab from those and the
panels.

## Planning

The [optimized-tier implementation plan](docs/proposals/weather-optimized-plan.html)
sets out the phases, from this data core to wind and turbulence in physics,
snow, fog, sky, clouds and precipitation. It gives a performance budget for
each. Its evidence is the
[weather research](https://github.com/foss-earth/research/blob/main/docs/proposals/research/weather-research.html).
For the first version the plan replaces the October
[weather.md](docs/proposals/weather.md), which stays as the long-term reference.
Other planning notes are in [docs](docs).

## Development

The package has no `@foss-earth/*` dependencies. Scripts from `package.json`:

```sh
npm install
npm test
npm run typecheck
npm run lint
npm run build
```

The tests run against fixtures in
[tests/fixtures/open-meteo](tests/fixtures/open-meteo/README.md), which also
gives their provenance and credits. They send no request.

`npm run test:consumer` (with `typecheck:consumer`) checks the built package
as an installed consumer. It requires `WEATHER_CONSUMER_ARCHIVES`, a JSON file
listing package archives (`{version: 1, packages: [{name, version, archive,
sha256, bytes}]}`), and is not part of normal development.

## License and notices

AGPL-3.0-only; see [LICENSE](LICENSE) and [NOTICE](NOTICE). The NOTICE file
is carried over from the original 0SFS application. Open-Meteo's data is under
CC BY 4.0, and the test fixtures carry its credit. Third-party packages, JSBSim
data, aircraft and reference assets, imagery and online services have their
own licenses and terms, which this package does not grant.

## Project policies

- [Code of conduct](https://github.com/foss-earth/.github/blob/main/CODE_OF_CONDUCT.md)
- [Contributing](https://github.com/foss-earth/.github/blob/main/CONTRIBUTING.md)
- [AGPL-3.0 license](LICENSE)
- [Security](https://github.com/foss-earth/.github/blob/main/SECURITY.md)
