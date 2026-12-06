# Замч — architecture and contracts

Замч plans a car trip between any two places in Mongolia (or from the phone's
position). It finds the route on the real road network **on the phone**, then
lays the trip out in time: where you will be at each hour, the forecast for
that place at that hour, when it gets dark, where the known fuel stations are,
and which departure time in the next days avoids the worst of it.

Everything is real data:

| Need | Source | Notes |
| --- | --- | --- |
| Road network, places, fuel stations, passes | OpenStreetMap via the Geofabrik Mongolia extract (ODbL) | Built into static files by `pipeline/build_data.py`; rebuilt weekly in CI |
| Forecast | Open-Meteo forecast API (CC BY 4.0), no key | Called from the browser, one multi-location request per plan |
| Sunrise, sunset, twilight | Computed (NOAA solar position algorithm) | No network |
| Basemap | OpenFreeMap vector tiles (OpenMapTiles schema), our own style | Place labels come from our places layer, not the tiles (tile names carry traditional script) |

There is no backend. The site is static and works offline after the first
visit: the graph, places and fuel files are cached by the service worker, and
the last plans are kept with their forecast snapshot.

## Module ownership

Each track owns its directories. Do not edit files owned by another track; if
a contract is wrong, say so in your report.

| Path | Owner | What |
| --- | --- | --- |
| `src/contracts.ts`, `src/lib/geo.ts`, `src/lib/time.ts` | orchestrator | Shared types and helpers. Read-only for tracks. |
| `pipeline/` | Data track | Python pipeline: OSM PBF → `public/data/*` |
| `src/routing/`, `src/places/` | Routing track | Graph decoder, Web Worker router, along-route queries, place search |
| `src/forecast/` | Forecast track | Open-Meteo client, solar maths, hazards, trip timeline, departure ranking |
| `src/app/`, `src/ui/`, `src/map/`, `src/features/`, `src/styles/`, `src/lib/format.ts`, `index.html`, `public/` (except `public/data/`) | UI track | Shell, design system, map style, screens |
| `src/pwa/`, `vite.config.ts` plugins, `.github/`, `scripts/` | Platform track | Service worker, offline, CI/deploy, screenshot harness |

`package.json` dependencies are fixed: preact, maplibre-gl, fflate (gzip
fallback), @fontsource-variable/ibm-plex-sans; dev: vite, @preact/preset-vite,
typescript, vitest, oxlint, playwright. Ask before adding anything.

## Data files (`public/data/`, generated, git-ignored)

All produced by `npm run data` (= `python3 pipeline/build_data.py`).

- `graph.bin.gz` — road graph, gzip of the binary format below.
- `places.json` — `PlacesFile` (see `src/contracts.ts`).
- `fuel.json` — `FuelFile`.
- `meta.json` — `DataMeta`.
- `outline.json` — `OutlineFile`: country, aimag and large-lake outlines and the trunk/primary roads, simplified, for the SVG overview map (≤ 150 KB raw).

Size budget: `graph.bin.gz` ≤ 3.0 MB, `places.json` ≤ 400 KB, `fuel.json` ≤ 120 KB.

### `graph.bin` format v1

Little-endian. Every section starts at a 4-byte-aligned offset (zero padding).

Header, 64 bytes:

| Offset | Type | Field |
| --- | --- | --- |
| 0 | char[4] | magic `ZMCH` |
| 4 | u32 | format version = 1 |
| 8 | u32 | N, node count |
| 12 | u32 | E, edge count (undirected) |
| 16 | u32 | G, shape point count |
| 20 | u32 | K, name count |
| 24 | u32 | byte length of the UTF-8 name blob |
| 28 | u32 | coordScale = 100000 (coordinates are integers in 1/coordScale degree) |
| 32 | u32 | node count of the main connected component (informational) |
| 36 | — | reserved, zero, to byte 64 |

Sections, in this order:

