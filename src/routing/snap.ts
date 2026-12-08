import { haversineM, metresPerDegree } from '../lib/geo';
import type { RoadNetwork } from './network';

/** Where a point lands on the road network. */
export interface Snap {
  edge: number;
  /** Polyline segment index on the edge (0 = the segment starting at node A). */
  seg: number;
  /** Parameter along that segment, 0..1. */
  t: number;
  /** Position along the edge as a fraction 0..1 of its length, A = 0. */
  frac: number;
  /** The snapped point. */
  lat: number;
  lon: number;
  /** Great-circle distance from the requested point to the snapped point, metres. */
  distM: number;
}

const VERTEX_EPS_M = 0.01;

/**
 * Uniform grid over the edges' polyline segments (each edge listed once per
 * cell it touches), stored as CSR in typed arrays. nearest() searches rings of
 * cells outwards until no closer edge can exist.
 */
export class SnapIndex {
  private readonly net: RoadNetwork;
  private readonly minLat: number;
  private readonly minLon: number;
  /** Cell size in coordinate units (1/coordScale degree). */
  private readonly cellU: number;
  private readonly cols: number;
  private readonly rows: number;
  private readonly cellStart: Uint32Array;
  private readonly cellEdges: Uint32Array;
  private readonly seen: Uint32Array;
  private stamp = 0;
  private pts: Float64Array = new Float64Array(512);

  constructor(net: RoadNetwork, cellDeg = 0.05) {
    this.net = net;
    const g = net.graph;
    const scale = g.coordScale;
    this.cellU = Math.max(1, Math.round(cellDeg * scale));
    let minLat = Infinity;
    let minLon = Infinity;
    let maxLat = -Infinity;
    let maxLon = -Infinity;
    const scan = (lat: Int32Array, lon: Int32Array) => {
      for (let i = 0; i < lat.length; i++) {
        if (lat[i] < minLat) minLat = lat[i];
        if (lat[i] > maxLat) maxLat = lat[i];
        if (lon[i] < minLon) minLon = lon[i];
        if (lon[i] > maxLon) maxLon = lon[i];
      }
    };
    scan(g.nodeLat, g.nodeLon);
    scan(net.shapeLat, net.shapeLon);
    if (minLat > maxLat) minLat = maxLat = minLon = maxLon = 0;
    this.minLat = minLat;
    this.minLon = minLon;
    this.cols = Math.floor((maxLon - minLon) / this.cellU) + 1;
    this.rows = Math.floor((maxLat - minLat) / this.cellU) + 1;
    const cells = this.cols * this.rows;

    // Two passes over all segments: count, then fill. A per-cell stamp keeps
    // each edge listed once per cell.
    const cellStart = (this.cellStart = new Uint32Array(cells + 1));
    const last = new Int32Array(cells).fill(-1);
    this.forEachEdgeCell((e, cell) => {
      if (last[cell] !== e) {
        last[cell] = e;
        cellStart[cell + 1]++;
      }
    });
    for (let c = 0; c < cells; c++) cellStart[c + 1] += cellStart[c];
    const cellEdges = (this.cellEdges = new Uint32Array(cellStart[cells]));
    const fill = cellStart.slice(0, cells);
    last.fill(-1);
    this.forEachEdgeCell((e, cell) => {
      if (last[cell] !== e) {
        last[cell] = e;
        cellEdges[fill[cell]++] = e;
      }
    });
    this.seen = new Uint32Array(net.edgeCount);
  }

  private forEachEdgeCell(visit: (edge: number, cell: number) => void): void {
    const net = this.net;
    const g = net.graph;
    const { cellU, minLat, minLon, cols } = this;
    for (let e = 0; e < net.edgeCount; e++) {
      const k0 = g.edgeGeom[e];
      const n = g.edgeGeom[e + 1] - k0 + 2;
      let pLat = g.nodeLat[g.edgeA[e]];
      let pLon = g.nodeLon[g.edgeA[e]];
      for (let i = 1; i < n; i++) {
        const qLat = i < n - 1 ? net.shapeLat[k0 + i - 1] : g.nodeLat[g.edgeB[e]];
        const qLon = i < n - 1 ? net.shapeLon[k0 + i - 1] : g.nodeLon[g.edgeB[e]];
        const x0 = Math.floor((Math.min(pLon, qLon) - minLon) / cellU);
        const x1 = Math.floor((Math.max(pLon, qLon) - minLon) / cellU);
        const y0 = Math.floor((Math.min(pLat, qLat) - minLat) / cellU);
        const y1 = Math.floor((Math.max(pLat, qLat) - minLat) / cellU);
        for (let y = y0; y <= y1; y++) {
          for (let x = x0; x <= x1; x++) visit(e, y * cols + x);
        }
        pLat = qLat;
        pLon = qLon;
      }
    }
  }

