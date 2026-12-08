/**
 * data/outline.json (OutlineFile): Mongolia, its aimags, large lakes and the
 * trunk and primary roads, simplified. Small, precached by the service
 * worker, so the overview map draws with no tiles and works offline. The
 * detail map uses it too: the mask that mutes land outside Mongolia, and the
 * low-zoom layers below the zoom where tiles start.
 */

import type { OutlineFile } from '../contracts';
import { DATA_BASE_URL } from '../app/services';
import type { BBox } from './projection';
import { ringsBBox } from './projection';

let pending: Promise<OutlineFile> | null = null;

function isRings(v: unknown): v is number[][][] {
  return Array.isArray(v) && v.every((r) => Array.isArray(r) && r.every((p) => Array.isArray(p) && p.length >= 2));
}

export function isOutlineFile(v: unknown): v is OutlineFile {
  if (!v || typeof v !== 'object') return false;
  const o = v as Partial<OutlineFile>;
  return (
    o.version === 1 &&
    isRings(o.country) &&
    o.country.length > 0 &&
    Array.isArray(o.aimags) &&
    Array.isArray(o.lakes) &&
    Array.isArray(o.roads)
  );
}

/** Loads outline.json once; a failed load is forgotten so that a retry fetches again. */
export function loadOutline(): Promise<OutlineFile> {
  if (!pending) {
    pending = fetch(`${DATA_BASE_URL}outline.json`)
      .then(async (res) => {
        if (!res.ok) throw new Error(`outline.json: HTTP ${res.status}`);
        const json: unknown = await res.json();
        if (!isOutlineFile(json)) throw new Error('outline.json: unexpected content');
        return json;
      })
      .catch((err: unknown) => {
        pending = null;
        throw err;
      });
  }
  return pending;
}

export function countryBBox(o: OutlineFile): BBox {
  return ringsBBox(o.country);
}

/** Twice the signed area (shoelace); positive is counter-clockwise in lon/lat. */
function signedArea(ring: readonly number[][]): number {
  let a = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) a += (ring[j][0] - ring[i][0]) * (ring[j][1] + ring[i][1]);
  return a;
}

function wound(ring: number[][], ccw: boolean): number[][] {
  if (signedArea(ring) > 0 === ccw) return ring;
  const out: number[][] = [];
  for (let i = ring.length - 1; i >= 0; i--) out.push(ring[i]);
  return out;
}

/** The country's outer ring (the largest one). */
export function countryRing(o: OutlineFile): number[][] {
  let best = o.country[0];
  for (const r of o.country) if (Math.abs(signedArea(r)) > Math.abs(signedArea(best))) best = r;
  return best;
}

/** A polygon covering the world except Mongolia: the mask that mutes foreign land. */
export function maskFeature(o: OutlineFile) {
  const world = wound(
    [
      [-180, -85],
      [180, -85],
      [180, 85],
      [-180, 85],
      [-180, -85],
    ],
    true,
  );
  return {
    type: 'Feature' as const,
    properties: {},
    geometry: { type: 'Polygon' as const, coordinates: [world, wound(closeRing(countryRing(o)), false)] },
  };
}

function closeRing(r: number[][]): number[][] {
  const a = r[0];
  const b = r[r.length - 1];
  return a[0] === b[0] && a[1] === b[1] ? r : [...r, a];
}

/** Douglas–Peucker on [lon, lat] points (planar, degrees). */
export function simplify(points: readonly number[][], tolerance: number): number[][] {
  if (points.length < 3) return points.map((p) => [p[0], p[1]]);
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const stack: [number, number][] = [[0, points.length - 1]];
  const t2 = tolerance * tolerance;
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const [ax, ay] = points[a];
    const [bx, by] = points[b];
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    let worst = -1;
    let worstD = t2;
    for (let i = a + 1; i < b; i++) {
      const [px, py] = points[i];
      let t = len2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
      t = Math.max(0, Math.min(1, t));
      const ex = ax + t * dx - px;
      const ey = ay + t * dy - py;
      const d = ex * ex + ey * ey;
      if (d > worstD) {
        worstD = d;
        worst = i;
      }
    }
    if (worst >= 0) {
      keep[worst] = 1;
      stack.push([a, worst], [worst, b]);
    }
  }
  return points.filter((_, i) => keep[i]).map((p) => [p[0], p[1]]);
}

/**
 * A coarse Mongolia polygon for MapLibre's `within` filter, which keeps the
 * tiles' own roads out of Mongolia (ours are drawn from the road graph).
 */
export function withinPolygon(o: OutlineFile) {
  return {
    type: 'Polygon' as const,
    coordinates: [closeRing(simplify(countryRing(o), 0.02))],
  };
}

/** The outline as GeoJSON for the detail map's low zooms (below the tiles). */
export function outlineFeatures(o: OutlineFile) {
  const features: {
    type: 'Feature';
    properties: { layer: 'lake' | 'aimag' | 'country' | 'road'; cls?: number };
    geometry: { type: 'Polygon' | 'MultiLineString' | 'LineString'; coordinates: unknown };
  }[] = [];
  for (const l of o.lakes) features.push({ type: 'Feature', properties: { layer: 'lake' }, geometry: { type: 'Polygon', coordinates: l.rings } });
  for (const a of o.aimags) {
    features.push({ type: 'Feature', properties: { layer: 'aimag' }, geometry: { type: 'MultiLineString', coordinates: a.rings } });
  }
  features.push({ type: 'Feature', properties: { layer: 'country' }, geometry: { type: 'MultiLineString', coordinates: o.country } });
  for (const r of o.roads) {
    features.push({ type: 'Feature', properties: { layer: 'road', cls: r.cls }, geometry: { type: 'LineString', coordinates: r.coords } });
  }
  return { type: 'FeatureCollection' as const, features };
}
