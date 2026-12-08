import type { Profile, RoadClassId, Surface } from '../contracts';
import { haversineM } from '../lib/geo';
import { FLAG_BUILT_UP, FLAG_CAPITAL, FLAG_ONEWAY_AB, FLAG_ONEWAY_BA, FLAG_SURFACE_MASK, type Graph, urbanArea } from './format';
import { PAVED_PROFILE_PENALTY, SURFACE_BY_CODE, type UrbanArea, speedKmh } from './speeds';

const AREAS: readonly UrbanArea[] = ['open', 'builtUp', 'capital'];
/** Index into AREAS from an edgeFlags byte. */
function areaIndex(flags: number): number {
  return flags & FLAG_CAPITAL ? 2 : flags & FLAG_BUILT_UP ? 1 : 0;
}

/**
 * The decoded graph plus everything derived from it once at load time:
 * absolute shape coordinates, per-edge nominal times and profile costs, and a
 * CSR adjacency of directed half-edges. Half-edge h = 2·e + dir, where dir 0
 * runs A→B and dir 1 runs B→A.
 */
export class RoadNetwork {
  readonly graph: Graph;
  readonly nodeCount: number;
  readonly edgeCount: number;
  /** Coordinates are integers in 1/coordScale degree; divide (not multiply) to get exact decimals. */
  readonly scale: number;
  /** Absolute shape point coordinates in 1/coordScale degree. */
  readonly shapeLat: Int32Array;
  readonly shapeLon: Int32Array;
  /** Nominal driving time of each edge, seconds. */
  readonly edgeTimeS: Float64Array;
  /** Routing cost per profile, seconds-equivalent; ≥ edgeTimeS. */
  readonly edgeCost: Readonly<Record<Profile, Float64Array>>;
  /** adjacency of node v: half-edges adjHalf[adjStart[v] .. adjStart[v+1]), leading to adjTo[...] */
  readonly adjStart: Uint32Array;
  readonly adjHalf: Uint32Array;
  readonly adjTo: Uint32Array;
  /** Highest speed of any edge in the graph, m/s (for the A* heuristic). */
  readonly maxSpeedMs: number;

  constructor(graph: Graph) {
    this.graph = graph;
    const N = (this.nodeCount = graph.nodeCount);
    const E = (this.edgeCount = graph.edgeCount);
    this.scale = graph.coordScale;
    const { edgeA, edgeB, edgeGeom, shapeDLat, shapeDLon, nodeLat, nodeLon, edgeFlags, edgeClass, edgeLen } = graph;

    // Absolute shape coordinates (deltas chain from node A of each edge).
    const G = graph.shapeCount;
    const shapeLat = (this.shapeLat = new Int32Array(G));
    const shapeLon = (this.shapeLon = new Int32Array(G));
    for (let e = 0; e < E; e++) {
      let lat = nodeLat[edgeA[e]];
      let lon = nodeLon[edgeA[e]];
      for (let k = edgeGeom[e], end = edgeGeom[e + 1]; k < end; k++) {
        lat += shapeDLat[k];
        lon += shapeDLon[k];
        shapeLat[k] = lat;
        shapeLon[k] = lon;
      }
    }

    // Times and costs. Speeds are looked up once per (class, surface, urban area).
    const speedMs = new Float64Array(16 * 4 * 3);
    let maxSpeed = 0;
    for (let c = 0; c < 16; c++) {
      for (let s = 0; s < 4; s++) {
        for (let a = 0; a < 3; a++) {
          speedMs[(c * 4 + s) * 3 + a] = speedKmh(c as RoadClassId, SURFACE_BY_CODE[s], AREAS[a]) / 3.6;
        }
      }
    }
    const time = (this.edgeTimeS = new Float64Array(E));
    const paved = new Float64Array(E);
    for (let e = 0; e < E; e++) {
      const f = edgeFlags[e];
      const s = f & FLAG_SURFACE_MASK;
      const v = speedMs[(edgeClass[e] * 4 + s) * 3 + areaIndex(f)];
      if (v > maxSpeed) maxSpeed = v;
      const t = edgeLen[e] / v;
      time[e] = t;
      const surface = SURFACE_BY_CODE[s];
      paved[e] =
        surface === 'unpaved'
          ? t * PAVED_PROFILE_PENALTY.unpaved
          : surface === 'unknown'
            ? t * PAVED_PROFILE_PENALTY.unknown
            : t;
    }
    this.edgeCost = { fastest: time, paved };
    this.maxSpeedMs = maxSpeed > 0 ? maxSpeed : 1;

    // CSR adjacency, honouring oneway flags.
    const start = (this.adjStart = new Uint32Array(N + 1));
    for (let e = 0; e < E; e++) {
      if (this.canForward(e)) start[edgeA[e] + 1]++;
      if (this.canBackward(e)) start[edgeB[e] + 1]++;
    }
    for (let v = 0; v < N; v++) start[v + 1] += start[v];
    const M = start[N];
    const half = (this.adjHalf = new Uint32Array(M));
    const to = (this.adjTo = new Uint32Array(M));
    const fill = start.slice(0, N);
    for (let e = 0; e < E; e++) {
      if (this.canForward(e)) {
        const i = fill[edgeA[e]]++;
        half[i] = 2 * e;
        to[i] = edgeB[e];
      }
      if (this.canBackward(e)) {
        const i = fill[edgeB[e]]++;
        half[i] = 2 * e + 1;
        to[i] = edgeA[e];
      }
    }
  }

