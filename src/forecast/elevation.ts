/**
 * Ground height along a route, for the profile chart: Open-Meteo's elevation
 * API (https://open-meteo.com/en/docs/elevation-api, CC BY 4.0, no key), the
 * same 90 m digital elevation model (Copernicus DEM GLO-90) that the forecast
 * adjusts its temperatures to.
 *
 * - Points every ELEVATION_SPACING_M (about 4 km) along the route, both ends
 *   included, plus one at each pass's own coordinates, so its marker sits at
 *   the pass's own height, not on a line between two points either side of
 *   it. All of them fit one request of ELEVATION_BATCH coordinates (the API's
 *   limit): on routes longer than about 400 km the route points spread
 *   further apart. One request per route, because Open-Meteo's free quota is
 *   per IP address and people behind one mobile-carrier address share it.
 * - Passes beyond the batch (a very long route over many passes) are
 *   dropped, the furthest-apart kept, so the request never splits.
 * - The ground does not change: a profile is kept on the device
 *   (localStorage, the last ELEVATION_CACHE_MAX routes) and in memory, keyed
 *   by the exact coordinates asked for, and never fetched twice.
 */
import type { Route } from '../contracts';
import { deviceStorage, type ForecastStorage } from './cache';
import { ForecastError, openMeteoGet } from './openMeteo';
import { positionAt, routeLengthM } from './sample';

export const OPEN_METEO_ELEVATION_URL = 'https://api.open-meteo.com/v1/elevation';
/** About one point per this many metres along the route… */
export const ELEVATION_SPACING_M = 4000;
/** …and never fewer than this many route points, however many passes there are. */
export const ELEVATION_MIN_POINTS = 60;
/** Coordinates per request: the API's own limit. */
export const ELEVATION_BATCH = 100;
/** Routes kept on the device. */
export const ELEVATION_CACHE_MAX = 8;
export const ELEVATION_KEY_PREFIX = 'zamch.el1.';

export interface ElevationProfile {
  /** Distance along the route of each point, metres, ascending from 0 to the route's length. */
  distM: number[];
  /** Ground height at each point, metres above sea level. */
  elevation: number[];
  /** Distance between consecutive points, metres (0 for a zero-length route). */
  spacingM: number;
  /** Each pass at its own coordinates, sorted by distance. */
  passes: { id: string; distM: number; elevation: number }[];
}

export interface ElevationPass {
  id: string;
  /** Distance along the route, metres. */
  distM: number;
  lat: number;
  lon: number;
}

export interface FetchElevationOptions {
  /** Aborting rejects with the signal's reason (an AbortError), not a ForecastError. */
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  /** Per request; default 25 s, 0 disables. */
  timeoutMs?: number;
  /** Device cache; default localStorage when available. null disables it. */
  storage?: ForecastStorage | null;
  /** Clock, unix seconds. Default Date.now(). */
  now?: () => number;
}

function coord(x: number): string {
  return String(Math.round(x * 1e4) / 1e4);
}

/** The route points: evenly spaced, both ends included. */
function routePoints(route: Route, maxPoints: number): { distM: number[]; lat: number[]; lon: number[]; spacingM: number } {
  const total = routeLengthM(route);
  if (!(total > 0)) return { distM: [0], lat: [route.coords[1]], lon: [route.coords[0]], spacingM: 0 };
  const count = Math.min(maxPoints, Math.max(2, Math.ceil(total / ELEVATION_SPACING_M) + 1));
  const spacingM = total / (count - 1);
  const distM: number[] = [];
  const lat: number[] = [];
  const lon: number[] = [];
  for (let k = 0; k < count; k++) {
    const d = k === count - 1 ? total : spacingM * k;
    const p = positionAt(route, d);
    distM.push(d);
    lat.push(p.lat);
    lon.push(p.lon);
  }
  return { distM, lat, lon, spacingM };
}

/** FNV-1a, 32 bit, as 8 hex digits: a short storage key for a long coordinate list. */
function hash(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

const memory = new Map<string, number[]>();

function remember(key: string, values: number[]): void {
  memory.delete(key);
  memory.set(key, values);
  while (memory.size > ELEVATION_CACHE_MAX) memory.delete(memory.keys().next().value!);
}

function readStored(storage: ForecastStorage | null, key: string, n: number): number[] | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(ELEVATION_KEY_PREFIX + key);
    if (raw === null) return null;
    const j: unknown = JSON.parse(raw);
    const e = (j as { e?: unknown } | null)?.e;
    if (Array.isArray(e) && e.length === n && e.every((x) => typeof x === 'number' && Number.isFinite(x))) return e as number[];
    storage.removeItem(ELEVATION_KEY_PREFIX + key);
  } catch {
    // Unreadable or storage unavailable: fetch again.
  }
  return null;
}

