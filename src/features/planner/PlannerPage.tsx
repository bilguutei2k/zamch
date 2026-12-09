/**
 * The planner screen. Inputs live in the URL; this component only reads the
 * URL and writes new hashes.
 *
 * Top to bottom: the form (once a trip is chosen, at every width, a short trip
 * bar that opens the form in place), the head (the answer: the summary, or
 * the summary's own layout with dashes and the state of the answer while it
 * is on its way), the map, then the rest of the results. The head is as tall
 * as the answer will be, so the map does not move when the answer arrives.
 *
 * A new route for a changed trip keeps the previous plan on screen, dimmed
 * and marked busy, until the new one replaces it in one go.
 *
 * News that arrives on its own (offline) goes to the dock, never into the
 * page above the content. A forecast from the stored copy is said in the
 * summary, where the forecast is.
 *
 * With no trip chosen: the form, the recent trips right under it (a
 * returning person sees the last trip in the first screen), the overview
 * map, then what the tool does.
 */

import type { VNode } from 'preact';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { Place, Profile } from '../../contracts';
import { navigate } from '../../app/router';
import type { Theme } from '../../app/theme';
import { SNAP_NOTE_M, formatIsoDate, placeSubtitle } from '../../lib/format';
import { DEFAULT_FORECAST_DAYS } from '../../forecast';
import { DAY, HOUR, nowS } from '../../lib/time';
import { MapView, type MapTrip } from '../../map/MapView';
import { isLowData, type ConnectionHint } from '../../pwa/config';
import { useDockMessage, type DockMessage } from '../../ui/dock';
import { Notice } from '../../ui/Notice';
import {
  GRAPH_BUILDING,
  GRAPH_ONCE,
  GRAPH_STALLED,
  GRAPH_THEN_ROUTE,
  OFFLINE,
  OFFLINE_GENERIC,
  PLACES_ERROR,
  PLACES_ERROR_OFFLINE,
  RESULTS_FAILED,
  RETRY,
  ROUTE_FAILURE,
  ROUTING,
  dateGenitive,
  graphAmount,
  graphErrorText,
  graphOffline,
  graphProgress,
} from './copy';
import type { Endpoint, PlannerController, PlannerState, PlaceIndexLike } from './controller';
import { loadRecent, type RecentPlan } from './recent';
import { coverage } from './results/summary-logic';
import { useResultsModule } from './results/lazy';
import { Summary, SummaryHold, mayRunLong, type SummaryLayout } from './results/Summary';
import { TripBar, TripForm } from './TripForm';
import { usePlanner } from './usePlanner';
import { parsePlanParams, parseRef, planHash, type EndpointRef, type PlanInputs } from './url';

interface Props {
  params: URLSearchParams;
  theme: Theme;
}

const DESKTOP_QUERY = '(min-width: 1024px)';

function useMedia(query: string): boolean {
  const [match, setMatch] = useState(() => {
    try {
      return matchMedia(query).matches;
    } catch {
      return false;
    }
  });
  useEffect(() => {
    let mq: MediaQueryList;
    try {
      mq = matchMedia(query);
    } catch {
      return;
    }
    const on = () => setMatch(mq.matches);
    on();
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [query]);
  return match;
}

function skipToResults(e: MouseEvent): void {
  // A plain #results link would be taken for a route by the hash router.
  e.preventDefault();
  document.getElementById('results')?.focus();
}

function openRecent(r: RecentPlan, c: PlannerController): void {
  const a = parseRef(r.a);
  const b = parseRef(r.b);
  if (!a || !b) return;
  // A trip planned from «Миний байршил» starts where the person was then: it
  // opens under the name the list gives it, not as their position now (qa-15).
  c.forgetOwnPosition(r.a);
  c.forgetOwnPosition(r.b);
  navigate(planHash({ a, b, t: null, p: r.p }));
}

/** Data saver on, or a 2G connection: nothing is downloaded ahead of need. */
function lowData(): boolean {
  try {
    return isLowData((navigator as Navigator & { connection?: ConnectionHint }).connection);
  } catch {
    return false;
  }
}

function whenIdle(fn: () => void): void {
  const ric = (window as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number })
    .requestIdleCallback;
  if (ric) ric(fn, { timeout: 4000 });
  else setTimeout(fn, 1500);
}

