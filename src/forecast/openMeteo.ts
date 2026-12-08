/**
 * Open-Meteo forecast client: one request for the points of a route (the
 * evenly spaced ones and the named stops, see samplePoints) that the
 * on-device cache (cache.ts) cannot answer.
 * https://open-meteo.com/en/docs (CC BY 4.0, no key).
 *
 * The API returns a JSON array with one object per location, in request
 * order; a single-location request returns a bare object. Hourly sums
 * (snowfall, precipitation) refer to the preceding hour. visibility and
 * snow_depth are null for models that do not provide them (for example
 * models=ecmwf_ifs025 returns visibility null everywhere); the default
 * best_match model returned both for every Mongolian point we checked.
 *
 * `elevation` in the response is Open-Meteo's elevation for the requested
 * point, from its 90 m digital elevation model; the model temperature is
 * adjusted to it. It is not the model grid cell's elevation.
 */
import type { Forecast, ForecastPoint, HourlySeries } from '../contracts';
import {
  CACHE_FRESH_S,
  CACHE_STALE_S,
  NULLABLE_SERIES,
  SERIES_KEYS,
  cellKey,
  deviceStorage,
  pointKey,
  lastHour,
  readCell,
  trimFrom,
  writeCells,
  type CellForecast,
  type CellSeries,
  type ForecastStorage,
  type SeriesKey,
} from './cache';
import type { SamplePoint } from './sample';

export const OPEN_METEO_FORECAST_URL = 'https://api.open-meteo.com/v1/forecast';

/** Hourly variables requested, and where each one goes in HourlySeries. */
const VARIABLES: readonly (readonly [string, SeriesKey])[] = [
  ['temperature_2m', 'temp'],
  ['apparent_temperature', 'feels'],
  ['wind_speed_10m', 'wind'],
  ['wind_gusts_10m', 'gust'],
  ['wind_direction_10m', 'windDir'],
  ['snowfall', 'snowfall'],
  ['precipitation', 'precip'],
  ['weather_code', 'code'],
  ['visibility', 'visibility'],
  ['snow_depth', 'snowDepth'],
];

/** Units we rely on; checked when the response states them. */
const EXPECTED_UNITS: Record<string, string> = {
  time: 'unixtime',
  temperature_2m: '°C',
  wind_speed_10m: 'm/s',
  wind_gusts_10m: 'm/s',
  snowfall: 'cm',
  precipitation: 'mm',
  visibility: 'm',
  snow_depth: 'm',
};

/**
 * forecast_days=5 with timezone=GMT runs from the last UTC midnight for 120
 * hours, so it always reaches at least 96 hours past the current hour: the
 * 4 days the app promises.
 */
export const DEFAULT_FORECAST_DAYS = 5;
/** Give up on a hung request (weak mobile connections) after this long. */
export const DEFAULT_TIMEOUT_MS = 25000;
/** Header the service worker adds to a forecast it answers from its cache: when it was fetched, unix seconds. */
export const CACHED_AT_HEADER = 'x-zamch-cached-at';
/** Header the service worker adds next to it: why the cache answered ('offline', 'rate-limited', 'server'). */
export const FALLBACK_HEADER = 'x-zamch-fallback';

/**
 * offline       the browser reports no connection
 * timeout       no answer from the server although the browser reports a
 *               connection: the request timed out or the connection failed
 * rate-limited  HTTP 429 (Open-Meteo's per-IP quota); see retryAfterS, limit
 * server        HTTP 5xx
 * bad-response  any other refusal, or an answer that cannot be read
 */
export type ForecastErrorKind = 'offline' | 'timeout' | 'rate-limited' | 'server' | 'bad-response';
/** Which Open-Meteo quota ran out, from the 429 reason text. */
export type RateLimitWindow = 'minutely' | 'hourly' | 'daily';

