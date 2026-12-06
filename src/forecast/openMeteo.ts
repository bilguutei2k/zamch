/**
 * Open-Meteo forecast client: one request for every sample point of a route.
 * https://open-meteo.com/en/docs (CC BY 4.0, no key).
 *
 * The API returns a JSON array with one object per location, in request
 * order; a single-location request returns a bare object. Hourly sums
 * (snowfall, precipitation) refer to the preceding hour. visibility and
 * snow_depth are null for models that do not provide them (for example
 * models=ecmwf_ifs025 returns visibility null everywhere); the default
 * best_match model returned both for every Mongolian point we checked.
 */
import type { Forecast, ForecastPoint, HourlySeries } from '../contracts';
import type { SamplePoint } from './sample';

export const OPEN_METEO_FORECAST_URL = 'https://api.open-meteo.com/v1/forecast';

/** Hourly variables requested, and where each one goes in HourlySeries. */
const VARIABLES = [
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
] as const;

type SeriesKey = (typeof VARIABLES)[number][1];
/** Fields that may legitimately be null; every other field must be present. */
const NULLABLE: ReadonlySet<SeriesKey> = new Set<SeriesKey>(['visibility', 'snowDepth']);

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

export const DEFAULT_FORECAST_DAYS = 4;
/** Give up on a hung request (weak mobile connections) after this long. */
export const DEFAULT_TIMEOUT_MS = 40000;

export type ForecastErrorKind = 'offline' | 'rate-limited' | 'server' | 'bad-response';

export class ForecastError extends Error {
  readonly kind: ForecastErrorKind;
  /** HTTP status when the server answered. */
  readonly status?: number;

  constructor(kind: ForecastErrorKind, message: string, options?: { status?: number; cause?: unknown }) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'ForecastError';
    this.kind = kind;
    if (options?.status !== undefined) this.status = options.status;
  }
}

export interface FetchForecastOptions {
  /** Aborting rejects with the signal's reason (an AbortError), not a ForecastError. */
  signal?: AbortSignal;
  /** forecast_days, 1..16. Default 4. */
  days?: number;
  fetchImpl?: typeof fetch;
  /** Default 40 s; 0 disables. A timeout is reported as kind 'offline'. */
  timeoutMs?: number;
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
    `forecast_days=${Math.max(1, Math.min(16, Math.round(days)))}`,
    'timezone=GMT',
  ];
  return `${OPEN_METEO_FORECAST_URL}?${params.join('&')}`;
}

function browserOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

/**
 * Fetches the hourly forecast for all points in one request. Rejects with a
 * ForecastError, or with the abort reason when opts.signal is aborted.
 */
export async function fetchForecast(points: readonly SamplePoint[], opts: FetchForecastOptions = {}): Promise<Forecast> {
  if (points.length === 0) throw new RangeError('fetchForecast needs at least one point');
  const external = opts.signal;
  if (external?.aborted) throw external.reason ?? new DOMException('Aborted', 'AbortError');
  if (browserOffline()) throw new ForecastError('offline', 'The browser reports no network connection.');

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
    if (timedOut) return new ForecastError('offline', `No answer from the forecast server in ${timeoutMs / 1000} s.`, { cause: e });
    return new ForecastError('offline', 'The forecast server could not be reached.', { cause: e });
  };

  try {
    let res: Response;
    try {
      res = await doFetch(forecastUrl(points, opts.days), { signal: ctrl.signal });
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
    if (!res.ok) throw httpError(res.status, text);
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch (e) {
      throw new ForecastError('bad-response', 'The forecast response is not valid JSON.', { status: res.status, cause: e });
    }
    return parseForecast(body, points, Math.floor(Date.now() / 1000));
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

function httpError(status: number, text: string): ForecastError {
  const reason = reasonOf(text);
  const suffix = reason ? `: ${reason}` : '';
  if (status === 429) return new ForecastError('rate-limited', `Forecast request limit reached (HTTP 429)${suffix}`, { status });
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
 * Validates and converts an Open-Meteo response (array or single object) for
 * the given points, in request order. All points share one hourly time axis;
 * the series are cut at the first hour where any point lacks a required
 * value, and that last complete hour is the horizon. Points are returned
 * sorted by distM.
 */
export function parseForecast(body: unknown, points: readonly SamplePoint[], fetchedAt: number): Forecast {
  if (isRecord(body) && body.error === true) {
    throw bad(`Forecast request rejected: ${typeof body.reason === 'string' ? body.reason : 'no reason given'}`);
  }
  const locations = Array.isArray(body) ? body : [body];
  if (locations.length !== points.length) {
    throw bad(`Expected ${points.length} forecast locations, got ${locations.length}.`);
  }

  let axis: number[] | null = null;
  let usable = Infinity;
  const raw: { elevation: number; hourly: Record<string, unknown[]> }[] = [];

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
    const hourly = loc.hourly as Record<string, unknown>;
    const time = hourly.time;
    if (!Array.isArray(time) || time.length === 0) throw bad(`Forecast location ${p} has no time axis.`);
    if (axis === null) {
      for (let i = 0; i < time.length; i++) {
        const t = time[i];
        if (typeof t !== 'number' || !Number.isInteger(t)) throw bad('Forecast times are not unix seconds.');
        if (i > 0 && t - (time[i - 1] as number) !== 3600) throw bad('Forecast times are not hourly.');
      }
      axis = time as number[];
    } else if (time.length !== axis.length || time.some((t, i) => t !== axis![i])) {
      throw bad('Forecast locations have different time axes.');
    }
    const series: Record<string, unknown[]> = {};
    for (const [name, key] of VARIABLES) {
      const v = hourly[name];
      if (v === undefined && NULLABLE.has(key)) continue;
      if (!Array.isArray(v) || v.length !== axis.length) throw bad(`Forecast variable ${name} is missing or has the wrong length.`);
      series[name] = v;
      if (!NULLABLE.has(key)) {
        const firstMissing = v.findIndex((x) => finiteOrNull(x) === null);
        if (firstMissing !== -1) usable = Math.min(usable, firstMissing);
      }
    }
    raw.push({ elevation, hourly: series });
  }

  const n = Math.min(usable, axis!.length);
  if (n === 0) throw bad('The forecast has no complete hours.');
  const time = axis!.slice(0, n);

  const out: ForecastPoint[] = raw.map((r, p) => {
    const hourly: Record<string, unknown> = { time };
    for (const [name, key] of VARIABLES) {
      const v = r.hourly[name];
      if (NULLABLE.has(key)) {
        hourly[key] = v ? v.slice(0, n).map(finiteOrNull) : Array.from({ length: n }, () => null);
      } else {
        hourly[key] = v.slice(0, n);
      }
    }
    return {
      lat: points[p].lat,
      lon: points[p].lon,
      distM: points[p].distM,
      elevation: r.elevation,
      hourly: hourly as unknown as HourlySeries,
    };
  });
  out.sort((a, b) => a.distM - b.distM);

  return { fetchedAt, source: 'open-meteo', horizon: time[n - 1], points: out };
}
