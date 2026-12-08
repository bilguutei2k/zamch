import { afterEach, describe, expect, it, vi } from 'vitest';
import { FIXTURE_HORIZON, FIXTURE_T0, ubMoron } from './__fixtures__/route';
import fixture from './__fixtures__/open-meteo-ub-moron.json';
import type { ForecastPoint } from '../contracts';
import {
  CACHE_KEY_PREFIX,
  CACHE_MAX_ENTRIES,
  CACHE_STALE_S,
  cellKey,
  readCell,
  writeCells,
  type CellForecast,
  type ForecastStorage,
} from './cache';
import {
  CACHED_AT_HEADER,
  DEFAULT_TIMEOUT_MS,
  FALLBACK_HEADER,
  ForecastError,
  fetchForecast,
  forecastUrl,
  parseForecast,
  retryAfterOf,
} from './openMeteo';
import type { SamplePoint } from './sample';

type Loc = (typeof fixture)[number];
const clone = (): Loc[] => JSON.parse(JSON.stringify(fixture)) as Loc[];

const { points } = ubMoron();

async function errorOf(p: Promise<unknown>): Promise<ForecastError> {
  try {
    await p;
  } catch (e) {
    if (e instanceof ForecastError) return e;
    throw e;
  }
  throw new Error('expected a ForecastError');
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('forecastUrl', () => {
  it('asks for every variable, unix time, m/s, 5 days, GMT', () => {
    const url = new URL(forecastUrl(points));
    expect(url.origin + url.pathname).toBe('https://api.open-meteo.com/v1/forecast');
    const q = url.searchParams;
    expect(q.get('latitude')!.split(',')).toHaveLength(12);
    expect(q.get('longitude')!.split(',')[11]).toBe('100.16');
    expect(q.get('hourly')).toBe(
      'temperature_2m,apparent_temperature,wind_speed_10m,wind_gusts_10m,wind_direction_10m,snowfall,precipitation,weather_code,visibility,snow_depth',
    );
    expect(q.get('timeformat')).toBe('unixtime');
    expect(q.get('wind_speed_unit')).toBe('ms');
    // From the last UTC midnight for 5 days: always 96 hours past the current hour.
    expect(q.get('forecast_days')).toBe('5');
    expect(q.get('timezone')).toBe('GMT');
  });

  it('rounds coordinates to 4 decimals', () => {
    const url = new URL(forecastUrl([{ lat: 47.918123456, lon: 106.91749999, distM: 0 }], 3));
    expect(url.searchParams.get('latitude')).toBe('47.9181');
    expect(url.searchParams.get('longitude')).toBe('106.9175');
    expect(url.searchParams.get('forecast_days')).toBe('3');
  });
});

describe('parseForecast', () => {
  it('parses the recorded response', () => {
    const f = parseForecast(fixture, points, 123);
    expect(f.source).toBe('open-meteo');
    expect(f.fetchedAt).toBe(123);
    expect(f.points).toHaveLength(12);
    expect(f.horizon).toBe(FIXTURE_HORIZON);
    const ub = f.points[0];
    // Keeps the requested route position; elevation is Open-Meteo's (90 m
    // elevation model) for that position.
    expect(ub.lat).toBe(47.918);
    expect(ub.distM).toBe(0);
    expect(ub.elevation).toBe(1298);
    expect(ub.hourly.time[0]).toBe(FIXTURE_T0);
    expect(ub.hourly.time).toHaveLength(96);
    expect(ub.hourly.temp[0]).toBe(fixture[0].hourly.temperature_2m[0]);
    expect(ub.hourly.gust[5]).toBe(fixture[0].hourly.wind_gusts_10m[5]);
    expect(ub.hourly.visibility[7]).toBe(fixture[0].hourly.visibility[7]);
    expect(ub.hourly.snowDepth[7]).toBe(fixture[0].hourly.snow_depth[7]);
    expect(f.points.map((p) => p.distM)).toEqual(points.map((p) => p.distM));
  });

  it('accepts a single-location object', () => {
    const f = parseForecast(fixture[3], [points[3]], 0);
    expect(f.points).toHaveLength(1);
    expect(f.points[0].elevation).toBe(1029);
    expect(f.horizon).toBe(FIXTURE_HORIZON);
  });

  it('keeps visibility and snow depth as null where the model has none', () => {
    const body = clone();
    (body[2].hourly.visibility as (number | null)[]) = body[2].hourly.visibility.map(() => null);
    (body[4].hourly.snow_depth as (number | null)[])[10] = null;
    const f = parseForecast(body, points, 0);
    expect(f.points[2].hourly.visibility.every((v) => v === null)).toBe(true);
    expect(f.points[4].hourly.snowDepth[10]).toBeNull();
    expect(f.points[4].hourly.snowDepth[11]).not.toBeNull();
    expect(f.horizon).toBe(FIXTURE_HORIZON);
  });

  it('treats a missing optional variable as all null', () => {
    const body = clone();
    delete (body[1].hourly as Partial<Loc['hourly']>).visibility;
    const f = parseForecast(body, points, 0);
    expect(f.points[1].hourly.visibility).toHaveLength(96);
    expect(f.points[1].hourly.visibility.every((v) => v === null)).toBe(true);
  });

  it('ends the horizon at the last hour every point has complete', () => {
    const body = clone();
    const temps = body[6].hourly.temperature_2m as (number | null)[];
    for (let i = 80; i < 96; i++) temps[i] = null;
    (body[9].hourly.wind_gusts_10m as (number | null)[])[90] = null;
    const f = parseForecast(body, points, 0);
    expect(f.horizon).toBe(FIXTURE_T0 + 79 * 3600);
    for (const p of f.points) {
      expect(p.hourly.time).toHaveLength(80);
      expect(p.hourly.temp).toHaveLength(80);
      expect(p.hourly.visibility).toHaveLength(80);
    }
  });

  it('rejects a response with no complete hour', () => {
    const body = clone();
    (body[0].hourly.weather_code as (number | null)[])[0] = null;
    expect(() => parseForecast(body, points, 0)).toThrow(ForecastError);
  });

  it('rejects shape problems as bad-response', () => {
    const cases: unknown[] = [
      fixture.slice(0, 11),
      { error: true, reason: 'Latitude must be in range of -90 to 90°. Given: 147.0.' },
      [...clone().slice(0, 11), { latitude: 1 }],
      'nope',
      null,
    ];
    const wrongUnit = clone();
    wrongUnit[0].hourly_units.wind_speed_10m = 'km/h';
    cases.push(wrongUnit);
    const notHourly = clone();
    notHourly[3].hourly.time[5] += 60;
    cases.push(notHourly);
    const shortVar = clone();
    shortVar[5].hourly.snowfall.pop();
    cases.push(shortVar);
    for (const body of cases) {
      let err: unknown;
      try {
        parseForecast(body, points, 0);
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(ForecastError);
      expect((err as ForecastError).kind).toBe('bad-response');
    }
  });
});


/* ------------------------------------------------------------------ */
/* fetchForecast: network, service worker copies, device cache          */
/* ------------------------------------------------------------------ */

const H = 3600;
/** 2026-12-06 20:10Z (04:10 in Улаанбаатар), on the fixture's UTC day. */
const NOW = FIXTURE_T0 + 20 * H + 600;
const HOUR_NOW = FIXTURE_T0 + 20 * H;

class MemoryStorage implements ForecastStorage {
  readonly map = new Map<string, string>();
  get length(): number {
    return this.map.size;
  }
  key(i: number): string | null {
    return [...this.map.keys()][i] ?? null;
  }
  getItem(k: string): string | null {
    return this.map.get(k) ?? null;
  }
  setItem(k: string, v: string): void {
    this.map.set(k, String(v));
  }
  removeItem(k: string): void {
    this.map.delete(k);
  }
}

/** A made-up but well-formed Open-Meteo location whose values depend on where it is. */
function synthLoc(lat: number, lon: number, t0: number, hours: number) {
  const time = Array.from({ length: hours }, (_, i) => t0 + i * H);
  const temp = time.map((_, i) => Math.round((-(lat - 40) * 3 - lon / 10 + Math.sin(i / 4)) * 10) / 10);
  const fill = (v: number) => time.map(() => v);
  return {
    latitude: lat,
    longitude: lon,
    elevation: Math.round(lat * 10 + lon),
    hourly_units: { time: 'unixtime', temperature_2m: '°C', wind_speed_10m: 'm/s', wind_gusts_10m: 'm/s' },
    hourly: {
      time,
      temperature_2m: temp,
      apparent_temperature: temp.map((t) => t - 5),
      wind_speed_10m: fill(3),
      wind_gusts_10m: fill(7),
      wind_direction_10m: fill(270),
      snowfall: fill(0),
      precipitation: fill(0),
      weather_code: fill(3),
      visibility: fill(24000),
      snow_depth: fill(0.05),
    },
  };
}

/** Fake Open-Meteo: answers any request with synthLoc for each requested location. */
function api(o: { t0?: number; hours?: number; status?: number; body?: string; headers?: Record<string, string> } = {}) {
  const calls: { lat: number[]; lon: number[] }[] = [];
  const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
    const u = new URL(String(input));
    const lat = u.searchParams.get('latitude')!.split(',').map(Number);
    const lon = u.searchParams.get('longitude')!.split(',').map(Number);
    calls.push({ lat, lon });
    const t0 = o.t0 ?? Math.floor(NOW / 86400) * 86400;
    const hours = o.hours ?? Number(u.searchParams.get('forecast_days')) * 24;
    const locs = lat.map((la, i) => synthLoc(la, lon[i], t0, hours));
    const body = o.body ?? JSON.stringify(locs.length === 1 ? locs[0] : locs);
    return new Response(body, { status: o.status ?? 200, headers: { 'content-type': 'application/json', ...o.headers } });
  });
  return { fetchImpl: fetchImpl as unknown as typeof fetch, calls, mock: fetchImpl };
}

