import { afterEach, describe, expect, it, vi } from 'vitest';
import { FIXTURE_HORIZON, FIXTURE_T0, ubMoron } from './__fixtures__/route';
import fixture from './__fixtures__/open-meteo-ub-moron.json';
import { ForecastError, fetchForecast, forecastUrl, parseForecast } from './openMeteo';
import type { SamplePoint } from './sample';

type Loc = (typeof fixture)[number];
const clone = (): Loc[] => JSON.parse(JSON.stringify(fixture)) as Loc[];

const { points } = ubMoron();

function respond(body: string, status = 200): typeof fetch {
  return vi.fn(async () => new Response(body, { status, headers: { 'content-type': 'application/json' } }));
}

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
  it('asks for every variable, unix time, m/s, 4 days, GMT', () => {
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
    expect(q.get('forecast_days')).toBe('4');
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
    // Keeps the requested route position; elevation is the model cell's.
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

describe('fetchForecast', () => {
  it('makes one request and parses it', async () => {
    const fetchImpl = respond(JSON.stringify(fixture));
    const f = await fetchForecast(points, { fetchImpl });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(vi.mocked(fetchImpl).mock.calls[0][0]).toBe(forecastUrl(points));
    expect(f.points).toHaveLength(12);
    expect(Math.abs(f.fetchedAt - Date.now() / 1000)).toBeLessThan(5);
  });

  it('maps a network failure to offline', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    const err = await errorOf(fetchForecast(points, { fetchImpl }));
    expect(err.kind).toBe('offline');
    expect(err.cause).toBeInstanceOf(TypeError);
  });

  it('reports offline without a request when the browser says so', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    const fetchImpl = respond(JSON.stringify(fixture));
    expect((await errorOf(fetchForecast(points, { fetchImpl }))).kind).toBe('offline');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('maps 429 to rate-limited with the reason', async () => {
    const body = JSON.stringify({ error: true, reason: 'Minutely API request limit exceeded. Please try again in one minute.' });
    const err = await errorOf(fetchForecast(points, { fetchImpl: respond(body, 429) }));
    expect(err.kind).toBe('rate-limited');
    expect(err.status).toBe(429);
    expect(err.message).toContain('Minutely API request limit exceeded');
  });

  it('maps 5xx to server', async () => {
    const err = await errorOf(fetchForecast(points, { fetchImpl: respond('<html>Bad Gateway</html>', 502) }));
    expect(err.kind).toBe('server');
    expect(err.status).toBe(502);
  });

  it('maps 400 to bad-response with the API reason (recorded body)', async () => {
    const body = '{"error":true,"reason":"Parameter \'latitude\' and \'longitude\' must have the same number of elements"}';
    const err = await errorOf(fetchForecast(points, { fetchImpl: respond(body, 400) }));
    expect(err.kind).toBe('bad-response');
    expect(err.message).toContain("Parameter 'latitude' and 'longitude' must have the same number of elements");
  });

  it('maps invalid JSON to bad-response', async () => {
    const err = await errorOf(fetchForecast(points, { fetchImpl: respond('{"latitude": 47.9') }));
    expect(err.kind).toBe('bad-response');
  });

  it('rethrows an abort as the abort reason, not a ForecastError', async () => {
    const ctrl = new AbortController();
    const fetchImpl = vi.fn(
      (_url: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal!.reason));
        }),
    );
    const p = fetchForecast(points, { fetchImpl, signal: ctrl.signal });
    ctrl.abort();
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
    await expect(fetchForecast(points, { fetchImpl, signal: ctrl.signal })).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('gives up after the timeout as offline', async () => {
    vi.useFakeTimers();
    const fetchImpl = vi.fn(
      (_url: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        }),
    );
    const p = errorOf(fetchForecast(points, { fetchImpl, timeoutMs: 5000 }));
    await vi.advanceTimersByTimeAsync(5001);
    const err = await p;
    expect(err.kind).toBe('offline');
    expect(err.message).toContain('5 s');
  });

  it('refuses an empty point list', async () => {
    await expect(fetchForecast([] as SamplePoint[])).rejects.toBeInstanceOf(RangeError);
  });
});
