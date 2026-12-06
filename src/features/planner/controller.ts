/**
 * The planner's state machine, independent of Preact so it can be tested.
 *
 * Inputs come from the URL (setInputs). Places and data meta load at start.
 * When both ends are known: download the road network (once, with progress),
 * route, find places and fuel along the route, show the plan at once, then
 * fetch the forecast for the sample points and fill in conditions, hazards and
 * the departure ranking. A newer input always wins: stale results are dropped
 * and the stale forecast request is aborted.
 */

import type {
  AlongItem,
  DataMeta,
  DepartureOption,
  Forecast,
  FuelStation,
  Place,
  PlaceSearch,
  Profile,
  Route,
  RouteFailure,
  Router,
  TripPlan,
} from '../../contracts';
import { distanceM } from '../../lib/geo';
import { formatCoord, nearLabel, placeSubtitle } from '../../lib/format';
import { HOUR, nextWholeHour } from '../../lib/time';
import { STOP_MAX_OFFSET_M } from '../../forecast';
import {
  FORECAST_ERROR,
  FORECAST_READY,
  GRAPH_ERROR,
  PLACES_ERROR,
  ROUTE_FAILURE,
  routeFound,
  type ForecastErrorKind,
  type RoutingErrorKind,
} from './copy';
import type { RecentPlan } from './recent';
import { refKey, refToParam, type EndpointRef, type PlanInputs, EMPTY_INPUTS } from './url';

/* ------------------------------------------------------------------ */
/* State                                                               */
/* ------------------------------------------------------------------ */

export interface Endpoint {
  ref: EndpointRef;
  lat: number;
  lon: number;
  /** Display name: the place name, «Миний байршил», or «Хужирт орчим». */
  label: string;
  /** Second line: place subtitle, or the nearby settlement for a position. */
  sublabel: string;
  place?: Place;
  /** Aimag of the place or of the nearest settlement (time zone note). */
  aimag?: string;
}

export type EndpointState =
  | { status: 'empty' }
  | { status: 'pending' }
  | { status: 'ok'; endpoint: Endpoint }
  | { status: 'unknown' };

export type GraphState =
  | { status: 'idle' }
  | { status: 'loading'; loaded: number; total: number | null }
  | { status: 'ready' }
  | { status: 'error'; kind: RoutingErrorKind };

export type RouteState =
  | { status: 'idle' }
  | { status: 'waiting' }
  | { status: 'routing' }
  | { status: 'ok'; route: Route; places: AlongItem<Place>[]; fuel: AlongItem<FuelStation>[] }
  | { status: 'failed'; reason: RouteFailure }
  | { status: 'error'; kind: RoutingErrorKind };

export type ForecastState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ok'; forecast: Forecast }
  | { status: 'error'; kind: ForecastErrorKind };

export type RankingState =
  | { status: 'idle' }
  | { status: 'computing' }
  | { status: 'ok'; options: DepartureOption[]; best: DepartureOption[] };

export interface PlannerState {
  inputs: PlanInputs;
  /** Effective departure: inputs.t or the next whole hour. */
  departure: number;
  places: 'loading' | 'ready' | 'error';
  meta: DataMeta | null;
  from: EndpointState;
  to: EndpointState;
  graph: GraphState;
  route: RouteState;
  forecast: ForecastState;
  plan: TripPlan | null;
  ranking: RankingState;
  online: boolean;
}

/* ------------------------------------------------------------------ */
/* Dependencies (the real ones are wired in usePlanner.ts)             */
/* ------------------------------------------------------------------ */

export type PlaceIndexLike = PlaceSearch & { readonly all: readonly Place[] };

export interface PlanTripInput {
  route: Route;
  departure: number;
  speedFactor: number;
  forecast: Forecast | null;
  places: AlongItem<Place>[];
  fuel: AlongItem<FuelStation>[];
  startLabel: string;
  endLabel: string;
}

export interface RankInput {
  route: Route;
  forecast: Forecast;
  from: number;
  to: number;
  stepS: number;
  speedFactor: number;
}

export interface PlannerDeps {
  loadPlaces(): Promise<PlaceIndexLike>;
  loadMeta(): Promise<DataMeta>;
  router(): Router;
  /** Called after a failed graph download, so the next attempt starts clean. */
  resetRouter(): void;
  samplePoints(route: Route): readonly { lat: number; lon: number; distM: number }[];
  fetchForecast(
    points: readonly { lat: number; lon: number; distM: number }[],
    opts: { signal: AbortSignal },
  ): Promise<Forecast>;
  planTrip(input: PlanTripInput): TripPlan;
  rankDepartures(input: RankInput): DepartureOption[];
  bestDepartures(options: DepartureOption[], n: number): DepartureOption[];
  now(): number;
  announce(message: string): void;
  saveRecent(entry: RecentPlan): void;
  /** Runs work after the current frame (departure ranking is the heaviest step). */
  defer(fn: () => void): void;
  isOnline(): boolean;
}