function respond(body: string, status = 200, headers: Record<string, string> = {}): typeof fetch {
  return vi.fn(async () => new Response(body, { status, headers: { 'content-type': 'application/json', ...headers } }));
}

const base = { now: () => NOW, storage: null } as const;

function expectSeriesOf(p: ForecastPoint, lat: number, lon: number, from: number) {
  const ref = synthLoc(lat, lon, Math.floor(NOW / 86400) * 86400, 120);
  const skip = (from - ref.hourly.time[0]) / H;
  expect(p.hourly.temp.slice(0, 5)).toEqual(ref.hourly.temperature_2m.slice(skip, skip + 5));
  expect(p.elevation).toBe(ref.elevation);
}

describe('fetchForecast', () => {
  it('makes one request for all points and keeps the requested positions', async () => {
    const a = api();
    const f = await fetchForecast(points, { ...base, fetchImpl: a.fetchImpl });
    expect(a.mock).toHaveBeenCalledTimes(1);
    expect(a.mock.mock.calls[0][0]).toBe(forecastUrl(points));
    expect(f.points).toHaveLength(12);
    f.points.forEach((p, i) => {
      expect(p).toMatchObject({ lat: points[i].lat, lon: points[i].lon, distM: points[i].distM });
      expectSeriesOf(p, points[i].lat, points[i].lon, HOUR_NOW - H);
    });
    expect(f.fetchedAt).toBe(NOW);
    expect(f.fromCache).toBeUndefined();
    // Series start at the hour before now; the look-ahead is at least 96 hours.
    expect(f.points[0].hourly.time[0]).toBe(HOUR_NOW - H);
    expect(f.horizon).toBe(FIXTURE_T0 + 119 * H);
    expect(f.horizon - HOUR_NOW).toBeGreaterThanOrEqual(96 * H);
    for (const p of f.points) expect(p.hourly.time).toHaveLength((f.horizon - (HOUR_NOW - H)) / H + 1);
  });

  it('refuses an empty point list', async () => {
    await expect(fetchForecast([] as SamplePoint[])).rejects.toBeInstanceOf(RangeError);
  });

  it('rethrows an abort as the abort reason, not a ForecastError', async () => {
    const ctrl = new AbortController();
    const fetchImpl = vi.fn(
      (_url: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal!.reason));
        }),
    );
    const p = fetchForecast(points, { ...base, fetchImpl, signal: ctrl.signal });
    ctrl.abort();
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
    await expect(fetchForecast(points, { ...base, fetchImpl, signal: ctrl.signal })).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('fetchForecast errors', () => {
  it('reports a failed request as no answer (timeout) while the browser says it is online', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    const err = await errorOf(fetchForecast(points, { ...base, fetchImpl }));
    expect(err.kind).toBe('timeout');
    expect(err.cause).toBeInstanceOf(TypeError);
  });

  it('reports offline when the browser says so, after letting the service worker try', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    const fetchImpl = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    expect((await errorOf(fetchForecast(points, { ...base, fetchImpl }))).kind).toBe('offline');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('gives up after the timeout (25 s by default) as timeout', async () => {
    expect(DEFAULT_TIMEOUT_MS).toBe(25000);
    vi.useFakeTimers();
    const fetchImpl = vi.fn(
      (_url: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        }),
    );
    const p = errorOf(fetchForecast(points, { ...base, fetchImpl, timeoutMs: 5000 }));
    await vi.advanceTimersByTimeAsync(5001);
    const err = await p;
    expect(err.kind).toBe('timeout');
    expect(err.message).toContain('5 s');
  });

  it('maps 429 to rate-limited with the wait from Retry-After and the quota from the reason (recorded answer)', async () => {
    const body = JSON.stringify({ error: true, reason: 'Hourly API request limit exceeded. Please try again in the next hour.' });
    const err = await errorOf(fetchForecast(points, { ...base, fetchImpl: respond(body, 429, { 'Retry-After': '1260' }) }));
    expect(err.kind).toBe('rate-limited');
    expect(err.status).toBe(429);
    expect(err.retryAfterS).toBe(1260);
    expect(err.limit).toBe('hourly');
    expect(err.message).toContain('Hourly API request limit exceeded');
  });

  it('reads the wait from an HTTP date or X-RateLimit-Reset, and invents none', async () => {
    const date = new Date((NOW + 90) * 1000).toUTCString();
    const minutely = JSON.stringify({ error: true, reason: 'Minutely API request limit exceeded. Please try again in one minute.' });
    const e1 = await errorOf(fetchForecast(points, { ...base, fetchImpl: respond(minutely, 429, { 'Retry-After': date }) }));
    expect(e1.retryAfterS).toBe(90);
    expect(e1.limit).toBe('minutely');
    const e2 = await errorOf(fetchForecast(points, { ...base, fetchImpl: respond('', 429, { 'X-RateLimit-Reset': String(NOW + 45) }) }));
    expect(e2.retryAfterS).toBe(45);
    expect(e2.limit).toBeUndefined();
    const daily = JSON.stringify({ error: true, reason: 'Daily API request limit exceeded. Please try again tomorrow.' });
    const e3 = await errorOf(fetchForecast(points, { ...base, fetchImpl: respond(daily, 429) }));
    expect(e3.retryAfterS).toBeUndefined();
    expect(e3.limit).toBe('daily');
    expect(retryAfterOf(new Headers({ 'retry-after': 'soon' }), NOW)).toBeUndefined();
    expect(retryAfterOf(new Headers({ 'x-ratelimit-reset': String(NOW - 5) }), NOW)).toBeUndefined();
  });

  it('maps 5xx to server', async () => {
    const err = await errorOf(fetchForecast(points, { ...base, fetchImpl: respond('<html>Bad Gateway</html>', 502) }));
    expect(err.kind).toBe('server');
    expect(err.status).toBe(502);
  });

  it('maps 400 to bad-response with the API reason (recorded body)', async () => {
    const body = '{"error":true,"reason":"Parameter \'latitude\' and \'longitude\' must have the same number of elements"}';
    const err = await errorOf(fetchForecast(points, { ...base, fetchImpl: respond(body, 400) }));
    expect(err.kind).toBe('bad-response');
    expect(err.message).toContain("Parameter 'latitude' and 'longitude' must have the same number of elements");
  });

  it('maps invalid JSON to bad-response', async () => {
    const err = await errorOf(fetchForecast(points, { ...base, fetchImpl: respond('{"latitude": 47.9') }));
    expect(err.kind).toBe('bad-response');
  });
});

