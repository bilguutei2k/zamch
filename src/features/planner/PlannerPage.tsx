/**
 * The planner screen. Inputs live in the URL; this component only reads the
 * URL and writes new hashes.
 *
 * Top to bottom: the form (on phones, once a trip is chosen, a one-line trip
 * bar that opens the form in place), the head (the answer: the summary, or
 * the state that stands in for it while the road network downloads), the
 * map, then the rest of the results. The head's space is held while a trip
 * is on its way, so the map does not move when the answer arrives.
 *
 * News that arrives on its own (offline) goes to the dock, never into the
 * page above the content.
 */

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { Profile } from '../../contracts';
import { navigate } from '../../app/router';
import type { Theme } from '../../app/theme';
import { formatIsoDate, formatMB, NBSP, placeSubtitle } from '../../lib/format';
import { nowS } from '../../lib/time';
import { MapView, type MapTrip } from '../../map/MapView';
import { useDockMessage } from '../../ui/dock';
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
  RETRY,
  ROUTE_FAILURE,
  ROUTING,
  forecastFromCache,
  graphErrorText,
  graphOffline,
  graphProgress,
} from './copy';
import type { PlannerController, PlannerState, PlaceIndexLike } from './controller';
import { loadRecent, type RecentPlan } from './recent';
import { coverage } from './results/logic';
import { Results } from './results/Results';
import { Summary } from './results/Summary';
import { TripBar, TripForm } from './TripForm';
import { usePlanner } from './usePlanner';
import { parsePlanParams, parseRef, planHash, type EndpointRef, type PlanInputs } from './url';

interface Props {
  params: URLSearchParams;
  theme: Theme;
}

/** Phones keep the one-column layout below this width; the trip bar is used below it. */
const NARROW_QUERY = '(max-width: 759.98px)';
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

function openRecent(r: RecentPlan): void {
  const a = parseRef(r.a);
  const b = parseRef(r.b);
  if (a && b) navigate(planHash({ a, b, t: null, p: r.p }));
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
  const narrow = useMedia(NARROW_QUERY);
  const paramKey = params.toString();
  const interacted = useRef(false);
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

  const onInteract = () => {
    if (interacted.current) return;
    interacted.current = true;
    whenIdle(() => c.prefetchGraph());
  };

  const index = c.places();
  const route = state.route.status === 'ok' ? state.route : null;
  const trip: MapTrip | null = useMemo(
    () =>
      route
        ? { route: route.route, spans: state.plan?.spans ?? [], stops: state.plan?.stops ?? [], fuel: route.fuel }
        : null,
    [route, state.plan],
  );

  const chosen = tripChosen(state);
  const [editing, setEditing] = useState(false);
  const compact = chosen && !editing;

  // On a phone the form folds into the trip bar as soon as both ends are
  // chosen; if focus was in the form, it goes to the bar, not to nowhere.
  // (A page opened from a link leaves focus where the browser put it.)
  const wasChosen = useRef(chosen);
  useLayoutEffect(() => {
    if (chosen && !wasChosen.current && narrow && !editing) {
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
          onInteract={onInteract}
        />
      </div>

      {chosen && (
        <div class="planner__head" aria-busy={answerPending(state) ? true : undefined}>
          <Head state={state} c={c} />
        </div>
      )}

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
        />
      </div>

      <div id="results" class="planner__results" tabIndex={-1}>
        {chosen ? (
          route && state.plan ? (
            <Results state={state} route={route} plan={state.plan} c={c} onDeparture={(t) => go({ t })} />
          ) : null
        ) : (
          <Intro state={state} c={c} index={index} />
        )}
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

/** What the dock says about the connection; null when online or when the head already says it. */
function offlineMessage(state: PlannerState, chosen: boolean): { text: string; tone: 'quiet' } | null {
  if (state.online) return null;
  const g = state.graph;
  if (g.status === 'ready') return { text: OFFLINE, tone: 'quiet' };
  if (g.status === 'error' && g.kind === 'network') {
    // With a trip chosen, the head says it in the same words; once is enough.
    return chosen ? null : { text: graphOffline(graphBytes(state)), tone: 'quiet' };
  }
  return { text: OFFLINE_GENERIC, tone: 'quiet' };
}

/** The answer, or what stands in for it. Phones see this in the first screen. */
function Head({ state, c }: { state: PlannerState; c: PlannerController }) {
  const { from, to, route: r, graph: g } = state;
  const now = nowS();

  if (from.status === 'pending' || to.status === 'pending') {
    // While names load, the form (or the trip bar) says so; this space is only held.
    return state.places === 'error' ? <PlacesError state={state} c={c} /> : null;
  }

  if (r.status === 'ok' && state.plan) {
    const f = state.forecast;
    const forecast = f.status === 'ok' ? f.forecast : null;
    const dest = to.status === 'ok' ? to.endpoint : null;
    return (
      <>
        <Summary
          plan={state.plan}
          route={r.route}
          forecast={f}
          coverage={coverage(state.plan, r.route, forecast)}
          destinationAimag={dest?.aimag}
          now={now}
          onRetryForecast={() => c.retryForecast()}
          fastest={r.fastest}
        />
        {forecast?.fromCache && (
          <div class="head__cache">
            <Notice
              tone="quiet"
              action={state.online ? { label: RETRY, onClick: () => c.refreshForecast() } : undefined}
            >
              <p>{forecastFromCache(forecast.fetchedAt, now, state.online)}</p>
            </Notice>
          </div>
        )}
      </>
    );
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
    return (
      <Notice tone={offline ? 'quiet' : 'error'} action={offline ? undefined : { label: RETRY, onClick: () => c.retryGraph() }}>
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
        aria-valuetext={g.total ? `${formatMB(g.loaded)} / ${formatMB(g.total)}` : formatMB(g.loaded)}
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

/** Nothing chosen yet: what the tool does, how fresh the data is, recent trips. */
function Intro({ state, c, index }: { state: PlannerState; c: PlannerController; index: PlaceIndexLike | null }) {
  const [recent, setRecent] = useState<RecentPlan[]>([]);
  useEffect(() => setRecent(loadRecent()), []);
  const osmDate = state.meta ? formatIsoDate(state.meta.osmTimestamp) : null;
  const lines = recentLines(recent, index);

  return (
    <section class="intro" aria-label="Замч">
      {state.places === 'error' && <PlacesError state={state} c={c} />}
      <p class="intro__lead">
        Монголын аль ч хоёр газрын хооронд машинаар явах замыг олж, хэдэн цагт хаана явж байх, замд ямар цаг агаар
        таарах, хэзээ харанхуй болох, шатахуун түгээх станц хаана байгааг харуулна.
      </p>
      <p class="meta intro__data">
        {osmDate ? (
          <>
            Замын мэдээлэл: OpenStreetMap,{NBSP}
            <span class="num">{osmDate}</span>
          </>
        ) : (
          'Замын мэдээлэл: OpenStreetMap'
        )}
      </p>
      {recent.length > 0 && (
        <div class="recent">
          <h2 class="recent__h">Сүүлд хайсан</h2>
          <ul class="recent__list">
            {recent.map((r, i) => (
              <li key={`${r.a}|${r.b}|${r.p}`}>
                <button type="button" class="recent__btn" onClick={() => openRecent(r)}>
                  <span class="recent__trip">{lines[i]}</span>
                  {r.p === 'paved' && <span class="meta"> · хатуу хучилттай замаар</span>}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
