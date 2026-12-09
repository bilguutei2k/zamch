/**
 * Shared contracts between the data pipeline, the routing engine, the forecast
 * engine and the UI. Every track codes against these types. Change them only
 * when a contract is genuinely wrong, and say so in your report.
 *
 * Units: distances in metres, durations in seconds, times as unix seconds
 * (UTC). Coordinates are WGS84 degrees. Arrays of coordinates are in GeoJSON
 * order: [lon, lat].
 */

export interface LatLon {
  lat: number;
  lon: number;
}

/* ------------------------------------------------------------------ */
/* Road network                                                        */
/* ------------------------------------------------------------------ */

/** Road class ids as stored in graph.bin (u8). Links map to their parent class. */
export const ROAD_CLASS = {
  motorway: 0,
  trunk: 1,
  primary: 2,
  secondary: 3,
  tertiary: 4,
  unclassified: 5,
  track: 6,
  residential: 7,
  service: 8,
  living_street: 9,
  road: 10,
} as const;
export type RoadClassName = keyof typeof ROAD_CLASS;
export type RoadClassId = (typeof ROAD_CLASS)[RoadClassName];

export type Surface = 'paved' | 'unpaved' | 'unknown';

/* ------------------------------------------------------------------ */
/* Places and fuel (public/data/places.json, public/data/fuel.json)     */
/* ------------------------------------------------------------------ */

/**
 * capital     Улаанбаатар itself
 * aimag       one of the 21 aimag centres
 * town        other city/town (soum centres are almost all here)
 * village     village / hamlet
 * district    a named part of a city (UB districts and suburbs)
 * lake        a named lake
 * pass        a named mountain pass (даваа)
 * border      a border crossing
 * camp        a named tourist camp or campsite
 * airport     an airport («Чингис хаан олон улсын нисэх буудал»)
 * park        a protected area («Хустай», «Горхи-Тэрэлж»); its official name is in `alt`
 * sight       a natural or historic sight («Хонгорын элс», «Эрдэнэ Зуу», «Хорго»)
 */
export type PlaceKind =
  | 'capital'
  | 'aimag'
  | 'town'
  | 'village'
  | 'district'
  | 'lake'
  | 'pass'
  | 'border'
  | 'camp'
  | 'airport'
  | 'park'
  | 'sight';

export interface Place {
  /** Stable OSM-derived id: "n<id>", "w<id>" or "r<id>". */
  id: string;
  /** Cyrillic display name, traditional script stripped. */
  name: string;
  kind: PlaceKind;
  lat: number;
  lon: number;
  /** Aimag name without the word "аймаг", e.g. "Өвөрхангай". "Улаанбаатар" inside the capital. */
  aimag?: string;
  /** Soum (or UB district) name without the word "сум"/"дүүрэг", e.g. "Хужирт". */
  soum?: string;
  /** Latin spelling from OSM (name:en, int_name, name:latin) for Latin-typed search. */
  latin?: string;
  /**
   * Other names people search by: old_name, alt_name, short_name (e.g. «Өндөрхаан» for Чингис хот,
   * «УБ»), a protected area's official name, an airport's IATA and ICAO codes («ULN»).
   */
  alt?: string[];
  /** Elevation in metres when OSM has it (passes, lakes). */
  ele?: number;
  /** Search/display weight; higher is more prominent. */
  rank: number;
  /** Index of the nearest node of the main road-network component in graph.bin. */
  node: number;
  /** Straight-line distance from the place to that node, metres. */
  snapM: number;
}

export interface FuelStation {
  id: string;
  lat: number;
  lon: number;
  name?: string;
  brand?: string;
}

export interface PlacesFile {
  version: 1;
  places: Place[];
}

export interface FuelFile {
  version: 1;
  stations: FuelStation[];
}

/**
 * public/data/outline.json: a small, static picture of Mongolia for the
 * overview map (drawn as SVG, no tiles, works offline). Rings are [lon, lat]
 * pairs rounded to 4 decimals, outer ring first.
 */
export interface OutlineFile {
  version: 1;
  country: number[][][];
  aimags: { name: string; rings: number[][][] }[];
  lakes: { name: string; rings: number[][][] }[];
  /** Trunk (1) and primary (2) roads of the main component, simplified. */
  roads: { cls: 1 | 2; coords: number[][] }[];
}

export interface DataFileInfo {
  path: string;
  bytes: number;
  sha256: string;
}