/**
 * Corridors for the along-route queries: the widest offset at which planTrip
 * still counts a place (settlements 2 km, passes 1.5 km) or a fuel station.
 */
export const PLACES_CORRIDOR_M = Math.max(STOP_MAX_OFFSET_M.settlement, STOP_MAX_OFFSET_M.pass);
export const FUEL_CORRIDOR_M = STOP_MAX_OFFSET_M.fuel;
/** Two ends closer than this are the same point. */
const SAME_POINT_M = 30;
/** Best departures offered as buttons. */
export const BEST_COUNT = 3;
/** Progress events are coalesced to at most one state update per this interval. */
const PROGRESS_INTERVAL_MS = 100;

export function errorKind<K extends string>(err: unknown, kinds: readonly K[], fallback: K): K {
  if (err && typeof err === 'object' && 'kind' in err) {
    const k = (err as { kind: unknown }).kind;
    if (typeof k === 'string' && (kinds as readonly string[]).includes(k)) return k as K;
  }
  return fallback;
}

const ROUTING_KINDS: readonly RoutingErrorKind[] = ['network', 'corrupt', 'unsupported'];
const FORECAST_KINDS: readonly ForecastErrorKind[] = ['offline', 'rate-limited', 'server', 'bad-response'];

function isAbort(err: unknown): boolean {
  return !!err && typeof err === 'object' && (err as { name?: unknown }).name === 'AbortError';
}

/* ------------------------------------------------------------------ */
/* Controller                                                          */
/* ------------------------------------------------------------------ */

export class PlannerController {
  private state: PlannerState;
  private readonly listeners = new Set<() => void>();
  private readonly deps: PlannerDeps;
  private placesIndex: PlaceIndexLike | null = null;
  /** Labels for positions taken from this device («Миний байршил»), by URL param. */
  private readonly ownPositions = new Map<string, string>();

  private routeKey: string | null = null;
  private generation = 0;
  private graphPromise: Promise<DataMeta> | null = null;
  private forecastAbort: AbortController | null = null;
  private lastProgressAt = 0;
  private disposed = false;

  constructor(deps: PlannerDeps) {
    this.deps = deps;
    this.state = {
      inputs: EMPTY_INPUTS,
      departure: nextWholeHour(deps.now()),
      places: 'loading',
      meta: null,
      from: { status: 'empty' },
      to: { status: 'empty' },
      graph: { status: 'idle' },
      route: { status: 'idle' },
      forecast: { status: 'idle' },
      plan: null,
      ranking: { status: 'idle' },
      online: deps.isOnline(),
    };
  }

  getState = (): PlannerState => this.state;

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  places(): PlaceIndexLike | null {
    return this.placesIndex;
  }

  private set(patch: Partial<PlannerState>): void {
    if (this.disposed) return;
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((l) => l());
  }

  /** Load the places index and data meta. Call once. */
  start(): void {
    this.loadPlaces();
    this.deps
      .loadMeta()
      .then((meta) => this.set({ meta }))
      .catch(() => {
        /* meta.json is optional for the planner: sizes fall back to the download's own length */
      });
  }

  dispose(): void {
    this.disposed = true;
    this.forecastAbort?.abort();
    this.listeners.clear();
  }

  private loadPlaces(): void {
    this.set({ places: 'loading' });
    this.deps
      .loadPlaces()
      .then((index) => {
        this.placesIndex = index;
        this.set({ places: 'ready' });
        this.reconcile();
      })
      .catch(() => {
        this.set({ places: 'error' });
        this.deps.announce(PLACES_ERROR);
        this.reconcile();
      });
  }

  retryPlaces(): void {
    if (this.state.places === 'error') this.loadPlaces();
  }

  /** Remember that a position came from this device, to label it «Миний байршил». */
  markOwnPosition(ref: EndpointRef, nearby: string): void {
    this.ownPositions.set(refToParam(ref), nearby);
  }

  setOnline(online: boolean): void {
    if (online === this.state.online) return;
    this.set({ online });
    if (online && this.state.forecast.status === 'error' && this.state.forecast.kind === 'offline') {
      this.retryForecast();
    }
  }

  /** New inputs from the URL. */
  setInputs(inputs: PlanInputs): void {
    this.set({ inputs });
    this.reconcile();
  }

