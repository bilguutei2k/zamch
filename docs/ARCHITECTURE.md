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
| Ground height for the profile | Open-Meteo elevation API (CC BY 4.0; Copernicus DEM GLO-90) | Called from the browser after the forecast, kept on the device |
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

- `graph2.bin.gz` — road graph, gzip of the binary format below (the number
  in the name is the format version, so a page from an older deploy never
  reads a file it cannot decode; `GRAPH_FILE` in `src/routing/format.ts`).
  The build deletes a stale `graph.bin.gz`.
- `places.json` — `PlacesFile` (see `src/contracts.ts`). 917 places at the
  2026-12-05 extract: 1 capital, 21 aimag centres, 323 towns, 121 villages,
  100 city quarters and districts, 118 passes, 89 lakes, 5 border
  crossings, 44 tourist camps, 18 airports, 12 protected areas
  (`park`) and 65 sights.
- `fuel.json` — `FuelFile`.
- `meta.json` — `DataMeta`.
- `outline.json` — `OutlineFile`: country, aimag and large-lake outlines and the trunk/primary roads, simplified, for the SVG overview map (≤ 150 KB raw).

Size budget (checked by `pipeline/validate.py`): `graph2.bin.gz` ≤ 3.0 MB
(1.95 MB at the 2026-12-05 extract), `places.json` ≤ 400 KB, `fuel.json` ≤ 120 KB,
`outline.json` ≤ 150 KB. `meta.json` lists all four under `files`; its dates
are UTC and the UI shows them as Ulaanbaatar dates. Station names and brands go
through the alias table in `pipeline/zamch_data/fuel_names.py`; place names are
checked by the validator (no Latin letters, capitalised, duplicates merged).

### What the pipeline infers

- **Surface of main-road gaps** (`pipeline/zamch_data/surface_fill.py`): a
  stretch of trunk or primary road with no surface tag counts as paved
  (for speed and for drawing) when both ends join paved trunk/primary road
  with the same `ref` (or, with no ref, the same name), it touches no unpaved
  road of that ref, and it is at most 25 km long (40 km when it is all
  trunk road). On trunk road, untagged trunk with no ref and no name that
  carries a numbered run on to paved road of its number joins that run
  (A0401 north of Улаанбаатар: 28.4 km, 10.5 km of it unnumbered). Refs are
  compared after folding Cyrillic look-alikes («А0401» = A0401, «AO303» =
  A0303), and a way tagged «A0301;A0401» counts for both. 154.2 km in 51
  stretches at the 2026-12-05 extract; the About page says so. Anything
  longer or without a matching ref stays «хучилт тодорхойгүй».
- **Lakes on their shore** (`places.py`): a lake is placed on its shore
  point nearest a settlement within 3 km of the water (the place it is
  reached from, «Нуур, Хатгал орчмоос, Хөвсгөл аймаг» when that settlement
  is within 3.5 km), else on the shore point nearest a road of the graph
  (Хөвсгөл нуур at Хатгал; Увс нуур on its shore nearest a road).
- **Places the app cannot reach** (more than 25 km from the road network)
  are left out (6 at the 2026-12-05 extract).
- **Camps** (`tourism=camp_site`) are kept only with evidence that they take
  visitors: a name that says so (бааз, жуулчны, кэмп, амралт, сувилал,
  отог, …) or a business's contact tags, and nothing in the name that says
  household, seasonal camp (өвөлжөө, хаваржаа, …), mine, well, bridge,
  post or road note. 44 kept; wild campsites named after a lake or valley
  are dropped rather than called «Жуулчны бааз».
- **Soum centres as towns** (`places.py`): a `place=village` becomes a town
  when it is its soum's `admin_centre` or is named like its soum, at most one
  per soum and none where a town already qualifies (21 soums). Towns get a
  full row and a forecast of their own in the timeline.
- **Passes** farther than 2 km from the nearest road line are dropped (they
  are not on any route the app can draw). `Place.snapM` is the distance to
  the nearest graph *node*, not to the road, so the UI never uses it for the
  "route ends N km short" note: that comes from `route.snap.fromM` / `toM`
  (`snapNote`, `SNAP_NOTE_M` in `src/lib/format.ts`).