export interface DataMeta {
  version: 1;
  /** OSM data timestamp (ISO 8601) from the PBF header. */
  osmTimestamp: string;
  /** When the pipeline ran (ISO 8601). */
  builtAt: string;
  counts: {
    nodes: number;
    edges: number;
    shapePoints: number;
    places: number;
    fuel: number;
    roadKm: number;
  };
  /** One entry per file in public/data; outline.json is listed since the overview map needs it offline. */
  files: Record<'graph' | 'places' | 'fuel', DataFileInfo> & { outline?: DataFileInfo };
}

/* ------------------------------------------------------------------ */
/* Routing                                                             */
/* ------------------------------------------------------------------ */

/** fastest: least driving time. paved: prefers paved roads even when longer. */
export type Profile = 'fastest' | 'paved';

export interface RouteSegment {
  /** Vertex index range into Route.coords, inclusive at both ends. */
  startIdx: number;
  endIdx: number;
  roadClass: RoadClassId;
  surface: Surface;
  name?: string;
  distanceM: number;
  /** Nominal driving time at speedFactor 1. */
  durationS: number;
}

export interface Route {
  profile: Profile;
  distanceM: number;
  /** Nominal driving time at speedFactor 1, no stops. */
  durationS: number;
  /** Flattened [lon0, lat0, lon1, lat1, ...]. */
  coords: Float64Array;
  /** Cumulative distance at each vertex (length = coords.length / 2). */
  cumDistM: Float64Array;
  /** Cumulative nominal driving time at each vertex. */
  cumTimeS: Float64Array;
  segments: RouteSegment[];
  surfaceM: Record<Surface, number>;
  /** Straight-line distance from the requested points to where the route starts/ends on the network. */
  snap: { fromM: number; toM: number };
  /** [minLon, minLat, maxLon, maxLat] */
  bbox: [number, number, number, number];
}

export type RouteFailure = 'no-route' | 'too-far-from-road' | 'same-point' | 'not-loaded';

export type RouteResult = { ok: true; route: Route } | { ok: false; reason: RouteFailure };

/** Something found along a route. */
export interface AlongItem<T> {
  item: T;
  /** Distance along the route to the closest point, metres. */
  distM: number;
  /** Lateral distance from the route, metres. */
  offsetM: number;
}

export interface LoadProgress {
  loadedBytes: number;
  /** null when the server did not send a length. */
  totalBytes: number | null;
  /**
   * download: bytes are arriving; stalled: nothing has arrived for a while (the load fails
   * with a 'stalled' network error if it stays that way); build: downloaded, being decoded.
   * Always set by src/routing.
   */
  phase?: 'download' | 'stalled' | 'build';
}

/**
 * Road geometry for drawing the network on the map (from the same graph the
 * router uses). Line i has vertices coords[offsets[i]*2 .. offsets[i+1]*2),
 * as [lon, lat] pairs.
 */
export interface RoadLines {
  roadClass: Uint8Array;
  /** 0 unknown, 1 paved, 2 unpaved (graph.bin surface code). */
  surface: Uint8Array;
  offsets: Uint32Array;
  coords: Float32Array;
  /** True when lower-priority classes were left out to stay under the vertex cap. */
  truncated?: boolean;
}

/** Implemented by src/routing (runs the graph in a Web Worker). */
export interface Router {
  /** Loads graph.bin.gz once; later calls return the same promise. */
  load(onProgress?: (p: LoadProgress) => void): Promise<DataMeta>;
  route(from: LatLon, to: LatLon, profile: Profile): Promise<RouteResult>;
  placesAlong(route: Route, maxOffsetM: number): Promise<AlongItem<Place>[]>;
  fuelAlong(route: Route, maxOffsetM: number): Promise<AlongItem<FuelStation>[]>;
  /** Roads of the given classes intersecting bbox [w, s, e, n], for the map. Requires load(). */
  roads(bbox: [number, number, number, number], classes: RoadClassId[]): Promise<RoadLines>;
}

/** Implemented by src/places (main thread, places.json). */
export interface PlaceSearch {
  /** Cyrillic or Latin input, tolerant of о/ө, у/ү and common Latin spellings. */
  search(query: string, limit?: number): Place[];
  byId(id: string): Place | undefined;
  /** Nearest named settlement, for labelling a GPS position. */
  nearest(p: LatLon, maxM?: number): Place | undefined;
}

/* ------------------------------------------------------------------ */
/* Forecast and trip timeline                                          */
/* ------------------------------------------------------------------ */

