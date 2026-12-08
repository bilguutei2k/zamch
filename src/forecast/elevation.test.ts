import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeRoute, ubMoron } from './__fixtures__/route';
import type { ForecastStorage } from './cache';
import {
  ELEVATION_BATCH,
  ELEVATION_CACHE_MAX,
  ELEVATION_KEY_PREFIX,
  ELEVATION_MAX_POINTS,
  ELEVATION_SPACING_M,
  OPEN_METEO_ELEVATION_URL,
  clearElevationMemory,
  fetchElevationProfile,
} from './elevation';
import { ForecastError } from './openMeteo';
import { positionAt } from './sample';

const { route } = ubMoron();
const total = route.cumDistM[route.cumDistM.length - 1];
const NOW = 1796600000;

class MemoryStorage implements ForecastStorage {
  map = new Map<string, string>();
  get length() {
    return this.map.size;
  }
  key(i: number) {
    return [...this.map.keys()][i] ?? null;
  }
  getItem(k: string) {
    return this.map.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.map.set(k, v);
  }
  removeItem(k: string) {
    this.map.delete(k);
  }
}

/** A made-up but deterministic height for a coordinate. */
const height = (lat: number, lon: number) => Math.round(1000 + lat * 7 + lon * 3);

/** Fake elevation API: one height per requested coordinate. */
function api(o: { status?: number; body?: string; fail?: number } = {}) {
  const calls: { lat: number[]; lon: number[] }[] = [];
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const u = new URL(String(input));
    expect(u.origin + u.pathname).toBe(OPEN_METEO_ELEVATION_URL);
    const lat = u.searchParams.get('latitude')!.split(',').map(Number);
    const lon = u.searchParams.get('longitude')!.split(',').map(Number);
    calls.push({ lat, lon });
    if (o.fail === calls.length) {
      // Hangs until aborted.
      await new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError'))));
    }
    const body = o.body ?? JSON.stringify({ elevation: lat.map((la, i) => height(la, lon[i])) });
    return new Response(body, { status: o.status ?? 200, headers: { 'content-type': 'application/json' } });
  });
  return { fetchImpl: fetchImpl as unknown as typeof fetch, calls, mock: fetchImpl };
}

const pass = (id: string, distM: number) => {
  const p = positionAt(route, distM);
  // The pass itself lies a little off the line between two route points.
  return { id, distM, lat: p.lat + 0.004, lon: p.lon };
};

beforeEach(() => clearElevationMemory());
afterEach(() => vi.unstubAllGlobals());

/** The kind of ForecastError a profile request rejects with. */
async function kind(fetchImpl: typeof fetch): Promise<string> {
  clearElevationMemory();
  try {
    await fetchElevationProfile(route, [], { fetchImpl, storage: null, now: () => NOW });
  } catch (e) {
    expect(e).toBeInstanceOf(ForecastError);
    return (e as ForecastError).kind;
  }
  throw new Error('expected a rejection');
}