describe('fetchForecast and the service worker copy', () => {
  it('takes the time the copy was fetched from x-zamch-cached-at and marks it fromCache', async () => {
    const a = api({ headers: { [CACHED_AT_HEADER]: String(NOW - 2 * H), [FALLBACK_HEADER]: 'rate-limited' } });
    const f = await fetchForecast(points, { ...base, fetchImpl: a.fetchImpl });
    expect(f.fetchedAt).toBe(NOW - 2 * H);
    expect(f.fromCache).toBe(true);
    expect(f.fallbackReason).toBe('rate-limited');
  });

  it("words the worker's 'offline' by what the browser says", async () => {
    const headers = { [CACHED_AT_HEADER]: String(NOW - H), [FALLBACK_HEADER]: 'offline' };
    expect((await fetchForecast(points, { ...base, fetchImpl: api({ headers }).fetchImpl })).fallbackReason).toBe('timeout');
    vi.stubGlobal('navigator', { onLine: false });
    expect((await fetchForecast(points, { ...base, fetchImpl: api({ headers }).fetchImpl })).fallbackReason).toBe('offline');
  });

  it('refuses a copy older than 6 hours (an older worker may still serve one) and an unreadable stamp', async () => {
    const old = api({ headers: { [CACHED_AT_HEADER]: String(NOW - 7 * H) } });
    expect((await errorOf(fetchForecast(points, { ...base, fetchImpl: old.fetchImpl }))).kind).toBe('timeout');
    const junk = api({ headers: { [CACHED_AT_HEADER]: 'yesterday' } });
    expect((await errorOf(fetchForecast(points, { ...base, fetchImpl: junk.fetchImpl }))).kind).toBe('bad-response');
  });

  it('keeps a worker copy on the device with its own time, so it is not taken for a fresh one', async () => {
    const storage = new MemoryStorage();
    const sw = api({ headers: { [CACHED_AT_HEADER]: String(NOW - 2 * H) } });
    await fetchForecast(points, { now: () => NOW, storage, fetchImpl: sw.fetchImpl });
    expect(readCell(storage, cellKey(points[0].lat, points[0].lon))!.fetchedAt).toBe(NOW - 2 * H);
    const net = api();
    const f = await fetchForecast(points, { now: () => NOW, storage, fetchImpl: net.fetchImpl });
    expect(net.calls).toHaveLength(1);
    expect(f.fetchedAt).toBe(NOW);
    expect(f.fromCache).toBeUndefined();
  });
});

