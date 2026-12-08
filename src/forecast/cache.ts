/**
 * On-device forecast cache, one entry per 0.1° cell or named stop, in
 * localStorage.
 *
 * Open-Meteo counts one call per location against a per-IP quota that
 * people behind the same mobile-carrier address share. Re-planning the same
 * trip, switching the road profile, planning the way back or a trip that
 * shares a road with an earlier one would otherwise ask for the same places
 * again. So fetchForecast keeps what it fetched here and asks only for the
 * cells it does not have.
 *
 * Scheme
 * - Cell: floor(lat × 10), floor(lon × 10), about 11 × 7.5 km in Mongolia,
 *   no larger than the forecast models' own grid. Key «zamch.fc1.<y>_<x>».
 *   A named stop (a point with a stopId: a route end, an aimag centre, a
 *   town, a pass) is keyed by its own coordinates rounded to 0.001°
 *   (about 110 × 75 m), «zamch.fc1.p<y>_<x>», so its row is always that
 *   place's own forecast, and planning another trip through the same town
 *   reuses it.
 * - Value: JSON `{"t":fetchedAt,"lat","lon","ele","t0","s":{series}}`. The
 *   location is the point that was actually requested; `ele` is Open-Meteo's
 *   elevation for it (its 90 m elevation model), which the temperature is
 *   adjusted to. Series are hourly from t0 (unix seconds), with the hours
 *   before the current hour − 1 h left out. `t` comes first so an entry's
 *   age can be read without parsing the rest.
 * - Reuse: an entry stands in for any route point in its cell when it was
 *   fetched less than CACHE_FRESH_S (1 h) ago and covers the current hour
 *   through the current hour + (forecast days − 1) × 24 h, as a new request
 *   would. Otherwise the cell is requested again.
 *   The point then carries the entry's location and elevation, at most about
 *   13 km from the route point and inside the same cell.
 * - Fallback: when a request fails (no connection, no answer, rate limit,
 *   server error), entries up to CACHE_STALE_S (6 h, the same limit as the
 *   service worker's copy) are used instead and the forecast is marked
 *   `fromCache`, with fetchedAt the oldest entry's time.
 * - Housekeeping on every write: entries older than CACHE_STALE_S go, and at
 *   most CACHE_MAX_ENTRIES are kept (four plans of FORECAST_MAX_LOCATIONS),
 *   the oldest removed first. An entry is about 5–6 KB, so the cache stays
 *   under about 1 MB.
 *
 * Every storage access is guarded: in a private window, with storage
 * blocked or full, the cache does nothing and every forecast comes from the
 * network.
 */
import type { HourlySeries } from '../contracts';

export const CACHE_KEY_PREFIX = 'zamch.fc1.';
/** Reused instead of a request when younger than this. */
export const CACHE_FRESH_S = 3600;
/** Used when a request fails, when younger than this; removed after. */
export const CACHE_STALE_S = 6 * 3600;
export const CACHE_MAX_ENTRIES = 160;

export type SeriesKey = Exclude<keyof HourlySeries, 'time'>;
export const SERIES_KEYS: readonly SeriesKey[] = [
  'temp',
  'feels',
  'wind',
  'gust',
  'windDir',
  'snowfall',
  'precip',
  'code',
  'visibility',
  'snowDepth',
];
/** Fields that may legitimately be null. */
export const NULLABLE_SERIES: ReadonlySet<SeriesKey> = new Set<SeriesKey>(['visibility', 'snowDepth']);

export type CellSeries = Omit<HourlySeries, 'time'>;

/** The forecast for one requested location. */
export interface CellForecast {
  /** When it was fetched from Open-Meteo, unix seconds. */
  fetchedAt: number;
  /** The requested location. */
  lat: number;
  lon: number;
  /** Open-Meteo's elevation for that location, m. */
  elevation: number;
  /** First hour, unix seconds; series are hourly from here. */
  t0: number;
  series: CellSeries;
}

