/**
 * Test helper: encodes a small road graph in the exact graph.bin v1 layout
 * (docs/ARCHITECTURE.md), the way the Python pipeline writes it.
 */
import { gzipSync } from 'fflate';
import type { RoadClassId, Surface } from '../../contracts';
import { ROAD_CLASS } from '../../contracts';
import { haversineM } from '../../lib/geo';

export interface FxNode {
  lat: number;
  lon: number;
}

export interface FxEdge {
  a: number;
  b: number;
  cls?: RoadClassId;
  surface?: Surface;
  /** 'ab': may only be driven A→B; 'ba': only B→A. */
  oneway?: 'ab' | 'ba';
  /** edgeFlags bit 4 (builtUp) or bits 4 and 5 (capital). */
  area?: 'builtUp' | 'capital';
  name?: string;
  /** Intermediate points A→B as [lat, lon], excluding A and B. */
  shape?: Array<[number, number]>;
  /** Length in metres; default: the great-circle length of the rounded polyline. */
  len?: number;
}

export interface EncodeOptions {
  coordScale?: number;
  version?: number;
  magic?: string;
  mainComponentNodes?: number;
}

const SURFACE_CODE: Record<Surface, number> = { unknown: 0, paved: 1, unpaved: 2 };

const align4 = (n: number) => (n + 3) & ~3;

/** Shape points (after i16 splitting) of an edge as integer [lat, lon] pairs, A and B excluded. */
function shapeUnits(nodes: FxNode[], edge: FxEdge, scale: number): Array<[number, number]> {
  const pts: Array<[number, number]> = [];
  const a = nodes[edge.a];
  const b = nodes[edge.b];
  const raw: Array<[number, number]> = [
    [Math.round(a.lat * scale), Math.round(a.lon * scale)],
    ...(edge.shape ?? []).map(([lat, lon]) => [Math.round(lat * scale), Math.round(lon * scale)] as [number, number]),
    [Math.round(b.lat * scale), Math.round(b.lon * scale)],
  ];
  for (let i = 1; i < raw.length; i++) {
    const [pLat, pLon] = raw[i - 1];
    const [qLat, qLon] = raw[i];
    // Insert interpolated points so every delta fits in i16.
    const steps = Math.ceil(Math.max(Math.abs(qLat - pLat), Math.abs(qLon - pLon)) / 32767);
    for (let s = 1; s < steps; s++) {
      pts.push([Math.round(pLat + ((qLat - pLat) * s) / steps), Math.round(pLon + ((qLon - pLon) * s) / steps)]);
    }
    if (i < raw.length - 1) pts.push(raw[i]);
  }
  return pts;
}

/** Great-circle length of an edge's polyline as encoded (rounded coordinates). */
export function polylineLengthM(nodes: FxNode[], edge: FxEdge, scale = 100000): number {
  const a = nodes[edge.a];
  const b = nodes[edge.b];
  const pts: Array<[number, number]> = [
    [Math.round(a.lat * scale), Math.round(a.lon * scale)],
    ...shapeUnits(nodes, edge, scale),
    [Math.round(b.lat * scale), Math.round(b.lon * scale)],
  ];
  let len = 0;
  for (let i = 1; i < pts.length; i++) {
    len += haversineM(pts[i - 1][0] / scale, pts[i - 1][1] / scale, pts[i][0] / scale, pts[i][1] / scale);
  }
  return len;
}

export function encodeGraph(nodes: FxNode[], edges: FxEdge[], opts: EncodeOptions = {}): ArrayBuffer {
  const scale = opts.coordScale ?? 100000;
  const N = nodes.length;
  const E = edges.length;
  const shapes = edges.map((e) => shapeUnits(nodes, e, scale));
  const G = shapes.reduce((s, p) => s + p.length, 0);
  const nameList: string[] = [];
  const nameIndex = new Map<string, number>();
  for (const e of edges) {
    if (e.name && !nameIndex.has(e.name)) {
      nameList.push(e.name);
      nameIndex.set(e.name, nameList.length);
    }
  }
  const enc = new TextEncoder();
  const nameBytes = nameList.map((n) => enc.encode(n));
  const K = nameList.length;
  const blobLen = nameBytes.reduce((s, b) => s + b.length, 0);

  const sizes = [N * 4, N * 4, E * 4, E * 4, E * 4, E * 4, (E + 1) * 4, G * 2, G * 2, E, E, (K + 1) * 4, blobLen];
  const offsets: number[] = [];
  let off = 64;
  for (const size of sizes) {
    offsets.push(off);
    off = align4(off + size);
  }
  const total = offsets[offsets.length - 1] + blobLen;
  const buf = new ArrayBuffer(total);
  const dv = new DataView(buf);
  const magic = opts.magic ?? 'ZMCH';
  for (let i = 0; i < 4; i++) dv.setUint8(i, magic.charCodeAt(i));
  dv.setUint32(4, opts.version ?? 1, true);
  dv.setUint32(8, N, true);
  dv.setUint32(12, E, true);
  dv.setUint32(16, G, true);
  dv.setUint32(20, K, true);
  dv.setUint32(24, blobLen, true);
  dv.setUint32(28, scale, true);
  dv.setUint32(32, opts.mainComponentNodes ?? N, true);

  nodes.forEach((n, i) => {
    dv.setInt32(offsets[0] + 4 * i, Math.round(n.lat * scale), true);
    dv.setInt32(offsets[1] + 4 * i, Math.round(n.lon * scale), true);
  });
  let g = 0;
  edges.forEach((e, i) => {
    dv.setUint32(offsets[2] + 4 * i, e.a, true);
    dv.setUint32(offsets[3] + 4 * i, e.b, true);
    dv.setFloat32(offsets[4] + 4 * i, e.len ?? polylineLengthM(nodes, e, scale), true);
    dv.setUint32(offsets[5] + 4 * i, e.name ? nameIndex.get(e.name)! : 0, true);
    dv.setUint32(offsets[6] + 4 * i, g, true);
    let pLat = Math.round(nodes[e.a].lat * scale);
    let pLon = Math.round(nodes[e.a].lon * scale);
    for (const [lat, lon] of shapes[i]) {
      dv.setInt16(offsets[7] + 2 * g, lat - pLat, true);
      dv.setInt16(offsets[8] + 2 * g, lon - pLon, true);
      pLat = lat;
      pLon = lon;
      g++;
    }
    dv.setUint8(offsets[9] + i, e.cls ?? ROAD_CLASS.track);
    const flags =
      SURFACE_CODE[e.surface ?? 'unknown'] |
      (e.oneway === 'ab' ? 0b100 : 0) |
      (e.oneway === 'ba' ? 0b1000 : 0) |
      (e.area === 'builtUp' ? 0b1_0000 : e.area === 'capital' ? 0b11_0000 : 0);
    dv.setUint8(offsets[10] + i, flags);
  });
  dv.setUint32(offsets[6] + 4 * E, G, true);
  let nameOff = 0;
  dv.setUint32(offsets[11], 0, true);
  nameBytes.forEach((b, i) => {
    new Uint8Array(buf, offsets[12] + nameOff, b.length).set(b);
    nameOff += b.length;
    dv.setUint32(offsets[11] + 4 * (i + 1), nameOff, true);
  });
  return buf;
}

export function gzipGraph(buf: ArrayBuffer): Uint8Array {
  return gzipSync(new Uint8Array(buf));
}
