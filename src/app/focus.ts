/**
 * The link between the results column and the map (desktop, ≥ 1024 px).
 *
 * The results say which point of the route the reader is looking at; the map
 * shows it. The map says which stop the reader picked; the results scroll to
 * it. Both sides speak in metres from the start of the route, the one unit
 * every row, strip segment, chip and map stop already carries.
 *
 * - Results: call `setRouteFocus({ fromM, toM? })` on pointerenter / focus of a
 *   timeline row, strip segment, hazard chip or fuel row, and
 *   `setRouteFocus(null)` on pointerleave / blur. A point has only `fromM`; a
 *   stretch (a hazard, a fuel gap, a folded run of villages) has both.
 * - Map: `useRouteFocus()` and mark that point or stretch on the route; bring
 *   it into view if it is outside (instantly under reduced motion).
 * - Map: when the reader activates a stop on the map, `revealStop(distM)`.
 * - Results: `useRevealStop(cb)` and scroll the row nearest to `distM` into
 *   view, then mark it briefly.
 *
 * Plain module state with subscribers; no context, so neither side has to be
 * rendered inside the other.
 */

import { useEffect, useState } from 'preact/hooks';

export interface RouteFocus {
  /** Metres from the start of the route. */
  fromM: number;
  /** End of a stretch, metres from the start; absent for a point. */
  toM?: number;
}

let focus: RouteFocus | null = null;
const focusSubs = new Set<(f: RouteFocus | null) => void>();
const revealSubs = new Set<(distM: number) => void>();

export function setRouteFocus(next: RouteFocus | null): void {
  if (next === focus) return;
  if (next && focus && next.fromM === focus.fromM && next.toM === focus.toM) return;
  focus = next;
  for (const cb of focusSubs) cb(focus);
}

export function getRouteFocus(): RouteFocus | null {
  return focus;
}

export function subscribeRouteFocus(cb: (f: RouteFocus | null) => void): () => void {
  focusSubs.add(cb);
  return () => focusSubs.delete(cb);
}

export function useRouteFocus(): RouteFocus | null {
  const [f, setF] = useState<RouteFocus | null>(focus);
  useEffect(() => subscribeRouteFocus(setF), []);
  return f;
}

export function revealStop(distM: number): void {
  for (const cb of revealSubs) cb(distM);
}

export function subscribeRevealStop(cb: (distM: number) => void): () => void {
  revealSubs.add(cb);
  return () => revealSubs.delete(cb);
}

export function useRevealStop(cb: (distM: number) => void): void {
  useEffect(() => subscribeRevealStop(cb), [cb]);
}

/** Whether the two halves are side by side (the linking only makes sense then). */
export const LINKED_QUERY = '(min-width: 1024px)';
