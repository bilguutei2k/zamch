import type { RoadClassId, RoadLines } from '../contracts';
import { FLAG_SURFACE_MASK } from './format';
import type { RoadNetwork } from './network';
import type { SnapIndex } from './snap';

/**
 * Most vertices one roads() answer carries: 400 000 vertices are 3.2 MB of
 * Float32 coordinates, about everything a phone's map should be asked to draw
 * at once. All trunk, primary and secondary roads of Mongolia together are far
 * below it; all classes of the whole country are not.
 */
export const MAX_ROAD_VERTICES = 400_000;

/** RoadLines plus whether the vertex cap left something out. */
export interface RoadLinesResult extends RoadLines {
  /**
   * True when classes were left out to stay under the vertex cap. Classes are
   * dropped whole, from the end of the requested list, so what is drawn is
   * never a patchwork of one class; only if the first non-empty class alone
   * exceeds the cap is it cut, in grid order.
   */
  truncated: boolean;
}

export function emptyRoadLines(): RoadLinesResult {
  return {
    roadClass: new Uint8Array(0),
    surface: new Uint8Array(0),
    offsets: new Uint32Array(1),
    coords: new Float32Array(0),
    truncated: false,
  };
}

/**
 * Does the segment (ax, ay)–(bx, by) meet the closed box [x0, x1] × [y0, y1]?
 * Liang–Barsky clipping; coordinates in any one consistent unit.
 */
export function segmentMeetsBox(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): boolean {
  let t0 = 0;
  let t1 = 1;
  const dx = bx - ax;
  const dy = by - ay;
  const clip = (p: number, q: number): boolean => {
    if (p === 0) return q >= 0;
    const t = q / p;
    if (p < 0) {
      if (t > t1) return false;
      if (t > t0) t0 = t;
    } else {
      if (t < t0) return false;
      if (t < t1) t1 = t;
    }
    return true;
  };
  return clip(-dx, ax - x0) && clip(dx, x1 - ax) && clip(-dy, ay - y0) && clip(dy, y1 - ay);
}

/**
 * Roads of the given classes whose geometry meets bbox [w, s, e, n] (degrees),
 * with their full shape geometry, for drawing on the map. Candidates come
 * from the snapping grid (0.05° cells), so the cost follows the size of the
 * answer, not of the network. Lines are whole edges A → B, grouped by class
 * in the order the classes are given (that order is also the priority for the
 * vertex cap; see RoadLinesResult.truncated).
 */
export function roadsInBox(
  net: RoadNetwork,
  index: SnapIndex,
  bbox: readonly [number, number, number, number],
  classes: readonly RoadClassId[],
  maxVertices: number = MAX_ROAD_VERTICES,
): RoadLinesResult {
  const [w, s, e, n] = bbox;
  if (![w, s, e, n].every(Number.isFinite) || w > e || s > n) return emptyRoadLines();

  // Class priority; -1 = not requested. Duplicates keep their first place.
  const prio = new Int8Array(256).fill(-1);
  const order: number[] = [];
  for (const c of classes) {
    if (Number.isInteger(c) && c >= 0 && c < 256 && prio[c] < 0) {
      prio[c] = order.length;
      order.push(c);
    }
  }
  if (order.length === 0) return emptyRoadLines();

  const g = net.graph;
  const scale = g.coordScale;
  const x0 = Math.floor(w * scale);
  const x1 = Math.ceil(e * scale);
  const y0 = Math.floor(s * scale);
  const y1 = Math.ceil(n * scale);
  const { nodeLat, nodeLon, edgeA, edgeB, edgeGeom, edgeClass, edgeFlags } = g;
  const { shapeLat, shapeLon } = net;

  const meets = (edge: number): boolean => {
    let pLon = nodeLon[edgeA[edge]];
    let pLat = nodeLat[edgeA[edge]];
    if (pLon >= x0 && pLon <= x1 && pLat >= y0 && pLat <= y1) return true;
    const k0 = edgeGeom[edge];
    const k1 = edgeGeom[edge + 1];
    for (let k = k0; k <= k1; k++) {
      const qLon = k < k1 ? shapeLon[k] : nodeLon[edgeB[edge]];
      const qLat = k < k1 ? shapeLat[k] : nodeLat[edgeB[edge]];
      if (qLon >= x0 && qLon <= x1 && qLat >= y0 && qLat <= y1) return true;
      // Only a segment whose bounding box overlaps the box can cross it.
      if (
        !(Math.max(pLon, qLon) < x0 || Math.min(pLon, qLon) > x1 || Math.max(pLat, qLat) < y0 || Math.min(pLat, qLat) > y1) &&
        segmentMeetsBox(pLon, pLat, qLon, qLat, x0, y0, x1, y1)
      ) {
        return true;
      }
      pLon = qLon;
      pLat = qLat;
    }
    return false;
  };

  const buckets: number[][] = order.map(() => []);
  const bucketVertices: number[] = order.map(() => 0);
  index.candidates(y0, x0, y1, x1, (edge) => {
    const p = prio[edgeClass[edge]];
    if (p < 0 || !meets(edge)) return;
    buckets[p].push(edge);
    bucketVertices[p] += edgeGeom[edge + 1] - edgeGeom[edge] + 2;
  });

  // Whole classes while they fit; the first non-empty class is cut if it alone does not.
  let lines = 0;
  let vertices = 0;
  let truncated = false;
  const taken: number[][] = [];
  for (let p = 0; p < buckets.length; p++) {
    const b = buckets[p];
    if (b.length === 0) continue;
    if (vertices + bucketVertices[p] <= maxVertices) {
      taken.push(b);
      lines += b.length;
      vertices += bucketVertices[p];
      continue;
    }
    truncated = true;
    if (vertices === 0) {
      const part: number[] = [];
      for (const edge of b) {
        const v = edgeGeom[edge + 1] - edgeGeom[edge] + 2;
        if (vertices + v > maxVertices) break;
        part.push(edge);
        vertices += v;
      }
      taken.push(part);
      lines += part.length;
    }
    break;
  }

  const roadClass = new Uint8Array(lines);
  const surface = new Uint8Array(lines);
  const offsets = new Uint32Array(lines + 1);
  const coords = new Float32Array(2 * vertices);
  let li = 0;
  let c = 0;
  for (const b of taken) {
    for (const edge of b) {
      roadClass[li] = edgeClass[edge];
      const sc = edgeFlags[edge] & FLAG_SURFACE_MASK;
      surface[li] = sc === 3 ? 0 : sc;
      offsets[li] = c >> 1;
      li++;
      const a = edgeA[edge];
      coords[c++] = nodeLon[a] / scale;
      coords[c++] = nodeLat[a] / scale;
      for (let k = edgeGeom[edge], end = edgeGeom[edge + 1]; k < end; k++) {
        coords[c++] = shapeLon[k] / scale;
        coords[c++] = shapeLat[k] / scale;
      }
      const bn = edgeB[edge];
      coords[c++] = nodeLon[bn] / scale;
      coords[c++] = nodeLat[bn] / scale;
    }
  }
  offsets[lines] = c >> 1;
  return { roadClass, surface, offsets, coords, truncated };
}