function unusable(s: PlannerState['from']): boolean {
  return s.status === 'unknown' || s.status === 'outside' || s.status === 'empty';
}

/** Both ends are given and usable, so an answer is on its way (or here). */
function tripChosen(state: PlannerState): boolean {
  return !!state.inputs.a && !!state.inputs.b && !unusable(state.from) && !unusable(state.to);
}

function graphBytes(state: PlannerState): number | null {
  const g = state.graph;
  return (g.status === 'loading' ? g.total : null) ?? state.meta?.files.graph.bytes ?? null;
}

export function PlannerPage({ params, theme }: Props) {
  const [state, c] = usePlanner();
  const desktop = useMedia(DESKTOP_QUERY);
  const paramKey = params.toString();
  const formArea = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);

  // Before paint, so the first frame already shows the link's trip (no jump).
  useLayoutEffect(() => {
    c.setInputs(parsePlanParams(new URLSearchParams(paramKey)));
  }, [c, paramKey]);

  const go = (patch: Partial<PlanInputs>) => navigate(planHash({ ...state.inputs, ...patch }));

  const onEndpoint = (which: 'a' | 'b', ref: EndpointRef, own?: { nearby: string }) => {
    if (own) c.markOwnPosition(ref, own.nearby);
    go({ [which]: ref });
  };

  // The road network starts downloading on idle once the first place is
  // chosen (in the form or from a link), so it is often there when the trip
  // is: someone who only looks around spends nothing. With data saver or on
  // 2G it waits until both ends are chosen and the size is on screen.
  const oneEnd = state.from.status === 'ok' || state.to.status === 'ok';
  useEffect(() => {
    if (oneEnd && !lowData()) whenIdle(() => c.prefetchGraph());
  }, [c, oneEnd]);

  const index = c.places();
  const route = state.route.status === 'ok' ? state.route : null;
  const stale = state.rerouting;
  const trip: MapTrip | null = useMemo(
    () =>
      route
        ? { route: route.route, spans: state.plan?.spans ?? [], stops: state.plan?.stops ?? [], fuel: route.fuel }
        : null,
    [route, state.plan],
  );

  const chosen = tripChosen(state);
  // A link's trip whose place names are still loading: what the summary holds
  // room for (a place far from any road) is not known yet, so the map comes in
  // under the summary once it is, rather than being pushed down then.
  const namesPending =
    chosen && state.places === 'loading' && (state.from.status === 'pending' || state.to.status === 'pending');
  const [editing, setEditing] = useState(false);
  const compact = chosen && !editing;

  // The suggestion highlighted in a place field's list, drawn on the overview map in its end's place.
  const [preview, setPreview] = useState<{ field: 'from' | 'to'; place: Place } | null>(null);
  const onPreview = (field: 'from' | 'to', place: Place | null) =>
    setPreview((cur) => (place ? { field, place } : cur?.field === field ? null : cur));
  const mapPreview = useMemo(
    () =>
      preview
        ? { field: preview.field, end: { lat: preview.place.lat, lon: preview.place.lon, label: preview.place.name } }
        : null,
    [preview],
  );

  // The form folds into the trip bar as soon as both ends are chosen; if focus
  // was in the form, it goes to the bar, not to nowhere. (A page opened from a
  // link leaves focus where the browser put it.)
  const wasChosen = useRef(chosen);
  useLayoutEffect(() => {
    if (chosen && !wasChosen.current && !editing) {
      const active = document.activeElement;
      if (active && active !== document.body && formArea.current?.contains(active)) bar.current?.focus();
    }
    wasChosen.current = chosen;
  }, [chosen]);

  useEffect(() => {
    const f = state.from.status === 'ok' ? state.from.endpoint.plainLabel : null;
    const t = state.to.status === 'ok' ? state.to.endpoint.plainLabel : null;
    document.title = f && t ? `${f} — ${t} · Замч` : 'Замч';
  }, [state.from, state.to]);

  useDockMessage('offline', offlineMessage(state, chosen));

  // While a new route is on its way the previous results stay exactly as they
  // were: the same element, so nothing below the map is redrawn until the new
  // plan replaces it.
  const lazy = useResultsModule(chosen);
  const shown = useRef<VNode | null>(null);
  let results: VNode | null = null;
  if (chosen && route && state.plan) {
    if (stale && shown.current) results = shown.current;
    else if (lazy.mod) {
      const { Results } = lazy.mod;
      results = <Results state={state} route={route} plan={state.plan} c={c} onDeparture={(t) => go({ t })} />;
    } else if (lazy.failed) {
      results = (
        <Notice tone="error" action={{ label: RETRY, onClick: lazy.retry }}>
          <p>{RESULTS_FAILED}</p>
        </Notice>
      );
    }
  }
  shown.current = results;

  return (
    <div class={`planner${chosen ? ' planner--trip' : ''}${compact ? ' is-compact' : ''}`}>
      <div class="planner__form" ref={formArea}>
        <h1 class="vh">Аялал төлөвлөх</h1>
        {chosen && <TripBar state={state} expanded={editing} onToggle={() => setEditing(!editing)} barRef={bar} />}
        <TripForm
          state={state}
          index={index}
          onEndpoint={onEndpoint}
          onSwap={() => go({ a: state.inputs.b, b: state.inputs.a })}
          onDeparture={(t) => go({ t })}
          onProfile={(p: Profile) => go({ p })}
          onPreview={onPreview}
        />
        {!chosen && <Recent index={index} c={c} />}
      </div>

      {chosen && (
        <div
          class={`planner__head${stale ? ' is-stale' : ''}`}
          aria-busy={stale || answerPending(state) ? true : undefined}
        >
          <Head state={state} c={c} />
        </div>
      )}

      {!namesPending && (
        <div class="planner__map">
          <a class="skip skip--map" href="#results" onClick={skipToResults}>
            Газрын зургийг алгасах
          </a>
          <MapView
            theme={theme}
            places={index?.all ?? null}
            trip={trip}
            cooperative={!desktop}
            from={state.from.status === 'ok' ? state.from.endpoint : null}
            to={state.to.status === 'ok' ? state.to.endpoint : null}
            online={state.online}
            settled={state.forecast.status !== 'loading'}
            preview={mapPreview}
          />
        </div>
      )}

      <div
        id="results"
        class={`planner__results${stale ? ' is-stale' : ''}`}
        tabIndex={-1}
        aria-busy={stale ? true : undefined}
      >
        {chosen ? results : <Intro state={state} c={c} />}
      </div>
    </div>
  );
}

