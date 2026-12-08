/**
 * Positions along a route: interpolation by distance and the forecast sample
 * points.
 */
import type { AlongItem, Place, PlaceKind, Route } from '../contracts';
import { haversineM } from '../lib/geo';
import { cellKey, pointKey } from './cache';
import { STOP_MAX_OFFSET_M } from './stops';

export interface SamplePoint {
  lat: number;
  lon: number;
  /** Distance along the route, metres. */
  distM: number;
  /**
   * Set when the point stands for one timeline stop: the place id, or
   * START_STOP_ID / END_STOP_ID for the route's ends. Such a point is
   * requested at its own coordinates and cached under them, never answered
   * by another point of its 0.1° cell, and that stop's row reads its series
   * (planTrip). Unset for the evenly spaced points.
   */
  stopId?: string;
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
/** …and never more than this many of the evenly spaced points, the two ends included. */
export const SAMPLE_MAX_POINTS = 24;
/**
 * Locations asked for one plan, named stops included. Open-Meteo counts one
 * call per location against a per-IP quota that people behind the same
 * mobile-carrier address share.
 */
export const FORECAST_MAX_LOCATIONS = 40;
/** stopId of the point at the route's start and at its end. */
export const START_STOP_ID = 'start';
export const END_STOP_ID = 'end';
/**
 * A named stop this close (straight line) to a route end is not asked for
 * separately: the end's own point is the same forecast.
 */
export const NAMED_END_MERGE_M = 1000;

/**
 * Which places along the route get a forecast of their own: the ones the
 * timeline shows as full rows with their weather (capital, aimag centres,
 * towns within STOP_MAX_OFFSET_M.settlement, passes within
 * STOP_MAX_OFFSET_M.pass). Villages and fuel stations fold into short lines
 * and read the nearest point. The value is the priority when the location
 * limit is reached (lowest dropped first).
 */
const NAMED_PRIORITY: Partial<Record<PlaceKind, number>> = { capital: 3, aimag: 3, pass: 2, town: 1 };

function namedPriority(a: AlongItem<Place>): number {
  const pr = NAMED_PRIORITY[a.item.kind];
  if (pr === undefined) return 0;
  const max = a.item.kind === 'pass' ? STOP_MAX_OFFSET_M.pass : STOP_MAX_OFFSET_M.settlement;
  return a.offsetM <= max ? pr : 0;
}

export interface SamplePointsOptions {
  /** Default SAMPLE_SPACING_M. */
  spacingM?: number;
  /** Most evenly spaced points, the two ends included. Default SAMPLE_MAX_POINTS; at least 2. */
  maxPoints?: number;
  /** Most points in all, named stops included. Default FORECAST_MAX_LOCATIONS; at least 2. */
  maxLocations?: number;
  /**
   * The places along the route (Router.placesAlong). The ones the timeline
   * shows with their weather (see NAMED_PRIORITY) get a point of their own
   * at their own coordinates, tagged with their id; the evenly spaced points
   * then fill only the stretches between them that are longer than spacingM.
   */
  places?: readonly AlongItem<Place>[];
  /**
   * Distances along the route that should get a point of their own on the
   * route, such as passes (passDistances in stops.ts), when `places` is not
   * given. Each one is skipped when a point already lies in its 0.1° cell.
   */
  include?: readonly number[];
}

/** Points needed inside a stretch of `len` so that no gap is longer than `s`. */
function inner(len: number, s: number): number {
  return Math.max(0, Math.ceil(len / s - 1e-9) - 1);
}

function near(a: { lat: number; lon: number }, b: { lat: number; lon: number }): boolean {
  return haversineM(a.lat, a.lon, b.lat, b.lon) < NAMED_END_MERGE_M;
}

interface Anchor extends SamplePoint {
  /** Infinity for the ends, which are never dropped. */
  priority: number;
  rank: number;
}

/**
 * Evenly spaced points between consecutive anchors (sorted by distance): a
 * stretch longer than spacingM gets the fewest points that leave no gap
 * longer than spacingM. When that takes more than `budget` points the
 * spacing is widened until it fits. A point in the same 0.1° cell as an
 * anchor or an earlier point is dropped: it would be the same forecast.
 */
function fillGaps(route: Route, anchors: readonly Anchor[], spacingM: number, budget: number): SamplePoint[] {
  const gaps: { from: number; len: number }[] = [];
  for (let i = 1; i < anchors.length; i++) {
    const len = anchors[i].distM - anchors[i - 1].distM;
    if (len > 0) gaps.push({ from: anchors[i - 1].distM, len });
  }
  const count = (s: number) => gaps.reduce((n, g) => n + inner(g.len, s), 0);
  let s = spacingM;
  if (budget <= 0) return [];
  if (count(s) > budget) {
    // Smallest spacing that fits the budget (count falls as the spacing grows).
    let lo = s;
    let hi = Math.max(s, ...gaps.map((g) => g.len)) * 2;
    for (let it = 0; it < 60; it++) {
      const mid = (lo + hi) / 2;
      if (count(mid) > budget) lo = mid;
      else hi = mid;
    }
    s = hi;
  }
  const taken = new Set(anchors.map((a) => cellKey(a.lat, a.lon)));
  const out: SamplePoint[] = [];
  for (const g of gaps) {
    const k = inner(g.len, s);
    for (let j = 1; j <= k; j++) {
      const distM = g.from + (g.len * j) / (k + 1);
      const pos = positionAt(route, distM);
      const cell = cellKey(pos.lat, pos.lon);
      if (taken.has(cell)) continue;
      taken.add(cell);
      out.push({ ...pos, distM });
    }
  }
  return out;
}

/**
 * Forecast points for a route:
 *
 * - both ends, tagged START_STOP_ID and END_STOP_ID;
 * - with `places`: each place the timeline shows with its weather, at its
 *   own coordinates and its distance along the route, tagged with its id
 *   (one within NAMED_END_MERGE_M of an end is left to the end's point);
 * - with `include` instead: a point on the route at each of those distances;
 * - evenly spaced points where the stretch between two of the above is
 *   longer than spacingM (at most maxPoints − 2 of them).
 *
 * At most maxLocations points in all: past that, named stops are dropped,
 * towns first, then passes, then aimag centres (lowest rank first), and the
 * timeline rows of the dropped ones read the nearest point instead. Tagged
 * points are fetched at their own coordinates and cached under them
 * (fetchForecast); the others stand for their 0.1° cell. Sorted by
 * distance. A zero-length route gives one point.
 */
export function samplePoints(route: Route, opts: SamplePointsOptions = {}): SamplePoint[] {
  const spacingM = opts.spacingM ?? SAMPLE_SPACING_M;
  const maxPoints = Math.floor(opts.maxPoints ?? SAMPLE_MAX_POINTS);
  const maxLocations = Math.floor(opts.maxLocations ?? Math.max(FORECAST_MAX_LOCATIONS, maxPoints));
  if (!(spacingM > 0)) throw new RangeError('spacingM must be positive');
  if (!(maxPoints >= 2)) throw new RangeError('maxPoints must be at least 2');
  if (!(maxLocations >= 2)) throw new RangeError('maxLocations must be at least 2');
  if (route.cumDistM.length === 0) return [];
  const c = route.coords;
  const total = routeLengthM(route);
  const start: Anchor = { lon: c[0], lat: c[1], distM: 0, stopId: START_STOP_ID, priority: Infinity, rank: 0 };
  if (total <= 0) return [{ lat: start.lat, lon: start.lon, distM: 0, stopId: START_STOP_ID }];
  const end: Anchor = { ...positionAt(route, total), distM: total, stopId: END_STOP_ID, priority: Infinity, rank: 0 };

  const anchors: Anchor[] = [start, end];
  if (opts.places) {
    const own = new Set<string>();
    for (const a of opts.places) {
      const priority = namedPriority(a);
      const p = a.item;
      if (priority === 0 || !Number.isFinite(a.distM) || !Number.isFinite(p.lat) || !Number.isFinite(p.lon)) continue;
      const key = pointKey(p.lat, p.lon);
      if (own.has(p.id) || own.has(key) || near(p, start) || near(p, end)) continue;
      own.add(p.id).add(key);
      const distM = Math.min(total, Math.max(0, a.distM));
      anchors.push({ lat: p.lat, lon: p.lon, distM, stopId: p.id, priority, rank: p.rank });
    }
  } else {
    const cells = new Set(anchors.map((a) => cellKey(a.lat, a.lon)));
    for (const distM of opts.include ?? []) {
      if (!(Number.isFinite(distM) && distM > 0 && distM < total)) continue;
      const pos = positionAt(route, distM);
      const cell = cellKey(pos.lat, pos.lon);
      if (cells.has(cell)) continue;
      cells.add(cell);
      anchors.push({ ...pos, distM, priority: NAMED_PRIORITY.pass!, rank: 0 });
    }
  }
  const byDist = (a: SamplePoint, b: SamplePoint) => a.distM - b.distM;
  // oxlint-disable-next-line unicorn/no-array-sort
  anchors.sort(byDist);

  // Dropped first when over the limit: lowest priority, then lowest rank, then the later one.
  // oxlint-disable-next-line unicorn/no-array-sort
  const dropOrder = anchors.filter((a) => a.priority !== Infinity).sort((a, b) => a.priority - b.priority || a.rank - b.rank || b.distM - a.distM);
  let kept = anchors;
  let fill: SamplePoint[];
  for (let dropped = 0; ; dropped++) {
    fill = fillGaps(route, kept, spacingM, maxPoints - 2);
    if (kept.length + fill.length <= maxLocations) break;
    if (dropped < dropOrder.length) {
      const gone = dropOrder[dropped];
      kept = kept.filter((a) => a !== gone);
      continue;
    }
    fill = fillGaps(route, kept, spacingM, maxLocations - kept.length);
    break;
  }

  const out: SamplePoint[] = [...kept.map(({ lat, lon, distM, stopId }) => (stopId === undefined ? { lat, lon, distM } : { lat, lon, distM, stopId })), ...fill];
  // oxlint-disable-next-line unicorn/no-array-sort
  return out.sort(byDist);
}