export interface HourlySeries {
  /** Unix seconds, hourly, ascending. */
  time: number[];
  /** Air temperature at 2 m, °C. */
  temp: number[];
  /** Apparent ("feels like") temperature, °C. */
  feels: number[];
  /** Wind speed at 10 m, m/s. */
  wind: number[];
  /** Wind gusts at 10 m, m/s. */
  gust: number[];
  /** Wind direction at 10 m, degrees (direction the wind comes from). */
  windDir: number[];
  /** Snowfall, cm in the preceding hour. */
  snowfall: number[];
  /** Total precipitation, mm in the preceding hour. */
  precip: number[];
  /** WMO weather code. */
  code: number[];
  /** Visibility, m; null where the model does not provide it. */
  visibility: (number | null)[];
  /** Snow depth on the ground, m; null where the model does not provide it. */
  snowDepth: (number | null)[];
}

export interface ForecastPoint {
  lat: number;
  lon: number;
  /** Terrain elevation at lat/lon, m: Open-Meteo's 90 m digital elevation model at the requested point. */
  elevation: number;
  /** Distance along the route of this sample point. */
  distM: number;
  hourly: HourlySeries;
}

export interface Forecast {
  /** When the data was fetched, unix seconds. */
  fetchedAt: number;
  source: 'open-meteo';
  /** Last hour covered by every point, unix seconds. */
  horizon: number;
  points: ForecastPoint[];
  /**
   * True when (part of) the data is a stored copy used because the request
   * failed (service worker or device cache); fetchedAt is then that copy's
   * time, the oldest one when several are combined.
   */
  fromCache?: boolean;
}

export type HazardKind = 'blizzard' | 'wind' | 'snow' | 'cold' | 'dark' | 'visibility';

export interface Hazard {
  kind: HazardKind;
  /** true for the stronger threshold of that kind. */
  severe: boolean;
}

/** Weather at one place and moment, interpolated from the forecast. */
export interface Conditions {
  time: number;
  temp: number;
  feels: number;
  wind: number;
  gust: number;
  windDir: number;
  snowfall: number;
  precip: number;
  code: number;
  visibility: number | null;
  snowDepth: number | null;
  /** Solar altitude in degrees at that place and moment. */
  sunAltitude: number;
  hazards: Hazard[];
}

export type StopKind = 'start' | 'end' | 'place' | 'fuel' | 'pass';

export interface TimelineStop {
  kind: StopKind;
  distM: number;
  /** Estimated time of passing, unix seconds. */
  eta: number;
  label: string;
  place?: Place;
  fuel?: FuelStation;
  /** Undefined when the moment is beyond the forecast horizon or there is no forecast. */
  conditions?: Conditions;
}

/** A continuous stretch of the trip where a hazard applies. */
export interface HazardSpan {
  kind: HazardKind;
  /** true if any part of the span reaches the severe threshold. */
  severe: boolean;
  fromDistM: number;
  toDistM: number;
  fromTime: number;
  toTime: number;
  /** The worst value in the span, in the hazard's own unit (°C, m/s, cm/h, m). Not used for 'dark'. */
  peak?: number;
}

export interface FuelGap {
  fromDistM: number;
  toDistM: number;
  lengthM: number;
  /** Station at the start of the gap; undefined when the gap starts at the trip start. */
  from?: FuelStation;
  to?: FuelStation;
}

export interface TripPlan {
  departure: number;
  arrival: number;
  /** Driving time after applying speedFactor. */
  durationS: number;
  speedFactor: number;
  stops: TimelineStop[];
  spans: HazardSpan[];
  /** Seconds driven between civil dusk and civil dawn. */
  darkS: number;
  minTemp: number | null;
  maxGust: number | null;
  /** False when part of the trip lies beyond the forecast horizon (or no forecast). */
  coveredByForecast: boolean;
  /** Longest stretch without a known fuel station, including from the start and to the end. */
  fuelGap: FuelGap | null;
}

export interface DepartureOption {
  departure: number;
  arrival: number;
  /** Lower is better. Comparable only within one ranking. */
  score: number;
  darkS: number;
  /** Seconds of driving inside each hazard (dark excluded; see darkS). */
  hazardS: Partial<Record<HazardKind, number>>;
  severeS: number;
  minTemp: number | null;
  maxGust: number | null;
  /** False when the trip would run past the forecast horizon. */
  covered: boolean;
  /**
   * Absolute rating, the same for every ranking: 2 = a severe condition on the
   * road («тохиромжгүй»); 1 = any other condition, a night start, or most of a
   * short trip in the dark («дунд зэрэг»); 0 = none of these («тохиромжтой»).
   * Set by the forecast engine; absent only on options built before round 2.
   */
  level?: 0 | 1 | 2;
}
