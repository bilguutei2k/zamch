/**
 * Wires the planner controller to the real services and to Preact.
 * One controller lives for the whole session, so the road network, places
 * and the last plan survive a visit to the About page.
 */

import { useEffect, useState } from 'preact/hooks';
import { bestDepartures, fetchForecast, planTrip, rankDepartures, samplePoints } from '../../forecast';
import { announce } from '../../app/announce';
import { getMeta, getPlaces, getRouter, resetRouter } from '../../app/services';
import { nowS } from '../../lib/time';
import { PlannerController, type PlannerState } from './controller';
import { saveRecent } from './recent';

let controller: PlannerController | null = null;

function defer(fn: () => void): void {
  // Let the plan paint first; ranking is the heaviest synchronous step.
  setTimeout(fn, 30);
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
    });
    controller.start();
    const c = controller;
    window.addEventListener('online', () => c.setOnline(true));
    window.addEventListener('offline', () => c.setOnline(false));
  }
  return controller;
}

export function usePlanner(): [PlannerState, PlannerController] {
  const c = getPlanner();
  const [state, setState] = useState<PlannerState>(c.getState);
  useEffect(() => {
    setState(c.getState());
    return c.subscribe(() => setState(c.getState()));
  }, [c]);
  return [state, c];
}