/** The answer is still on its way (not here, and nothing failed). */
function answerPending(state: PlannerState): boolean {
  const r = state.route.status;
  if ((r === 'ok' && state.plan) || r === 'failed' || r === 'error') return false;
  return !(state.places === 'error' && (state.from.status === 'pending' || state.to.status === 'pending'));
}

/**
 * What the dock says about the connection; null when online or when the head
 * already says it. With a plan shown, the summary says it next to the
 * forecast (its age, or why there is none), so the dock stays quiet.
 */
function offlineMessage(state: PlannerState, chosen: boolean): DockMessage | null {
  if (state.online) return null;
  if (state.route.status === 'ok' && state.plan) return null;
  const g = state.graph;
  if (g.status === 'ready') return { text: OFFLINE, tone: 'quiet' };
  if (g.status === 'error' && g.kind === 'network') {
    // With a trip chosen, the head says it in the same words; once is enough.
    return chosen ? null : { text: graphOffline(graphBytes(state)), tone: 'quiet' };
  }
  return { text: OFFLINE_GENERIC, tone: 'quiet' };
}

/** A chosen place this far from any road gets a note in the summary; its line is held from the start. */
function farFromRoad(e: Endpoint | null): boolean {
  return !!e?.place && e.place.snapM > SNAP_NOTE_M;
}

