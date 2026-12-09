import { describe, expect, it, vi } from 'vitest';
import type {
  AlongItem,
  DataMeta,
  DepartureOption,
  Forecast,
  FuelStation,
  LoadProgress,
  Place,
  RoadLines,
  Route,
  RouteResult,
  Router,
} from '../../contracts';
import type { PlannedTrip } from '../../forecast';
import { PlannerController, type PlannerDeps, type PlanTripInput } from './controller';
import { PlaceIndex } from '../../places/search';
import type { PlanInputs } from './url';
import { placeSubtitle } from '../../lib/format';

/* Test doubles. Values are fixtures for exercising the state machine only. */

const place = (id: string, name: string, lat: number, lon: number, kind: Place['kind'] = 'town'): Place => ({
  id,
  name,
  kind,
  lat,
  lon,
  rank: 1,
  node: 0,
  snapM: 0,
  aimag: 'Төв',
});

const UB = place('n1', 'Улаанбаатар', 47.92, 106.92, 'capital');
const MORON = place('n2', 'Мөрөн', 49.64, 100.16, 'aimag');
const DARKHAN = place('n3', 'Дархан', 49.47, 105.97, 'aimag');

const fakeRoute = (distanceM: number): Route => ({
  profile: 'fastest',
  distanceM,
  durationS: distanceM / 20,
  coords: new Float64Array([106.92, 47.92, 100.16, 49.64]),
  cumDistM: new Float64Array([0, distanceM]),
  cumTimeS: new Float64Array([0, distanceM / 20]),
  segments: [],
  surfaceM: { paved: distanceM, unpaved: 0, unknown: 0 },
  snap: { fromM: 0, toM: 0 },
  bbox: [100.16, 47.92, 106.92, 49.64],
});

const META = { files: { graph: { bytes: 2_000_000 } } } as unknown as DataMeta;

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

class FakeRouter implements Router {
  loadCalls = 0;
  loadResult = deferred<DataMeta>();
  progress?: (p: LoadProgress) => void;
  routeResults: RouteResult[] = [];
  routeCalls: string[] = [];
  load(onProgress?: (p: LoadProgress) => void) {
    this.loadCalls++;
    this.progress = onProgress;
    return this.loadResult.promise;
  }
  async route(from: { lat: number }, to: { lat: number }) {
    this.routeCalls.push(`${from.lat}->${to.lat}`);
    return this.routeResults.shift() ?? { ok: true as const, route: fakeRoute(600_000) };
  }
  async placesAlong(): Promise<AlongItem<Place>[]> {
    return [
      { item: DARKHAN, distM: 200_000, offsetM: 500 },
      { item: UB, distM: 100, offsetM: 0 },
    ];
  }
  async fuelAlong(): Promise<AlongItem<FuelStation>[]> {
    return [];
  }
  async roads(): Promise<RoadLines> {
    return {
      roadClass: new Uint8Array(0),
      surface: new Uint8Array(0),
      offsets: new Uint32Array([0]),
      coords: new Float32Array(0),
    };
  }
}

function setup(over: Partial<PlannerDeps> = {}) {
  const router = new FakeRouter();
  const forecasts: { resolve: (f: Forecast) => void; reject: (e: unknown) => void; signal: AbortSignal }[] = [];
  const plans: PlanTripInput[] = [];
  const announced: string[] = [];
  const deferredWork: (() => void)[] = [];
  const index = {
    all: [UB, MORON, DARKHAN],
    byId: (id: string) => [UB, MORON, DARKHAN].find((p) => p.id === id),
    search: () => [],
    nearest: () => DARKHAN,
  };
  const deps: PlannerDeps = {
    loadPlaces: async () => index,
    loadMeta: async () => META,
    router: () => router,
    resetRouter: vi.fn(),
    samplePoints: () => [{ lat: 1, lon: 2, distM: 0 }],
    fetchForecast: (_p, { signal }) =>
      new Promise<Forecast>((resolve, reject) => {
        forecasts.push({ resolve, reject, signal });
        signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
      }),
    planTrip: (input) => {
      plans.push(input);
      return { departure: input.departure, arrival: input.departure + 1, coldest: null, windiest: null } as PlannedTrip;
    },
    rankDepartures: () => [{ departure: 1, score: 0 } as DepartureOption],
    bestDepartures: (o) => o.slice(0, 1),
    now: () => 1_796_000_000,
    announce: (m) => announced.push(m),
    saveRecent: vi.fn(),
    defer: (fn) => deferredWork.push(fn),
    isOnline: () => true,
    ...over,
  };
  const c = new PlannerController(deps);
  return { c, router, forecasts, plans, announced, deferredWork, deps };
}

