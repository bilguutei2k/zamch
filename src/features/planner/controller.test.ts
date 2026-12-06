import { describe, expect, it, vi } from 'vitest';
import type {
  AlongItem,
  DataMeta,
  DepartureOption,
  Forecast,
  FuelStation,
  LoadProgress,
  Place,
  Route,
  RouteResult,
  Router,
  TripPlan,
} from '../../contracts';
import { PlannerController, type PlannerDeps, type PlanTripInput } from './controller';
import type { PlanInputs } from './url';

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
      return { departure: input.departure, arrival: input.departure + 1 } as TripPlan;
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

describe('PlannerController', () => {
  it('waits for places, then downloads the graph, routes, and fetches the forecast', async () => {
    const { c, router, forecasts, plans, announced, deferredWork } = setup();
    c.setInputs(inputs('n1', 'n2'));
    expect(c.getState().from.status).toBe('pending');
    c.start();
    await flush();
    expect(c.getState().places).toBe('ready');
    expect(c.getState().route.status).toBe('waiting');
    expect(c.getState().graph).toEqual({ status: 'loading', loaded: 0, total: null });

    router.progress?.({ loadedBytes: 1_000_000, totalBytes: 2_000_000 });
    expect(c.getState().graph).toEqual({ status: 'loading', loaded: 1_000_000, total: 2_000_000 });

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
    expect(announced.at(-1)).toContain('ижил');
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
    const { c, router, forecasts } = setup();
    router.loadResult.resolve(META);
    c.start();
    c.setInputs(inputs('n1', 'n2'));
    await flush();
    await flush();
    forecasts[0].reject({ kind: 'offline' });
    await flush();
    expect(c.getState().forecast).toEqual({ status: 'error', kind: 'offline' });
    c.setOnline(false);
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
});