- **Search-only alternative names** (`alt`), e.g. Хархорин: «Хархорум»,
  «Каракорум»; Cyrillic only, the Latin spelling is in `latin`.
- **Destinations people drive to** (`places.py`, `osm_read.py`): airports
  (`aeroway=aerodrome`; in OSM, ULN is Буянт-Ухаа and Чингис хаан is UBN),
  protected areas (`park`: `boundary=national_park` / `protected_area`,
  with the category their official name ends with) and sights (`sight`:
  attractions, viewpoints, natural and historic features and monasteries
  with a Wikidata or Wikipedia tag, any named volcano, dune field, gorge,
  cave or hot spring, and a short checked list, `SIGHT_ALLOW`, of
  well-known destinations OSM tags only as an attraction). Places like these are reached by the road nearest their
  point; a few long access ways get the summary's snap note (Бүрдэнэ булаг
  10.2 km, Онон-Балж 5.9 km, Богдхан уул 4.1 km).
- **Quarters of Улаанбаатар without a place object**
  (`pipeline/zamch_data/quarters.py`): «13-р хороолол», «Сансар», «3, 4-р
  хороолол» and 12 more, each placed at the mean of the OSM nodes that cite
  it (bus stops, shop branches named after it), written only while every
  cited node still exists and carries the name and all lie within 1.5 km of
  their mean. Nothing is placed by hand; «Нүхт» and «Хөгнө хаан» have no
  such evidence and are left out.

### `graph2.bin` format v2

Little-endian. Every section starts at a 4-byte-aligned offset (zero padding).
`planes(w)[n]` means n values of w bytes stored as w byte planes, plane k
holding byte k of every value (byte-shuffled, so gzip finds the runs).
Decoded by `src/routing/format.ts` and, independently, by
`pipeline/validate.py`.

Header, 64 bytes:

| Offset | Type | Field |
| --- | --- | --- |
| 0 | char[4] | magic `ZMCH` |
| 4 | u32 | format version = 2 |
| 8 | u32 | N, node count |
| 12 | u32 | E, edge count (undirected) |
| 16 | u32 | G, shape point count |
| 20 | u32 | K, name count (≤ 65535) |
| 24 | u32 | byte length of the UTF-8 name blob |
| 28 | u32 | coordScale = 100000 (coordinates are integers in 1/coordScale degree) |
| 32 | u32 | node count of the main connected component (informational) |
| 36 | u32 | L, number of edges whose length does not fit in u16 |
| 40 | — | reserved, zero, to byte 64 |

Sections, in this order:

