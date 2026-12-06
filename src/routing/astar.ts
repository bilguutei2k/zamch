import type { Profile } from '../contracts';
import { haversineM } from '../lib/geo';
import { NodeHeap } from './heap';
import type { RoadNetwork } from './network';
import type { Snap } from './snap';

/** End of an edge: 0 = node A, 1 = node B. */
export type EdgeEnd = 0 | 1;

export interface PathResult {
  /** Total cost under the profile (equals nominal seconds for 'fastest'). */
  cost: number;
  /** True when the route runs along the shared edge without reaching a node. */
  direct: boolean;
  /** End of the source edge the path leaves by (unused when direct). */
  srcEnd: EdgeEnd;
  /** End of the target edge the path enters by (unused when direct). */
  dstEnd: EdgeEnd;
  /** Whole edges between, as half-edges 2·e + dir in travel order. */
  halves: Uint32Array;
  /** Nodes taken off the queue (for diagnostics). */
  expanded: number;
}

/**
 * The heuristic is the straight-line distance to the target divided by the
 * fastest speed present in the graph. It is shrunk slightly (0.5 % and 5 m) so
 * it stays a lower bound despite coordinate rounding and the pipeline
 * measuring lengths on the ellipsoid. Nodes may be reopened, so even a
 * slightly inconsistent heuristic still yields the optimal path.
 */
const H_FACTOR = 0.995;
const H_SLACK_M = 5;

/** Parent codes for nodes reached straight from the source edge. */
const FROM_SOURCE_A = -1;
const FROM_SOURCE_B = -2;

export class PathFinder {
  private readonly net: RoadNetwork;
  private readonly g: Float64Array;
  private readonly h: Float64Array;
  private readonly parent: Int32Array;
  private readonly heap: NodeHeap;

  constructor(net: RoadNetwork) {
    this.net = net;
    const N = net.nodeCount;
    this.g = new Float64Array(N);
    this.h = new Float64Array(N);
    this.parent = new Int32Array(N);
    this.heap = new NodeHeap(N);
  }

  /** Least-cost path between two snapped points, or null when none exists. */
  find(src: Snap, dst: Snap, profile: Profile): PathResult | null {
    const net = this.net;
    const { edgeA, edgeB, nodeLat, nodeLon } = net.graph;
    const cost = net.edgeCost[profile];
    const { adjStart, adjHalf, adjTo, scale } = net;
    const g = this.g;
    const h = this.h;
    const parent = this.parent;
    const heap = this.heap;
    g.fill(Infinity);
    h.fill(-1);
    heap.clear();

    const tLat = dst.lat;
    const tLon = dst.lon;
    const invV = 1 / net.maxSpeedMs;
    const heuristic = (v: number): number => {
      let hv = h[v];
      if (hv < 0) {
        const d = haversineM(nodeLat[v] / scale, nodeLon[v] / scale, tLat, tLon);
        hv = h[v] = Math.max(0, d * H_FACTOR - H_SLACK_M) * invV;
      }
      return hv;
    };

    let best = Infinity;
    let direct = false;
    let bestNode = -1;
    let dstEnd: EdgeEnd = 0;

    // Both points on one edge: drive along it if its direction allows.
    const se = src.edge;
    const te = dst.edge;
    if (se === te) {
      const c = cost[se];
      if (dst.frac >= src.frac && net.canForward(se)) {
        best = c * (dst.frac - src.frac);
        direct = true;
      } else if (dst.frac <= src.frac && net.canBackward(se)) {
        best = c * (src.frac - dst.frac);
        direct = true;
      }
    }

    // Seed both ends of the source edge. A point exactly at a node is at that
    // node, whatever the oneway direction of the edge it snapped to.
    const cs = cost[se];
    const seed = (v: number, gv: number, code: number) => {
      if (gv < g[v]) {
        g[v] = gv;
        parent[v] = code;
        heap.push(v, gv + heuristic(v));
      }
    };
    if (src.frac === 0 || net.canBackward(se)) seed(edgeA[se], cs * src.frac, FROM_SOURCE_A);
    if (src.frac === 1 || net.canForward(se)) seed(edgeB[se], cs * (1 - src.frac), FROM_SOURCE_B);

    // Ways into the target point from the ends of its edge.
    const ct = cost[te];
    const tA = edgeA[te];
    const tB = edgeB[te];
    const enterFromA = dst.frac === 0 || net.canForward(te);
    const enterFromB = dst.frac === 1 || net.canBackward(te);
    const viaA = ct * dst.frac;
    const viaB = ct * (1 - dst.frac);

    let expanded = 0;
    while (heap.size > 0 && heap.peekKey() < best) {
      const u = heap.pop();
      expanded++;
      const gu = g[u];
      if (u === tA && enterFromA && gu + viaA < best) {
        best = gu + viaA;
        bestNode = u;
        dstEnd = 0;
        direct = false;
      }
      if (u === tB && enterFromB && gu + viaB < best) {
        best = gu + viaB;
        bestNode = u;
        dstEnd = 1;
        direct = false;
      }
      for (let k = adjStart[u], end = adjStart[u + 1]; k < end; k++) {
        const v = adjTo[k];
        const half = adjHalf[k];
        const gv = gu + cost[half >>> 1];
        if (gv < g[v]) {
          g[v] = gv;
          parent[v] = half;
          heap.push(v, gv + heuristic(v));
        }
      }
    }

    if (best === Infinity) return null;
    if (direct) {
      return { cost: best, direct: true, srcEnd: 0, dstEnd: 0, halves: new Uint32Array(0), expanded };
    }

    // Walk the parents back to the source edge.
    const rev: number[] = [];
    let v = bestNode;
    let srcEnd: EdgeEnd = 0;
    for (let guard = 0; ; guard++) {
      const p = parent[v];
      if (p === FROM_SOURCE_A || p === FROM_SOURCE_B) {
        srcEnd = p === FROM_SOURCE_A ? 0 : 1;
        break;
      }
      if (guard > net.nodeCount) throw new Error('routing: parent chain does not terminate');
      rev.push(p);
      const e = p >>> 1;
      v = (p & 1) === 0 ? edgeA[e] : edgeB[e];
    }
    const halves = new Uint32Array(rev.length);
    for (let i = 0; i < rev.length; i++) halves[i] = rev[rev.length - 1 - i];
    return { cost: best, direct: false, srcEnd, dstEnd, halves, expanded };
  }
}
