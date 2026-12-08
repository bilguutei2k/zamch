/**
 * Mongolian roads on the detail map come from the road graph the router
 * already holds (Router.roads), not from the tiles: OpenMapTiles only carries
 * Mongolia's minor roads from zoom 13, so the country looked empty. Which
 * classes are asked for depends on the zoom; the lines are thinned to about a
 * pixel before they go to MapLibre.
 */

import { ROAD_CLASS, type RoadClassId, type RoadLines } from '../contracts';

const C = ROAD_CLASS;

/** Classes drawn from each zoom on (the same thresholds as the road layers in style.ts). */
export const ROAD_GROUPS: { id: string; classes: RoadClassId[]; minzoom: number }[] = [
  { id: 'major', classes: [C.motorway, C.trunk, C.primary], minzoom: 5 },
  { id: 'secondary', classes: [C.secondary, C.tertiary], minzoom: 7 },
  { id: 'minor', classes: [C.unclassified, C.track], minzoom: 9 },
  { id: 'local', classes: [C.residential, C.living_street, C.road], minzoom: 12 },
  { id: 'service', classes: [C.service], minzoom: 13 },
];

/** Lowest zoom at which the graph's roads are drawn; below it the outline's main roads are. */
export const ROADS_MINZOOM = ROAD_GROUPS[0].minzoom;

export function classesForZoom(zoom: number): RoadClassId[] {
  const out: RoadClassId[] = [];
  for (const g of ROAD_GROUPS) if (zoom >= g.minzoom) out.push(...g.classes);
  return out;
}

/**
 * Drawn dashed: tracks, anything tagged unpaved, and unclassified roads not
 * known to be paved (in Mongolia these are almost all dirt).
 */
export function isDashed(roadClass: number, surface: number): boolean {
  if (surface === 1) return false;
  return roadClass === C.track || surface === 2 || roadClass === C.unclassified;
}

/** Degrees of longitude per screen pixel at a zoom (512 px tiles). */
export function degreesPerPixel(zoom: number): number {
  return 360 / (512 * 2 ** zoom);
}

type Pos = [number, number];

interface RoadFeature {
  type: 'Feature';
  properties: { c: number; d: 0 | 1 };
  geometry: { type: 'MultiLineString'; coordinates: Pos[][] };
}

/**
 * RoadLines as GeoJSON: one MultiLineString per (class, dashed) pair, each
 * line thinned so that consecutive points are at least `tolerance` degrees
 * apart (ends always kept).
 */
export function roadFeatures(lines: RoadLines, tolerance: number): { type: 'FeatureCollection'; features: RoadFeature[] } {
  const groups = new Map<number, RoadFeature>();
  const n = lines.roadClass.length;
  const t2 = tolerance * tolerance;
  for (let i = 0; i < n; i++) {
    const a = lines.offsets[i];
    const b = lines.offsets[i + 1];
    if (b - a < 2) continue;
    const c = lines.roadClass[i];
    const d: 0 | 1 = isDashed(c, lines.surface[i]) ? 1 : 0;
    const key = c * 2 + d;
    let f = groups.get(key);
    if (!f) {
      f = { type: 'Feature', properties: { c, d }, geometry: { type: 'MultiLineString', coordinates: [] } };
      groups.set(key, f);
    }
    const pts: Pos[] = [];
    let lx = lines.coords[a * 2];
    let ly = lines.coords[a * 2 + 1];
    pts.push([lx, ly]);
    for (let k = a + 1; k < b; k++) {
      const x = lines.coords[k * 2];
      const y = lines.coords[k * 2 + 1];
      const last = k === b - 1;
      const dx = x - lx;
      const dy = y - ly;
      if (!last && dx * dx + dy * dy < t2) continue;
      pts.push([x, y]);
      lx = x;
      ly = y;
    }
    f.geometry.coordinates.push(pts);
  }
  return { type: 'FeatureCollection', features: [...groups.values()] };
}

export type BBox = [number, number, number, number];

/** bbox grown by `factor` of its size on every side. */
export function grow(b: BBox, factor: number): BBox {
  const dx = (b[2] - b[0]) * factor;
  const dy = (b[3] - b[1]) * factor;
  return [b[0] - dx, b[1] - dy, b[2] + dx, b[3] + dy];
}

export function containsBBox(outer: BBox, inner: BBox): boolean {
  return inner[0] >= outer[0] && inner[1] >= outer[1] && inner[2] <= outer[2] && inner[3] <= outer[3];
}