/** Longer than any drive in Mongolia, nonstop. */
const LONGEST_TRIP_S = 40 * HOUR;

/**
 * The trip may run past the forecast's last hour. Decided from the clock and
 * the departure alone, never from the forecast itself, so the answer is held
 * the same before and after the forecast arrives: the request covers
 * DEFAULT_FORECAST_DAYS days from the last UTC midnight (src/forecast).
 */
export function mayOutrunForecast(departure: number, now: number): boolean {
  const end = Math.floor(now / DAY) * DAY + DEFAULT_FORECAST_DAYS * DAY - HOUR;
  return departure < end + HOUR && departure + LONGEST_TRIP_S > end;
}

/** What the summary holds room for, from the inputs alone (see SummaryLayout). */
function summaryLayout(state: PlannerState, now: number): SummaryLayout {
  const from = state.from.status === 'ok' ? state.from.endpoint : null;
  const to = state.to.status === 'ok' ? state.to.endpoint : null;
  return {
    paved: state.inputs.p === 'paved',
    snap: (farFromRoad(from) ? 1 : 0) + (farFromRoad(to) ? 1 : 0),
    coverage: mayOutrunForecast(state.departure, now),
    long: mayRunLong(from, to),
  };
}

/** The answer, or the summary's layout with what stands in for it. Phones see this in the first screen. */
function Head({ state, c }: { state: PlannerState; c: PlannerController }) {
  const { from, to, route: r } = state;
  const now = nowS();
  const layout = summaryLayout(state, now);

  if (r.status === 'ok' && state.plan && from.status === 'ok' && to.status === 'ok') {
    const f = state.forecast;
    const forecast = f.status === 'ok' ? f.forecast : null;
    return (
      <Summary
        plan={state.plan}
        route={r.route}
        forecast={f}
        coverage={coverage(state.plan, r.route, forecast)}
        layout={layout}
        ends={{ from: from.endpoint.label, to: to.endpoint.label }}
        destinationAimag={to.endpoint.aimag}
        now={now}
        online={state.online}
        // A forecast from the stored copy stays on screen while a new one is asked for.
        onRetryForecast={() => (f.status === 'ok' ? c.refreshForecast() : c.retryForecast())}
        fastest={r.fastest}
      />
    );
  }

  return (
    <SummaryHold layout={layout} online={state.online}>
      <HeadStatus state={state} c={c} />
    </SummaryHold>
  );
}

/** Where the answer is: names loading, the road network downloading, routing, or what went wrong. */
function HeadStatus({ state, c }: { state: PlannerState; c: PlannerController }) {
  const { from, to, route: r, graph: g } = state;

  if (from.status === 'pending' || to.status === 'pending') {
    // While names load, the trip bar says so where the names will be.
    return state.places === 'error' ? <PlacesError state={state} c={c} /> : null;
  }

  if (r.status === 'failed') {
    return (
      <Notice tone="error">
        <p>{ROUTE_FAILURE[r.reason]}</p>
      </Notice>
    );
  }

  if (r.status === 'error') {
    const offline = r.kind === 'network' && !state.online;
    // Offline it starts again by itself; a browser that cannot route gains nothing from a retry.
    const retry = !offline && r.kind !== 'unsupported';
    return (
      <Notice tone={offline ? 'quiet' : 'error'} action={retry ? { label: RETRY, onClick: () => c.retryGraph() } : undefined}>
        <p>{graphErrorText(r, state.online, graphBytes(state))}</p>
      </Notice>
    );
  }

  if (r.status === 'waiting' && g.status === 'loading') return <Download state={state} />;
  return <p class="meta">{ROUTING}</p>;
}