| Section | Stored as | Meaning |
| --- | --- | --- |
| nodeLat, nodeLon | planes(4)[N] each | zigzag of the difference from the previous node (the first from 0), in 1/coordScale degree |
| edgeA | planes(4)[E] | (A[i] − A[i−1]) mod 2³² |
| edgeB | planes(4)[E] | (B − A) mod 2³² |
| edgeLen | planes(2)[E] | whole metres along the full-resolution OSM geometry; 65535 = see the overflow table |
| edgeLenOverflow | planes(4)[L] | metres of those edges, in edge order |
| edgeName | u16[E] (plain) | 0 = unnamed, else 1-based index into names |
| edgeShapeCount | planes(4)[E] | shape points of each edge; their prefix sums give the shape offsets (edge e's points are ordered A→B, excluding A and B) |
| shapeDLat, shapeDLon | planes(2)[G] each | zigzag of the i16 delta from the previous point; the first shape point of an edge is relative to node A |
| edgeClass | u8[E] | `RoadClassId` |
| edgeFlags | u8[E] | bits 0–1 surface (0 unknown, 1 paved, 2 unpaved); bit 2 oneway A→B only; bit 3 oneway B→A only; bit 4 built-up area (edge midpoint inside landuse=residential/commercial/retail/industrial or a settlement's built-up extent); bit 5 inside Улаанбаатар's built-up area (implies bit 4) |
| nameLength | planes(4)[K] | UTF-8 byte length of each name |
| names | u8[…] | UTF-8 blob |

The pipeline writes nodes in Hilbert order and edges sorted by A with
A < B, which is what makes the differences small; the format itself accepts
any order (differences wrap mod 2³²). It guarantees every shape delta fits
in i16 by inserting interpolated points. Only the main connected component
is written, so every node is reachable (oneway restrictions aside). Node ids
in `places.json` (`Place.node`) index into this file; the two are always
built together. v2 is 31 % smaller than v1 (1.95 MB against 2.82 MB) and
decodes about as fast on a throttled phone (the faster unzip pays for the
plane decoding).

## Routing (`src/routing`)

- `RoutingClient implements Router` (main thread) talks to `worker.ts`.
- The worker fetches `data/` + `GRAPH_FILE` (`graph2.bin.gz`) with byte progress, gunzips with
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
- Urban speed caps from edgeFlags bits 4–5 (`URBAN_CAP_KMH` in `speeds.ts`):
  speed = min(class/surface speed, cap); 25 km/h in Улаанбаатар's built-up
  area, 40 km/h in other built-up areas.
- `roads(bbox, classes)` returns road geometry for the map from the same
  graph (spatial grid query, capped at 400k vertices, classes in priority
  order).
- Downloads fail after 20 s without bytes (`detail: 'stalled'`) or 10 min in
  total (`detail: 'timeout'`); progress reports `phase: download | stalled |
  build`. A failed load can be retried by calling `load()` again.
- `src/places/region.ts`: `isInsideMongolia(lat, lon)` (country polygon from
  outline.json with a 2 km margin; bbox before it loads). `PlaceIndex.locate()`
  names a position by the settlement it is in or near.

## Places search (`src/places`)

- Loads `data/places.json` once per page (`src/places/file.ts`); the routing
  worker is handed the page's copy (`RoutingClient.load`) instead of
  fetching it again, and fetches it itself only if the page's download
  failed. (`meta.json` is still fetched by both on a cold link.)
- Matching is tolerant of how people actually type: о/ө and у/ү typed
  interchangeably, missing hyphens and spaces, Latin input («arvaikheer»,
  «arvaiheer», «murun», «khovsgol», «hovsgol», «ulgii») via a
  Latin→Cyrillic folding plus the OSM `latin` field, prefix and in-word
  matches (an in-word match stays within one word), ranked by match quality
  then `rank`; names with numbers sort by value. A trailing kind word
  («хот», «город», «city», «сум», «сумын төв», «аймаг», «аймгийн төв»,
  «дүүрэг», «хороолол», «баг», «тосгон») is matched without it, and places
  of that kind come first («УБ хот», «Мөрөн сум»). Numbers match exactly
  («13-р хороолол» never finds «1-р хороолол»); a number still being typed
  at the end only has to start one. One-letter typo matches are dropped
  once any proper match exists. A query with ө or ү lists names with
  those exact letters before names found only by reading ө as о («мөр»
  finds Бөхмөрөн before Морингийн даваа); a query in plain о/у does not,
  since people type о for ө («мор» still finds Мөрөн first). A 4–5 letter
  query may miss one vowel of a name of rank 70 or more («мөрн» → Мөрөн).
- The name of an aimag leads with what people mean by it (`front()`): a
  city of exactly that name that is itself an aimag centre (Сүхбаатар),
  then the aimag's centre, then the aimag's lakes, parks and sights named
  after it (a lake followed by the settlement it is reached from), then
  the capital's district of that name, then soum centres («хөвсгөл» →
  Мөрөн, Хөвсгөл нуур, Хатгал, Хөвсгөл сум). A district's name puts the
  district first («баянзүрх»). The same order holds once 4 or more letters
  begin only one aimag or district name («хөвс», «баянз»), so the list
  does not jump while typing; «сум» or «дүүрэг» in the query still decides
  the kind.
- Enter takes a place only when the query names it without doubt
  (`bestMatch`): the only result whose name the query spells out or
  begins; the only place with that whole name; of several, the one that
  clearly outranks the rest as a settlement (capital > aimag centre >
  district of the capital > soum centre: «Мөрөн», «Баянзүрх», «Ховд»,
  «Хөвсгөл аймаг» → Мөрөн). Otherwise the list opens with its first place
  highlighted (`PlaceField.tsx`) and its count is announced; Enter again
  takes that place.
- `locate(p)` names a position by the settlement it lies in (the name alone,
  within `INSIDE_RADIUS_M`: 15 km for the capital, 4 km for an aimag centre,
  2 km for a town, 1 km for a village or quarter) or is near («Хужирт
  орчим»); `nearest()` is `locate()?.place`. A named city quarter returns
  its city.

## Forecast (`src/forecast`)

- `samplePoints(route, { places })` — the controller passes the same stops
  `planTrip` lays out (endpoint settlements removed). Each aimag centre, town
  and pass among them gets a point at its own coordinates, tagged with its
  `stopId`, plus both route ends (`START_STOP_ID`, `END_STOP_ID`); a place
  within 1 km of an end uses the end's point. Evenly spaced points (every
  ~50 km, `SAMPLE_SPACING_M`) fill only stretches longer than that between
  them. At most `FORECAST_MAX_LOCATIONS` (40) per plan; past it towns go
  first (lowest rank first), then passes, then aimag centres. Each named
  timeline row reads its own forecast; villages and fuel lines read the
  nearest point; hazard stretches use all points, named ones included, so a
  town's row and the stretch around it never disagree. Measured:
  Улаанбаатар → Мөрөн asks for 23 locations (16 named incl. both ends),
  → Өлгий for 40; re-planning within the hour or switching to the paved
  profile asks for none. Open-Meteo charges one call per location against a
  per-IP quota that CGNAT users share, so this is kept small. The points
  carry their tags: they are passed on as they come, never copied or mapped.
