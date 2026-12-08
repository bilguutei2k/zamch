/**
 * Positions along a route: interpolation by distance and the forecast sample
 * points.
 */
import type { Route } from '../contracts';
import { cellKey } from './cache';

export interface SamplePoint {
  lat: number;
  lon: number;
  /** Distance along the route, metres. */
  distM: number;
}

/** Total length of the route geometry (last cumulative distance). */
export function routeLengthM(route: Route): number {
  const n = route.cumDistM.length;
  return n > 0 ? route.cumDistM[n - 1] : 0;
}

/** Total nominal driving time (last cumulative time). */
export function routeNominalS(route: Route): number {
  const n = route.cumTimeS.length;
  return n > 0 ? route.cumTimeS[n - 1] : 0;
}

/**
 * Index i of the vertex that starts the segment containing distance d:
 * cumDistM[i] <= d <= cumDistM[i + 1], clamped to the route. For a
 * single-vertex route returns 0.
 */
export function segmentAt(cumDistM: Float64Array, d: number): number {
  const last = cumDistM.length - 1;
  if (last <= 0 || d <= cumDistM[0]) return 0;
  if (d >= cumDistM[last]) return last - 1;
  let lo = 0;
  let hi = last;
  while (hi - lo > 1) {
    const mid = (lo + hi) >>> 1;
    if (cumDistM[mid] <= d) lo = mid;
    else hi = mid;
  }
  return lo;
}

/** Fraction of the way along segment i at distance d, 0..1. */
function segmentFraction(cumDistM: Float64Array, i: number, d: number): number {
  if (i + 1 >= cumDistM.length) return 0;
  const len = cumDistM[i + 1] - cumDistM[i];
  if (len <= 0) return 0;
  return Math.min(1, Math.max(0, (d - cumDistM[i]) / len));
}

/** Position on the route at distance d (clamped to the route). */
export function positionAt(route: Route, d: number): { lat: number; lon: number } {
  const i = segmentAt(route.cumDistM, d);
  const f = segmentFraction(route.cumDistM, i, d);
  const c = route.coords;
  const j = i + 1 < route.cumDistM.length ? i + 1 : i;
  return {
    lon: c[2 * i] + (c[2 * j] - c[2 * i]) * f,
    lat: c[2 * i + 1] + (c[2 * j + 1] - c[2 * i + 1]) * f,
  };
}

/** Nominal driving time from the start to distance d (clamped to the route). */
export function nominalTimeAt(route: Route, d: number): number {
  const i = segmentAt(route.cumDistM, d);
  const f = segmentFraction(route.cumDistM, i, d);
  const t = route.cumTimeS;
  const j = i + 1 < t.length ? i + 1 : i;
  return t[i] + (t[j] - t[i]) * f;
}

/** Forecast sample spacing along the route: about one point per 50 km… */
export const SAMPLE_SPACING_M = 50000;
/** …and never more than this many points (Open-Meteo counts one call per point). */
export const SAMPLE_MAX_POINTS = 24;

export interface SamplePointsOptions {
  /** Default SAMPLE_SPACING_M. */
  spacingM?: number;
  /** Default SAMPLE_MAX_POINTS; at least 2. */
  maxPoints?: number;
  /**
   * Distances along the route that should get a point of their own, such as
   * passes (see passDistances in stops.ts): the weather there can differ
   * most from the points either side. Each one is skipped when a point
   * already lies in its 0.1° cell; at the point limit it replaces the
   * nearest evenly spaced point.
   */
  include?: readonly number[];
}

/**
 * Forecast sample points: evenly spaced by distance along the route, at
 * most spacingM apart unless that would need more than maxPoints, always
 * including the start and the end. A point in the same 0.1° cell as an
 * earlier one is dropped (the forecast would be the same request), except
 * the end. A zero-length route gives one point.
 */
export function samplePoints(route: Route, opts: SamplePointsOptions = {}): SamplePoint[] {
  const spacingM = opts.spacingM ?? SAMPLE_SPACING_M;
  const maxPoints = opts.maxPoints ?? SAMPLE_MAX_POINTS;
  if (!(spacingM > 0)) throw new RangeError('spacingM must be positive');
  if (!(maxPoints >= 2)) throw new RangeError('maxPoints must be at least 2');
  if (route.cumDistM.length === 0) return [];
  const total = routeLengthM(route);
  if (total <= 0) {
    return [{ lon: route.coords[0], lat: route.coords[1], distM: 0 }];
  }
  const count = Math.min(Math.floor(maxPoints), Math.max(2, Math.ceil(total / spacingM) + 1));
  const out: (SamplePoint & { cell: string; end: boolean; extra: boolean })[] = [];
  const taken = new Set<string>();
  for (let k = 0; k < count; k++) {
    const end = k === 0 || k === count - 1;
    const distM = k === count - 1 ? total : (total * k) / (count - 1);
    const pos = positionAt(route, distM);
    const cell = cellKey(pos.lat, pos.lon);
    if (!end && taken.has(cell)) continue;
    taken.add(cell);
    out.push({ ...pos, distM, cell, end, extra: false });
  }

  const extra = (opts.include ?? []).filter((d) => Number.isFinite(d) && d > 0 && d < total);
  // oxlint-disable-next-line unicorn/no-array-sort
  extra.sort((a, b) => a - b);
  for (const distM of extra) {
    const pos = positionAt(route, distM);
    const cell = cellKey(pos.lat, pos.lon);
    if (taken.has(cell)) continue;
    if (out.length >= maxPoints) {
      // Replace the nearest evenly spaced point that is not an end.
      let best = -1;
      for (let i = 0; i < out.length; i++) {
        const o = out[i];
        if (o.end || o.extra) continue;
        if (best < 0 || Math.abs(o.distM - distM) < Math.abs(out[best].distM - distM)) best = i;
      }
      if (best < 0) continue;
      taken.delete(out[best].cell);
      out.splice(best, 1);
    }
    taken.add(cell);
    out.push({ ...pos, distM, cell, end: false, extra: true });
  }
  // oxlint-disable-next-line unicorn/no-array-sort
  out.sort((a, b) => a.distM - b.distM);
  return out.map(({ lat, lon, distM }) => ({ lat, lon, distM }));
}