function Download({ state }: { state: PlannerState }) {
  const g = state.graph;
  if (g.status !== 'loading') return null;
  const ratio = g.total ? Math.min(1, g.loaded / g.total) : 0;
  const text =
    g.phase === 'build'
      ? GRAPH_BUILDING
      : g.phase === 'stalled'
        ? `${graphProgress(g.loaded, g.total)} ${GRAPH_STALLED}`
        : `${graphProgress(g.loaded, g.total)} ${GRAPH_THEN_ROUTE}`;
  return (
    <div class="download" role="group" aria-label="Замын сүлжээ">
      <p class="download__text">{text}</p>
      <div
        class="progress"
        role="progressbar"
        aria-label="Замын сүлжээг татах явц"
        aria-valuemin={0}
        aria-valuemax={g.total ?? undefined}
        aria-valuenow={g.total ? g.loaded : undefined}
        aria-valuetext={graphAmount(g.loaded, g.total)}
      >
        <div class="progress__bar" style={{ transform: `scaleX(${g.phase === 'build' ? 1 : ratio})` }} />
      </div>
      <p class="meta">{GRAPH_ONCE}</p>
    </div>
  );
}

function PlacesError({ state, c }: { state: PlannerState; c: PlannerController }) {
  return state.online ? (
    <Notice tone="error" action={{ label: RETRY, onClick: () => c.retryPlaces() }}>
      <p>{PLACES_ERROR}</p>
    </Notice>
  ) : (
    <Notice tone="quiet">
      <p>{PLACES_ERROR_OFFLINE}</p>
    </Notice>
  );
}

/** Recent trips with the same names get the subtitle of the end that differs. */
function recentLines(list: RecentPlan[], index: PlaceIndexLike | null): string[] {
  const base = list.map((r) => `${r.aLabel} — ${r.bLabel}`);
  const sub = (ref: string) => {
    const r = parseRef(ref);
    const p = r?.kind === 'place' ? index?.byId(r.id) : undefined;
    return p ? placeSubtitle(p) : null;
  };
  return list.map((r, i) => {
    const twins = list.filter((_, j) => j !== i && base[j] === base[i]);
    if (twins.length === 0) return base[i];
    const aDiffers = twins.some((o) => o.a !== r.a);
    const bDiffers = twins.some((o) => o.b !== r.b);
    const aSub = aDiffers ? sub(r.a) : null;
    const bSub = bDiffers ? sub(r.b) : null;
    const a = aSub ? `${r.aLabel} (${aSub})` : r.aLabel;
    const b = bSub ? `${r.bLabel} (${bSub})` : r.bLabel;
    return `${a} — ${b}`;
  });
}

/**
 * The last trips planned on this device, right under the form. Read before
 * the first paint, so the map below does not move when they appear.
 */
function Recent({ index, c }: { index: PlaceIndexLike | null; c: PlannerController }) {
  const [recent] = useState<RecentPlan[]>(loadRecent);
  if (recent.length === 0) return null;
  const lines = recentLines(recent, index);
  return (
    <div class="recent">
      <h2 class="recent__h">Сүүлд хайсан</h2>
      <ul class="recent__list">
        {recent.map((r, i) => (
          <li key={`${r.a}|${r.b}|${r.p}`}>
            <button type="button" class="recent__btn" onClick={() => openRecent(r, c)}>
              <span class="recent__trip">{lines[i]}</span>
              {r.p === 'paved' && <span class="meta"> · хатуу хучилттай замаар</span>}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Nothing chosen yet: what the tool does and how fresh the data is. */
function Intro({ state, c }: { state: PlannerState; c: PlannerController }) {
  const osmDate = state.meta ? formatIsoDate(state.meta.osmTimestamp) : null;

  return (
    <section class="intro" aria-label="Замч">
      {state.places === 'error' && <PlacesError state={state} c={c} />}
      <p class="intro__lead">
        Монголын аль ч хоёр газрын хооронд машинаар явах замыг олж, хэдэн цагт хаана явж байх, замд ямар цаг агаар
        байх, хэзээ харанхуй болох, шатахуун түгээх станц хаана байгааг харуулна.
      </p>
      {/* The date wraps like the words around it: at 200% text a 360 px screen holds no unbreakable run that long. */}
      <p class="meta intro__data">
        {osmDate ? `Замын мэдээлэл: OpenStreetMap, ${dateGenitive(osmDate)} байдлаар.` : 'Замын мэдээлэл: OpenStreetMap.'}
      </p>
    </section>
  );
}