- `fetchForecast(points, {signal})` — one Open-Meteo request for the points
  not already in the on-device cache (`cache.ts`, localStorage: a named stop
  under its own coordinates rounded to 0.001°, other points under their 0.1°
  cell; reused for 1 h, kept as a fallback for 6 h, at most 160 entries,
  about 1 MB); `timeformat=unixtime`, `wind_speed_unit=ms`, hourly:
  temperature_2m, apparent_temperature, wind_speed_10m, wind_gusts_10m,
  wind_direction_10m, snowfall, precipitation, weather_code, visibility,
  snow_depth, 5 forecast days from the last UTC midnight (≥ 96 h ahead).
  Typed errors: `offline` (navigator.onLine false), `timeout` (no answer in
  25 s or a failed connection while online), `rate-limited` (with
  Retry-After when the server sends it), `server`, `bad-response`. A response
  served by the service worker's fallback cache sets `fromCache` and its real
  `fetchedAt`.
- `sun.ts` — NOAA solar position; altitude at (lat, lon, time); civil dawn and
  dusk. "Dark" means the sun is below −6°.
- `hazards.ts` — thresholds as exported constants (shown on the About page):
  cold, wind, snow, blizzard (wind + falling or lying snow), visibility, dark.
- Hazards compare values as they are shown (whole °C, whole m/s, 0.1 cm,
  50 m), so a chip never disagrees with the number beside it.
- `planTrip(...)` → `PlannedTrip` (a `TripPlan` with `coldest` and
  `windiest` as `{value, distM, time}`): ETA at every vertex (nominal time ÷
  speedFactor), conditions at each stop and along the route (nearest sample in
  distance, linear in time; every number is a real forecast for a real
  place), merged `HazardSpan`s, darkness, the longest fuel gap.
