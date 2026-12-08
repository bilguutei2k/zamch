/** What the planner hands the map. */

import type { AlongItem, FuelStation, HazardSpan, Route, TimelineStop } from '../contracts';

export interface MapTrip {
  route: Route;
  spans: readonly HazardSpan[];
  stops: readonly TimelineStop[];
  fuel: readonly AlongItem<FuelStation>[];
}

/** A chosen end of the trip, shown as soon as it is known (before any route). */
export interface MapEnd {
  lat: number;
  lon: number;
  label: string;
}
