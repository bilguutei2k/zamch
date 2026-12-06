import type { LatLon, Profile, Route, RouteSegment, Surface } from '../contracts';
import { haversineM } from '../lib/geo';
import type { PathResult } from './astar';
import type { RoadNetwork } from './network';
import type { Snap } from './snap';

/**
 * A stretch of one edge between two polyline positions. A position is the
 * polyline parameter u = seg + t (0 = node A, vertexCount - 1 = node B).
 */
interface Piece {
  edge: number;
  from: number;
  to: number;
}

/** Growable float64 buffer, to avoid per-vertex objects while assembling. */
class F64List {
  data: Float64Array;
  length = 0;
  constructor(capacity: number) {
    this.data = new Float64Array(Math.max(16, capacity));
  }
  push(x: number): void {
    if (this.length === this.data.length) {
      const next = new Float64Array(this.data.length * 2);
      next.set(this.data);
      this.data = next;
    }
    this.data[this.length++] = x;
  }
  toArray(): Float64Array {
    return this.data.slice(0, this.length);
  }
}

export function buildPieces(net: RoadNetwork, src: Snap, dst: Snap, path: PathResult): Piece[] {
  const end = (e: number) => net.vertexCount(e) - 1;
  const srcU = src.seg + src.t;
  const dstU = dst.seg + dst.t;
  if (path.direct) return [{ edge: src.edge, from: srcU, to: dstU }];
  const pieces: Piece[] = [{ edge: src.edge, from: srcU, to: path.srcEnd === 0 ? 0 : end(src.edge) }];
  for (const half of path.halves) {
    const e = half >>> 1;
    pieces.push((half & 1) === 0 ? { edge: e, from: 0, to: end(e) } : { edge: e, from: end(e), to: 0 });
  }
  pieces.push({ edge: dst.edge, from: path.dstEnd === 0 ? 0 : end(dst.edge), to: dstU });
  return pieces;
}

/** Turns a path into the Route contract: geometry, cumulative distance and time, merged segments. */
export function assembleRoute(
  net: RoadNetwork,
  from: LatLon,
  to: LatLon,
  src: Snap,
  dst: Snap,
  path: PathResult,
  profile: Profile,
): Route {
  const pieces = buildPieces(net, src, dst, path);
  let capacity = 0;
  for (const p of pieces) capacity += net.vertexCount(p.edge);

  const lons = new F64List(capacity);
  const lats = new F64List(capacity);
  const cumDist = new F64List(capacity);
  const cumTime = new F64List(capacity);
  /** stepEdge[i] = edge driven from vertex i-1 to vertex i (index 0 unused). */
  const stepEdge: number[] = [-1];

  let pts: Float64Array = new Float64Array(256);
  let cum = new Float64Array(128);
  let dist = 0;
  let time = 0;

  for (const piece of pieces) {
    const e = piece.edge;
    const n = net.vertexCount(e);
    pts = net.polyline(e, pts);
    if (cum.length < n) cum = new Float64Array(n * 2);
    cum[0] = 0;
    for (let i = 1; i < n; i++) {
      cum[i] = cum[i - 1] + haversineM(pts[2 * i - 2], pts[2 * i - 1], pts[2 * i], pts[2 * i + 1]);
    }
    const total = cum[n - 1];
    const fracAt = (u: number): number => {
      const i = Math.min(n - 2, Math.floor(u));
      const t = u - i;
      return total > 0 ? (cum[i] + t * (cum[i + 1] - cum[i])) / total : u / (n - 1);
    };
    const len = net.graph.edgeLen[e];
    const edgeTime = net.edgeTimeS[e];

    let prevFrac = fracAt(piece.from);
    const emit = (u: number) => {
      const i = Math.min(n - 2, Math.floor(u));
      const t = u - i;
      let lat: number;
      let lon: number;
      if (t <= 0) {
        lat = pts[2 * i];
        lon = pts[2 * i + 1];
      } else if (t >= 1) {
        lat = pts[2 * i + 2];
        lon = pts[2 * i + 3];
      } else {
        lat = pts[2 * i] + t * (pts[2 * i + 2] - pts[2 * i]);
        lon = pts[2 * i + 1] + t * (pts[2 * i + 3] - pts[2 * i + 1]);
      }
      const f = fracAt(u);
      const df = Math.abs(f - prevFrac);
      prevFrac = f;
      const k = lats.length;
      if (k > 0 && df === 0 && lats.data[k - 1] === lat && lons.data[k - 1] === lon) return;
      dist += df * len;
      time += df * edgeTime;
      lats.push(lat);
      lons.push(lon);
      cumDist.push(dist);
      cumTime.push(time);
      if (k > 0) stepEdge.push(e);
    };

    emit(piece.from);
    if (piece.to >= piece.from) {
      for (let i = Math.floor(piece.from) + 1; i < piece.to; i++) emit(i);
    } else {
      for (let i = Math.ceil(piece.from) - 1; i > piece.to; i--) emit(i);
    }
    emit(piece.to);
  }

  const n = lats.length;
  const coords = new Float64Array(2 * n);
  let minLon = Infinity;
  let minLat = Infinity;
  let maxLon = -Infinity;
  let maxLat = -Infinity;
  for (let i = 0; i < n; i++) {
    const lon = lons.data[i];
    const lat = lats.data[i];
    coords[2 * i] = lon;
    coords[2 * i + 1] = lat;
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  }
  const cumDistM = cumDist.toArray();
  const cumTimeS = cumTime.toArray();

  // Merge consecutive steps with the same class, surface and name.
  const segments: RouteSegment[] = [];
  const surfaceM: Record<Surface, number> = { paved: 0, unpaved: 0, unknown: 0 };
  const g = net.graph;
  let segStart = 0;
  for (let i = 1; i < n; i++) {
    const e = stepEdge[i];
    surfaceM[net.surface(e)] += cumDistM[i] - cumDistM[i - 1];
    const next = i + 1 < n ? stepEdge[i + 1] : -1;
    const same =
      next >= 0 &&
      g.edgeClass[next] === g.edgeClass[e] &&
      net.surface(next) === net.surface(e) &&
      g.edgeName[next] === g.edgeName[e];
    if (!same) {
      const seg: RouteSegment = {
        startIdx: segStart,
        endIdx: i,
        roadClass: net.roadClass(e),
        surface: net.surface(e),
        distanceM: cumDistM[i] - cumDistM[segStart],
        durationS: cumTimeS[i] - cumTimeS[segStart],
      };
      const name = net.name(e);
      if (name) seg.name = name;
      segments.push(seg);
      segStart = i;
    }
  }

  return {
    profile,
    distanceM: n > 0 ? cumDistM[n - 1] : 0,
    durationS: n > 0 ? cumTimeS[n - 1] : 0,
    coords,
    cumDistM,
    cumTimeS,
    segments,
    surfaceM,
    snap: {
      fromM: haversineM(from.lat, from.lon, src.lat, src.lon),
      toM: haversineM(to.lat, to.lon, dst.lat, dst.lon),
    },
    bbox: [minLon, minLat, maxLon, maxLat],
  };
}