- `rankDepartures(...)` → `DepartureOption[]` for hourly departures across the
  forecast window. Given the same `places`, `fuel` and end labels as
  `planTrip` (the controller passes them), each option's `minTemp` and
  `maxGust` count the stops' own forecast readings as the plan does, so the
  chosen departure shows the plan's numbers; its `darkS` is the darkness as
  the plan prints it (the dark stretches added up by their rounded times;
  the level and order still use exact seconds). Each covered option gets an absolute `level`: 2 = any time
  in a severe condition; 1 = any other weather condition, a start between
  23:00 and 04:59 Ulaanbaatar time (`isNightStart`), or more than half of the
  driving in the dark on a trip of up to `LONG_TRIP_S` (14 h nonstop); 0 =
  none of these. Options are then in one strict order: level, severe
  seconds, the other conditions' seconds added up (the minutes shown beside
  each departure), then darkness (a night start counting one hour more;
  left out for trips over 14 h, which stop overnight anyway). `score` is the
  position in that order (0 best, ties share a score, uncovered options
  Infinity); `bestDepartures` picks up to three entries at least 3 h apart,
  an entry being every free hour of one score (hours equal on every ranking
  step), and an entry of several hours ends the list; `departureEntries`
  splits its result back into entries. The hour grid shows the level, the
  list the order; About states both rules from `DEPARTURE_SCORE` and
  `LONG_TRIP_S`.
- `fetchElevationProfile(route, passes, {signal})` (`elevation.ts`) — ground
  height for the profile chart from Open-Meteo's elevation API: a point every
  ~4 km (at most 200, more widely spaced on routes over ~800 km) plus one at
  each pass, at most 100 per request, sent together. Asked for once the
  forecast has loaded or failed. Profiles are kept on the device for the last
  8 routes and in memory, never fetched twice; until one arrives (or if it
  fails) the chart uses the forecast points' heights and says how far apart
  they are (`ElevationProfile.spacingM` otherwise). Fails with the same error
  kinds as `fetchForecast`.

All of `src/forecast` is pure functions plus one fetch; it is unit-tested
without the network using a recorded response fixture.

## UI (`src/app`, `src/ui`, `src/map`, `src/features`)

Preact. The first paint carries the form, the summary and both maps' code;
the results below the summary (strip, departures, timeline, profile, fuel,
share) are a chunk of their own (`results/lazy.ts`), asked for as soon as a
trip is chosen, alongside the road graph, and precached by the service
worker; their styles are in the main stylesheet. The summary's helpers are
in `results/summary-logic.ts`, the results' own in `results/logic.ts`
(which re-exports the former): a module imported by both the first paint
and the lazy chunk is bundled whole into the first paint. Hash routes: `#/` (planner), `#/tuhai` (about: method, sources,
thresholds, speeds, limitations, attributions). Plan state lives in the URL
(`#/?a=<placeId|lat,lon>&b=<placeId|lat,lon>&t=<unix>&p=fastest|paved`) so a
plan can be shared as a link. The map is an SVG overview from
`outline.json` until a route exists; MapLibre is then loaded lazily, tiles
start at zoom 6, Mongolian roads come from `router.roads()`, and labels are
drawn on the device from the page's own font (no glyph files). See
`docs/DESIGN.md` and `docs/COPY.md`.

- **When MapLibre starts** (`src/map/MapView.tsx`): on its own only after
  the answer is on screen: the route exists, the forecast has settled
  (`settled`, or 8 s passed), the results have painted, and the page is
  idle (`requestIdleCallback`); the engine is then created in another idle
  callback. On a coarse pointer (touch) it does not start on its own when
  the whole route fits only below `TILES_MINZOOM` (6): there it would draw
  the overview's outline without tiles, so the overview stays with the
  «Дэлгэрэнгүй зураг харах (0.5 МБ)» text button in the map's foot (its
  slot is kept after the detail map loads, so nothing moves). The framing
  maths (padding, the
  fitted zoom, `TILES_MINZOOM`, `STOP_RINGS_MINZOOM`, `FUEL_MINZOOM`) is in
  `src/map/fit.ts`, free of MapLibre, so the panel decides before loading
  the engine. `hasWebGL2()` is a feature test; a context MapLibre cannot
  create counts as no WebGL.