export class ForecastError extends Error {
  readonly kind: ForecastErrorKind;
  /** HTTP status when the server answered. */
  readonly status?: number;
  /** rate-limited: seconds until the server accepts requests again, from Retry-After (or X-RateLimit-Reset) when sent. */
  readonly retryAfterS?: number;
  /** rate-limited: the quota that ran out, when the server said. */
  readonly limit?: RateLimitWindow;

  constructor(
    kind: ForecastErrorKind,
    message: string,
    options?: { status?: number; cause?: unknown; retryAfterS?: number; limit?: RateLimitWindow },
  ) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'ForecastError';
    this.kind = kind;
    if (options?.status !== undefined) this.status = options.status;
    if (options?.retryAfterS !== undefined) this.retryAfterS = options.retryAfterS;
    if (options?.limit !== undefined) this.limit = options.limit;
  }
}

/** A forecast point with the stop it stands for, when it stands for one (SamplePoint.stopId). */
export interface StopForecastPoint extends ForecastPoint {
  stopId?: string;
}

/**
 * What fetchForecast returns. fromCache (see Forecast): some of it is a
 * stored copy used because the request failed, by the service worker or
 * from the device cache; fetchedAt is then the oldest copy's time and
 * fallbackReason says why the request failed. Copies reused because they
 * were less than an hour old do not set fromCache: they are what a new
 * request would have given, and fetchedAt still says when they were fetched.
 */
export interface FetchedForecast extends Forecast {
  points: StopForecastPoint[];
  fallbackReason?: Exclude<ForecastErrorKind, 'bad-response'>;
}

export interface FetchForecastOptions {
  /** Aborting rejects with the signal's reason (an AbortError), not a ForecastError. */
  signal?: AbortSignal;
  /** forecast_days, 1..16. Default 5. */
  days?: number;
  fetchImpl?: typeof fetch;
  /** Default 25 s; 0 disables. A timeout is reported as kind 'timeout'. */
  timeoutMs?: number;
  /** Device cache; default localStorage when available. null disables it. */
  storage?: ForecastStorage | null;
  /** Clock, unix seconds. Default Date.now(). */
  now?: () => number;
}

function clampDays(days: number): number {
  return Math.max(1, Math.min(16, Math.round(days)));
}

function coord(x: number): string {
  // 4 decimals is ~10 m: far below the model grid, keeps the URL short.
  return String(Math.round(x * 1e4) / 1e4);
}

/** The request URL for these points. */
export function forecastUrl(points: readonly SamplePoint[], days = DEFAULT_FORECAST_DAYS): string {
  const params = [
    `latitude=${points.map((p) => coord(p.lat)).join(',')}`,
    `longitude=${points.map((p) => coord(p.lon)).join(',')}`,
    `hourly=${VARIABLES.map((v) => v[0]).join(',')}`,
    'timeformat=unixtime',
    'wind_speed_unit=ms',
    `forecast_days=${clampDays(days)}`,
    'timezone=GMT',
  ];
  return `${OPEN_METEO_FORECAST_URL}?${params.join('&')}`;
}

function browserOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

/** What a failed request means: offline only when the browser says so. */
function noAnswerKind(): 'offline' | 'timeout' {
  return browserOffline() ? 'offline' : 'timeout';
}

interface Cell {
  key: string;
  /** The point requested for this key (the first point with it). */
  rep: SamplePoint;
}

/** The device-cache key of a point: its own position for a named stop, else its 0.1° cell. */
function keyOf(p: SamplePoint): string {
  return p.stopId === undefined ? cellKey(p.lat, p.lon) : pointKey(p.lat, p.lon);
}

/**
 * The hourly forecast for every point. Points that fall in a cell the device
 * cache holds a fresh copy of (less than an hour old, covering the next
 * days) cost nothing; the others are fetched in one request, one location
 * per cell. A named stop (stopId set) is its own cell: asked for at its own
 * coordinates, cached under them, and returned with its stopId. When that request fails, copies up to 6 hours old are used if
 * there is one for every missing cell, and the result is marked fromCache.
 *
 * Every series starts at the hour before the current hour. Rejects with a
 * ForecastError, or with the abort reason when opts.signal is aborted.
 */
