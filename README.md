# Замч

**https://bilguutei2k.github.io/zamch/**

A road-trip planner for Mongolia, in Mongolian. Pick any two places in the
country (or your own position): aimag and soum centres, villages, quarters
of Улаанбаатар, passes, lakes, border crossings, tourist camps, airports,
protected areas and sights, 917 places in all. It tells you:

- the route, distance, driving time, and how many kilometres are paved,
  unpaved or unknown, with an option to prefer paved roads;
- what time you reach each aimag centre, town and pass, and the forecast
  **at that place at that hour**: temperature, wind, snow, blizzard,
  visibility;
- which stretches you will drive in the dark (sunset and civil twilight
  worked out on the device for each point and time);
- every known fuel station along the way and the longest stretch without one;
- the best hours to leave over the next few days: every hour rated
  тохиромжтой / дунд зэрэг / тохиромжгүй by what the road would bring
  (dangerous weather, other weather to watch for, a night start,
  darkness), and up to three best options in order, hours that are equally
  good listed together;
- ground height along the route (about every 4 km, passes at their own
  height) and the temperature along it, straight between the forecast
  points, with the coldest and warmest of them named;
- a link that opens the same trip, with the forecast recalculated when it is
  opened.

Routing runs on the phone. The whole Mongolian road network (about 180,000 km
from OpenStreetMap, 1.9 MB compressed) downloads once and is searched in a
Web Worker, so routes keep working with no signal. Only the forecast and the
detail map need the network. There are no accounts, no server and no API keys.

## Known limits

- **The first plan downloads the whole road network once.** Routing runs on
  the phone, so the app needs the graph before it can answer: 1.9 MB
  compressed (`files.graph.bytes` in `public/data/meta.json`: 1 948 165
  bytes at the 2026-12-05 extract). It starts on idle as soon as one end is
  chosen (on a shared link, from `index.html` before the app's code has
  loaded), shows its progress, and is kept, so every later plan, and every
  plan offline, needs no download for routing. The cost of that choice is
  this first wait, worst on a shared link opened cold on a slow connection.
  It buys a planner with no server, no accounts and no API keys that keeps
  routing with no signal. Splitting the graph into a backbone and regional
  tiles, so the first plan could start sooner, is not done.
- **The forecast has a shared quota.** Open-Meteo's free tier counts calls
  per IP address (about 10 000 a day, one per location; a plan asks for
  20–40), and mobile carriers put many people behind one address. When it
  runs out the app says so and shows the last stored forecast, if any.
- **Places come from OpenStreetMap.** A destination OSM does not name
  (some quarters of Улаанбаатар, such as Нүхт) cannot be searched, and there
  is no picking a point on the map; your own position works anywhere. A lake
  is reached at its shore by the nearest settlement or road; places more
  than 25 km from any road are left out, and a camp is listed only when OSM
  shows it takes visitors.
- **Driving times assume no stops** and normal road conditions.

## Data

| What | Source | Refreshed |
| --- | --- | --- |
| Roads, places, fuel stations, borders | [OpenStreetMap](https://www.openstreetmap.org/copyright) via the [Geofabrik](https://download.geofabrik.de/asia/mongolia.html) extract (ODbL) | weekly, by CI |
| Hourly forecast, each aimag centre, town and pass at its own coordinates | [Open-Meteo](https://open-meteo.com/) (CC BY 4.0) | when a trip is planned; cached for an hour |
| Ground height | Open-Meteo elevation API (Copernicus DEM GLO-90) | once per route, kept on the device |
| Detail map tiles | [OpenFreeMap](https://openfreemap.org/), [OpenMapTiles](https://openmaptiles.org/) | on demand |

`pipeline/` turns the OSM extract into `public/data/`: a binary road graph
with surface, one-way and built-up flags, a place index with Latin spellings,
fuel stations with normalised brand names, and an outline map for the
overview. Where OSM leaves the surface of a short stretch of a main road
untagged between two paved stretches of the same road (at most 25 km, 40 km
on trunk road), it counts as paved; soum centres tagged as villages count as
towns.
`pipeline/validate.py` checks it (connectivity, known distances, file
budgets) and writes `pipeline/REPORT.md`.

Driving times are estimates from road class and surface, with lower speeds in
built-up areas. They assume no stops. The forecast covers the next 4–5 days;
beyond that the app says so instead of guessing.

## Run it

Needs Node 22+ and Python 3.12+.

```sh
npm ci
npm run data      # downloads the OSM extract (~60 MB) and builds public/data/
npm run dev
```

Checks:

```sh
npm test               # unit tests (routing, search, forecast, planner)
npm run typecheck
npm run lint
npm run build && npm run preview -- --port 5190
npm run shots          # every screen, phone and desktop, light and dark
npm run perf           # bundle and load budgets
npm run check:offline  # service worker: offline routing, cache cleanup
```

`.github/workflows/deploy.yml` rebuilds the data every week, runs the checks
and publishes to GitHub Pages.

## Docs

- `docs/ARCHITECTURE.md`: data formats, routing, forecast sampling, caching
- `docs/DESIGN.md`: type, colour, layout and map rules
- `docs/COPY.md`: Mongolian copy register and glossary