  /** Start the road network download early (on idle after the first interaction). */
  prefetchGraph(): void {
    if (this.state.graph.status === 'idle') this.ensureGraph().catch(() => undefined);
  }

  retryGraph(): void {
    if (this.state.graph.status !== 'error') return;
    this.routeKey = null;
    this.reconcile();
    if (this.routeKey === null) this.prefetchGraph();
  }

  retryForecast(): void {
    const r = this.state.route;
    if (r.status !== 'ok') return;
    this.fetchForecastFor(this.generation, r.route);
  }

  /* ---------------------------------------------------------------- */

  private resolve(ref: EndpointRef | null): EndpointState {
    if (!ref) return { status: 'empty' };
    if (ref.kind === 'place') {
      if (this.state.places === 'loading') return { status: 'pending' };
      const place = this.placesIndex?.byId(ref.id);
      if (!place) return { status: 'unknown' };
      return {
        status: 'ok',
        endpoint: {
          ref,
          lat: place.lat,
          lon: place.lon,
          label: place.name,
          sublabel: placeSubtitle(place),
          place,
          aimag: place.aimag,
        },
      };
    }
    if (this.state.places === 'loading') return { status: 'pending' };
    const near = this.placesIndex?.nearest({ lat: ref.lat, lon: ref.lon }, 30000);
    const nearText = near ? nearLabel(near.name) : formatCoord(ref.lat, ref.lon);
    const own = this.ownPositions.has(refToParam(ref));
    return {
      status: 'ok',
      endpoint: {
        ref,
        lat: ref.lat,
        lon: ref.lon,
        label: own ? 'Миний байршил' : nearText,
        sublabel: own ? nearText : formatCoord(ref.lat, ref.lon),
        aimag: near?.aimag,
      },
    };
  }

  private reconcile(): void {
    const { inputs } = this.state;
    const from = this.resolve(inputs.a);
    const to = this.resolve(inputs.b);
    const departure = inputs.t ?? nextWholeHour(this.deps.now());
    const departureChanged = departure !== this.state.departure;
    this.set({ from, to, departure });

    const key =
      from.status === 'ok' && to.status === 'ok' ? `${refKey(inputs.a)}|${refKey(inputs.b)}|${inputs.p}` : null;

    if (key !== this.routeKey) {
      this.routeKey = key;
      this.generation++;
      this.forecastAbort?.abort();
      this.forecastAbort = null;
      this.set({ route: { status: 'idle' }, forecast: { status: 'idle' }, plan: null, ranking: { status: 'idle' } });
      if (key && from.status === 'ok' && to.status === 'ok') {
        void this.runRoute(this.generation, from.endpoint, to.endpoint, inputs.p);
      }
    } else if (departureChanged) {
      this.computePlan();
    }
  }

  private ensureGraph(): Promise<DataMeta> {
    if (!this.graphPromise) {
      const router = this.deps.router();
      const metaBytes = this.state.meta?.files.graph.bytes ?? null;
      this.set({ graph: { status: 'loading', loaded: 0, total: metaBytes } });
      this.lastProgressAt = 0;
      this.graphPromise = router
        .load((p) => {
          const now = Date.now();
          const done = p.totalBytes !== null && p.loadedBytes >= p.totalBytes;
          if (!done && now - this.lastProgressAt < PROGRESS_INTERVAL_MS) return;
          this.lastProgressAt = now;
          if (this.state.graph.status !== 'loading') return;
          this.set({
            graph: {
              status: 'loading',
              loaded: p.loadedBytes,
              total: p.totalBytes ?? this.state.meta?.files.graph.bytes ?? null,
            },
          });
        })
        .then((meta) => {
          this.set({ graph: { status: 'ready' }, meta: this.state.meta ?? meta });
          return meta;
        })
        .catch((err: unknown) => {
          this.graphPromise = null;
          const kind = errorKind(err, ROUTING_KINDS, 'network');
          this.set({ graph: { status: 'error', kind } });
          this.deps.resetRouter();
          throw err;
        });
    }
    return this.graphPromise;
  }