export async function fetchForecast(points: readonly SamplePoint[], opts: FetchForecastOptions = {}): Promise<FetchedForecast> {
  if (points.length === 0) throw new RangeError('fetchForecast needs at least one point');
  for (const p of points) {
    if (!Number.isFinite(p.lat) || !Number.isFinite(p.lon) || !Number.isFinite(p.distM)) {
      throw new RangeError('fetchForecast needs finite coordinates');
    }
  }
  const external = opts.signal;
  if (external?.aborted) throw external.reason ?? new DOMException('Aborted', 'AbortError');

  const nowS = opts.now ? opts.now() : Math.floor(Date.now() / 1000);
  const days = clampDays(opts.days ?? DEFAULT_FORECAST_DAYS);
  const hourNow = Math.floor(nowS / 3600) * 3600;
  const keepFrom = hourNow - 3600;
  const needTo = hourNow + (days - 1) * 86400;
  const storage = opts.storage === undefined ? deviceStorage() : opts.storage;

  const cells = new Map<string, Cell>();
  const cellOf: string[] = [];
  for (const p of points) {
    const key = keyOf(p);
    cellOf.push(key);
    if (!cells.has(key)) cells.set(key, { key, rep: p });
  }

  const have = new Map<string, CellForecast>();
  const missing: Cell[] = [];
  for (const cell of cells.values()) {
    const c = readCell(storage, cell.key);
    const fresh =
      c !== null &&
      nowS - c.fetchedAt < CACHE_FRESH_S &&
      c.fetchedAt <= nowS + 600 &&
      c.t0 <= hourNow &&
      lastHour(c) >= needTo;
    if (fresh) have.set(cell.key, c);
    else missing.push(cell);
  }

  let fromCache = false;
  let fallbackReason: FetchedForecast['fallbackReason'];
  if (missing.length > 0) {
    try {
      const got = await requestCells(
        missing.map((c) => c.rep),
        days,
        nowS,
        opts,
      );
      const fetched = new Map<string, CellForecast>();
      missing.forEach((cell, i) => {
        const c = trimFrom(got.cells[i], keepFrom);
        have.set(cell.key, c);
        fetched.set(cell.key, c);
      });
      if (got.fallback) {
        fromCache = true;
        fallbackReason = got.fallback;
      }
      writeCells(storage, fetched, nowS);
    } catch (e) {
      if (!(e instanceof ForecastError) || e.kind === 'bad-response') throw e;
      // The request failed: stored copies up to 6 hours old, if every missing cell has one.
      const stale = missing.map((cell) => readCell(storage, cell.key));
      const usable = stale.every(
        (c) => c !== null && nowS - c.fetchedAt < CACHE_STALE_S && c.t0 <= hourNow && lastHour(c) > hourNow,
      );
      if (!usable) throw e;
      missing.forEach((cell, i) => have.set(cell.key, stale[i]!));
      fromCache = true;
      fallbackReason = e.kind;
    }
  }

  const forecast: FetchedForecast = assemble(points, cellOf, have, keepFrom);
  if (fromCache) {
    forecast.fromCache = true;
    if (fallbackReason) forecast.fallbackReason = fallbackReason;
  }
  return forecast;
}

