/**
 * The planner's state machine, independent of Preact so it can be tested.
 *
 * Inputs come from the URL (setInputs). Places and data meta load at start.
 * When both ends are known: download the road network (once, with progress),
 * route, find places and fuel along the route, show the plan at once, then
 * fetch the forecast for the sample points and fill in conditions, hazards and
 * the departure ranking. A newer input always wins: stale results are dropped
 * and the stale forecast request is aborted.
 *
 * Connectivity: what failed because the device is offline is tried again by
 * itself on the 'online' event (places, road network, forecast); a forecast
 * rate limit with a known wait is tried again when the wait is over.
 */

import type {
  AlongItem,
  DataMeta,
  DepartureOption,
  Forecast,
  FuelStation,
  LatLon,
  LoadProgress,
  Place,
  PlaceSearch,
  Profile,
  Route,
  RouteFailure,
  Router,
} from '../../contracts';
import { distanceM } from '../../lib/geo';
import { formatCoord, nearLabel, placeSubtitle } from '../../lib/format';
import { HOUR, MINUTE, nextWholeHour } from '../../lib/time';
import { STOP_MAX_OFFSET_M, type PlannedTrip, type SamplePoint } from '../../forecast';
import {
  GRAPH_STALLED,
  MY_POSITION,
  OFFLINE,
  OFFLINE_GENERIC,
  PLACES_ERROR,
  PLACES_ERROR_OFFLINE,
  ROUTE_FAILURE,
  departureChanged,
  departurePassed,
  forecastErrorText,
  forecastReady,
  graphErrorText,
  graphWait,
  routeFound,
  type ForecastFailure,
  type RoutingErrorDetail,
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
  /**
   * Display name: the place name, «Миний байршил», or for a position the place
   * it is named after («1-р хороолол», «Хужирт», «Хужирт орчим»). The two ends
   * of a trip never share a label.
   */
  label: string;
  /** Second line: place subtitle; for a position, that of the place it is named after. */
  sublabel: string;
  /**
   * The label as text outside the form (share text, page title, recent
   * trips): «Миний байршил» becomes «Зайсан (миний байршил)».
   */
  plainLabel: string;
  place?: Place;
  /**
   * For a position, or a place inside a settlement (a quarter of a city, a
   * sight in it): that settlement. The trip's own start or end row stands for
   * it, so the timeline does not list it again a few km on.
   */
  settlement?: Place;
  /** Aimag of the place or of the nearest settlement (time zone note). */
  aimag?: string;
}

export type EndpointState =
  | { status: 'empty' }
  | { status: 'pending' }
  | { status: 'ok'; endpoint: Endpoint }
  | { status: 'unknown' }
  /** A point from a link that lies outside Mongolia. */
  | { status: 'outside' };

/** download: bytes arriving; stalled: nothing arrived for a while; build: downloaded, being decoded. */
export type GraphPhase = 'download' | 'stalled' | 'build';

export type GraphState =
  | { status: 'idle' }
  | { status: 'loading'; loaded: number; total: number | null; phase: GraphPhase }
  | { status: 'ready' }
  | { status: 'error'; kind: RoutingErrorKind; detail?: RoutingErrorDetail };

export type RouteState =
  | { status: 'idle' }
  | { status: 'waiting' }
  | { status: 'routing' }
  | {
      status: 'ok';
      route: Route;
      places: AlongItem<Place>[];
      fuel: AlongItem<FuelStation>[];
      /** With the paved profile: the fastest route between the same points, to compare against. */
      fastest?: { distanceM: number; durationS: number; surfaceM: Route['surfaceM'] };
    }
  | { status: 'failed'; reason: RouteFailure }
  | { status: 'error'; kind: RoutingErrorKind; detail?: RoutingErrorDetail };

export type ForecastState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ok'; forecast: Forecast }
  | ({ status: 'error' } & ForecastFailure);

export type RankingState =
  | { status: 'idle' }
  | { status: 'computing' }
  | { status: 'ok'; options: DepartureOption[]; best: DepartureOption[] };

export interface PlannerState {
  inputs: PlanInputs;
  /** Effective departure: inputs.t, or the next whole hour (no t, or a t already past). */
  departure: number;
  /** The link's departure had already passed, so the next whole hour is used instead. */
  departureAdjusted: boolean;
  /**
   * The clock as the page last read it, unix seconds: read again every minute
   * and when the page is shown again (tick), so an open plan never keeps a
   * departure or a departure hour that has gone by (qa-2).
   */
  now: number;
  places: 'loading' | 'ready' | 'error';
  meta: DataMeta | null;
  from: EndpointState;
  to: EndpointState;
  graph: GraphState;
  route: RouteState;
  forecast: ForecastState;
  plan: PlannedTrip | null;
  ranking: RankingState;
  online: boolean;
  /**
   * The trip changed (another route choice, the ends swapped or replaced) and
   * the new route is being worked out: route, plan, forecast and ranking are
   * still the previous trip's, shown dimmed until the new answer replaces
   * them in one go (a11y-perf-8).
   */
  rerouting: boolean;
}

/* ------------------------------------------------------------------ */
/* Dependencies (the real ones are wired in usePlanner.ts)             */
/* ------------------------------------------------------------------ */