describe('fetchElevationProfile', () => {
  it('samples about every 4 km, both ends included, plus each pass at its own coordinates', async () => {
    const a = api();
    const passes = [pass('p2', 400_000), pass('p1', 122_000)];
    const prof = await fetchElevationProfile(route, passes, { fetchImpl: a.fetchImpl, storage: null, now: () => NOW });
    const n = Math.ceil(total / ELEVATION_SPACING_M) + 1;
    expect(prof.distM).toHaveLength(n);
    expect(prof.elevation).toHaveLength(n);
    expect(prof.distM[0]).toBe(0);
    expect(prof.distM[n - 1]).toBe(total);
    expect(prof.spacingM).toBeCloseTo(total / (n - 1), 6);
    expect(prof.spacingM).toBeLessThanOrEqual(ELEVATION_SPACING_M);
    // Two requests (≤ 100 coordinates each), together holding every point once.
    expect(a.calls).toHaveLength(Math.ceil((n + 2) / ELEVATION_BATCH));
    for (const c of a.calls) expect(c.lat.length).toBeLessThanOrEqual(ELEVATION_BATCH);
    const lats = a.calls.flatMap((c) => c.lat);
    const lons = a.calls.flatMap((c) => c.lon);
    expect(lats).toHaveLength(n + 2);
    prof.distM.forEach((d, i) => {
      const p = positionAt(route, d);
      expect(lats[i]).toBeCloseTo(p.lat, 4);
      expect(prof.elevation[i]).toBe(height(lats[i], lons[i]));
    });
    // Passes sorted by distance, each with the height at its own coordinates.
    expect(prof.passes.map((p) => p.id)).toEqual(['p1', 'p2']);
    const p1 = passes[1];
    expect(prof.passes[0]).toEqual({ id: 'p1', distM: 122_000, elevation: height(Math.round(p1.lat * 1e4) / 1e4, Math.round(p1.lon * 1e4) / 1e4) });
  });

  it('spreads at most 200 points over a long route', async () => {
    const long = makeRoute([
      [47.918, 106.917],
      [46.26, 102.78],
      [46.37, 96.26],
      [48.0, 91.64],
    ]).route;
    const a = api();
    const prof = await fetchElevationProfile(long, [], { fetchImpl: a.fetchImpl, storage: null });
    expect(prof.distM).toHaveLength(ELEVATION_MAX_POINTS);
    expect(prof.spacingM).toBeGreaterThan(ELEVATION_SPACING_M);
    expect(a.calls.map((c) => c.lat.length)).toEqual([100, 100]);
  });

  it('keeps a profile on the device and never fetches the same route twice', async () => {
    const storage = new MemoryStorage();
    const a = api();
    const passes = [pass('p1', 122_000)];
    const first = await fetchElevationProfile(route, passes, { fetchImpl: a.fetchImpl, storage, now: () => NOW });
    const calls = a.calls.length;
    // In memory…
    expect(await fetchElevationProfile(route, passes, { fetchImpl: a.fetchImpl, storage })).toEqual(first);
    // …and on the device, after a reload.
    clearElevationMemory();
    expect(await fetchElevationProfile(route, passes, { fetchImpl: a.fetchImpl, storage })).toEqual(first);
    expect(a.calls).toHaveLength(calls);
    // Another pass list is another request.
    await fetchElevationProfile(route, [], { fetchImpl: a.fetchImpl, storage });
    expect(a.calls.length).toBeGreaterThan(calls);
  });

  it(`keeps the last ${ELEVATION_CACHE_MAX} routes on the device`, async () => {
    const storage = new MemoryStorage();
    storage.setItem('zamch.theme', 'dark');
    const a = api();
    for (let i = 0; i < ELEVATION_CACHE_MAX + 3; i++) {
      const r = makeRoute([[47.9, 106.9 + i * 0.01], [47.95, 107.2]]).route;
      await fetchElevationProfile(r, [], { fetchImpl: a.fetchImpl, storage, now: () => NOW + i });
    }
    const ours = [...storage.map.keys()].filter((k) => k.startsWith(ELEVATION_KEY_PREFIX));
    expect(ours).toHaveLength(ELEVATION_CACHE_MAX);
    expect(storage.getItem('zamch.theme')).toBe('dark');
  });

  it('works when storage is broken', async () => {
    const broken: ForecastStorage = {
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
    };
    const a = api();
    const prof = await fetchElevationProfile(route, [], { fetchImpl: a.fetchImpl, storage: broken });
    expect(prof.elevation.length).toBeGreaterThan(100);
  });

  it('rejects with the forecast error kinds', async () => {
    expect(await kind(api({ status: 429, body: '{"error":true,"reason":"Minutely API request limit exceeded."}' }).fetchImpl)).toBe(
      'rate-limited',
    );
    expect(await kind(api({ status: 502, body: 'Bad gateway' }).fetchImpl)).toBe('server');
    expect(await kind(api({ status: 400, body: '{"error":true,"reason":"Latitude must be in range"}' }).fetchImpl)).toBe('bad-response');
    expect(await kind(api({ body: '{"elevation":[1,2]}' }).fetchImpl)).toBe('bad-response');
    expect(await kind(api({ body: 'not json' }).fetchImpl)).toBe('bad-response');
    const withNull = (async (input: RequestInfo | URL) => {
      const n = new URL(String(input)).searchParams.get('latitude')!.split(',').length;
      return new Response(JSON.stringify({ elevation: Array.from({ length: n }, (_, i) => (i === 3 ? null : 1000)) }));
    }) as typeof fetch;
    expect(await kind(withNull)).toBe('bad-response');
    const down = (async () => {
      throw new TypeError('Failed to fetch');
    }) as typeof fetch;
    expect(await kind(down)).toBe('timeout');
    vi.stubGlobal('navigator', { onLine: false });
    expect(await kind(down)).toBe('offline');
  });

  it('cancels the other request when one fails, and passes an abort through as it is', async () => {
    // The second batch hangs; the first fails: the whole call rejects with the first failure at once.
    let n = 0;
    const mixed = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      n++;
      if (n === 1) return new Response('Bad gateway', { status: 502 });
      return new Promise<Response>((_, reject) =>
        init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError'))),
      );
    }) as typeof fetch;
    await expect(fetchElevationProfile(route, [], { fetchImpl: mixed, storage: null })).rejects.toMatchObject({ kind: 'server' });

    const ctrl = new AbortController();
    const a = api({ fail: 1 });
    const p = fetchElevationProfile(route, [], { fetchImpl: a.fetchImpl, storage: null, signal: ctrl.signal });
    const reason = new DOMException('Gone', 'AbortError');
    ctrl.abort(reason);
    await expect(p).rejects.toBe(reason);
    await expect(fetchElevationProfile(route, [], { fetchImpl: a.fetchImpl, signal: ctrl.signal })).rejects.toBe(reason);
  });
});
