/**
 * Wires the planner controller to the real services and to Preact.
 * One controller lives for the whole session, so the road network, places
 * and the last plan survive a visit to the About page.
 */

import { useLayoutEffect, useState } from 'preact/hooks';
import type { TripPlan } from '../../contracts';
import { bestDepartures, fetchForecast, planTrip, rankDepartures, samplePoints } from '../../forecast';
import { announce } from '../../app/announce';
import { GRAPH_URL, getMeta, getPlaces, getRouter, resetRouter } from '../../app/services';
import { nowS } from '../../lib/time';
import { loadOutline } from '../../map/outline';
import { markUsed } from '../../pwa/register';
import { isInsideMongolia, setCountryOutline } from '../../places/region';
import { PlannerController, type PlannerState } from './controller';
import { saveRecent } from './recent';
import { coverage, headline } from './results/summary-logic';

let controller: PlannerController | null = null;

/** How often the open page reads the clock again. */
const CLOCK_MS = 60_000;

function defer(fn: () => void): void {
  // Let the plan paint first; ranking is the heaviest synchronous step.
  setTimeout(fn, 30);
}

/** The summary's headline (and what the forecast does not cover), for the departure-change announcement. */
function describePlan(plan: TripPlan, state: PlannerState): string | null {
  const r = state.route;
  if (r.status !== 'ok' || state.forecast.status !== 'ok') return null;
  try {
    const h = headline(plan, coverage(plan, r.route, state.forecast.forecast), nowS());
    return h.coverage ? `${h.text} ${h.coverage}` : h.text;
  } catch {
    return null;
  }
}

export function getPlanner(): PlannerController {
  if (!controller) {
    controller = new PlannerController({
      loadPlaces: getPlaces,
      loadMeta: getMeta,
      router: getRouter,
      resetRouter,
      samplePoints,
      fetchForecast: (points, opts) => fetchForecast(points, opts),
      planTrip,
      rankDepartures,
      bestDepartures,
      now: nowS,
      announce,
      saveRecent: (entry) => {
        saveRecent(entry);
      },
      defer,
      isOnline: () => (typeof navigator === 'undefined' ? true : navigator.onLine !== false),
      isInsideMongolia,
      describePlan,
    });
    controller.start();
    const c = controller;
    // Once the road network has loaded, the service worker keeps it for
    // offline use, also when it was downloaded before the worker took over.
    const stopWatching = c.subscribe(() => {
      if (c.getState().graph.status !== 'ready') return;
      stopWatching();
      markUsed(GRAPH_URL);
    });
    window.addEventListener('online', () => c.setOnline(true));
    window.addEventListener('offline', () => c.setOnline(false));
    // The page's clock: every minute while it is seen, and at once when it is
    // shown again (a phone restoring the tab hours later), so an open plan
    // never keeps a departure that has gone by (qa-2).
    setInterval(() => {
      if (document.visibilityState !== 'hidden') c.tick();
    }, CLOCK_MS);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') c.tick(true);
    });
    // The country outline (shared with the map, fetched once) replaces the
    // bounding box in «is this point in Mongolia». Without it the box is used.
    const useOutline = () =>
      loadOutline().then(
        (o) => {
          setCountryOutline(o);
          c.regionChanged();
        },
        () => window.addEventListener('online', useOutline, { once: true }),
      );
    void useOutline();
  }
  return controller;
}

export function usePlanner(): [PlannerState, PlannerController] {
  const c = getPlanner();
  const [state, setState] = useState<PlannerState>(c.getState);
  // Subscribed before paint, so the inputs a page sets in its own layout
  // effect (from the URL) are on screen in the first frame, not one later.
  useLayoutEffect(() => {
    setState(c.getState());
    return c.subscribe(() => setState(c.getState()));
  }, [c]);
  return [state, c];
}
