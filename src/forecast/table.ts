/**
 * A Forecast flattened into typed arrays for fast lookups. Built once per
 * Forecast object (cached), so a forecast restored from storage works too.
 *
 * Layout: value of point p at hour h is at index p * nHours + h. Missing
 * values (visibility, snow depth) are NaN.
 */
import type { Forecast } from '../contracts';

export interface ForecastTable {
  /** First hour, unix seconds. */
  t0: number;
  nHours: number;
  /** Last usable hour, unix seconds. */
  horizon: number;
  nPoints: number;
  /** Point index of each named stop's own point, by stopId (see SamplePoint.stopId). */
  stops: ReadonlyMap<string, number>;
  dist: Float64Array;
  lat: Float64Array;
  lon: Float64Array;
  temp: Float64Array;
  feels: Float64Array;
  wind: Float64Array;
  gust: Float64Array;
  windDir: Float64Array;
  snowfall: Float64Array;
  precip: Float64Array;
  code: Float64Array;
  visibility: Float64Array;
  snowDepth: Float64Array;
}

const cache = new WeakMap<Forecast, ForecastTable>();

export function forecastTable(forecast: Forecast): ForecastTable {
  const hit = cache.get(forecast);
  if (hit) return hit;
  const table = buildTable(forecast);
  cache.set(forecast, table);
  return table;
}

function buildTable(forecast: Forecast): ForecastTable {
  const pts = forecast.points;
  if (pts.length === 0) throw new Error('Forecast has no points');
  const time = pts[0].hourly.time;
  const t0 = time[0];
  let nHours = time.length;
  for (const p of pts) {
    if (p.hourly.time[0] !== t0) throw new Error('Forecast points do not share a time axis');
    nHours = Math.min(nHours, p.hourly.time.length);
  }
  // Never trust more hours than the stated horizon.
  nHours = Math.max(1, Math.min(nHours, Math.floor((forecast.horizon - t0) / 3600) + 1));
  const nPoints = pts.length;
  const size = nPoints * nHours;
  const t: ForecastTable = {
    t0,
    nHours,
    horizon: t0 + (nHours - 1) * 3600,
    nPoints,
    stops: new Map(),
    dist: new Float64Array(nPoints),
    lat: new Float64Array(nPoints),
    lon: new Float64Array(nPoints),
    temp: new Float64Array(size),
    feels: new Float64Array(size),
    wind: new Float64Array(size),
    gust: new Float64Array(size),
    windDir: new Float64Array(size),
    snowfall: new Float64Array(size),
    precip: new Float64Array(size),
    code: new Float64Array(size),
    visibility: new Float64Array(size),
    snowDepth: new Float64Array(size),
  };
  // Points are sorted by distance (parseForecast guarantees it; re-sort defensively).
  const order = pts.map((_, i) => i);
  // Sorting a fresh array; toSorted() needs Chrome 110+.
  // oxlint-disable-next-line unicorn/no-array-sort
  order.sort((a, b) => pts[a].distM - pts[b].distM);
  const stops = t.stops as Map<string, number>;
  order.forEach((src, p) => {
    const pt = pts[src];
    const h = pt.hourly;
    // Kept when a forecast is stored and restored as JSON; absent on older copies.
    const stopId = (pt as { stopId?: unknown }).stopId;
    if (typeof stopId === 'string' && !stops.has(stopId)) stops.set(stopId, p);
    t.dist[p] = pt.distM;
    t.lat[p] = pt.lat;
    t.lon[p] = pt.lon;
    const base = p * nHours;
    for (let i = 0; i < nHours; i++) {
      const k = base + i;
      t.temp[k] = h.temp[i];
      t.feels[k] = h.feels[i];
      t.wind[k] = h.wind[i];
      t.gust[k] = h.gust[i];
      t.windDir[k] = h.windDir[i];
      t.snowfall[k] = h.snowfall[i];
      t.precip[k] = h.precip[i];
      t.code[k] = h.code[i];
      t.visibility[k] = h.visibility[i] ?? NaN;
      t.snowDepth[k] = h.snowDepth[i] ?? NaN;
    }
  });
  return t;
}

/** Index of the first of these stops that has a point of its own, or −1. */
export function stopPoint(table: ForecastTable, stopIds: readonly (string | undefined)[]): number {
  for (const id of stopIds) {
    if (id === undefined) continue;
    const p = table.stops.get(id);
    if (p !== undefined) return p;
  }
  return -1;
}

/** Index of the forecast point nearest to distance d along the route (ties: the earlier). */
export function nearestPoint(table: ForecastTable, d: number): number {
  const dist = table.dist;
  const n = table.nPoints;
  if (n === 1 || d <= dist[0]) return 0;
  if (d >= dist[n - 1]) return n - 1;
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >>> 1;
    if (dist[mid] <= d) lo = mid;
    else hi = mid;
  }
  return d - dist[lo] <= dist[hi] - d ? lo : hi;
}

/**
 * Linear interpolation for fields that may be missing (NaN): when either end
 * is missing, the nearer hour's value is used as it is (possibly NaN).
 */
export function lerpNullable(a: number, b: number, f: number): number {
  if (a !== a || b !== b) return f < 0.5 ? a : b;
  return a + (b - a) * f;
}

/** Interpolates angles in degrees the short way round, result in [0, 360). */
export function lerpAngle(a: number, b: number, f: number): number {
  const d = ((((b - a) % 360) + 540) % 360) - 180;
  const r = (a + d * f) % 360;
  return r < 0 ? r + 360 : r;
}
