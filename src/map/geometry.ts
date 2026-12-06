/**
 * Positions along a route by distance: interpolation and slicing of the
 * flattened [lon, lat, ...] geometry using the cumulative distances.
 */

import type { Route } from '../contracts';

export type LonLat = [number, number];

/** Index i of the segment [i, i+1] that contains distance d (clamped). */
export function segmentIndex(cumDistM: Float64Array, d: number): number {
  const n = cumDistM.length;
  if (n < 2 || d <= cumDistM[0]) return 0;
  if (d >= cumDistM[n - 1]) return n - 2;
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (cumDistM[mid] <= d) lo = mid;
    else hi = mid;
  }
  return lo;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function fraction(cum: Float64Array, i: number, d: number): number {
  const span = cum[i + 1] - cum[i];
  if (!(span > 0)) return 0;
  return Math.min(1, Math.max(0, (d - cum[i]) / span));
}

export function pointAtDist(route: Pick<Route, 'coords' | 'cumDistM'>, d: number): LonLat {
  const { coords, cumDistM } = route;
  if (cumDistM.length === 1) return [coords[0], coords[1]];
  const i = segmentIndex(cumDistM, d);
  const t = fraction(cumDistM, i, d);
  return [lerp(coords[2 * i], coords[2 * i + 2], t), lerp(coords[2 * i + 1], coords[2 * i + 3], t)];
}

/** Nominal driving time (speed factor 1) from the start to distance d. */
export function timeAtDist(route: Pick<Route, 'cumDistM' | 'cumTimeS'>, d: number): number {
  const { cumDistM, cumTimeS } = route;
  if (cumDistM.length === 1) return 0;
  const i = segmentIndex(cumDistM, d);
  return lerp(cumTimeS[i], cumTimeS[i + 1], fraction(cumDistM, i, d));
}

/** The part of the route between two distances, with interpolated ends. */
export function sliceByDist(route: Pick<Route, 'coords' | 'cumDistM'>, fromM: number, toM: number): LonLat[] {
  const { coords, cumDistM } = route;
  const n = cumDistM.length;
  const a = Math.max(0, Math.min(fromM, toM));
  const b = Math.min(cumDistM[n - 1], Math.max(fromM, toM));
  const out: LonLat[] = [pointAtDist(route, a)];
  const i0 = segmentIndex(cumDistM, a) + 1;
  for (let i = i0; i < n && cumDistM[i] < b; i++) {
    if (cumDistM[i] > a) out.push([coords[2 * i], coords[2 * i + 1]]);
  }
  out.push(pointAtDist(route, b));
  return out;
}

/** Vertices [startIdx, endIdx] of the flattened geometry as GeoJSON positions. */
export function vertices(coords: Float64Array, startIdx: number, endIdx: number): LonLat[] {
  const out: LonLat[] = [];
  for (let i = startIdx; i <= endIdx; i++) out.push([coords[2 * i], coords[2 * i + 1]]);
  return out;
}