describe('fetchForecast device cache', () => {
  it('reuses a cell for an hour: planning the same trip again costs no request', async () => {
    const storage = new MemoryStorage();
    const a = api();
    const first = await fetchForecast(points, { now: () => NOW, storage, fetchImpl: a.fetchImpl });
    const again = await fetchForecast(points, { now: () => NOW + 1800, storage, fetchImpl: a.fetchImpl });
    expect(a.calls).toHaveLength(1);
    expect(again.points).toEqual(first.points);
    expect(again.fetchedAt).toBe(NOW);
    expect(again.fromCache).toBeUndefined();
    // Works offline too, while the copy is fresh.
    vi.stubGlobal('navigator', { onLine: false });
    await fetchForecast(points, { now: () => NOW + 1800, storage, fetchImpl: a.fetchImpl });
    expect(a.calls).toHaveLength(1);
    vi.unstubAllGlobals();
    // An hour later it asks again.
    await fetchForecast(points, { now: () => NOW + 3601, storage, fetchImpl: a.fetchImpl });
    expect(a.calls).toHaveLength(2);
  });

  it('asks only for the cells it does not have', async () => {
    const storage = new MemoryStorage();
    const a = api();
    await fetchForecast(points.slice(0, 6), { now: () => NOW, storage, fetchImpl: a.fetchImpl });
    const f = await fetchForecast(points, { now: () => NOW + 600, storage, fetchImpl: a.fetchImpl });
    expect(a.calls).toHaveLength(2);
    expect(a.calls[1].lat).toEqual(points.slice(6).map((p) => p.lat));
    expect(f.points).toHaveLength(12);
    f.points.forEach((p, i) => expectSeriesOf(p, points[i].lat, points[i].lon, f.points[0].hourly.time[0]));
    // One time axis for all; fetchedAt is the older part's.
    for (const p of f.points) expect(p.hourly.time).toBe(f.points[0].hourly.time);
    expect(f.fetchedAt).toBe(NOW);
  });

  it('asks once for two points in the same cell and gives both its forecast', async () => {
    const pts: SamplePoint[] = [
      { lat: 47.91, lon: 106.91, distM: 0 },
      { lat: 47.92, lon: 106.92, distM: 1500 },
    ];
    const a = api();
    const f = await fetchForecast(pts, { ...base, fetchImpl: a.fetchImpl });
    expect(a.calls[0].lat).toEqual([47.91]);
    expect(f.points.map((p) => p.distM)).toEqual([0, 1500]);
    // The second point carries the location the forecast is for.
    expect(f.points[1]).toMatchObject({ lat: 47.91, lon: 106.91 });
    expect(f.points[1].hourly.temp).toEqual(f.points[0].hourly.temp);
  });

  it('reuses a cell for a nearby point of another route, with the location it was fetched for', async () => {
    const storage = new MemoryStorage();
    const a = api();
    await fetchForecast([{ lat: 47.91, lon: 106.91, distM: 0 }], { now: () => NOW, storage, fetchImpl: a.fetchImpl });
    const f = await fetchForecast([{ lat: 47.95, lon: 106.98, distM: 0 }], { now: () => NOW, storage, fetchImpl: a.fetchImpl });
    expect(a.calls).toHaveLength(1);
    expect(f.points[0]).toMatchObject({ lat: 47.91, lon: 106.91, distM: 0 });
  });

  it('asks for a named stop at its own coordinates, never answers it with its cell, and reuses it by place', async () => {
    const storage = new MemoryStorage();
    const a = api();
    // A route point and a town in the same 0.1° cell, 4 km apart.
    const sample: SamplePoint = { lat: 48.81, lon: 103.51, distM: 300_000 };
    const town: SamplePoint = { lat: 48.8124, lon: 103.5345, distM: 302_000, stopId: 'n123' };
    expect(cellKey(sample.lat, sample.lon)).toBe(cellKey(town.lat, town.lon));
    const f = await fetchForecast([sample, town], { now: () => NOW, storage, fetchImpl: a.fetchImpl });
    expect(a.calls[0].lat).toEqual([48.81, 48.8124]);
    expect(f.points[1]).toMatchObject({ lat: 48.8124, lon: 103.5345, distM: 302_000, stopId: 'n123' });
    expect(f.points[0].stopId).toBeUndefined();
    expectSeriesOf(f.points[1], town.lat, town.lon, HOUR_NOW - H);
    // Another route through the same town: no request for it, and the cell copy never stands in for it.
    const g = await fetchForecast([{ ...town, distM: 5000 }], { now: () => NOW + 600, storage, fetchImpl: a.fetchImpl });
    expect(a.calls).toHaveLength(1);
    expect(g.points[0]).toMatchObject({ lat: 48.8124, lon: 103.5345, stopId: 'n123' });
    const other: SamplePoint = { lat: 48.83, lon: 103.55, distM: 0, stopId: 'n9' };
    await fetchForecast([other], { now: () => NOW + 600, storage, fetchImpl: a.fetchImpl });
    expect(a.calls[1].lat).toEqual([48.83]);
  });

  it('does not reuse a copy that would cut the look-ahead short', async () => {
    const storage = new MemoryStorage();
    const short = api({ hours: 80 });
    const f = await fetchForecast(points, { now: () => NOW, storage, fetchImpl: short.fetchImpl });
    expect(f.horizon).toBe(FIXTURE_T0 + 79 * H);
    const full = api();
    await fetchForecast(points, { now: () => NOW + 60, storage, fetchImpl: full.fetchImpl });
    expect(full.calls).toHaveLength(1);
    // After UTC midnight a new request reaches a day further, so a copy
    // fetched 40 minutes earlier, before midnight, is not reused.
    const late = new MemoryStorage();
    const midnight = FIXTURE_T0 + 24 * H;
    await fetchForecast(points, { now: () => midnight - 30 * 60, storage: late, fetchImpl: full.fetchImpl });
    const next = api({ t0: midnight });
    const f2 = await fetchForecast(points, { now: () => midnight + 10 * 60, storage: late, fetchImpl: next.fetchImpl });
    expect(next.calls).toHaveLength(1);
    expect(f2.horizon).toBe(midnight + 119 * H);
  });

  it('falls back to copies up to 6 hours old when the request fails, and says so', async () => {
    const storage = new MemoryStorage();
    await fetchForecast(points, { now: () => NOW, storage, fetchImpl: api().fetchImpl });
    const limited = respond(JSON.stringify({ error: true, reason: 'Hourly API request limit exceeded.' }), 429);
    const f = await fetchForecast(points, { now: () => NOW + 2 * H, storage, fetchImpl: limited });
    expect(f.fromCache).toBe(true);
    expect(f.fallbackReason).toBe('rate-limited');
    expect(f.fetchedAt).toBe(NOW);
    expect(f.points[0].hourly.time[0]).toBe(HOUR_NOW + H);
    const down = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    expect((await fetchForecast(points, { now: () => NOW + 5 * H, storage, fetchImpl: down })).fallbackReason).toBe('timeout');
    // Too old: the error stands.
    expect((await errorOf(fetchForecast(points, { now: () => NOW + 6 * H, storage, fetchImpl: limited }))).kind).toBe(
      'rate-limited',
    );
  });

  it('does not hide an unreadable answer behind a cached copy', async () => {
    const storage = new MemoryStorage();
    await fetchForecast(points, { now: () => NOW, storage, fetchImpl: api().fetchImpl });
    const err = await errorOf(fetchForecast(points, { now: () => NOW + 2 * H, storage, fetchImpl: respond('nope') }));
    expect(err.kind).toBe('bad-response');
  });

  it('works when storage is full, broken or unavailable', async () => {
    const full = new MemoryStorage();
    full.setItem = () => {
      throw new DOMException('full', 'QuotaExceededError');
    };
    const broken = {
      get length(): number {
        throw new Error('denied');
      },
      key: () => {
        throw new Error('denied');
      },
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
      removeItem: () => {
        throw new Error('denied');
      },
    } satisfies ForecastStorage;
    for (const storage of [full, broken, null]) {
      const f = await fetchForecast(points, { now: () => NOW, storage, fetchImpl: api().fetchImpl });
      expect(f.points).toHaveLength(12);
    }
  });

  it('ignores and removes an unreadable entry', async () => {
    const storage = new MemoryStorage();
    const key = CACHE_KEY_PREFIX + cellKey(points[0].lat, points[0].lon);
    storage.setItem(key, '{"t":123,"broken":');
    const a = api();
    await fetchForecast(points.slice(0, 1), { now: () => NOW, storage, fetchImpl: a.fetchImpl });
    expect(a.calls).toHaveLength(1);
    expect(readCell(storage, cellKey(points[0].lat, points[0].lon))!.fetchedAt).toBe(NOW);
  });
});