/** One forecast from per-cell pieces: a shared hourly axis, points sorted by distance. */
function assemble(
  points: readonly SamplePoint[],
  cellOf: readonly string[],
  have: ReadonlyMap<string, CellForecast>,
  keepFrom: number,
): FetchedForecast {
  const used = [...new Set(cellOf)].map((k) => have.get(k)!);
  let t0 = -Infinity;
  let end = Infinity;
  let fetchedAt = Infinity;
  for (const c of used) {
    t0 = Math.max(t0, c.t0);
    end = Math.min(end, lastHour(c));
    fetchedAt = Math.min(fetchedAt, c.fetchedAt);
  }
  // Hours before the hour preceding now are of no use for a trip; drop them
  // (unless the clock is so far off that nothing would be left).
  if (keepFrom > t0 && keepFrom <= end) t0 = keepFrom;
  if (t0 > end) throw bad('The forecast pieces have no hour in common.');
  const n = (end - t0) / 3600 + 1;
  const time = Array.from({ length: n }, (_, i) => t0 + i * 3600);

  const out: StopForecastPoint[] = points.map((p, i) => {
    const c = have.get(cellOf[i])!;
    const skip = (t0 - c.t0) / 3600;
    const hourly = { time } as Record<string, unknown>;
    for (const k of SERIES_KEYS) hourly[k] = c.series[k].slice(skip, skip + n);
    const pt: StopForecastPoint = { lat: c.lat, lon: c.lon, elevation: c.elevation, distM: p.distM, hourly: hourly as unknown as HourlySeries };
    if (p.stopId !== undefined) pt.stopId = p.stopId;
    return pt;
  });
  out.sort((a, b) => a.distM - b.distM);
  return { fetchedAt, source: 'open-meteo', horizon: end, points: out };
}

/** One request for these locations, in order. */
async function requestCells(
  reps: readonly SamplePoint[],
  days: number,
  nowS: number,
  opts: FetchForecastOptions,
): Promise<{ cells: CellForecast[]; fallback?: FetchedForecast['fallbackReason'] }> {
  const { res, text } = await openMeteoGet(forecastUrl(reps, days), nowS, opts);

  // A copy the service worker answered with because the request failed.
  let fetchedAt = nowS;
  let fallback: FetchedForecast['fallbackReason'];
  const cachedAt = res.headers.get(CACHED_AT_HEADER);
  if (cachedAt !== null) {
    const at = Number(cachedAt);
    if (!Number.isInteger(at) || at <= 0 || at > nowS + 600) {
      throw new ForecastError('bad-response', `Cached forecast with an unreadable time: ${cachedAt}`, { status: res.status });
    }
    if (nowS - at >= CACHE_STALE_S) {
      // An older service worker may still serve copies of any age: refuse them.
      throw new ForecastError(noAnswerKind(), 'Only an outdated cached forecast is available.', { status: res.status });
    }
    fetchedAt = at;
    const why = res.headers.get(FALLBACK_HEADER);
    // 'offline' from the worker means the request failed; say offline only when the browser agrees.
    fallback = why === 'rate-limited' || why === 'server' ? why : noAnswerKind();
  }

  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch (e) {
    throw new ForecastError('bad-response', 'The forecast response is not valid JSON.', { status: res.status, cause: e });
  }
  const parsed = parseLocations(body, reps.length);
  const cells = parsed.locations.map(
    (loc, i): CellForecast => ({
      fetchedAt,
      lat: Number(coord(reps[i].lat)),
      lon: Number(coord(reps[i].lon)),
      elevation: loc.elevation,
      t0: parsed.time[0],
      series: loc.series,
    }),
  );
  return fallback ? { cells, fallback } : { cells };
}

/** What openMeteoGet needs from the caller's options. */
export interface OpenMeteoGetOptions {
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  /** Default DEFAULT_TIMEOUT_MS; 0 disables. */
  timeoutMs?: number;
}

/**
 * One GET to Open-Meteo with the timeout and error mapping every request
 * shares: resolves with a 2xx response and its body text; rejects with a
 * ForecastError (offline, timeout, rate-limited, server, bad-response), or
 * with the abort reason when opts.signal is aborted.
 */