/** Stores one route's heights, keeping the ELEVATION_CACHE_MAX most recently used. Never throws. */
function writeStored(storage: ForecastStorage | null, key: string, values: readonly number[], nowS: number): void {
  if (!storage) return;
  try {
    const mine = ELEVATION_KEY_PREFIX + key;
    const others: { key: string; t: number }[] = [];
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i);
      if (!k || k === mine || !k.startsWith(ELEVATION_KEY_PREFIX)) continue;
      const m = /^\{"t":(\d+)/.exec(storage.getItem(k) ?? '');
      others.push({ key: k, t: m ? Number(m[1]) : 0 });
    }
    // Oldest first.
    // oxlint-disable-next-line unicorn/no-array-sort
    others.sort((a, b) => a.t - b.t);
    for (let i = 0; i < others.length - (ELEVATION_CACHE_MAX - 1); i++) storage.removeItem(others[i].key);
    storage.setItem(mine, JSON.stringify({ t: nowS, e: values }));
  } catch {
    // Full or unavailable: the cache is an optimisation only.
  }
}

function parseHeights(text: string, n: number, status: number): number[] {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch (e) {
    throw new ForecastError('bad-response', 'The elevation response is not valid JSON.', { status, cause: e });
  }
  const e = typeof body === 'object' && body !== null ? (body as { elevation?: unknown }).elevation : undefined;
  if (!Array.isArray(e) || e.length !== n) {
    throw new ForecastError('bad-response', `Expected ${n} elevations.`, { status });
  }
  if (!e.every((x) => typeof x === 'number' && Number.isFinite(x))) {
    throw new ForecastError('bad-response', 'The elevation response has a missing value.', { status });
  }
  return e as number[];
}

/**
 * The ground height along the route and at each pass. Rejects with a
 * ForecastError (the same kinds as fetchForecast), or with the abort
 * reason when opts.signal is aborted.
 */
export async function fetchElevationProfile(
  route: Route,
  passes: readonly ElevationPass[],
  opts: FetchElevationOptions = {},
): Promise<ElevationProfile> {
  if (route.cumDistM.length === 0) throw new RangeError('The route has no vertices');
  const external = opts.signal;
  if (external?.aborted) throw external.reason ?? new DOMException('Aborted', 'AbortError');
  const total = routeLengthM(route);
  const seen = new Set<string>();
  let ps = passes
    .filter((p) => Number.isFinite(p.distM) && Number.isFinite(p.lat) && Number.isFinite(p.lon) && !seen.has(p.id) && seen.add(p.id))
    .map((p) => ({ ...p, distM: Math.min(total, Math.max(0, p.distM)) }));
  // oxlint-disable-next-line unicorn/no-array-sort
  ps.sort((a, b) => a.distM - b.distM);
  const passRoom = ELEVATION_BATCH - ELEVATION_MIN_POINTS;
  if (ps.length > passRoom) ps = Array.from({ length: passRoom }, (_, k) => ps[Math.round((k * (ps.length - 1)) / (passRoom - 1))]);
  const pts = routePoints(route, ELEVATION_BATCH - ps.length);

  const lats = [...pts.lat, ...ps.map((p) => p.lat)].map(coord);
  const lons = [...pts.lon, ...ps.map((p) => p.lon)].map(coord);
  const n = lats.length;
  const key = hash(`${lats.join(',')};${lons.join(',')}`);
  const nowS = opts.now ? opts.now() : Math.floor(Date.now() / 1000);
  const storage = opts.storage === undefined ? deviceStorage() : opts.storage;

  let heights = memory.get(key) ?? null;
  if (heights?.length !== n) heights = readStored(storage, key, n);
  if (heights) {
    remember(key, heights);
  } else {
    // All batches at once; the first failure cancels the rest.
    const ctrl = new AbortController();
    const onAbort = () => ctrl.abort(external?.reason);
    external?.addEventListener('abort', onAbort, { once: true });
    try {
      const batches: Promise<number[]>[] = [];
      for (let from = 0; from < n; from += ELEVATION_BATCH) {
        const to = Math.min(n, from + ELEVATION_BATCH);
        const url = `${OPEN_METEO_ELEVATION_URL}?latitude=${lats.slice(from, to).join(',')}&longitude=${lons.slice(from, to).join(',')}`;
        batches.push(
          openMeteoGet(url, nowS, { signal: ctrl.signal, fetchImpl: opts.fetchImpl, timeoutMs: opts.timeoutMs }).then(
            ({ res, text }) => parseHeights(text, to - from, res.status),
          ),
        );
      }
      const got = await Promise.all(
        batches.map((b) =>
          b.catch((e: unknown) => {
            ctrl.abort();
            throw e;
          }),
        ),
      );
      heights = got.flat();
    } catch (e) {
      if (external?.aborted) throw external.reason ?? e;
      throw e;
    } finally {
      external?.removeEventListener('abort', onAbort);
    }
    remember(key, heights);
  }
  // Written on every use, so the routes used last are the ones kept.
  writeStored(storage, key, heights, nowS);

  const m = pts.distM.length;
  return {
    distM: pts.distM,
    elevation: heights.slice(0, m),
    spacingM: pts.spacingM,
    passes: ps.map((p, i) => ({ id: p.id, distM: p.distM, elevation: heights[m + i] })),
  };
}

/** For tests: forget the in-memory copies. */
export function clearElevationMemory(): void {
  memory.clear();
}