const cell = (fetchedAt: number): CellForecast => ({
  fetchedAt,
  lat: 47.9,
  lon: 106.9,
  elevation: 1300,
  t0: HOUR_NOW,
  series: {
    temp: [-20],
    feels: [-25],
    wind: [3],
    gust: [7],
    windDir: [270],
    snowfall: [0],
    precip: [0],
    code: [3],
    visibility: [null],
    snowDepth: [0.05],
  },
});

describe('device cache housekeeping', () => {
  it('drops entries older than 6 hours and keeps at most CACHE_MAX_ENTRIES, oldest out first', () => {
    const storage = new MemoryStorage();
    storage.setItem('zamch.theme', 'dark');
    writeCells(storage, new Map([['old', cell(NOW - CACHE_STALE_S - 1)]]), NOW - 2);
    expect(readCell(storage, 'old')).not.toBeNull();
    const many = new Map<string, CellForecast>();
    for (let i = 0; i < CACHE_MAX_ENTRIES; i++) many.set(`c${i}`, cell(NOW - CACHE_MAX_ENTRIES + i));
    writeCells(storage, many, NOW);
    expect(readCell(storage, 'old')).toBeNull();
    writeCells(storage, new Map([['new', cell(NOW)]]), NOW);
    const ours = [...storage.map.keys()].filter((k) => k.startsWith(CACHE_KEY_PREFIX));
    expect(ours).toHaveLength(CACHE_MAX_ENTRIES);
    expect(readCell(storage, 'c0')).toBeNull();
    expect(readCell(storage, 'c1')).not.toBeNull();
    expect(readCell(storage, 'new')).toEqual(cell(NOW));
    // Other keys are left alone.
    expect(storage.getItem('zamch.theme')).toBe('dark');
    // Entries are small: about 6 KB for a 5-day cell.
    const big = synthLoc(47.9, 106.9, HOUR_NOW, 100).hourly;
    const entry = { ...cell(NOW), series: { ...cell(NOW).series, temp: big.temperature_2m, feels: big.apparent_temperature } };
    expect(JSON.stringify(entry).length).toBeLessThan(8000);
  });

  it('puts 0.1° cells on whole tenths', () => {
    expect(cellKey(47.9, 106.9)).toBe('479_1069');
    expect(cellKey(47.99, 106.99)).toBe('479_1069');
    expect(cellKey(48.0, 107.0)).toBe('480_1070');
    expect(cellKey(49.64, 100.16)).toBe('496_1001');
  });
});