const inputs = (a: string | null, b: string | null, t: number | null = null): PlanInputs => ({
  a: a ? { kind: 'place', id: a } : null,
  b: b ? { kind: 'place', id: b } : null,
  t,
  p: 'fastest',
});

const flush = () => new Promise((r) => setTimeout(r, 0));

const pt = (lat: number, lon: number) => ({ kind: 'point' as const, lat, lon });

/** [label, sublabel, plainLabel] of both ends. */
function ends(c: PlannerController) {
  const { from, to } = c.getState();
  return [from, to].map((e) => (e.status === 'ok' ? [e.endpoint.label, e.endpoint.sublabel, e.endpoint.plainLabel] : e.status));
}

/** The whole hour at or before t. */
const hour = (t: number) => Math.floor(t / 3600) * 3600;

describe('PlannerController', () => {
  it('waits for places, then downloads the graph, routes, and fetches the forecast', async () => {
    const { c, router, forecasts, plans, announced, deferredWork } = setup();
    c.setInputs(inputs('n1', 'n2'));
    expect(c.getState().from.status).toBe('pending');
    c.start();
    await flush();
    expect(c.getState().places).toBe('ready');
    expect(c.getState().route.status).toBe('waiting');
    expect(c.getState().graph).toEqual({ status: 'loading', loaded: 0, total: null, phase: 'download' });

    router.progress?.({ loadedBytes: 1_000_000, totalBytes: 2_000_000 });
    expect(c.getState().graph).toEqual({ status: 'loading', loaded: 1_000_000, total: 2_000_000, phase: 'download' });

    router.loadResult.resolve(META);
    await flush();
    const s = c.getState();
    expect(s.graph.status).toBe('ready');
    expect(s.route.status).toBe('ok');
    expect(plans.at(-1)!.places.map((p) => p.item.name)).toEqual(['Дархан', 'Улаанбаатар']);
    expect(plans.at(-1)!.forecast).toBeNull();
    expect(s.forecast.status).toBe('loading');
    expect(announced.some((m) => m.startsWith('Зам олдлоо'))).toBe(true);

    forecasts[0].resolve({ points: [], horizon: 1_796_300_000, fetchedAt: 0, source: 'open-meteo' });
    await flush();
    expect(c.getState().forecast.status).toBe('ok');
    expect(plans.at(-1)!.forecast).not.toBeNull();
    expect(c.getState().ranking.status).toBe('computing');
    deferredWork.forEach((f) => f());
    expect(c.getState().ranking.status).toBe('ok');
  });

  it('re-plans without routing again when only the departure changes', async () => {
    const { c, router, plans } = setup();
    router.loadResult.resolve(META);
    c.start();
    c.setInputs(inputs('n1', 'n2'));
    await flush();
    await flush();
    expect(router.routeCalls).toHaveLength(1);
    c.setInputs(inputs('n1', 'n2', 1_796_400_000));
    expect(router.routeCalls).toHaveLength(1);
    expect(plans.at(-1)!.departure).toBe(1_796_400_000);
  });

  it('with the paved profile, also finds the fastest route to compare against', async () => {
    const { c, router } = setup();
    router.loadResult.resolve(META);
    router.routeResults = [
      { ok: true, route: { ...fakeRoute(640_000), profile: 'paved' } },
      { ok: true, route: fakeRoute(600_000) },
    ];
    c.start();
    c.setInputs({ ...inputs('n1', 'n2'), p: 'paved' });
    await flush();
    await flush();
    expect(router.routeCalls).toHaveLength(2);
    const r = c.getState().route;
    expect(r.status === 'ok' && r.fastest).toEqual({
      distanceM: 600_000,
      durationS: 30_000,
      surfaceM: { paved: 600_000, unpaved: 0, unknown: 0 },
    });
  });

  it('aborts the stale forecast when the trip changes', async () => {
    const { c, router, forecasts } = setup();
    router.loadResult.resolve(META);
    c.start();
    c.setInputs(inputs('n1', 'n2'));
    await flush();
    await flush();
    expect(forecasts).toHaveLength(1);
    c.setInputs(inputs('n1', 'n3'));
    expect(forecasts[0].signal.aborted).toBe(true);
    await flush();
    await flush();
    expect(forecasts).toHaveLength(2);
    expect(c.getState().forecast.status).toBe('loading');
  });

  it('reports route failures and the same point', async () => {
    const { c, router, announced } = setup();
    router.loadResult.resolve(META);
    router.routeResults.push({ ok: false, reason: 'no-route' });
    c.start();
    c.setInputs(inputs('n1', 'n2'));
    await flush();
    await flush();
    expect(c.getState().route).toEqual({ status: 'failed', reason: 'no-route' });
    c.setInputs(inputs('n1', 'n1'));
    expect(c.getState().route).toEqual({ status: 'failed', reason: 'same-point' });
    expect(announced.at(-1)).toContain('ижил газар');
  });

  it('marks unknown place ids', async () => {
    const { c } = setup();
    c.start();
    c.setInputs(inputs('n404', 'n2'));
    await flush();
    expect(c.getState().from.status).toBe('unknown');
    expect(c.getState().route.status).toBe('idle');
  });

  it('turns a graph download failure into a retryable error', async () => {
    const { c, router, deps } = setup();
    c.start();
    c.setInputs(inputs('n1', 'n2'));
    await flush();
    router.loadResult.reject({ kind: 'corrupt' });
    await flush();
    expect(c.getState().graph).toEqual({ status: 'error', kind: 'corrupt' });
    expect(c.getState().route).toEqual({ status: 'error', kind: 'corrupt' });
    expect(deps.resetRouter).toHaveBeenCalled();

    router.loadResult = deferred<DataMeta>();
    c.retryGraph();
    expect(router.loadCalls).toBe(2);
    router.loadResult.resolve(META);
    await flush();
    await flush();
    expect(c.getState().route.status).toBe('ok');
  });

  it('keeps forecast errors by kind and retries offline failures when back online', async () => {
    let online = false;
    const { c, router, forecasts } = setup({ isOnline: () => online });
    router.loadResult.resolve(META);
    c.start();
    c.setInputs(inputs('n1', 'n2'));
    await flush();
    await flush();
    forecasts[0].reject({ kind: 'offline' });
    await flush();
    expect(c.getState().forecast).toEqual({ status: 'error', kind: 'offline' });
    online = true;
    c.setOnline(true);
    expect(forecasts).toHaveLength(2);
    expect(c.getState().forecast.status).toBe('loading');
    forecasts[1].reject(new Error('boom'));
    await flush();
    expect(c.getState().forecast).toEqual({ status: 'error', kind: 'bad-response' });
  });

  it('labels a position from this device as «Миний байршил»', async () => {
    const { c, router } = setup();
    router.loadResult.resolve(META);
    c.start();
    await flush();
    const ref = { kind: 'point' as const, lat: 49.5, lon: 105.9 };
    c.markOwnPosition(ref, 'Дархан орчим');
    c.setInputs({ a: ref, b: { kind: 'place', id: 'n2' }, t: null, p: 'fastest' });
    const from = c.getState().from;
    expect(from.status === 'ok' && from.endpoint.label).toBe('Миний байршил');
    expect(from.status === 'ok' && from.endpoint.sublabel).toBe('Дархан орчим');
  });

  it('never blames the internet for a forecast failure while the device is online', async () => {
    const { c, router, forecasts, announced } = setup();
    router.loadResult.resolve(META);
    c.start();
    c.setInputs(inputs('n1', 'n2'));
    await flush();
    await flush();
    forecasts[0].reject({ kind: 'offline' });
    await flush();
    expect(c.getState().forecast).toEqual({ status: 'error', kind: 'unreachable' });
    expect(announced.at(-1)).not.toContain('Интернэт');
  });

  it('waits out a rate limit with a known wait and tries again by itself', async () => {
    vi.useFakeTimers();
    try {
      const { c, router, forecasts } = setup();
      router.loadResult.resolve(META);
      c.start();
      c.setInputs(inputs('n1', 'n2'));
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(0);
      forecasts[0].reject({ kind: 'rate-limited', retryAfterS: 90 });
      await vi.advanceTimersByTimeAsync(0);
      const f = c.getState().forecast;
      expect(f.status === 'error' && f.retryAt).toBe(1_796_000_090);
      expect(forecasts).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(90_000);
      expect(forecasts).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('moves a departure from a link that has already passed to the next whole hour', async () => {
    const { c, router } = setup();
    router.loadResult.resolve(META);
    c.start();
    await flush();
    c.setInputs(inputs('n1', 'n2', 1_796_000_000 - 3600));
    expect(c.getState().departureAdjusted).toBe(true);
    expect(c.getState().departure).toBe(Math.floor(1_796_000_000 / 3600) * 3600 + 3600);
    // A few minutes ago still counts as leaving now.
    c.setInputs(inputs('n1', 'n2', 1_796_000_000 - 600));
    expect(c.getState().departureAdjusted).toBe(false);
    expect(c.getState().departure).toBe(1_796_000_000 - 600);
  });

  describe('the clock moving on an open plan (qa-2)', () => {
    const T0 = 1_796_000_000;

    it('moves a default departure that has gone by to the next whole hour, says so, and drops past hours', async () => {
      let now = T0;
      const opts = [0, 1, 2, 3, 4].map((i) => ({ departure: hour(T0) + 3600 * (i + 1), score: i }) as DepartureOption);
      const { c, router, forecasts, deferredWork, announced, plans } = setup({
        now: () => now,
        rankDepartures: () => opts,
        bestDepartures: (o) => o.slice(0, 2),
      });
      router.loadResult.resolve(META);
      c.start();
      c.setInputs(inputs('n1', 'n2'));
      await flush();
      await flush();
      forecasts[0].resolve({ points: [], horizon: T0 + 400_000, fetchedAt: T0, source: 'open-meteo' });
      await flush();
      deferredWork.forEach((f) => f());
      const first = hour(T0) + 3600;
      expect(c.getState().departure).toBe(first);

      // Within the grace period nothing moves.
      now = first + 20 * 60;
      c.tick();
      expect(c.getState().departure).toBe(first);
      expect(c.getState().now).toBe(now);
      // Within the same half hour nothing on the page changes: nothing is redrawn.
      const drawn = c.getState();
      now = first + 21 * 60;
      c.tick();
      expect(c.getState()).toBe(drawn);

      // Three hours on: the departure and the hours before now - 30 min are gone.
      vi.useFakeTimers();
      try {
        now = T0 + 3 * 3600;
        c.tick();
        const s = c.getState();
        expect(s.departure).toBe(hour(now) + 3600);
        expect(s.departureAdjusted).toBe(false);
        expect(plans.at(-1)!.departure).toBe(hour(now) + 3600);
        const r = s.ranking;
        expect(r.status === 'ok' && r.options.every((o) => o.departure >= now - 1800)).toBe(true);
        expect(r.status === 'ok' && r.best.every((o) => o.departure >= now - 1800)).toBe(true);
        await vi.advanceTimersByTimeAsync(400);
        expect(announced.at(-1)).toMatch(/^Гарах цаг өнгөрсөн тул дараагийн бүтэн цагаар тооцоолсон: /);
      } finally {
        vi.useRealTimers();
      }
    });

    it('moves a link’s departure once the clock passes it, and marks it as the link’s', async () => {
      let now = T0;
      const { c, router } = setup({ now: () => now });
      router.loadResult.resolve(META);
      c.start();
      await flush();
      c.setInputs(inputs('n1', 'n2', T0 + 3600));
      expect(c.getState().departureAdjusted).toBe(false);
      now = T0 + 3 * 3600;
      c.tick();
      expect(c.getState().departureAdjusted).toBe(true);
      expect(c.getState().departure).toBe(hour(now) + 3600);
    });

    it('asks for a new forecast when shown again more than an hour after it was fetched', async () => {
      let now = T0;
      const { c, router, forecasts } = setup({ now: () => now });
      router.loadResult.resolve(META);
      c.start();
      c.setInputs(inputs('n1', 'n2'));
      await flush();
      await flush();
      forecasts[0].resolve({ points: [], horizon: T0 + 400_000, fetchedAt: T0, source: 'open-meteo' });
      await flush();
      now = T0 + 1800;
      c.tick(true);
      expect(forecasts).toHaveLength(1);
      now = T0 + 2 * 3600;
      c.tick();
      expect(forecasts).toHaveLength(1);
      c.tick(true);
      expect(forecasts).toHaveLength(2);
      // The forecast on screen stays while the new one is on its way.
      expect(c.getState().forecast.status).toBe('ok');
    });
  });

  it('keeps a trip from «Миний байршил» in the recent list by its place, and opens it so (qa-15)', async () => {
    const saveRecent = vi.fn();
    const { c, router } = setup({ saveRecent });
    router.loadResult.resolve(META);
    c.start();
    await flush();
    const ref = { kind: 'point' as const, lat: 49.5, lon: 105.9 };
    c.markOwnPosition(ref, 'Дархан орчим');
    c.setInputs({ a: ref, b: { kind: 'place', id: 'n2' }, t: null, p: 'fastest' });
    await flush();
    await flush();
    const from = c.getState().from;
    const own = from.status === 'ok' ? from.endpoint : null;
    expect(own?.label).toBe('Миний байршил');
    const saved = saveRecent.mock.calls.at(-1)![0] as { a: string; aLabel: string };
    expect(saved.a).toBe('49.5,105.9');
    expect(saved.aLabel).toBe(own!.plainLabel.replace(' (миний байршил)', ''));
    expect(saved.aLabel).not.toMatch(/миний байршил/i);
    // Opened again from the list: the place's name, as listed.
    c.forgetOwnPosition(saved.a);
    c.setInputs({ a: { ...ref }, b: { kind: 'place', id: 'n2' }, t: null, p: 'paved' });
    const again = c.getState().from;
    expect(again.status === 'ok' && again.endpoint.label).toBe(saved.aLabel);
  });

  it('says a point from a link outside Mongolia is outside, not far from a road', async () => {
    const { c, router } = setup({ isInsideMongolia: (lat) => lat < 52 });
    router.loadResult.resolve(META);
    c.start();
    await flush();
    c.setInputs({ a: { kind: 'point', lat: 55.75, lon: 37.6 }, b: { kind: 'place', id: 'n2' }, t: null, p: 'fastest' });
    expect(c.getState().from.status).toBe('outside');
    expect(c.getState().route.status).toBe('idle');
  });

  it('downloads the road network again by itself when the connection comes back', async () => {
    let online = false;
    const { c, router } = setup({ isOnline: () => online });
    c.start();
    c.setInputs(inputs('n1', 'n2'));
    await flush();
    router.loadResult.reject({ kind: 'network' });
    await flush();
    expect(c.getState().route).toEqual({ status: 'error', kind: 'network' });
    router.loadResult = deferred<DataMeta>();
    online = true;
    c.setOnline(true);
    expect(router.loadCalls).toBe(2);
    router.loadResult.resolve(META);
    await flush();
    await flush();
    expect(c.getState().route.status).toBe('ok');
  });

  it('labels a link position by the settlement it is in, without raw coordinates', async () => {
    const { c, router } = setup();
    router.loadResult.resolve(META);
    c.start();
    await flush();
    c.setInputs({ a: { kind: 'point', lat: 49.4701, lon: 105.9702 }, b: { kind: 'place', id: 'n2' }, t: null, p: 'fastest' });
    const from = c.getState().from;
    expect(from.status === 'ok' && from.endpoint.label).toBe('Дархан');
    expect(from.status === 'ok' && from.endpoint.sublabel).toBe(placeSubtitle(DARKHAN));
  });
  it('drops the settlement a position lies in from the stops: the start row stands for it', async () => {
    const PASS = place('p1', 'Давааны нэр', 48.5, 103, 'pass');
    const along = [
      { item: UB, distM: 900, offsetM: 0 },
      { item: PASS, distM: 300_000, offsetM: 100 },
      { item: DARKHAN, distM: 200_000, offsetM: 500 },
    ];
    const sampled: (readonly string[])[] = [];
    const all = [UB, MORON, DARKHAN];
    const { c, router, plans } = setup({
      loadPlaces: async () => ({
        all,
        byId: (id: string) => all.find((p) => p.id === id),
        search: () => [],
        nearest: () => UB,
        locate: () => ({ place: UB, distM: 400, inside: true }),
      }),
      samplePoints: (_r, opts) => {
        sampled.push((opts.places ?? []).map((a) => a.item.id));
        return [{ lat: 1, lon: 2, distM: 0 }];
      },
    });
    router.placesAlong = async () => along;
    router.loadResult.resolve(META);
    c.start();
    await flush();
    const ref = { kind: 'point' as const, lat: 47.921, lon: 106.921 };
    c.markOwnPosition(ref, 'Улаанбаатар');
    c.setInputs({ a: ref, b: { kind: 'place', id: 'n2' }, t: null, p: 'fastest' });
    const from = c.getState().from;
    expect(from.status === 'ok' && from.endpoint.label).toBe('Миний байршил');
    // Inside the settlement: its name alone, no «орчим».
    expect(from.status === 'ok' && from.endpoint.sublabel).toBe('Улаанбаатар');
    await flush();
    await flush();
    expect(plans.at(-1)?.places.map((a) => a.item.id)).toEqual(['p1', 'n3']);
    // The forecast is asked for the same stops the plan lays out.
    expect(sampled.at(-1)).toEqual(['p1', 'n3']);
  });

  describe('names for positions', () => {
    const ub = { ...place('c', 'Улаанбаатар', 47.91847, 106.9177, 'capital'), aimag: 'Улаанбаатар', rank: 100 };
    const quarter = (id: string, name: string, lat: number, lon: number, soum: string): Place => ({
      ...place(id, name, lat, lon, 'district'),
      aimag: 'Улаанбаатар',
      soum,
    });
    const all: Place[] = [
      ub,
      quarter('q1', '1-р хороолол', 47.9144, 106.8425, 'Сонгинохайрхан'),
      quarter('q2', 'Зайсан', 47.883, 106.9126, 'Хан-Уул'),
      quarter('q3', 'Баянгол', 47.9092, 106.8443, 'Баянгол'),
      { ...place('e1', 'Эрдэнэ', 47.71756, 107.80073), soum: 'Эрдэнэ' },
      { ...place('e2', 'Эрдэнэ', 47.79425, 107.88242, 'village'), soum: 'Эрдэнэ' },
      { ...place('e3', 'Эрдэнэ', 44.44568, 111.08373), aimag: 'Дорноговь', soum: 'Эрдэнэ' },
    ];
    const idx = new PlaceIndex(all);
    const ready = async (index: PlaceIndex = idx) => {
      const t = setup({ loadPlaces: async () => index });
      t.router.loadResult.resolve(META);
      t.c.start();
      await flush();
      return t;
    };

    it('names a point in the city after the city when the other end is elsewhere', async () => {
      const { c } = await ready();
      c.setInputs({ a: pt(47.9144, 106.8425), b: { kind: 'place', id: 'e3' }, t: null, p: 'fastest' });
      expect(ends(c)[0]).toEqual(['Улаанбаатар', 'Нийслэл', 'Улаанбаатар']);
      c.setInputs({ a: { kind: 'place', id: 'e3' }, b: pt(47.92, 106.92), t: null, p: 'fastest' });
      expect(ends(c).map((e) => e[0])).toEqual(['Эрдэнэ', 'Улаанбаатар']);
    });

    it('names a point after its quarter when the other end is in the same city', async () => {
      const { c } = await ready();
      c.setInputs({ a: pt(47.9144, 106.8425), b: { kind: 'place', id: 'q2' }, t: null, p: 'fastest' });
      expect(ends(c)[0]).toEqual(['1-р хороолол', 'Сонгинохайрхан дүүрэг, Улаанбаатар', '1-р хороолол']);
      // The city is still the settlement the start row stands for.
      const from = c.getState().from;
      expect(from.status === 'ok' && from.endpoint.settlement?.id).toBe('c');
      // Two points in the city: each by its own quarter.
      c.setInputs({ a: pt(47.9144, 106.8425), b: pt(47.883, 106.9126), t: null, p: 'fastest' });
      expect(ends(c).map((e) => e[0])).toEqual(['1-р хороолол', 'Зайсан']);
    });

    it('never gives the two ends the same label', async () => {
      const { c } = await ready();
      // 60 m and 260 m from 1-р хороолол: the farther one takes its next name, either way round.
      c.setInputs({ a: pt(47.9144, 106.8433), b: pt(47.916, 106.84), t: null, p: 'fastest' });
      expect(ends(c).map((e) => e[0])).toEqual(['1-р хороолол', 'Баянгол']);
      c.setInputs({ a: pt(47.916, 106.84), b: pt(47.9144, 106.8433), t: null, p: 'fastest' });
      expect(ends(c).map((e) => e[0])).toEqual(['Баянгол', '1-р хороолол']);
      // A point in the city, with no quarter within 2 km, against the city itself.
      c.setInputs({ a: { kind: 'place', id: 'c' }, b: pt(47.86, 106.93), t: null, p: 'fastest' });
      expect(ends(c).map((e) => e[0])).toEqual(['Улаанбаатар', 'Зайсан орчим']);
      c.setInputs({ a: pt(47.86, 106.93), b: { kind: 'place', id: 'c' }, t: null, p: 'fastest' });
      expect(ends(c).map((e) => e[0])).toEqual(['Зайсан орчим', 'Улаанбаатар']);
    });

    it('tells two places of the same name apart', async () => {
      const { c } = await ready();
      c.setInputs({ a: { kind: 'place', id: 'e1' }, b: { kind: 'place', id: 'e2' }, t: null, p: 'fastest' });
      expect(ends(c)).toEqual([
        ['Эрдэнэ (Эрдэнэ сумын төв)', 'Эрдэнэ сумын төв, Төв аймаг', 'Эрдэнэ (Эрдэнэ сумын төв)'],
        ['Эрдэнэ (тосгон)', 'Тосгон, Эрдэнэ сум, Төв аймаг', 'Эрдэнэ (тосгон)'],
      ]);
      c.setInputs({ a: { kind: 'place', id: 'e1' }, b: { kind: 'place', id: 'e3' }, t: null, p: 'fastest' });
      expect(ends(c).map((e) => e[0])).toEqual(['Эрдэнэ (Төв аймаг)', 'Эрдэнэ (Дорноговь аймаг)']);
    });

    it('keeps «Миний байршил» in the form and names the place in text that leaves it', async () => {
      const { c } = await ready();
      const ref = pt(47.884, 106.913);
      c.markOwnPosition(ref, 'Улаанбаатар');
      c.setInputs({ a: ref, b: { kind: 'place', id: 'q1' }, t: null, p: 'fastest' });
      expect(ends(c)[0]).toEqual(['Миний байршил', 'Зайсан, Хан-Уул дүүрэг, Улаанбаатар', 'Зайсан (миний байршил)']);
      const far = pt(47.86, 106.93);
      c.markOwnPosition(far, '');
      c.setInputs({ a: far, b: { kind: 'place', id: 'q1' }, t: null, p: 'fastest' });
      expect(ends(c)[0]).toEqual(['Миний байршил', 'Улаанбаатар', 'Зайсан орчим (миний байршил)']);
      // Going elsewhere, the city's name is enough.
      c.setInputs({ a: ref, b: { kind: 'place', id: 'e3' }, t: null, p: 'fastest' });
      expect(ends(c)[0]).toEqual(['Миний байршил', 'Зайсан, Хан-Уул дүүрэг, Улаанбаатар', 'Улаанбаатар (миний байршил)']);
    });

    // The centre of the city, with Бага Тойрог 470 m away and Гандан 1.7 km away (qa-7).
    const centre = new PlaceIndex([
      ...all,
      quarter('q4', 'Бага Тойрог', 47.92267, 106.9168, 'Сүхбаатар'),
      quarter('q5', 'Гандан', 47.9215, 106.8946, 'Баянгол'),
    ]);

    it('gives two ends at the same point one name, not a quarter one of them is not in', async () => {
      const { c } = await ready(centre);
      c.setInputs({ a: pt(47.9185, 106.9177), b: pt(47.9186, 106.9178), t: null, p: 'fastest' });
      expect(ends(c).map((e) => e[0])).toEqual(['Бага Тойрог', 'Бага Тойрог']);
      // A chosen place lends the point its name.
      c.setInputs({ a: { kind: 'place', id: 'q4' }, b: pt(47.92268, 106.9168), t: null, p: 'fastest' });
      expect(ends(c).map((e) => e[0])).toEqual(['Бага Тойрог', 'Бага Тойрог']);
      // Far from any settlement, the coordinates.
      c.setInputs({ a: pt(46.5, 104.5), b: pt(46.5001, 104.5), t: null, p: 'fastest' });
      const [ea, eb] = ends(c);
      expect(ea[0]).toBe(eb[0]);
    });

    it('lets the end farther from a shared name take it with «орчим» rather than a quarter 1.7 km away', async () => {
      const { c } = await ready(centre);
      c.setInputs({ a: pt(47.9185, 106.9177), b: pt(47.922, 106.915), t: null, p: 'fastest' });
      expect(ends(c).map((e) => e[0])).toEqual(['Бага Тойрог орчим', 'Бага Тойрог']);
      c.setInputs({ a: pt(47.922, 106.915), b: pt(47.9185, 106.9177), t: null, p: 'fastest' });
      expect(ends(c).map((e) => e[0])).toEqual(['Бага Тойрог', 'Бага Тойрог орчим']);
      // With another quarter it is in, it goes by that one.
      c.setInputs({ a: pt(47.9144, 106.8433), b: pt(47.916, 106.84), t: null, p: 'fastest' });
      expect(ends(c).map((e) => e[0])).toEqual(['1-р хороолол', 'Баянгол']);
    });

    it('folds the city into an end that is a quarter of it (qa-13)', async () => {
      const t = await ready(centre);
      t.router.placesAlong = async () => [
        { item: all[0], distM: 6_000, offsetM: 0 },
        { item: all[6], distM: 500_000, offsetM: 0 },
      ];
      t.c.setInputs({ a: { kind: 'place', id: 'q3' }, b: { kind: 'place', id: 'e3' }, t: null, p: 'fastest' });
      const from = t.c.getState().from;
      expect(from.status === 'ok' && from.endpoint.settlement?.id).toBe('c');
      await flush();
      await flush();
      expect(t.plans.at(-1)?.places.map((a) => a.item.id)).toEqual(['e3']);
      // The city itself is its own end, not inside another.
      t.c.setInputs({ a: { kind: 'place', id: 'c' }, b: { kind: 'place', id: 'e3' }, t: null, p: 'fastest' });
      const city = t.c.getState().from;
      expect(city.status === 'ok' && city.endpoint.settlement).toBeUndefined();
    });
  });

  it('keeps the previous plan on screen, marked as rerouting, until the changed trip is routed', async () => {
    const { c, router } = setup();
    router.loadResult.resolve(META);
    c.start();
    c.setInputs(inputs('n1', 'n2'));
    await flush();
    await flush();
    const first = c.getState();
    expect(first.route.status).toBe('ok');
    const slow = deferred<RouteResult>();
    router.route = async () => slow.promise;
    c.setInputs({ ...inputs('n1', 'n2'), p: 'paved' });
    const during = c.getState();
    expect(during.rerouting).toBe(true);
    expect(during.route).toBe(first.route);
    expect(during.plan).toBe(first.plan);
    slow.resolve({ ok: true, route: { ...fakeRoute(640_000), profile: 'paved' } });
    await flush();
    await flush();
    const after = c.getState();
    expect(after.rerouting).toBe(false);
    expect(after.route.status === 'ok' && after.route.route.distanceM).toBe(640_000);
    expect(after.forecast.status).toBe('loading');
  });

  it('drops the previous plan when the changed trip cannot be routed', async () => {
    const { c, router } = setup();
    router.loadResult.resolve(META);
    c.start();
    c.setInputs(inputs('n1', 'n2'));
    await flush();
    await flush();
    router.routeResults.push({ ok: false, reason: 'no-route' });
    c.setInputs(inputs('n1', 'n3'));
    expect(c.getState().rerouting).toBe(true);
    await flush();
    await flush();
    const s = c.getState();
    expect(s.route).toEqual({ status: 'failed', reason: 'no-route' });
    expect(s.plan).toBeNull();
    expect(s.rerouting).toBe(false);
  });

  it('says «Интернэт холболтгүй байна.» once when the download fails for it', async () => {
    vi.useFakeTimers();
    try {
      let online = true;
      const { c, router, announced } = setup({ isOnline: () => online });
      c.start();
      c.setInputs(inputs('n1', 'n2'));
      await vi.advanceTimersByTimeAsync(0);
      expect(c.getState().route.status).toBe('waiting');
      online = false;
      c.setOnline(false);
      router.loadResult.reject({ kind: 'network' });
      await vi.advanceTimersByTimeAsync(2000);
      const said = announced.join(' ');
      expect(said.match(/Интернэт холболтгүй байна\./g)).toHaveLength(1);
      expect(announced.at(-1)).toContain('энэ төхөөрөмжид хадгалагдаагүй тул');
    } finally {
      vi.useRealTimers();
    }
  });

  it('still says the connection dropped when nothing fails for it', async () => {
    vi.useFakeTimers();
    try {
      const { c, announced } = setup();
      c.start();
      await vi.advanceTimersByTimeAsync(0);
      c.setOnline(false);
      expect(announced).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(1000);
      expect(announced.at(-1)).toMatch(/^Интернэт холболтгүй байна\./);
    } finally {
      vi.useRealTimers();
    }
  });

  it('checks link points again once the country outline is known', async () => {
    let outline = false;
    const { c, router } = setup({ isInsideMongolia: (lat) => !outline || lat < 50 });
    router.loadResult.resolve(META);
    c.start();
    await flush();
    c.setInputs({ a: { kind: 'point', lat: 50.2, lon: 106.5 }, b: { kind: 'place', id: 'n2' }, t: null, p: 'fastest' });
    expect(c.getState().from.status).toBe('ok');
    outline = true;
    c.regionChanged();
    expect(c.getState().from.status).toBe('outside');
    expect(c.getState().route.status).toBe('idle');
  });
});

describe('announcements (a11y-perf-4)', () => {
  it('give the arrival with its day when the route is found, and the finding when the forecast arrives', async () => {
    const { c, router, forecasts, announced } = setup({ describePlan: () => 'Замд хүчтэй салхи.' });
    router.loadResult.resolve(META);
    c.start();
    c.setInputs(inputs('n1', 'n2'));
    await flush();
    await flush();
    const found = announced.find((m) => m.startsWith('Зам олдлоо'));
    expect(found).toMatch(/\. (Өнөөдөр|Маргааш) \d\d:\d\d цагт хүрнэ\.$/);
    forecasts[0].resolve({ points: [], horizon: 1_796_300_000, fetchedAt: 0, source: 'open-meteo' });
    await flush();
    expect(announced.at(-1)).toBe('Замын дагуух цаг агаарын урьдчилсан мэдээ ирлээ. Замд хүчтэй салхи.');
  });
});