- **One camera, one label layout** (`src/map/layout.ts`, `marks.ts`): the
  overview and the detail map share the fitted view and a single label
  layout, so the detail map draws every ring and label exactly where the
  overview drew it (it uses only the layout's positions, never MapLibre's
  own placement, and cancels MapLibre's baseline shift for top- and
  bottom-anchored labels). The swap is a 150 ms fade (instant under reduced
  motion). End labels (weight 600, ink) sit inside the map and off the
  route; when the chosen point and the route's end differ visibly, a
  connector joins them. Every ring on the route is named or not drawn (the
  name goes without its time when space is short); small town and pass
  rings start at zoom 7. Labels stay put during a pinch or drag and are
  placed again when the map comes to rest. The phone home map is a 2:1 box
  matching the country's shape: every dot drawn has a name inside the
  outline (about 10 of the 21 aimag centres fit at 360 px).

- **Road graph prefetch**: on idle once either end is chosen (in the form or
  from a link). **Low data** (`isLowData` in `src/pwa/config.ts`:
  Save-Data, or an effective connection of 2G): no prefetch; the download
  starts only once both ends are chosen, with its size on screen. The
  overview map stays, with the button «Дэлгэрэнгүй зураг харах (0.5 МБ)»
  that loads MapLibre on request (`MAP_DOWNLOAD_BYTES` = 464 000: engine
  chunk 303 KB, MapLibre's worker 151 KB, stylesheet 10 KB, gzip -9;
  re-measured on the round-4 build of 2026-12-08, 463 955 bytes;
  re-measure when the engine chunk changes).
- **Early road-network request** (`index.html`, `src/routing/early.ts`):
  when the hash already names both ends, an inline script in `index.html`
  asks for `GRAPH_FILE` at low priority before the app's code has loaded
  (`window.zamchGraph`). `RoutingClient.load` reads that response on the
  page and transfers the buffer to the worker (`'graph'`, with
  `'graph-progress'` messages for progress and stalls), so the file is
  requested once. An early request that fails fails the load as a normal
  one would; a retry downloads normally. On a 1.6 Mbps phone it moved the
  download's start from 2.0 s to 0.2 s and the first answer from 12.2 s to
  11.6 s: the file's size, not its start, is the cost.
- **The clock moves** (`controller.ts` `tick`): every minute and when the
  page is shown again. Departure hours that have gone by leave the ranking;
  a departure that has gone by (the default next hour, or a link's time)
  moves to the next whole hour and is announced; the results redraw only
  when a :00 or :30 boundary is crossed or the grid loses an hour. Shown
  again more than an hour after the forecast was fetched, a new forecast is
  asked for while the current one stays on screen.
- **Recent trips** (`recent.ts`): a trip from «Миний байршил» is kept and
  listed under its place's name, and opening it names the start by its
  place, as the list does; entries kept as «X (миний байршил)» by earlier
  versions are read under the plain name.

- **Results ↔ map** (`src/app/focus.ts`, ≥ 1024 px): results rows, strip
  segments, hazard chips and fuel rows call `setRouteFocus({fromM, toM?})` on
  hover or focus (the timeline, strip text and fuel list are one tab stop
  each, arrows move inside); both maps mark that point or stretch and pan to
  it after 160 ms at rest (instantly under reduced motion, never zooming).
  Activating a stop on the map calls `revealStop(distM)`; the column scrolls
  the nearest row into view (no animation) and marks it for 1 s. Everything
  is in metres from the route start.
- **Names for positions**: a GPS or link point takes the name of the
  settlement it lies in («Улаанбаатар — Өлгий», not «Бага Тойрог — Өлгий»),
  else «X орчим», else its coordinates. When both ends are in the same
  settlement, a point goes by a quarter, village or soum centre it lies in
  (within about 1 km of a quarter or village), then «X орчим» within 6 km
  («1-р хороолол — Зайсан»). Two ends at the same point get one shared name
  first (and the same-point error); when two ends would share a name, the
  end farther from it takes its next name only if it lies in that place,
  else «X орчим» (`PlaceIndex.pointNames`, `controller.ts` `resolveEnds`).
  An end that is a place inside another settlement (a quarter, a sight in a
  city) records that settlement (`Endpoint.settlement`), so the
  settlement's own stop folds into the end row instead of being passed. The own position stays «Миний байршил» with the finest
  place as its subtitle («Зайсан, Хан-Уул дүүрэг, Улаанбаатар»); shared text
  and the page title use the same rule: «Улаанбаатар (миний байршил)».
- **Temperature along the route** (`results/logic.ts` `tempAlong`): the
  profile draws it straight between forecast points by distance, each
  point read at the time it is passed, with a dot at each point; the
  extremes it names are forecast points (`tempExtremes`), with the place
  the point stands for or the nearest stop within 10 km (`pointPlace`).
  The plan's own figures (`minTemp`, the hazard stretches, the departure
  ranking) still read each sample's nearest point at the sample's time
  (`evaluate.ts`), so the summary's «Хамгийн хүйтэн» can be up to a degree
  colder than the profile's coldest forecast point; the profile says
  «Урьдчилсан мэдээ авсан газруудаас хамгийн хүйтэн нь …» for that reason.
