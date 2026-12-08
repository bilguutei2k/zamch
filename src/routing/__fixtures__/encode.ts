/**
 * Test helper: encodes a small road graph in the exact graph.bin v2 layout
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

/** Byte planes of unsigned values `width` bytes wide (byte 0 of every value, then byte 1, ...). */
function planes(values: ArrayLike<number>, width: number): Uint8Array {
  const n = values.length;
  const out = new Uint8Array(n * width);
  for (let i = 0; i < n; i++) {
    const v = values[i] >>> 0;
    for (let k = 0; k < width; k++) out[k * n + i] = (v >>> (8 * k)) & 0xff;
  }
  return out;
}

const zigzag = (d: number) => ((d << 1) ^ (d >> 31)) >>> 0;

/**
 * Encodes nodes and edges as given, in their order and orientation: v2
 * stores differences modulo 2^32, so it needs no sorting (the pipeline sorts
 * for size, not for correctness). Lengths are rounded to whole metres.
 */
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

  const lat = nodes.map((n) => Math.round(n.lat * scale));
  const lon = nodes.map((n) => Math.round(n.lon * scale));
  const lengths = edges.map((e) => Math.round(e.len ?? polylineLengthM(nodes, e, scale)));
  const overflow = lengths.filter((l) => l >= 0xffff);
  const dLat: number[] = [];
  const dLon: number[] = [];
  edges.forEach((e, i) => {
    let pLat = lat[e.a];
    let pLon = lon[e.a];
    for (const [la, lo] of shapes[i]) {
      dLat.push(zigzag(la - pLat) & 0xffff);
      dLon.push(zigzag(lo - pLon) & 0xffff);
      pLat = la;
      pLon = lo;
    }
  });
  const flags = edges.map(
    (e) =>
      SURFACE_CODE[e.surface ?? 'unknown'] |
      (e.oneway === 'ab' ? 0b100 : 0) |
      (e.oneway === 'ba' ? 0b1000 : 0) |
      (e.area === 'builtUp' ? 0b1_0000 : e.area === 'capital' ? 0b11_0000 : 0),
  );
  const names16 = new Uint8Array(2 * E);
  edges.forEach((e, i) => {
    const k = e.name ? nameIndex.get(e.name)! : 0;
    names16[2 * i] = k & 0xff;
    names16[2 * i + 1] = k >>> 8;
  });
  const blob = new Uint8Array(blobLen);
  let at = 0;
  for (const nb of nameBytes) {
    blob.set(nb, at);
    at += nb.length;
  }
  // Sections in file order (docs/ARCHITECTURE.md, "graph.bin format v2").
  const sections: Uint8Array[] = [
    planes(lat.map((v, i) => zigzag(v - (i ? lat[i - 1] : 0))), 4),
    planes(lon.map((v, i) => zigzag(v - (i ? lon[i - 1] : 0))), 4),
    planes(edges.map((e, i) => e.a - (i ? edges[i - 1].a : 0)), 4),
    planes(edges.map((e) => e.b - e.a), 4),
    planes(lengths.map((l) => Math.min(l, 0xffff)), 2),
    planes(overflow, 4),
    names16,
    planes(shapes.map((s) => s.length), 4),
    planes(dLat, 2),
    planes(dLon, 2),
    Uint8Array.from(edges.map((e) => e.cls ?? ROAD_CLASS.track)),
    Uint8Array.from(flags),
    planes(nameBytes.map((nb) => nb.length), 4),
    blob,
  ];
  let total = 64;
  const offsets = sections.map((s) => {
    const off = align4(total);
    total = off + s.length;
    return off;
  });
  const buf = new ArrayBuffer(total);
  const bytes = new Uint8Array(buf);
  const dv = new DataView(buf);
  const magic = opts.magic ?? 'ZMCH';
  for (let i = 0; i < 4; i++) dv.setUint8(i, magic.charCodeAt(i));
  dv.setUint32(4, opts.version ?? 2, true);
  dv.setUint32(8, N, true);
  dv.setUint32(12, E, true);
  dv.setUint32(16, G, true);
  dv.setUint32(20, K, true);
  dv.setUint32(24, blobLen, true);
  dv.setUint32(28, scale, true);
  dv.setUint32(32, opts.mainComponentNodes ?? N, true);
  dv.setUint32(36, overflow.length, true);
  sections.forEach((s, i) => bytes.set(s, offsets[i]));
  return buf;
}

export function gzipGraph(buf: ArrayBuffer): Uint8Array {
  return gzipSync(new Uint8Array(buf));
}