/** Where a position is (src/places PlaceIndex.locate): the settlement, and whether it lies inside it. */
export interface Located {
  place: Place;
  distM: number;
  inside: boolean;
}

export type PlaceIndexLike = PlaceSearch & {
  readonly all: readonly Place[];
  locate?(p: LatLon, maxM?: number): Located | undefined;
  /** Names a position could go by, best first (src/places PlaceIndex.pointNames). */
  pointNames?(p: LatLon, maxM?: number): Located[];
  /** placeSubtitle, told apart from a namesake's (src/places PlaceIndex.subtitle). */
  subtitle?(place: Place): string;
  /** The place Enter picks: only one the query names without doubt (src/places PlaceIndex.bestMatch). */
  bestMatch?(query: string): Place | undefined;
};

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
  /**
   * The stops as planTrip gets them, so each departure's coldest and windiest
   * readings count the stops' own forecasts, as the plan of that departure does.
   */
  places?: AlongItem<Place>[];
  fuel?: AlongItem<FuelStation>[];
  startLabel?: string;
  endLabel?: string;
}

export interface PlannerDeps {
  loadPlaces(): Promise<PlaceIndexLike>;
  loadMeta(): Promise<DataMeta>;
  router(): Router;
  /** Called after a failed graph download, so the next attempt starts clean. */
  resetRouter(): void;
  /**
   * Forecast points along the route: each aimag centre, town and pass in
   * `places` at its own coordinates, both ends, and evenly spaced points on
   * long stretches between them. The points carry stop tags, so they are
   * passed to fetchForecast as they come (never copied or mapped).
   */
  samplePoints(
    route: Route,
    opts: { include?: readonly number[]; places?: readonly AlongItem<Place>[] },
  ): readonly SamplePoint[];
  fetchForecast(points: readonly SamplePoint[], opts: { signal: AbortSignal }): Promise<Forecast>;
  planTrip(input: PlanTripInput): PlannedTrip;
  rankDepartures(input: RankInput): DepartureOption[];
  bestDepartures(options: DepartureOption[], n: number): DepartureOption[];
  now(): number;
  announce(message: string): void;
  saveRecent(entry: RecentPlan): void;
  /** Runs work after the current frame (departure ranking is the heaviest step). */
  defer(fn: () => void): void;
  isOnline(): boolean;
  /** Is this point in Mongolia (country outline once known)? Default: always. */
  isInsideMongolia?(lat: number, lon: number): boolean;
  /** The main finding of a plan in one sentence, for the forecast and departure-change announcements. */
  describePlan?(plan: PlannedTrip, state: PlannerState): string | null;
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
/** A link's departure up to this long ago is kept (leaving now-ish); older moves to the next whole hour. */
export const PAST_GRACE_S = 30 * MINUTE;
/** A position this close to a settlement is labelled with its name alone, when the index cannot tell. */
const INSIDE_FALLBACK_M = 2000;
/** Kind nouns that open a subtitle («Тосгон, Эрдэнэ сум, …»); lower-cased inside a label's brackets. */
const KIND_NOUNS = /^(Тосгон|Суурин|Хороолол|Нуур|Уулын даваа|Хилийн боомт|Жуулчны бааз)$/u;
/** Positions are labelled by settlements up to this far away. */
const NEAR_M = 30_000;
/** A rate limit is waited out automatically when the service asks for at most this long. */
const MAX_AUTO_RETRY_S = 30 * MINUTE;
/** Departure changes are announced after this pause, so arrowing through times does not chatter. */
const DEPARTURE_ANNOUNCE_MS = 300;
/** The connection dropping is announced after this pause, unless a failure has said it already. */
export const OFFLINE_ANNOUNCE_MS = 1000;
/** A page shown again asks for a new forecast once the one it has is older than this (the on-device cache's own window). */
export const FORECAST_FRESH_S = HOUR;
/**
 * What the page shows from the clock changes only at :00 and :30 (departure
 * times every 30 minutes, the 30-minute grace, day words at midnight), so
 * the minute tick redraws the plan only when it crosses one of them.
 */
const NOW_STEP_S = 30 * MINUTE;
/** The half-hour step a clock time falls in. */
const nowStep = (t: number): number => Math.floor(t / NOW_STEP_S);

/**
 * An end as the recent list keeps it. A position from this device goes by
 * its place («Улаанбаатар», not «Улаанбаатар (миний байршил)»): opened again
 * later, it is where the person was then (qa-15).
 */
export function recentLabel(e: Endpoint): string {
  if (e.label !== MY_POSITION) return e.plainLabel;
  const own = ` (${MY_POSITION.toLowerCase()})`;
  return e.plainLabel.endsWith(own) ? e.plainLabel.slice(0, -own.length) : formatCoord(e.lat, e.lon);
}

export function errorKind<K extends string>(err: unknown, kinds: readonly K[], fallback: K): K {
  if (err && typeof err === 'object' && 'kind' in err) {
    const k = (err as { kind: unknown }).kind;
    if (typeof k === 'string' && (kinds as readonly string[]).includes(k)) return k as K;
  }
  return fallback;
}

function errorDetail(err: unknown): RoutingErrorDetail | undefined {
  const d = err && typeof err === 'object' ? (err as { detail?: unknown }).detail : undefined;
  return d === 'stalled' || d === 'timeout' ? d : undefined;
}

function retryAfterS(err: unknown): number | null {
  const v = err && typeof err === 'object' ? (err as { retryAfterS?: unknown }).retryAfterS : undefined;
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;
}

const ROUTING_KINDS: readonly RoutingErrorKind[] = ['network', 'corrupt', 'unsupported'];
/** Kinds src/forecast may report; 'network' and 'offline' both mean the request did not get through. */
const RAW_FORECAST_KINDS = [
  'offline',
  'network',
  'unreachable',
  'timeout',
  'rate-limited',
  'server',
  'bad-response',
] as const;

/** One name a position may go by. */
interface NameOption {
  endpoint: Endpoint;
  /** What the name is compared by: the label, or for «Миний байршил» the place it names. */
  key: string;
  /** Distance from the position to the named place, metres (Infinity for coordinates). */
  distM: number;
  /** A name finer than the settlement (a quarter, «Зайсан орчим»), not the coordinates. */
  finer: boolean;
  /** The position is in the named place or right next to it (the name alone, no «орчим»). */
  inside: boolean;
  /** For a name alone: the same place with «орчим», for when the other end has the name. */
  near?: NameOption;
}

/** One end as resolved, before the two ends are made to read differently. */
interface Resolved {
  state: EndpointState;
  /** A position's names, best first: the first is the one in `state`, the coordinates last. */
  options?: NameOption[];
  /** The settlement the end is in: a position's city or village, the city a quarter is part of, a place itself. */
  settlementId?: string;
}

const FINE_KINDS: ReadonlySet<string> = new Set(['district', 'village', 'town']);

const ok = (endpoint: Endpoint): EndpointState => ({ status: 'ok', endpoint });

/** Where a position's first name finer than its settlement is in its options, or 0. */
function finerName(r: Resolved): number {
  return Math.max(0, r.options?.findIndex((o) => o.finer) ?? 0);
}

/**
 * What tells two places of the same name apart, for each: the aimag when they
 * are in different aimags («Төв аймаг», «Ховд аймгийн төв»), otherwise the
 * first part of their subtitles that differs («тосгон», «Эрдэнэ сумын төв»),
 * otherwise the coordinates.
 */
function qualifiers(a: Place, subA: string, b: Place, subB: string): [string, string] {
  if (a.aimag && b.aimag && a.aimag !== b.aimag) return [aimagPhrase(a), aimagPhrase(b)];
  const pa = subA.split(', ');
  const pb = subB.split(', ');
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if (pa[i] !== pb[i] && pa[i] && pb[i]) return [lowerKind(pa[i]), lowerKind(pb[i])];
  }
  return [formatCoord(a.lat, a.lon), formatCoord(b.lat, b.lon)];
}

