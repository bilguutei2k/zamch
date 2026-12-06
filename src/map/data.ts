/**
 * GeoJSON for the map's own sources: place labels and the trip.
 */

import type { AlongItem, FuelStation, HazardSpan, Place, Route, TimelineStop } from '../contracts';
import { hazardTone } from '../lib/format';
import { haversineM } from '../lib/geo';
import { pointAtDist, sliceByDist, vertices, type LonLat } from './geometry';

interface Feature<G, P> {
  type: 'Feature';
  geometry: G;
  properties: P;
}
interface Point {
  type: 'Point';
  coordinates: LonLat;
}
interface LineString {
  type: 'LineString';
  coordinates: LonLat[];
}
export interface FeatureCollection<G, P> {
  type: 'FeatureCollection';
  features: Feature<G, P>[];
}

const collection = <G, P>(features: Feature<G, P>[]): FeatureCollection<G, P> => ({
  type: 'FeatureCollection',
  features,
});

export const EMPTY_COLLECTION: FeatureCollection<never, never> = collection([]);

const LABEL_KINDS = new Set(['capital', 'aimag', 'town', 'village']);

/** Settlements for map labels: capital, aimag centres, towns, villages. */
export function placeFeatures(
  places: readonly Place[],
  hide?: (p: Place) => boolean,
): FeatureCollection<Point, { name: string; kind: string; rank: number }> {
  const out: Feature<Point, { name: string; kind: string; rank: number }>[] = [];
  for (const p of places) {
    if (!LABEL_KINDS.has(p.kind) || hide?.(p)) continue;
    out.push({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [p.lon, p.lat] },
      properties: { name: p.name, kind: p.kind, rank: p.rank },
    });
  }
  return collection(out);
}

/** A place this close to a route end, with the end's name, is that end. */
const SAME_PLACE_M = 5000;

/**
 * Which places are the trip's two ends, so their ordinary labels give way to
 * the trip's own end labels instead of appearing twice.
 */
export function isTripEnd(route: Route, stops: readonly TimelineStop[]): (p: Place) => boolean {
  const n = route.coords.length / 2;
  if (n === 0) return () => false;
  const ends = [
    { label: stops.find((s) => s.kind === 'start')?.label, lon: route.coords[0], lat: route.coords[1] },
    { label: stops.find((s) => s.kind === 'end')?.label, lon: route.coords[2 * n - 2], lat: route.coords[2 * n - 1] },
  ];
  return (p) => ends.some((e) => e.label === p.name && haversineM(p.lat, p.lon, e.lat, e.lon) <= SAME_PLACE_M);
}

/** The route as lines, consecutive segments of the same surface merged. */
export function routeFeatures(route: Route): FeatureCollection<LineString, { surface: string }> {
  const out: Feature<LineString, { surface: string }>[] = [];
  const segs = route.segments;
  if (segs.length === 0) {
    const n = route.coords.length / 2;
    if (n >= 2) {
      out.push({
        type: 'Feature',
        geometry: { type: 'LineString', coordinates: vertices(route.coords, 0, n - 1) },
        properties: { surface: 'unknown' },
      });
    }
    return collection(out);
  }
  let start = segs[0].startIdx;
  let surface = segs[0].surface;
  let end = segs[0].endIdx;
  const flush = () => {
    if (end > start) {
      out.push({
        type: 'Feature',
        geometry: { type: 'LineString', coordinates: vertices(route.coords, start, end) },
        properties: { surface },
      });
    }
  };
  for (let i = 1; i < segs.length; i++) {
    const s = segs[i];
    if (s.surface === surface) {
      end = s.endIdx;
    } else {
      flush();
      start = s.startIdx;
      end = s.endIdx;
      surface = s.surface;
    }
  }
  flush();
  return collection(out);
}

const TONE_ORDER = { dark: 0, cold: 1, caution: 2, severe: 3 } as const;

/** Hazard stretches, drawn under the route in their condition colour. */
export function hazardFeatures(
  route: Route,
  spans: readonly HazardSpan[],
): FeatureCollection<LineString, { tone: string; order: number }> {
  const out: Feature<LineString, { tone: string; order: number }>[] = [];
  for (const s of spans) {
    if (!(s.toDistM > s.fromDistM)) continue;
    const tone = hazardTone(s.kind, s.severe);
    out.push({
      type: 'Feature',
      geometry: { type: 'LineString', coordinates: sliceByDist(route, s.fromDistM, s.toDistM) },
      properties: { tone, order: TONE_ORDER[tone] },
    });
  }
  return collection(out);
}

/** Start and end as large rings, places and passes on the way as small rings. */
export function stopFeatures(
  route: Route,
  stops: readonly TimelineStop[],
): FeatureCollection<Point, { kind: string; label?: string }> {
  const out: Feature<Point, { kind: string; label?: string }>[] = [];
  const n = route.coords.length / 2;
  if (n === 0) return collection(out);
  for (const s of stops) {
    if (s.kind === 'place' || s.kind === 'pass') {
      out.push({ type: 'Feature', geometry: { type: 'Point', coordinates: pointAtDist(route, s.distM) }, properties: { kind: 'stop' } });
    }
  }
  const startLabel = stops.find((s) => s.kind === 'start')?.label ?? '';
  const endLabel = stops.find((s) => s.kind === 'end')?.label ?? '';
  out.push({
    type: 'Feature',
    geometry: { type: 'Point', coordinates: [route.coords[0], route.coords[1]] },
    properties: { kind: 'end', label: startLabel },
  });
  out.push({
    type: 'Feature',
    geometry: { type: 'Point', coordinates: [route.coords[2 * n - 2], route.coords[2 * n - 1]] },
    properties: { kind: 'end', label: endLabel },
  });
  return collection(out);
}

export function fuelFeatures(fuel: readonly AlongItem<FuelStation>[]): FeatureCollection<Point, { name: string }> {
  return collection(
    fuel.map((f) => ({
      type: 'Feature' as const,
      geometry: { type: 'Point' as const, coordinates: [f.item.lon, f.item.lat] as LonLat },
      properties: { name: f.item.name ?? f.item.brand ?? '' },
    })),
  );
}