| Section | Type | Meaning |
| --- | --- | --- |
| nodeLat | i32[N] | latitude × coordScale |
| nodeLon | i32[N] | longitude × coordScale |
| edgeA | u32[E] | first node |
| edgeB | u32[E] | second node |
| edgeLen | f32[E] | metres along the full-resolution OSM geometry |
| edgeName | u32[E] | 0 = unnamed, else 1-based index into names |
| edgeGeom | u32[E+1] | prefix offsets into the shape arrays: edge e's shape points are `[edgeGeom[e], edgeGeom[e+1])`, ordered A→B, excluding A and B |
| shapeDLat | i16[G] | delta from the previous point in 1/coordScale degree; the first shape point of an edge is relative to node A |
| shapeDLon | i16[G] | same for longitude |
| edgeClass | u8[E] | `RoadClassId` |
| edgeFlags | u8[E] | bits 0–1 surface (0 unknown, 1 paved, 2 unpaved); bit 2 oneway A→B only; bit 3 oneway B→A only; bit 4 built-up area (edge midpoint inside landuse=residential/commercial/retail/industrial or a settlement's built-up extent); bit 5 inside Улаанбаатар's built-up area (implies bit 4) |
| nameOffsets | u32[K+1] | byte offsets into the blob |
| names | u8[…] | UTF-8 |

The pipeline guarantees every shape delta fits in i16 by inserting
interpolated points. Only the main connected component is written, so every
node is reachable (oneway restrictions aside). Node ids in `places.json`
(`Place.node`) index into this file; the two are always built together.

## Routing (`src/routing`)

- `RoutingClient implements Router` (main thread) talks to `worker.ts`.
- The worker fetches `data/graph.bin.gz` with byte progress, gunzips with
  `DecompressionStream` (fallback: fflate), builds CSR adjacency, a spatial
  grid for snapping, and runs A* (admissible heuristic: distance / max speed).
- Costs come from `speeds.ts`: km/h by road class × surface, the single source
  of truth, also shown on the About page. Profile `paved` multiplies the cost
  of unpaved and unknown-surface edges; reported `durationS` is always the
  nominal time, not the cost.
- Snapping: nearest point on a nearby edge (project onto shape segments),
  splitting the edge virtually, so a GPS position on a track starts where the
  person actually is. `too-far-from-road` beyond 25 km.
- `placesAlong` / `fuelAlong`: corridor search against the route polyline;
  returns items sorted by `distM`.

## Places search (`src/places`)

- Loads `data/places.json` once.
- Matching is tolerant of how people actually type: о/ө and у/ү typed
  interchangeably, missing hyphens and spaces, Latin input («arvaikheer»,
  «arvaiheer», «murun», «khovsgol», «hovsgol», «ulgii») via a
  Latin→Cyrillic folding plus the OSM `latin` field, prefix and in-word
  matches, ranked by match quality then `rank`.
- `nearest()` labels a GPS position («Хужирт орчим»).

## Forecast (`src/forecast`)

- `samplePoints(route)` — points every ~50 km (max 24) along the route, always
  including both ends, deduplicated by 0.1° model cell. Open-Meteo charges one
  call per location against a per-IP quota that CGNAT users share, so this
  is kept small, and responses are cached on the device per cell for an hour.
- `fetchForecast(points, {signal})` — one Open-Meteo request for all points;
  `timeformat=unixtime`, `wind_speed_unit=ms`, 4 forecast days, hourly:
  temperature_2m, apparent_temperature, wind_speed_10m, wind_gusts_10m,
  wind_direction_10m, snowfall, precipitation, weather_code, visibility,
  snow_depth. Typed errors: `offline`, `timeout`, `rate-limited` (with
  Retry-After), `server`, `bad-response`.
- `sun.ts` — NOAA solar position; altitude at (lat, lon, time); civil dawn and
  dusk. "Dark" means the sun is below −6°.
- `hazards.ts` — thresholds as exported constants (shown on the About page):
  cold, wind, snow, blizzard (wind + falling or lying snow), visibility, dark.
- `planTrip(...)` → `TripPlan`: ETA at every vertex (nominal time ÷
  speedFactor), conditions at each stop and along the route (nearest sample in
  distance, linear in time), merged `HazardSpan`s, darkness, min temperature,
  max gust, the longest fuel gap.
- `rankDepartures(...)` → `DepartureOption[]` for hourly departures across the
  forecast window, scored by severe-hazard time, hazard time, darkness, and a
  small penalty for leaving in the middle of the night.

All of `src/forecast` is pure functions plus one fetch; it is unit-tested
without the network using a recorded response fixture.

## UI (`src/app`, `src/ui`, `src/map`, `src/features`)

Preact. Hash routes: `#/` (planner), `#/tuhai` (about: method, sources,
thresholds, speeds, limitations, attributions). Plan state lives in the URL
(`#/?a=<placeId|lat,lon>&b=<placeId|lat,lon>&t=<unix>&p=fastest|paved`) so a
plan can be shared as a link. MapLibre is loaded lazily after first paint. See
`docs/DESIGN.md` and `docs/COPY.md`.

## Platform (`src/pwa`, CI)

- Service worker generated at build: precache only the app shell (incl.
  `places.json`, `fuel.json`, `meta.json`, `outline.json`). The graph, the
  MapLibre chunk and glyphs are cached the first time they are actually used
  (never downloaded speculatively). Bounded runtime cache for tiles. Forecast
  responses: network first; the cache is used only when the network fails or
  answers 429/5xx, never for entries older than 6 h, and is marked with the
  `x-zamch-cached-at` header so the page can say how old it is.
- GitHub Actions: on push to `main` and weekly, download the Geofabrik extract,
  run the pipeline, build, deploy to GitHub Pages.
- `scripts/shots.mjs`: Playwright screenshots of every screen and state, phone
  (360×780) and desktop (1440×900), light and dark.