function aimagPhrase(p: Place): string {
  if (p.kind === 'capital') return 'Нийслэл';
  if (p.kind === 'aimag') return `${p.aimag} аймгийн төв`;
  return p.aimag === 'Улаанбаатар' ? 'Улаанбаатар' : `${p.aimag} аймаг`;
}

function lowerKind(part: string): string {
  return KIND_NOUNS.test(part) ? part.toLowerCase() : part;
}

/** Everything that belongs to a route, cleared: for a new trip without one, or a failure. */
const NO_ROUTE = {
  forecast: { status: 'idle' },
  plan: null,
  ranking: { status: 'idle' },
  rerouting: false,
} as const satisfies Partial<PlannerState>;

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
  private forecastRetry: ReturnType<typeof setTimeout> | undefined;
  private departureTimer: ReturnType<typeof setTimeout> | undefined;
  private offlineTimer: ReturnType<typeof setTimeout> | undefined;
  private lastProgressAt = 0;
  private disposed = false;
  /** The departure moved because the clock passed it (tick), not because the person chose another. */
  private departurePassed = false;

  constructor(deps: PlannerDeps) {
    this.deps = deps;
    this.state = {
      inputs: EMPTY_INPUTS,
      departure: nextWholeHour(deps.now()),
      departureAdjusted: false,
      now: deps.now(),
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
      rerouting: false,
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
    this.loadMeta();
  }

  dispose(): void {
    this.disposed = true;
    this.forecastAbort?.abort();
    clearTimeout(this.forecastRetry);
    clearTimeout(this.departureTimer);
    clearTimeout(this.offlineTimer);
    this.listeners.clear();
  }

  private loadMeta(): void {
    this.deps
      .loadMeta()
      .then((meta) => this.set({ meta }))
      .catch(() => {
        /* meta.json is optional for the planner: sizes fall back to the download's own length */
      });
  }

  private loadPlaces(): void {
    this.set({ places: 'loading' });
    this.reconcile();
    this.deps
      .loadPlaces()
      .then((index) => {
        this.placesIndex = index;
        this.set({ places: 'ready' });
        this.reconcile();
      })
      .catch(() => {
        this.set({ places: 'error' });
        this.deps.announce(this.state.online ? PLACES_ERROR : PLACES_ERROR_OFFLINE);
        this.reconcile();
      });
  }

  retryPlaces(): void {
    if (this.state.places === 'error') this.loadPlaces();
  }

  /**
   * Remember that a position came from this device, to label it «Миний байршил».
   * `nearby` is what the field could tell about it; it is used only when the
   * places index cannot name the position itself.
   */
  markOwnPosition(ref: EndpointRef, nearby: string): void {
    this.ownPositions.set(refToParam(ref), nearby);
  }

  /**
   * A trip opened again from the recent list starts where the person was
   * then, which is not «Миний байршил» now: the position goes by its place
   * name, as the list shows it (qa-15). `param` as in the URL.
   */
  forgetOwnPosition(param: string): void {
    this.ownPositions.delete(param);
  }

  /**
   * The clock moved: every minute, and with `shown` when the page is shown
   * again (qa-2). Departure hours that have gone by leave the ranking; a
   * departure that has gone by (the default next whole hour, or a link's
   * time) moves to the next whole hour and is said; shown again more than an
   * hour after the forecast was fetched, a new forecast is asked for (the
   * current one stays on screen meanwhile).
   */
  tick(shown = false): void {
    if (this.disposed) return;
    const now = this.deps.now();
    const gone = now - PAST_GRACE_S;
    let ranking = this.state.ranking;
    if (ranking.status === 'ok' && ranking.options.some((o) => o.departure < gone)) {
      const options = ranking.options.filter((o) => o.departure >= gone);
      ranking = { status: 'ok', options, best: this.deps.bestDepartures(options, BEST_COUNT) };
    }
    if (ranking !== this.state.ranking || nowStep(now) !== nowStep(this.state.now)) this.set({ now, ranking });
    if (this.state.departure < gone) {
      this.departurePassed = true;
      this.reconcile();
    }
    const f = this.state.forecast;
    if (shown && f.status === 'ok' && this.state.online && now - f.forecast.fetchedAt > FORECAST_FRESH_S) {
      this.refreshForecast();
    }
  }

  /** The browser's online/offline events. What failed for lack of a connection is tried again. */
  setOnline(online: boolean): void {
    if (online === this.state.online) return;
    this.set({ online });
    clearTimeout(this.offlineTimer);
    if (!online) {
      // Said after a moment, and not at all if the road network's download fails
      // for it meanwhile: that failure says «Интернэт холболтгүй байна.» itself,
      // with what it means for the trip, and once is enough (a11y-perf-10).
      this.offlineTimer = setTimeout(() => {
        if (this.disposed || this.state.online) return;
        const r = this.state.route;
        if (r.status === 'error' && r.kind === 'network') return;
        this.deps.announce(this.state.graph.status === 'ready' ? OFFLINE : OFFLINE_GENERIC);
      }, OFFLINE_ANNOUNCE_MS);
      return;
    }
    if (this.state.places === 'error') this.retryPlaces();
    const g = this.state.graph;
    if (g.status === 'error' && g.kind === 'network') this.retryGraph();
    const f = this.state.forecast;
    if (f.status === 'ok' && f.forecast.fromCache === true) this.refreshForecast();
    else if (f.status === 'error' && (f.kind === 'offline' || f.kind === 'unreachable' || f.kind === 'timeout')) {
      this.retryForecast();
    }
  }

  /**
   * The country outline arrived: points from links are checked against the
   * border now, not the bounding box (a point just over the border becomes
   * «outside»).
   */
  regionChanged(): void {
    this.reconcile();
  }

  /** New inputs from the URL. */
  setInputs(inputs: PlanInputs): void {
    this.set({ inputs });
    this.reconcile();
  }

  /** Start the road network download early (on idle once the first place is chosen). */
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
    if (r.status !== 'ok' || this.state.rerouting) return;
    this.fetchForecastFor(this.generation, r.route);
  }

  /**
   * Ask again for a forecast that came from the stored copy. The copy stays on
   * screen meanwhile and is kept if the new request fails too.
   */
  refreshForecast(): void {
    const r = this.state.route;
    if (r.status !== 'ok' || this.state.forecast.status !== 'ok' || this.state.rerouting) return;
    this.fetchForecastFor(this.generation, r.route, true);
  }

  /* ---------------------------------------------------------------- */

  private subtitleOf(place: Place): string {
    return this.placesIndex?.subtitle?.(place) ?? placeSubtitle(place);
  }

  /**
   * One end. A position from a link or this device is named after the
   * settlement it is in (PlaceIndex.pointNames); `options` holds its finer
   * names and its coordinates, for when the other end is in the same place.
   */
  private resolve(ref: EndpointRef | null): Resolved {
    if (!ref) return { state: { status: 'empty' } };
    if (ref.kind === 'place') {
      if (this.state.places === 'loading') return { state: { status: 'pending' } };
      const place = this.placesIndex?.byId(ref.id);
      if (!place) return { state: this.state.places === 'error' ? { status: 'pending' } : { status: 'unknown' } };
      // A quarter belongs to its city: «Зайсан» is in Улаанбаатар. The end row
      // then stands for the city too, so the city is not a stop 6 km on (qa-13).
      const at = this.placesIndex?.locate?.(place, NEAR_M);
      const within = at?.inside && at.place.id !== place.id ? at.place : undefined;
      return {
        state: {
          status: 'ok',
          endpoint: {
            ref,
            lat: place.lat,
            lon: place.lon,
            label: place.name,
            sublabel: this.subtitleOf(place),
            plainLabel: place.name,
            place,
            ...(within ? { settlement: within } : {}),
            aimag: place.aimag,
          },
        },
        settlementId: within?.id ?? place.id,
      };
    }
    if (this.deps.isInsideMongolia && !this.deps.isInsideMongolia(ref.lat, ref.lon)) return { state: { status: 'outside' } };
    if (this.state.places === 'loading') return { state: { status: 'pending' } };
    const p = { lat: ref.lat, lon: ref.lon };
    const index = this.placesIndex;
    let located: Located | undefined;
    if (index?.locate) located = index.locate(p, NEAR_M);
    else {
      const near = index?.nearest(p, NEAR_M);
      if (near) {
        const d = distanceM(near, p);
        located = { place: near, distM: d, inside: d <= INSIDE_FALLBACK_M };
      }
    }
    const names = index?.pointNames ? index.pointNames(p, NEAR_M) : located ? [located] : [];
    const first = names[0];
    // The settlement the position lies in: the trip's own start or end row stands for it.
    const settlement = located?.inside ? located.place : first?.inside ? first.place : undefined;
    const aimag = first?.place.aimag ?? located?.place.aimag;
    const base = { ref, lat: ref.lat, lon: ref.lon, settlement, aimag };
    // «Зайсан» when the point is at it, «Хужирт орчим» when only near.
    const nameOf = (n: Located) => (n.inside ? n.place.name : nearLabel(n.place.name));
    const coords = formatCoord(ref.lat, ref.lon);
    const settlementId = settlement?.id;

    const own = this.ownPositions.get(refToParam(ref));
    if (own !== undefined) {
      // The line under «Миний байршил» says where that is, as finely as the
      // index can: «Зайсан, Хан-Уул дүүрэг, Улаанбаатар»; a city needs no more
      // than its name: «Улаанбаатар», «Дархан орчим».
      const fine = names.find((n) => n.inside && FINE_KINDS.has(n.place.kind)) ?? first;
      let where = fine ? nameOf(fine) : own;
      if (fine && fine.place.kind !== 'capital' && fine.place.kind !== 'aimag') {
        where = `${where}, ${this.subtitleOf(fine.place)}`;
      }
      // Text that leaves the form names the place: «Улаанбаатар (миний байршил)».
      const mine = (name: string): Endpoint => ({
        ...base,
        label: MY_POSITION,
        sublabel: where,
        plainLabel: name ? `${name} (${MY_POSITION.toLowerCase()})` : MY_POSITION,
      });
      const option = (n: Located, i: number, inside = n.inside): NameOption => {
        const name = inside ? n.place.name : nearLabel(n.place.name);
        return {
          endpoint: mine(name),
          key: name,
          distM: n.distM,
          finer: i > 0,
          inside,
          ...(inside ? { near: option(n, i, false) } : {}),
        };
      };
      const options: NameOption[] = names.map((n, i) => option(n, i));
      if (options.length === 0) {
        options.push({ endpoint: mine(own), key: own || coords, distM: Infinity, finer: false, inside: false });
      }
      return { state: { status: 'ok', endpoint: options[0].endpoint }, options, settlementId };
    }
    const option = (n: Located, i: number, inside = n.inside): NameOption => {
      const label = inside ? n.place.name : nearLabel(n.place.name);
      return {
        endpoint: { ...base, label, sublabel: this.subtitleOf(n.place), plainLabel: label },
        key: label,
        distM: n.distM,
        finer: i > 0,
        inside,
        ...(inside ? { near: option(n, i, false) } : {}),
      };
    };
    const options: NameOption[] = names.map((n, i) => option(n, i));
    // Far from any settlement the label is the coordinates.
    options.push({
      endpoint: { ...base, label: coords, sublabel: '', plainLabel: coords },
      key: coords,
      distM: Infinity,
      finer: false,
      inside: false,
    });
    return { state: { status: 'ok', endpoint: options[0].endpoint }, options, settlementId };
  }

  /**
   * Both ends, with labels that differ. A position is named after its
   * settlement («Улаанбаатар — Өлгий»); when both ends are in the same one,
   * a position goes by its finer name instead («1-р хороолол — Зайсан»).
   * If the labels still match, a position gives way to a chosen place; of two
   * positions, the one farther from the shared name gives way. It takes its
   * next name if that is a place it is in or right next to, otherwise the
   * shared name with «орчим» («Бага Тойрог — Бага Тойрог орчим»): never the
   * name of a quarter it is not in. Two places of the same name are told
   * apart by aimag, or by the first part of their subtitles that differs:
   * «Эрдэнэ (тосгон)». Two ends at the same point (the route then says so)
   * share one name, decided before either is relabelled.
   */
  private resolveEnds(a: EndpointRef | null, b: EndpointRef | null): [EndpointState, EndpointState] {
    const ra = this.resolve(a);
    const rb = this.resolve(b);
    const sa = ra.state;
    const sb = rb.state;
    if (sa.status !== 'ok' || sb.status !== 'ok') return [sa, sb];
    const same = !!ra.settlementId && ra.settlementId === rb.settlementId;
    let ia = same ? finerName(ra) : 0;
    let ib = same ? finerName(rb) : 0;
    const ka = ra.options?.[ia]?.key ?? sa.endpoint.label;
    const kb = rb.options?.[ib]?.key ?? sb.endpoint.label;
    const pick = (r: Resolved, i: number, s: EndpointState): EndpointState =>
      r.options?.[i] ? ok(r.options[i].endpoint) : s;

    if (distanceM(sa.endpoint, sb.endpoint) < SAME_POINT_M) {
      // One name for both: a chosen place's, else the start's.
      const key = !ra.options || rb.options ? ka : kb;
      const lead = (!ra.options || rb.options ? pick(ra, ia, sa) : pick(rb, ib, sb)) as { endpoint: Endpoint };
      const named = (r: Resolved, i: number, s: EndpointState): EndpointState => {
        if (!r.options) return s;
        const own = r.options.find((o) => o.key === key) ?? r.options.find((o) => o.near?.key === key)?.near;
        if (own) return ok(own.endpoint);
        const e = (pick(r, i, s) as { endpoint: Endpoint }).endpoint;
        const { label, sublabel, plainLabel } = lead.endpoint;
        return ok(e.label === MY_POSITION ? e : { ...e, label, sublabel, plainLabel });
      };
      return [named(ra, ia, sa), named(rb, ib, sb)];
    }
    if (ka !== kb) return [pick(ra, ia, sa), pick(rb, ib, sb)];

    if (ra.options || rb.options) {
      const dist = (r: Resolved, i: number) => r.options?.[i]?.distM ?? 0;
      const aYields = !rb.options || (!!ra.options && dist(ra, ia) >= dist(rb, ib));
      const mover = aYields ? ra : rb;
      const from = aYields ? ia : ib;
      const options = mover.options!;
      const next = options.findIndex((o, i) => i > from && o.key !== ka && o.inside);
      let moved: EndpointState | null = null;
      if (next >= 0) moved = ok(options[next].endpoint);
      else if (options[from]?.near) moved = ok(options[from].near.endpoint);
      else {
        const later = options.findIndex((o, i) => i > from && o.key !== ka);
        if (later >= 0) moved = ok(options[later].endpoint);
      }
      const fixed = aYields ? pick(rb, ib, sb) : pick(ra, ia, sa);
      const mine = moved ?? (aYields ? pick(ra, ia, sa) : pick(rb, ib, sb));
      return aYields ? [mine, fixed] : [fixed, mine];
    }
    const ea = sa.endpoint;
    const eb = sb.endpoint;
    if (ea.place && eb.place && ea.place.id !== eb.place.id) {
      const [qa, qb] = qualifiers(ea.place, ea.sublabel, eb.place, eb.sublabel);
      const named = (e: Endpoint, q: string): EndpointState => {
        const label = `${e.label} (${q})`;
        return { status: 'ok', endpoint: { ...e, label, plainLabel: label } };
      };
      return [named(ea, qa), named(eb, qb)];
    }
    return [sa, sb];
  }

  private reconcile(): void {
    const { inputs } = this.state;
    const [from, to] = this.resolveEnds(inputs.a, inputs.b);
    const now = this.deps.now();
    const past = inputs.t !== null && inputs.t < now - PAST_GRACE_S;
    const departure = inputs.t !== null && !past ? inputs.t : nextWholeHour(now);
    const departureMoved = departure !== this.state.departure;
    const passed = this.departurePassed;
    this.departurePassed = false;
    this.set({ from, to, departure, departureAdjusted: past, now });

    const key =
      from.status === 'ok' && to.status === 'ok' ? `${refKey(inputs.a)}|${refKey(inputs.b)}|${inputs.p}` : null;

    if (key !== this.routeKey) {
      this.routeKey = key;
      this.generation++;
      this.forecastAbort?.abort();
      this.forecastAbort = null;
      clearTimeout(this.forecastRetry);
      clearTimeout(this.departureTimer);
      // With the road network on the device a new route takes a moment: the
      // previous plan stays on screen, dimmed, until the new one replaces it.
      const keep =
        key !== null && this.state.route.status === 'ok' && this.state.plan !== null && this.state.graph.status === 'ready';
      if (keep) this.set({ rerouting: true });
      else this.set({ ...NO_ROUTE, route: { status: 'idle' } });
      if (key && from.status === 'ok' && to.status === 'ok') {
        void this.runRoute(this.generation, from.endpoint, to.endpoint, inputs.p);
      }
    } else if (departureMoved && !this.state.rerouting) {
      // (While a new route is on its way, it is planned with this departure when it arrives.)
      this.computePlan();
      this.announceDeparture(passed);
    }
  }

  /**
   * After a pause, say what the new departure means: when, arrival, the main
   * finding; `passed`: the clock went past the previous one.
   */
  private announceDeparture(passed = false): void {
    clearTimeout(this.departureTimer);
    const gen = this.generation;
    this.departureTimer = setTimeout(() => {
      const plan = this.state.plan;
      if (this.disposed || gen !== this.generation || !plan) return;
      const finding = this.deps.describePlan?.(plan, this.state) ?? null;
      const say = passed ? departurePassed : departureChanged;
      this.deps.announce(say(plan.departure, plan.arrival, this.deps.now(), finding));
    }, DEPARTURE_ANNOUNCE_MS);
  }

  private ensureGraph(): Promise<DataMeta> {
    if (!this.graphPromise) {
      const router = this.deps.router();
      const metaBytes = this.state.meta?.files.graph.bytes ?? null;
      this.set({ graph: { status: 'loading', loaded: 0, total: metaBytes, phase: 'download' } });
      this.lastProgressAt = 0;
      this.graphPromise = router
        .load((p: LoadProgress & { phase?: GraphPhase }) => {
          const g = this.state.graph;
          if (g.status !== 'loading') return;
          const phase: GraphPhase = p.phase ?? 'download';
          const now = Date.now();
          const done = p.totalBytes !== null && p.loadedBytes >= p.totalBytes;
          if (phase === g.phase && !done && now - this.lastProgressAt < PROGRESS_INTERVAL_MS) return;
          this.lastProgressAt = now;
          if (phase === 'stalled' && g.phase !== 'stalled') this.deps.announce(GRAPH_STALLED);
          this.set({
            graph: {
              status: 'loading',
              loaded: p.loadedBytes,
              total: p.totalBytes ?? this.state.meta?.files.graph.bytes ?? null,
              phase,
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
          const detail = errorDetail(err);
          this.set({ graph: detail ? { status: 'error', kind, detail } : { status: 'error', kind } });
          this.deps.resetRouter();
          throw err;
        });
    }
    return this.graphPromise;
  }

  private graphBytes(): number | null {
    const g = this.state.graph;
    return (g.status === 'loading' ? g.total : null) ?? this.state.meta?.files.graph.bytes ?? null;
  }

  private async runRoute(gen: number, from: Endpoint, to: Endpoint, profile: Profile): Promise<void> {
    const stale = () => gen !== this.generation || this.disposed;

    if (
      (from.place && to.place && from.place.id === to.place.id) ||
      distanceM(from, to) < SAME_POINT_M
    ) {
      this.set({ ...NO_ROUTE, route: { status: 'failed', reason: 'same-point' } });
      this.deps.announce(ROUTE_FAILURE['same-point']);
      return;
    }

    if (this.state.graph.status !== 'ready') {
      this.set({ ...NO_ROUTE, route: { status: 'waiting' } });
      const pending = this.ensureGraph();
      // Said once per wait; offline, the failure below says what happened instead.
      if (this.state.online) this.deps.announce(graphWait(this.graphBytes()));
      try {
        await pending;
      } catch (err) {
        if (stale()) return;
        const kind = errorKind(err, ROUTING_KINDS, 'network');
        const detail = errorDetail(err);
        this.set({ ...NO_ROUTE, route: detail ? { status: 'error', kind, detail } : { status: 'error', kind } });
        this.announceGraphError({ kind, detail });
        return;
      }
    }
    if (stale()) return;

    if (!this.state.rerouting) this.set({ route: { status: 'routing' } });
    const router = this.deps.router();
    try {
      const res = await router.route({ lat: from.lat, lon: from.lon }, { lat: to.lat, lon: to.lon }, profile);
      if (stale()) return;
      if (!res.ok) {
        this.set({ ...NO_ROUTE, route: { status: 'failed', reason: res.reason } });
        this.deps.announce(ROUTE_FAILURE[res.reason]);
        return;
      }
      const route = res.route;
      const [along, fuel, fastest] = await Promise.all([
        router.placesAlong(route, PLACES_CORRIDOR_M).catch(() => [] as AlongItem<Place>[]),
        router.fuelAlong(route, FUEL_CORRIDOR_M).catch(() => [] as AlongItem<FuelStation>[]),
        // The paved choice is only meaningful next to the fastest route: the summary says
        // whether they coincide or what the paved one costs (design-desktop-8).
        profile === 'paved'
          ? router
              .route({ lat: from.lat, lon: from.lon }, { lat: to.lat, lon: to.lon }, 'fastest')
              .then((f) =>
                f.ok
                  ? { distanceM: f.route.distanceM, durationS: f.route.durationS, surfaceM: f.route.surfaceM }
                  : undefined,
              )
              .catch(() => undefined)
          : Promise.resolve(undefined),
      ]);
      if (stale()) return;

      // One update: the new route, no forecast yet (the previous trip's must not
      // be planned onto this route), the end of any dimmed previous plan.
      this.set({
        route: fastest ? { status: 'ok', route, places: along, fuel, fastest } : { status: 'ok', route, places: along, fuel },
        forecast: { status: 'loading' },
        ranking: { status: 'idle' },
        rerouting: false,
      });
      this.computePlan();
      // The arrival is the largest text on screen; it is said with its day.
      const plan = this.state.plan;
      this.deps.announce(
        routeFound(route.distanceM, plan?.durationS ?? route.durationS, plan?.arrival ?? null, this.deps.now()),
      );
      this.remember(from, to, profile);
      this.fetchForecastFor(gen, route);
    } catch (err) {
      if (stale()) return;
      const kind = errorKind(err, ROUTING_KINDS, 'network');
      this.set({ ...NO_ROUTE, route: { status: 'error', kind } });
      this.announceGraphError({ kind });
    }
  }

  /** Offline, the failure's own words start with «Интернэт холболтгүй байна.»: the generic notice is not said too. */
  private announceGraphError(e: { kind: RoutingErrorKind; detail?: RoutingErrorDetail }): void {
    const online = this.deps.isOnline();
    if (!online) clearTimeout(this.offlineTimer);
    this.deps.announce(graphErrorText(e, online, this.graphBytes()));
  }

  private remember(from: Endpoint, to: Endpoint, profile: Profile): void {
    try {
      this.deps.saveRecent({
        a: refToParam(from.ref),
        b: refToParam(to.ref),
        p: profile,
        aLabel: recentLabel(from),
        bLabel: recentLabel(to),
        at: this.deps.now(),
      });
    } catch {
      /* history is a convenience */
    }
  }

  private fetchForecastFor(gen: number, route: Route, keepCurrent = false): void {
    this.forecastAbort?.abort();
    clearTimeout(this.forecastRetry);
    const ctrl = new AbortController();
    this.forecastAbort = ctrl;
    if (!keepCurrent) this.set({ forecast: { status: 'loading' }, ranking: { status: 'idle' } });

    const r = this.state.route;
    // The same stops planTrip lays out, so each named row reads its own forecast.
    const places = r.status === 'ok' && r.route === route ? this.stopPlaces(r.places) : [];
    let points: readonly SamplePoint[];
    try {
      points = this.deps.samplePoints(route, { places });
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
        // What the forecast says for the trip, not only that it arrived.
        const plan = this.state.plan;
        this.deps.announce(forecastReady(plan ? (this.deps.describePlan?.(plan, this.state) ?? null) : null));
        this.rank(gen, route, forecast);
      })
      .catch((err: unknown) => {
        if (ctrl.signal.aborted || isAbort(err) || gen !== this.generation) return;
        if (keepCurrent && this.state.forecast.status === 'ok') return;
        const failure = this.forecastFailure(err);
        this.set({ forecast: { status: 'error', ...failure } });
        this.deps.announce(forecastErrorText(failure));
        if (failure.retryAt !== undefined) {
          const waitMs = Math.max(0, failure.retryAt - this.deps.now()) * 1000;
          this.forecastRetry = setTimeout(() => {
            if (!this.disposed && gen === this.generation) this.retryForecast();
          }, waitMs);
        }
      });
  }

  /** What really happened, in the planner's words (offline only when the device says so). */
  private forecastFailure(err: unknown): ForecastFailure {
    const raw = errorKind(err, RAW_FORECAST_KINDS, 'bad-response');
    switch (raw) {
      case 'offline':
      case 'network':
      case 'unreachable':
        return { kind: this.deps.isOnline() ? 'unreachable' : 'offline' };
      case 'rate-limited': {
        const wait = retryAfterS(err);
        if (wait !== null && wait <= MAX_AUTO_RETRY_S) {
          return { kind: 'rate-limited', retryAt: this.deps.now() + Math.max(wait, 1) };
        }
        const limit = err && typeof err === 'object' ? (err as { limit?: unknown }).limit : undefined;
        return limit === 'minutely' || limit === 'hourly' || limit === 'daily'
          ? { kind: 'rate-limited', limit }
          : { kind: 'rate-limited' };
      }
      default:
        return { kind: raw };
    }
  }

  private computePlan(): void {
    const r = this.state.route;
    const { from, to } = this.state;
    if (r.status !== 'ok' || from.status !== 'ok' || to.status !== 'ok') return;
    const forecast = this.state.forecast.status === 'ok' ? this.state.forecast.forecast : null;
    const places = this.stopPlaces(r.places);
    try {
      const plan = this.deps.planTrip({
        route: r.route,
        departure: this.state.departure,
        speedFactor: 1,
        forecast,
        places,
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

  /**
   * The places along the route that become stops. A position inside a
   * settlement: the start (end) row is that settlement, so the settlement is
   * not listed again beside it.
   */
  private stopPlaces(along: AlongItem<Place>[]): AlongItem<Place>[] {
    const { from, to } = this.state;
    const ids = [from, to].map((e) => (e.status === 'ok' ? e.endpoint.settlement?.id : undefined));
    const own = new Set(ids.filter(Boolean));
    return own.size > 0 ? along.filter((a) => !own.has(a.item.id)) : along;
  }

  private rank(gen: number, route: Route, forecast: Forecast): void {
    this.set({ ranking: { status: 'computing' } });
    this.deps.defer(() => {
      if (gen !== this.generation || this.disposed) return;
      try {
        const first = forecast.points[0]?.hourly.time[0] ?? forecast.fetchedAt;
        const from = Math.max(nextWholeHour(this.deps.now()), Math.ceil(first / HOUR) * HOUR);
        // The stops computePlan gives planTrip, so the chosen departure's numbers match the plan's.
        const r = this.state.route;
        const a = this.state.from;
        const b = this.state.to;
        const stops =
          r.status === 'ok' && r.route === route && a.status === 'ok' && b.status === 'ok'
            ? {
                places: this.stopPlaces(r.places),
                fuel: r.fuel,
                startLabel: a.endpoint.label,
                endLabel: b.endpoint.label,
              }
            : {};
        const options = this.deps.rankDepartures({
          route,
          forecast,
          from,
          to: forecast.horizon,
          stepS: HOUR,
          speedFactor: 1,
          ...stops,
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