export async function openMeteoGet(url: string, nowS: number, opts: OpenMeteoGetOptions): Promise<{ res: Response; text: string }> {
  const external = opts.signal;
  const doFetch = opts.fetchImpl ?? fetch;
  const ctrl = new AbortController();
  let timedOut = false;
  const onAbort = () => ctrl.abort(external?.reason);
  external?.addEventListener('abort', onAbort, { once: true });
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const timer =
    timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          ctrl.abort();
        }, timeoutMs)
      : undefined;

  const networkError = (e: unknown): unknown => {
    if (external?.aborted) return external.reason ?? e;
    if (timedOut) return new ForecastError('timeout', `No answer from the forecast server in ${timeoutMs / 1000} s.`, { cause: e });
    const kind = noAnswerKind();
    return new ForecastError(kind, 'The forecast server could not be reached.', { cause: e });
  };

  try {
    let res: Response;
    try {
      res = await doFetch(url, { signal: ctrl.signal });
    } catch (e) {
      // fetch rejects with TypeError on network failure; any other rejection
      // from a custom fetchImpl is treated the same way.
      throw networkError(e);
    }
    let text: string;
    try {
      text = await res.text();
    } catch (e) {
      throw networkError(e);
    }
    if (!res.ok) throw httpError(res, text, nowS);
    return { res, text };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    external?.removeEventListener('abort', onAbort);
  }
}

function reasonOf(text: string): string | undefined {
  try {
    const j: unknown = JSON.parse(text);
    if (j && typeof j === 'object' && typeof (j as { reason?: unknown }).reason === 'string') {
      return (j as { reason: string }).reason;
    }
  } catch {
    // not JSON
  }
  const t = text.trim();
  return t ? t.slice(0, 300) : undefined;
}

/**
 * Seconds to wait, from Retry-After (seconds or an HTTP date), else from
 * X-RateLimit-Reset (unix seconds) when it lies ahead. Both are exposed to
 * the page by Open-Meteo's CORS headers.
 */
export function retryAfterOf(headers: Headers, nowS: number): number | undefined {
  const ra = headers.get('retry-after')?.trim();
  if (ra) {
    if (/^\d+$/.test(ra)) return Number(ra);
    const at = Date.parse(ra);
    if (Number.isFinite(at)) return Math.max(0, Math.ceil(at / 1000 - nowS));
  }
  const reset = Number(headers.get('x-ratelimit-reset'));
  if (Number.isFinite(reset) && reset > nowS && reset - nowS <= 2 * 86400) return Math.ceil(reset - nowS);
  return undefined;
}

function limitOf(reason: string | undefined): RateLimitWindow | undefined {
  const m = reason ? /\b(minutely|hourly|daily)\b/i.exec(reason) : null;
  return m ? (m[1].toLowerCase() as RateLimitWindow) : undefined;
}

function httpError(res: Response, text: string, nowS: number): ForecastError {
  const status = res.status;
  const reason = reasonOf(text);
  const suffix = reason ? `: ${reason}` : '';
  if (status === 429) {
    const retryAfterS = retryAfterOf(res.headers, nowS);
    const limit = limitOf(reason);
    return new ForecastError('rate-limited', `Forecast request limit reached (HTTP 429)${suffix}`, {
      status,
      ...(retryAfterS === undefined ? {} : { retryAfterS }),
      ...(limit === undefined ? {} : { limit }),
    });
  }
  if (status >= 500) return new ForecastError('server', `Forecast server error (HTTP ${status})${suffix}`, { status });
  return new ForecastError('bad-response', `Forecast request rejected (HTTP ${status})${suffix}`, { status });
}

function bad(message: string): ForecastError {
  return new ForecastError('bad-response', message);
}

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === 'object' && x !== null && !Array.isArray(x);
}

function finiteOrNull(x: unknown): number | null {
  return typeof x === 'number' && Number.isFinite(x) ? x : null;
}

/**
 * Validates an Open-Meteo response (array or single object) for n
 * locations. All locations share one hourly time axis; it is cut at the
 * first hour where any location lacks a required value.
 */