  /**
   * Calls visit(e) once for every edge listed in a grid cell that overlaps the
   * box (coordinate units, inclusive). That is a superset of the edges whose
   * geometry meets the box: a segment is listed in every cell its bounding box
   * touches, so the caller tests the exact geometry.
   */
  candidates(minLatU: number, minLonU: number, maxLatU: number, maxLonU: number, visit: (e: number) => void): void {
    const { cellU, cols, rows, cellStart, cellEdges, seen } = this;
    if (this.net.edgeCount === 0 || !(minLatU <= maxLatU) || !(minLonU <= maxLonU)) return;
    const x0 = Math.max(0, Math.floor((minLonU - this.minLon) / cellU));
    const x1 = Math.min(cols - 1, Math.floor((maxLonU - this.minLon) / cellU));
    const y0 = Math.max(0, Math.floor((minLatU - this.minLat) / cellU));
    const y1 = Math.min(rows - 1, Math.floor((maxLatU - this.minLat) / cellU));
    if (x0 > x1 || y0 > y1) return;
    const stamp = this.nextStamp();
    for (let y = y0; y <= y1; y++) {
      for (let k = cellStart[y * cols + x0], end = cellStart[y * cols + x1 + 1]; k < end; k++) {
        const e = cellEdges[k];
        if (seen[e] === stamp) continue;
        seen[e] = stamp;
        visit(e);
      }
    }
  }

  private nextStamp(): number {
    if (++this.stamp === 0xffffffff) {
      this.seen.fill(0);
      this.stamp = 1;
    }
    return this.stamp;
  }

  /** Nearest point on any edge within maxM metres, or null. */
  nearest(lat: number, lon: number, maxM: number): Snap | null {
    const net = this.net;
    if (net.edgeCount === 0 || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
    const scale = net.graph.coordScale;
    const { cellU, cols, rows } = this;
    const cellDeg = cellU / scale;
    const m = metresPerDegree(lat);
    // Conservative cell size in metres: the narrowest a cell gets within the search radius.
    const mNarrow = metresPerDegree(Math.min(89, Math.abs(lat) + 1));
    const minCellM = cellDeg * Math.min(mNarrow.x, mNarrow.y);
    const maxRing = Math.ceil(maxM / minCellM) + 1;
    const cx = Math.floor((lon * scale - this.minLon) / cellU);
    const cy = Math.floor((lat * scale - this.minLat) / cellU);

    const stamp = this.nextStamp();
    const seen = this.seen;
    let bestD2 = Infinity;
    let bestEdge = -1;
    let bestSeg = 0;
    let bestT = 0;
    const visitCell = (x: number, y: number) => {
      if (x < 0 || y < 0 || x >= cols || y >= rows) return;
      const cell = y * cols + x;
      for (let k = this.cellStart[cell], end = this.cellStart[cell + 1]; k < end; k++) {
        const e = this.cellEdges[k];
        if (seen[e] === stamp) continue;
        seen[e] = stamp;
        const pts = (this.pts = net.polyline(e, this.pts));
        const n = net.vertexCount(e);
        let ax = (pts[1] - lon) * m.x;
        let ay = (pts[0] - lat) * m.y;
        for (let i = 0; i < n - 1; i++) {
          const bx = (pts[2 * i + 3] - lon) * m.x;
          const by = (pts[2 * i + 2] - lat) * m.y;
          const dx = bx - ax;
          const dy = by - ay;
          const len2 = dx * dx + dy * dy;
          let t = len2 > 0 ? -(ax * dx + ay * dy) / len2 : 0;
          if (t < 0) t = 0;
          else if (t > 1) t = 1;
          const px = ax + t * dx;
          const py = ay + t * dy;
          const d2 = px * px + py * py;
          if (d2 < bestD2) {
            bestD2 = d2;
            bestEdge = e;
            bestSeg = i;
            bestT = t;
          }
          ax = bx;
          ay = by;
        }
      }
    };

    for (let r = 0; r <= maxRing; r++) {
      if (r === 0) visitCell(cx, cy);
      else {
        for (let x = cx - r; x <= cx + r; x++) {
          visitCell(x, cy - r);
          visitCell(x, cy + r);
        }
        for (let y = cy - r + 1; y <= cy + r - 1; y++) {
          visitCell(cx - r, y);
          visitCell(cx + r, y);
        }
      }
      // Every point within r·minCellM lies in rings 0..r.
      if (bestEdge >= 0 && Math.sqrt(bestD2) <= r * minCellM) break;
    }
    if (bestEdge < 0) return null;

    const pts = (this.pts = net.polyline(bestEdge, this.pts));
    const i = bestSeg;
    // A projection within a centimetre of a vertex is that vertex: keeps
    // rounding noise from creating zero-length partial edges.
    const segM = Math.hypot((pts[2 * i + 3] - pts[2 * i + 1]) * m.x, (pts[2 * i + 2] - pts[2 * i]) * m.y);
    if (bestT * segM < VERTEX_EPS_M) bestT = 0;
    else if ((1 - bestT) * segM < VERTEX_EPS_M) bestT = 1;
    const sLat =
      bestT <= 0 ? pts[2 * i] : bestT >= 1 ? pts[2 * i + 2] : pts[2 * i] + bestT * (pts[2 * i + 2] - pts[2 * i]);
    const sLon =
      bestT <= 0
        ? pts[2 * i + 1]
        : bestT >= 1
          ? pts[2 * i + 3]
          : pts[2 * i + 1] + bestT * (pts[2 * i + 3] - pts[2 * i + 1]);
    const distM = haversineM(lat, lon, sLat, sLon);
    if (distM > maxM) return null;
    return {
      edge: bestEdge,
      seg: bestSeg,
      t: bestT,
      frac: net.fraction(bestEdge, bestSeg, bestT),
      lat: sLat,
      lon: sLon,
      distM,
    };
  }
}