- **Summary space** (`results/Summary.tsx`): before the answer the summary
  holds the slots the inputs predict (paved comparison, snap notes,
  forecast coverage, offline age, and the nonstop note of a trip whose ends
  are over `LONG_TRIP_LINE_KM` apart, `mayRunLong`); once the forecast has
  arrived or failed (`summary--settled`) no slot keeps extra height. Every
  block is `--sum-gap` (16 px) apart in every state. Offline, the summary
  always says how old the forecast is, and the dock says nothing more while
  a plan is shown.

## Platform (`src/pwa`, CI)

- `KEEP_USED` messages carry `{ type, used: [absolute URLs] }`: the lazy
  files this page has used (`markUsed`; the road graph once it has loaded).
  The worker keeps them for offline use, taking them from the HTTP cache
  when it can; if the HTTP cache lacks one, it downloads it once more
  (never with data saver or on 2G, and not again if the server returns
  another revision).
- Service worker generated at build. Install precaches only the app shell
  (index.html, JS/CSS, web fonts, icons, manifest, the About chunk, and
  `places.json`, `fuel.json`, `meta.json`, `outline.json`). The road graph,
  the MapLibre chunk with its CSS and worker are cached the first time the app
  asks for them, never ahead of time. With Save-Data or on 2G, install
  downloads nothing (it keeps what the browser already has) and the hourly
  update check is skipped.
- A tab still running the previous deploy that asks for a graph file the new
  deploy no longer has (the format version is in the file name) gets a
  network error with its retry; the new-version notice in the dock offers
  the update, which reloads the tab into the new app. Navigations are
  network first, so a reopened tab gets the new app straight away.
- Each graph version is cached under its content hash. After a deploy the new
  graph is not downloaded on install; offline, the previous one is served
  (marked `x-zamch-stale`) until the new one has been loaded once.
- Bounded runtime cache for tiles. Only `/v1/forecast` on the Open-Meteo host
  goes through the forecast cache; elevation requests pass through (the page
  keeps profiles itself). Forecast responses: always network first;
  the cache is used only when the request fails or the server answers
  429/5xx, never for entries 6 h old or older (deleted, also on activate).
  A cached answer carries `x-zamch-cached-at` (unix seconds) and
  `x-zamch-fallback` (`offline`, `rate-limited`, `server`); the page shows how
  old it is. The header names are duplicated in `src/forecast/openMeteo.ts`
  and must match `src/pwa/config.ts` (a test checks).
- GitHub Actions: on push to `main` and weekly, download the Geofabrik extract,
  run the pipeline, test, build, then against `vite preview`: the offline
  check (`scripts/check-offline.mjs`), the first-visit byte budget (≤ 700 KB,
  `scripts/perf.mjs --scenarios first-visit,first-visit-2g`), the theme
  control (`scripts/check-theme.mjs`) and the external links
  (`scripts/check-links.mjs`, a warning only), and deploy to GitHub Pages.
- `scripts/shots.mjs`: Playwright screenshots of every screen and state, phone
  (360×780) and desktop (1440×900), light and dark.