  private async runRoute(gen: number, from: Endpoint, to: Endpoint, profile: Profile): Promise<void> {
    const stale = () => gen !== this.generation || this.disposed;

    if (
      (from.place && to.place && from.place.id === to.place.id) ||
      distanceM(from, to) < SAME_POINT_M
    ) {
      this.set({ route: { status: 'failed', reason: 'same-point' } });
      this.deps.announce(ROUTE_FAILURE['same-point']);
      return;
    }

    if (this.state.graph.status !== 'ready') this.set({ route: { status: 'waiting' } });
    try {
      await this.ensureGraph();
    } catch (err) {
      if (stale()) return;
      const kind = errorKind(err, ROUTING_KINDS, 'network');
      this.set({ route: { status: 'error', kind } });
      this.deps.announce(GRAPH_ERROR[kind]);
      return;
    }
    if (stale()) return;

    this.set({ route: { status: 'routing' } });
    const router = this.deps.router();
    try {
      const res = await router.route({ lat: from.lat, lon: from.lon }, { lat: to.lat, lon: to.lon }, profile);
      if (stale()) return;
      if (!res.ok) {
        this.set({ route: { status: 'failed', reason: res.reason } });
        this.deps.announce(ROUTE_FAILURE[res.reason]);
        return;
      }
      const route = res.route;
      const [along, fuel] = await Promise.all([
        router.placesAlong(route, PLACES_CORRIDOR_M).catch(() => [] as AlongItem<Place>[]),
        router.fuelAlong(route, FUEL_CORRIDOR_M).catch(() => [] as AlongItem<FuelStation>[]),
      ]);
      if (stale()) return;

      this.set({ route: { status: 'ok', route, places: along, fuel } });
      this.computePlan();
      this.deps.announce(routeFound(route.distanceM, route.durationS));
      this.remember(from, to, profile);
      this.fetchForecastFor(gen, route);
    } catch (err) {
      if (stale()) return;
      const kind = errorKind(err, ROUTING_KINDS, 'network');
      this.set({ route: { status: 'error', kind } });
      this.deps.announce(GRAPH_ERROR[kind]);
    }
  }

  private remember(from: Endpoint, to: Endpoint, profile: Profile): void {
    try {
      this.deps.saveRecent({
        a: refToParam(from.ref),
        b: refToParam(to.ref),
        p: profile,
        aLabel: from.place ? from.label : from.sublabel,
        bLabel: to.place ? to.label : to.sublabel,
        at: this.deps.now(),
      });
    } catch {
      /* history is a convenience */
    }
  }

  private fetchForecastFor(gen: number, route: Route): void {
    this.forecastAbort?.abort();
    const ctrl = new AbortController();
    this.forecastAbort = ctrl;
    this.set({ forecast: { status: 'loading' }, ranking: { status: 'idle' } });

    let points: readonly { lat: number; lon: number; distM: number }[];
    try {
      points = this.deps.samplePoints(route);
    } catch {
      this.set({ forecast: { status: 'error', kind: 'bad-response' } });
      return;
    }

    this.deps
      .fetchForecast(points, { signal: ctrl.signal })
      .then((forecast) => {
        if (ctrl.signal.aborted || gen !== this.generation) return;
        this.set({ forecast: { status: 'ok', forecast } });
        this.computePlan();
        this.deps.announce(FORECAST_READY);
        this.rank(gen, route, forecast);
      })
      .catch((err: unknown) => {
        if (ctrl.signal.aborted || isAbort(err) || gen !== this.generation) return;
        const kind = errorKind(err, FORECAST_KINDS, 'bad-response');
        this.set({ forecast: { status: 'error', kind } });
        this.deps.announce(FORECAST_ERROR[kind]);
      });
  }

  private computePlan(): void {
    const r = this.state.route;
    const { from, to } = this.state;
    if (r.status !== 'ok' || from.status !== 'ok' || to.status !== 'ok') return;
    const forecast = this.state.forecast.status === 'ok' ? this.state.forecast.forecast : null;
    try {
      const plan = this.deps.planTrip({
        route: r.route,
        departure: this.state.departure,
        speedFactor: 1,
        forecast,
        places: r.places,
        fuel: r.fuel,
        startLabel: from.endpoint.label,
        endLabel: to.endpoint.label,
      });
      this.set({ plan });
    } catch (err) {
      console.error('planTrip failed', err);
      this.set({ plan: null });
    }
  }

  private rank(gen: number, route: Route, forecast: Forecast): void {
    this.set({ ranking: { status: 'computing' } });
    this.deps.defer(() => {
      if (gen !== this.generation || this.disposed) return;
      try {
        const first = forecast.points[0]?.hourly.time[0] ?? forecast.fetchedAt;
        const from = Math.max(nextWholeHour(this.deps.now()), Math.ceil(first / HOUR) * HOUR);
        const options = this.deps.rankDepartures({
          route,
          forecast,
          from,
          to: forecast.horizon,
          stepS: HOUR,
          speedFactor: 1,
        });
        const best = this.deps.bestDepartures(options, BEST_COUNT);
        this.set({ ranking: { status: 'ok', options, best } });
      } catch (err) {
        console.error('rankDepartures failed', err);
        this.set({ ranking: { status: 'idle' } });
      }
    });
  }
}
