/**
 * The planner screen: form, map, and the results or the written state that
 * stands in for them. Inputs live in the URL; this component only reads the
 * URL and writes new hashes.
 */

import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { Profile } from '../../contracts';
import { navigate } from '../../app/router';
import type { Theme } from '../../app/theme';
import { formatMB, NBSP } from '../../lib/format';
import { MapView, type MapTrip } from '../../map/MapView';
import { Notice } from '../../ui/Notice';
import {
  GRAPH_ERROR,
  GRAPH_ONCE,
  OFFLINE,
  PLACES_ERROR,
  RETRY,
  ROUTE_FAILURE,
  ROUTING,
  graphProgress,
} from './copy';
import type { PlannerController, PlannerState } from './controller';
import { loadRecent, type RecentPlan } from './recent';
import { Results } from './results/Results';
import { TripForm } from './TripForm';
import { usePlanner } from './usePlanner';
import { parsePlanParams, parseRef, planHash, type EndpointRef, type PlanInputs } from './url';

interface Props {
  params: URLSearchParams;
  theme: Theme;
}

function useDesktop(): boolean {
  const query = '(min-width: 1024px)';
  const [desktop, setDesktop] = useState(() => {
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
    const on = () => setDesktop(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return desktop;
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

export function PlannerPage({ params, theme }: Props) {
  const [state, c] = usePlanner();
  const desktop = useDesktop();
  const paramKey = params.toString();
  const interacted = useRef(false);

  useEffect(() => {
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

  useEffect(() => {
    const f = state.from.status === 'ok' ? state.from.endpoint.label : null;
    const t = state.to.status === 'ok' ? state.to.endpoint.label : null;
    document.title = f && t ? `${f} — ${t} · Замч` : 'Замч';
  }, [state.from, state.to]);

  return (
    <div class="planner">
      <div class="planner__form">
        <h1 class="vh">Аялал төлөвлөх</h1>
        <TripForm
          state={state}
          index={index}
          onEndpoint={onEndpoint}
          onSwap={() => go({ a: state.inputs.b, b: state.inputs.a })}
          onDeparture={(t) => go({ t })}
          onProfile={(p: Profile) => go({ p })}
          onInteract={onInteract}
        />
        <Status state={state} c={c} />
      </div>

      <a class="skip skip--map" href="#results" onClick={skipToResults}>
        Газрын зургийг алгасах
      </a>
      <div class="planner__map">
        <MapView theme={theme} places={index?.all ?? null} trip={trip} cooperative={!desktop} />
      </div>

      <div id="results" class="planner__results" tabIndex={-1}>
        <Body state={state} c={c} onDeparture={(t) => go({ t })} />
      </div>
    </div>
  );
}

/** Network and data states that concern the whole planner, under the form. */
function Status({ state, c }: { state: PlannerState; c: PlannerController }) {
  const g = state.graph;
  // Shown here, right under the form where the download progress was, not below the map.
  const graphError = state.route.status === 'error' ? state.route.kind : g.status === 'error' ? g.kind : null;
  return (
    <div class="status">
      {!state.online && (
        <Notice tone="quiet">
          <p>{OFFLINE}</p>
        </Notice>
      )}
      {state.places === 'error' && (
        <Notice tone="error" action={{ label: RETRY, onClick: () => c.retryPlaces() }}>
          <p>{PLACES_ERROR}</p>
        </Notice>
      )}
      {g.status === 'loading' && (
        <div class="download" role="group" aria-label="Замын сүлжээг татаж байна">
          <p class="download__text">{graphProgress(g.loaded, g.total)}</p>
          <div
            class="progress"
            role="progressbar"
            aria-label="Замын сүлжээ"
            aria-valuemin={0}
            aria-valuemax={g.total ?? undefined}
            aria-valuenow={g.total ? g.loaded : undefined}
            aria-valuetext={g.total ? `${formatMB(g.loaded)} / ${formatMB(g.total)}` : formatMB(g.loaded)}
          >
            <div
              class="progress__bar"
              style={{ transform: `scaleX(${g.total ? Math.min(1, g.loaded / g.total) : 0})` }}
            />
          </div>
          <p class="meta">{GRAPH_ONCE}</p>
        </div>
      )}
      {graphError && (
        <Notice tone="error" action={{ label: RETRY, onClick: () => c.retryGraph() }}>
          <p>{GRAPH_ERROR[graphError]}</p>
        </Notice>
      )}
    </div>
  );
}

function Body({
  state,
  c,
  onDeparture,
}: {
  state: PlannerState;
  c: PlannerController;
  onDeparture: (t: number) => void;
}) {
  const r = state.route;
  if (r.status === 'ok' && state.plan) {
    return <Results state={state} route={r} plan={state.plan} c={c} onDeparture={onDeparture} />;
  }
  if (r.status === 'failed') {
    return (
      <Notice tone="error">
        <p>{ROUTE_FAILURE[r.reason]}</p>
      </Notice>
    );
  }
  if (r.status === 'error') return null; // explained under the form (Status)
  if (r.status === 'routing' || (r.status === 'ok' && !state.plan)) {
    return <p class="meta pending">{ROUTING}</p>;
  }
  if (r.status === 'waiting') {
    return <p class="meta pending">Замын сүлжээ татагдмагц замыг тооцоолно.</p>;
  }
  return <Intro state={state} />;
}

/** Nothing chosen yet: what the tool does, how fresh the data is, recent trips. */
function Intro({ state }: { state: PlannerState }) {
  const [recent, setRecent] = useState<RecentPlan[]>([]);
  useEffect(() => setRecent(loadRecent()), []);
  const osmDate = state.meta?.osmTimestamp.slice(0, 10);

  return (
    <section class="intro" aria-label="Замч">
      <p class="intro__lead">
        Хоёр газрын хоорондох замыг олж, замд хаана, хэдэн цагт ямар цаг агаар, харанхуйтай таарахыг
        харуулна.
      </p>
      {osmDate && (
        <p class="meta">
          Замын мэдээлэл: OpenStreetMap,{NBSP}
          <span class="num">{osmDate}</span>
        </p>
      )}
      {recent.length > 0 && (
        <div class="recent">
          <h2 class="recent__h">Сүүлд хайсан</h2>
          <ul class="recent__list">
            {recent.map((r) => (
              <li key={`${r.a}|${r.b}|${r.p}`}>
                <button type="button" class="recent__btn" onClick={() => openRecent(r)}>
                  <span class="recent__trip">
                    {r.aLabel} — {r.bLabel}
                  </span>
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