/** The part of the Web Storage API the cache uses. */
export interface ForecastStorage {
  readonly length: number;
  key(index: number): string | null;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** localStorage when it can be used, else null. */
export function deviceStorage(): ForecastStorage | null {
  try {
    const s = (globalThis as { localStorage?: ForecastStorage }).localStorage;
    return s ?? null;
  } catch {
    return null;
  }
}

/** A named stop's own key suffix: its position rounded to 0.001°. */
export function pointKey(lat: number, lon: number): string {
  return `p${Math.round(lat * 1000)}_${Math.round(lon * 1000)}`;
}

/** The 0.1° cell of a position, as a key suffix. */
export function cellKey(lat: number, lon: number): string {
  // The small epsilon keeps 106.9 in cell 1069 whatever the binary rounding.
  return `${Math.floor(lat * 10 + 1e-9)}_${Math.floor(lon * 10 + 1e-9)}`;
}

export function hoursIn(c: CellForecast): number {
  return c.series.temp.length;
}

/** Last hour of a cell's series, unix seconds. */
export function lastHour(c: CellForecast): number {
  return c.t0 + (hoursIn(c) - 1) * 3600;
}

/** The same forecast without the hours before `from` (unchanged if none). */
export function trimFrom(c: CellForecast, from: number): CellForecast {
  const skip = Math.floor((from - c.t0) / 3600);
  if (skip <= 0 || skip >= hoursIn(c)) return c;
  const series = {} as Record<SeriesKey, unknown[]>;
  for (const k of SERIES_KEYS) series[k] = c.series[k].slice(skip);
  return { ...c, t0: c.t0 + skip * 3600, series: series as unknown as CellSeries };
}

function isNum(x: unknown): x is number {
  return typeof x === 'number' && Number.isFinite(x);
}

function decode(raw: string): CellForecast | null {
  let j: unknown;
  try {
    j = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof j !== 'object' || j === null) return null;
  const o = j as Record<string, unknown>;
  if (!isNum(o.t) || !isNum(o.lat) || !isNum(o.lon) || !isNum(o.ele) || !isNum(o.t0) || o.t0 % 3600 !== 0) return null;
  const s = o.s;
  if (typeof s !== 'object' || s === null) return null;
  const series = s as Record<string, unknown>;
  let n = -1;
  for (const k of SERIES_KEYS) {
    const v = series[k];
    if (!Array.isArray(v) || v.length === 0) return null;
    if (n === -1) n = v.length;
    else if (v.length !== n) return null;
    const nullable = NULLABLE_SERIES.has(k);
    for (const x of v) if (!(isNum(x) || (nullable && x === null))) return null;
  }
  return { fetchedAt: o.t, lat: o.lat, lon: o.lon, elevation: o.ele, t0: o.t0, series: series as unknown as CellSeries };
}

function encode(c: CellForecast): string {
  // `t` first: ageOf() reads it without parsing the series.
  return JSON.stringify({ t: c.fetchedAt, lat: c.lat, lon: c.lon, ele: c.elevation, t0: c.t0, s: c.series });
}

const AGE_RE = /^\{"t":(-?\d+)/;

function ageStamp(raw: string | null): number | null {
  const m = raw ? AGE_RE.exec(raw) : null;
  return m ? Number(m[1]) : null;
}

/** The cached forecast for a cell, or null (missing, unreadable, or storage unavailable). */
export function readCell(storage: ForecastStorage | null, key: string): CellForecast | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(CACHE_KEY_PREFIX + key);
    if (raw === null) return null;
    const c = decode(raw);
    if (!c) storage.removeItem(CACHE_KEY_PREFIX + key);
    return c;
  } catch {
    return null;
  }
}

/** Our keys with their fetch time (null when unreadable). */
function entries(storage: ForecastStorage): { key: string; t: number | null }[] {
  const out: { key: string; t: number | null }[] = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (key && key.startsWith(CACHE_KEY_PREFIX)) out.push({ key, t: ageStamp(storage.getItem(key)) });
  }
  return out;
}

/**
 * Stores the given cells (key suffix → forecast), after removing entries
 * older than CACHE_STALE_S and, beyond CACHE_MAX_ENTRIES, the oldest ones.
 * Cells already too old to be of use are not written. Never throws.
 */
export function writeCells(storage: ForecastStorage | null, cells: ReadonlyMap<string, CellForecast>, nowS: number): void {
  if (!storage) return;
  try {
    const writing = new Map<string, CellForecast>();
    for (const [k, c] of cells) if (nowS - c.fetchedAt < CACHE_STALE_S) writing.set(CACHE_KEY_PREFIX + k, c);
    const kept: { key: string; t: number }[] = [];
    for (const e of entries(storage)) {
      if (writing.has(e.key)) continue;
      if (e.t === null || nowS - e.t >= CACHE_STALE_S || e.t > nowS + 600) storage.removeItem(e.key);
      else kept.push({ key: e.key, t: e.t });
    }
    // Oldest first; drop until the new cells fit.
    // oxlint-disable-next-line unicorn/no-array-sort
    kept.sort((a, b) => a.t - b.t);
    let excess = kept.length + writing.size - CACHE_MAX_ENTRIES;
    for (let i = 0; i < kept.length && excess > 0; i++, excess--) storage.removeItem(kept[i].key);
    for (const [key, c] of writing) {
      try {
        storage.setItem(key, encode(c));
      } catch {
        // Full: make room once by dropping every other cached cell, then give up quietly.
        for (const e of entries(storage)) if (!writing.has(e.key)) storage.removeItem(e.key);
        try {
          storage.setItem(key, encode(c));
        } catch {
          return;
        }
      }
    }
  } catch {
    // Storage unavailable: the cache is an optimisation only.
  }
}
