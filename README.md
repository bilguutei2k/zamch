# Замч

**https://bilguutei2k.github.io/zamch/**

A road-trip planner for Mongolia, in Mongolian. Pick any two places in the
country (or your own position) and it tells you:

- the route, distance, driving time, and how many kilometres are paved,
  unpaved or unknown, with an option to prefer paved roads;
- what time you reach each aimag centre, town and pass, and the forecast
  **at that place at that hour**: temperature, wind, snow, blizzard,
  visibility;
- which stretches you will drive in the dark (sunset and civil twilight
  worked out on the device for each point and time);
- every known fuel station along the way and the longest stretch without one;
- the best hours to leave over the next few days, scored on cold, wind, snow
  and darkness on the road;
- elevation and the temperature you will meet along the route;
- a link that opens the same trip, with the forecast recalculated when it is
  opened.

Routing runs on the phone. The whole Mongolian road network (about 180,000 km
from OpenStreetMap, 2.8 MB compressed) downloads once and is searched in a
Web Worker, so routes keep working with no signal. Only the forecast and the
detail map need the network. There are no accounts, no server and no API keys.

## Data

| What | Source | Refreshed |
| --- | --- | --- |
| Roads, places, fuel stations, borders | [OpenStreetMap](https://www.openstreetmap.org/copyright) via the [Geofabrik](https://download.geofabrik.de/asia/mongolia.html) extract (ODbL) | weekly, by CI |
| Hourly forecast, elevation | [Open-Meteo](https://open-meteo.com/) (CC BY 4.0) | when a trip is planned; cached for an hour |
| Detail map tiles | [OpenFreeMap](https://openfreemap.org/), [OpenMapTiles](https://openmaptiles.org/) | on demand |

`pipeline/` turns the OSM extract into `public/data/`: a binary road graph
with surface, one-way and built-up flags, a place index with Latin spellings,
fuel stations with normalised brand names, and an outline map for the
overview. `pipeline/validate.py` checks it (connectivity, known distances,
file budgets) and writes `pipeline/REPORT.md`.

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