  /** May the edge be driven from A to B? */
  canForward(e: number): boolean {
    return (this.graph.edgeFlags[e] & FLAG_ONEWAY_BA) === 0;
  }

  /** May the edge be driven from B to A? */
  canBackward(e: number): boolean {
    return (this.graph.edgeFlags[e] & FLAG_ONEWAY_AB) === 0;
  }

  surface(e: number): Surface {
    return SURFACE_BY_CODE[this.graph.edgeFlags[e] & FLAG_SURFACE_MASK];
  }

  /** Open country, a built-up area or Улаанбаатар (edgeFlags bits 4–5). */
  area(e: number): UrbanArea {
    return urbanArea(this.graph.edgeFlags[e]);
  }

  roadClass(e: number): RoadClassId {
    return this.graph.edgeClass[e] as RoadClassId;
  }

  name(e: number): string {
    return this.graph.names[this.graph.edgeName[e]];
  }

  nodeLatDeg(v: number): number {
    return this.graph.nodeLat[v] / this.scale;
  }

  nodeLonDeg(v: number): number {
    return this.graph.nodeLon[v] / this.scale;
  }

  /** Number of vertices of the edge polyline, A and B included. */
  vertexCount(e: number): number {
    return this.graph.edgeGeom[e + 1] - this.graph.edgeGeom[e] + 2;
  }

  /**
   * Writes the edge polyline A → shape points → B, in degrees, into the
   * scratch buffer (lat at 2i, lon at 2i+1), growing it if needed. Returns the
   * (possibly new) buffer; the vertex count is vertexCount(e).
   */
  polyline(e: number, out: Float64Array): Float64Array {
    const g = this.graph;
    const n = this.vertexCount(e);
    if (out.length < 2 * n) out = new Float64Array(Math.max(2 * n, out.length * 2));
    const k0 = g.edgeGeom[e];
    const s = this.scale;
    out[0] = g.nodeLat[g.edgeA[e]] / s;
    out[1] = g.nodeLon[g.edgeA[e]] / s;
    for (let i = 1; i < n - 1; i++) {
      out[2 * i] = this.shapeLat[k0 + i - 1] / s;
      out[2 * i + 1] = this.shapeLon[k0 + i - 1] / s;
    }
    out[2 * n - 2] = g.nodeLat[g.edgeB[e]] / s;
    out[2 * n - 1] = g.nodeLon[g.edgeB[e]] / s;
    return out;
  }

  /**
   * Position along an edge as a fraction 0..1 of its polyline length, for a
   * point at parameter t of polyline segment `seg`. Degenerate (zero-length)
   * polylines fall back to the vertex index.
   */
  fraction(e: number, seg: number, t: number): number {
    const pts = (scratch = this.polyline(e, scratch));
    const n = this.vertexCount(e);
    let total = 0;
    let before = 0;
    for (let i = 0; i < n - 1; i++) {
      const d = haversineM(pts[2 * i], pts[2 * i + 1], pts[2 * i + 2], pts[2 * i + 3]);
      if (i < seg) before += d;
      else if (i === seg) before += t * d;
      total += d;
    }
    if (total > 0) return clamp01(before / total);
    return clamp01((seg + t) / (n - 1));
  }
}

let scratch: Float64Array = new Float64Array(256);

export function clamp01(x: number): number {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}