function parseLocations(body: unknown, n: number): { time: number[]; locations: { elevation: number; series: CellSeries }[] } {
  if (isRecord(body) && body.error === true) {
    throw bad(`Forecast request rejected: ${typeof body.reason === 'string' ? body.reason : 'no reason given'}`);
  }
  const locations = Array.isArray(body) ? body : [body];
  if (locations.length !== n) throw bad(`Expected ${n} forecast locations, got ${locations.length}.`);

  let axis: number[] | null = null;
  let usable = Infinity;
  const raw: { elevation: number; hourly: Partial<Record<SeriesKey, unknown[]>> }[] = [];

  for (let p = 0; p < locations.length; p++) {
    const loc: unknown = locations[p];
    if (!isRecord(loc) || !isRecord(loc.hourly)) throw bad(`Forecast location ${p} has no hourly data.`);
    const elevation = loc.elevation;
    if (typeof elevation !== 'number' || !Number.isFinite(elevation)) throw bad(`Forecast location ${p} has no elevation.`);
    if (isRecord(loc.hourly_units)) {
      for (const [k, unit] of Object.entries(EXPECTED_UNITS)) {
        const got = loc.hourly_units[k];
        if (got !== undefined && got !== unit) throw bad(`Unexpected unit for ${k}: ${String(got)}.`);
      }
    }
    const hourly = loc.hourly;
    const time = hourly.time;
    if (!Array.isArray(time) || time.length === 0) throw bad(`Forecast location ${p} has no time axis.`);
    if (axis === null) {
      for (let i = 0; i < time.length; i++) {
        const t = time[i];
        if (typeof t !== 'number' || !Number.isInteger(t) || t % 3600 !== 0) throw bad('Forecast times are not whole hours in unix seconds.');
        if (i > 0 && t - (time[i - 1] as number) !== 3600) throw bad('Forecast times are not hourly.');
      }
      axis = time as number[];
    } else if (time.length !== axis.length || time.some((t, i) => t !== axis![i])) {
      throw bad('Forecast locations have different time axes.');
    }
    const series: Partial<Record<SeriesKey, unknown[]>> = {};
    for (const [name, key] of VARIABLES) {
      const v = hourly[name];
      if (v === undefined && NULLABLE_SERIES.has(key)) continue;
      if (!Array.isArray(v) || v.length !== axis.length) throw bad(`Forecast variable ${name} is missing or has the wrong length.`);
      series[key] = v;
      if (!NULLABLE_SERIES.has(key)) {
        const firstMissing = v.findIndex((x) => finiteOrNull(x) === null);
        if (firstMissing !== -1) usable = Math.min(usable, firstMissing);
      }
    }
    raw.push({ elevation, hourly: series });
  }

  const count = Math.min(usable, axis!.length);
  if (count === 0) throw bad('The forecast has no complete hours.');
  const time = axis!.slice(0, count);
  return {
    time,
    locations: raw.map((r) => {
      const series = {} as Record<SeriesKey, unknown[]>;
      for (const key of SERIES_KEYS) {
        const v = r.hourly[key];
        series[key] = NULLABLE_SERIES.has(key)
          ? v
            ? v.slice(0, count).map(finiteOrNull)
            : Array.from({ length: count }, () => null)
          : (v as unknown[]).slice(0, count);
      }
      return { elevation: r.elevation, series: series as unknown as CellSeries };
    }),
  };
}

/**
 * Converts an Open-Meteo response (array or single object) for the given
 * points, in request order, without the device cache. The last complete
 * hour is the horizon. Points are returned sorted by distM, each with the
 * requested position.
 */
export function parseForecast(body: unknown, points: readonly SamplePoint[], fetchedAt: number): Forecast {
  const { time, locations } = parseLocations(body, points.length);
  const out: StopForecastPoint[] = locations.map((loc, p) => {
    const pt: StopForecastPoint = {
      lat: points[p].lat,
      lon: points[p].lon,
      distM: points[p].distM,
      elevation: loc.elevation,
      hourly: { time, ...loc.series },
    };
    if (points[p].stopId !== undefined) pt.stopId = points[p].stopId;
    return pt;
  });
  out.sort((a, b) => a.distM - b.distM);
  return { fetchedAt, source: 'open-meteo', horizon: time[time.length - 1], points: out };
}
