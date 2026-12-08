import { RoutingError } from './errors';
import type { UrbanArea } from './speeds';

/**
 * Decoder for graph.bin format v2 (see docs/ARCHITECTURE.md). The file stores
 * the arrays compactly (differences, whole metres, byte-shuffled planes); the
 * decoder rebuilds the plain arrays of `Graph`, reading bytes one at a time,
 * so it is independent of the host's byte order.
 */

export const GRAPH_MAGIC = 'ZMCH';
export const GRAPH_VERSION = 2;
/**
 * The graph's file next to meta.json. The name carries the format version, so
 * a file of another version (an old cached copy) can never reach this decoder.
 */
export const GRAPH_FILE = 'graph2.bin.gz';
export const GRAPH_HEADER_BYTES = 64;
/** edgeLen value that sends the reader to the overflow table. */
export const LEN_ESCAPE = 0xffff;
/** Highest RoadClassId defined in contracts.ts. */
const MAX_ROAD_CLASS = 10;

/** edgeFlags bits 0–1: surface code (0 unknown, 1 paved, 2 unpaved). */
export const FLAG_SURFACE_MASK = 0b11;
/** edgeFlags bit 2: may only be driven A→B. */
export const FLAG_ONEWAY_AB = 0b100;
/** edgeFlags bit 3: may only be driven B→A. */
export const FLAG_ONEWAY_BA = 0b1000;
/** edgeFlags bit 4: the edge's midpoint lies in a built-up area. */
export const FLAG_BUILT_UP = 0b1_0000;
/** edgeFlags bit 5: the edge's midpoint lies in Улаанбаатар's built-up area (implies bit 4). */
export const FLAG_CAPITAL = 0b10_0000;

/** Urban area of an edge from its edgeFlags byte (bit 5 counts even if a writer forgot bit 4). */
export function urbanArea(flags: number): UrbanArea {
  return flags & FLAG_CAPITAL ? 'capital' : flags & FLAG_BUILT_UP ? 'builtUp' : 'open';
}

export interface Graph {
  nodeCount: number;
  edgeCount: number;
  shapeCount: number;
  /** Coordinates are integers in 1/coordScale degree. */
  coordScale: number;
  /** Node count of the main connected component (informational). */
  mainComponentNodes: number;
  nodeLat: Int32Array;
  nodeLon: Int32Array;
  edgeA: Uint32Array;
  edgeB: Uint32Array;
  /** Metres along the full-resolution OSM geometry (whole metres). */
  edgeLen: Float32Array;
  /** 0 = unnamed, else index into `names`. */
  edgeName: Uint32Array;
  /** Prefix offsets into the shape arrays, length E + 1. */
  edgeGeom: Uint32Array;
  shapeDLat: Int16Array;
  shapeDLon: Int16Array;
  edgeClass: Uint8Array;
  /** Bits: see FLAG_* (surface, oneway, built-up, Улаанбаатар) and urbanArea(). */
  edgeFlags: Uint8Array;
  /** names[0] is '' (unnamed); names[i] for i in 1..K is the i-th name. */
  names: string[];
}

/** Header fields of a v2 file. */
export interface GraphHeader {
  version: number;
  nodes: number;
  edges: number;
  shapes: number;
  names: number;
  blobBytes: number;
  coordScale: number;
  mainComponentNodes: number;
  /** Entries in the edgeLen overflow table. */
  lenOverflow: number;
}

/** Sections of a v2 file in order; `width` is the value size in bytes (planes when shuffled). */
export const GRAPH_SECTIONS = [
  'nodeLat',
  'nodeLon',
  'edgeA',
  'edgeB',
  'edgeLen',
  'edgeLenOverflow',
  'edgeName',
  'edgeShapeCount',
  'shapeDLat',
  'shapeDLon',
  'edgeClass',
  'edgeFlags',
  'nameLength',
  'names',
] as const;
export type GraphSection = (typeof GRAPH_SECTIONS)[number];

function corrupt(message: string): RoutingError {
  return new RoutingError('corrupt', `graph.bin: ${message}`);
}

function align4(n: number): number {
  return (n + 3) & ~3;
}

/** Reads and checks the header (magic, version). */
export function readGraphHeader(buf: ArrayBuffer): GraphHeader {
  if (buf.byteLength < GRAPH_HEADER_BYTES) throw corrupt(`too short (${buf.byteLength} bytes)`);
  const dv = new DataView(buf);
  const magic = String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3));
  if (magic !== GRAPH_MAGIC) throw corrupt('bad magic');
  const version = dv.getUint32(4, true);
  if (version !== GRAPH_VERSION) {
    throw new RoutingError('unsupported', `graph.bin: format version ${version}, expected ${GRAPH_VERSION}`);
  }
  return {
    version,
    nodes: dv.getUint32(8, true),
    edges: dv.getUint32(12, true),
    shapes: dv.getUint32(16, true),
    names: dv.getUint32(20, true),
    blobBytes: dv.getUint32(24, true),
    coordScale: dv.getUint32(28, true),
    mainComponentNodes: dv.getUint32(32, true),
    lenOverflow: dv.getUint32(36, true),
  };
}

/** Byte offset of every section and the end of the data (before trailing padding). */
export function graphLayout(h: GraphHeader): { offsets: Record<GraphSection, number>; end: number } {
  const { nodes: N, edges: E, shapes: G, names: K } = h;
  const sizes: Record<GraphSection, number> = {
    nodeLat: 4 * N,
    nodeLon: 4 * N,
    edgeA: 4 * E,
    edgeB: 4 * E,
    edgeLen: 2 * E,
    edgeLenOverflow: 4 * h.lenOverflow,
    edgeName: 2 * E,
    edgeShapeCount: 4 * E,
    shapeDLat: 2 * G,
    shapeDLon: 2 * G,
    edgeClass: E,
    edgeFlags: E,
    nameLength: 4 * K,
    names: h.blobBytes,
  };
  const offsets = {} as Record<GraphSection, number>;
  let off = GRAPH_HEADER_BYTES;
  let end = off;
  for (const s of GRAPH_SECTIONS) {
    off = align4(off);
    offsets[s] = off;
    off += sizes[s];
    end = off;
  }
  return { offsets, end };
}

/** Value i of a section of 4-byte values stored as 4 byte planes of n bytes. */
function u32At(b: Uint8Array, off: number, n: number, i: number): number {
  return (b[off + i] | (b[off + n + i] << 8) | (b[off + 2 * n + i] << 16) | (b[off + 3 * n + i] << 24)) >>> 0;
}

export function decodeGraph(buf: ArrayBuffer): Graph {
  const h = readGraphHeader(buf);
  const { nodes: N, edges: E, shapes: G, names: K, blobBytes, coordScale, lenOverflow: L } = h;
  if (coordScale === 0) throw corrupt('coordScale is 0');
  if (E > 0x7fffffff) throw corrupt('too many edges');
  const { offsets: o, end } = graphLayout(h);
  if (buf.byteLength < end) throw corrupt(`truncated: ${buf.byteLength} bytes, header says ${end}`);
  if (buf.byteLength > align4(end)) throw corrupt(`${buf.byteLength - end} unexpected trailing bytes`);
  const b = new Uint8Array(buf);

  // Nodes: zigzag differences from the previous node (the first from 0), 4 planes.
  const nodeLat = new Int32Array(N);
  const nodeLon = new Int32Array(N);
  for (const [out, off] of [
    [nodeLat, o.nodeLat],
    [nodeLon, o.nodeLon],
  ] as const) {
    const p1 = off + N;
    const p2 = off + 2 * N;
    const p3 = off + 3 * N;
    let acc = 0;
    for (let i = 0; i < N; i++) {
      const z = b[off + i] | (b[p1 + i] << 8) | (b[p2 + i] << 16) | (b[p3 + i] << 24);
      acc = (acc + ((z >>> 1) ^ -(z & 1))) | 0;
      out[i] = acc;
    }
  }

  // Edges: A as the difference from the previous edge's A, B as B − A, both mod 2^32.
  const edgeA = new Uint32Array(E);
  const edgeB = new Uint32Array(E);
  const edgeLen = new Float32Array(E);
  const edgeName = new Uint32Array(E);
  const edgeGeom = new Uint32Array(E + 1);
  const edgeClass = b.slice(o.edgeClass, o.edgeClass + E);
  const edgeFlags = b.slice(o.edgeFlags, o.edgeFlags + E);
  {
    const a0 = o.edgeA;
    const b0 = o.edgeB;
    const l0 = o.edgeLen;
    const l1 = l0 + E;
    const n0 = o.edgeName;
    let a = 0;
    let geom = 0;
    let escapes = 0;
    for (let e = 0; e < E; e++) {
      a = (a + u32At(b, a0, E, e)) >>> 0;
      const bb = (a + u32At(b, b0, E, e)) >>> 0;
      if (a >= N || bb >= N) throw corrupt(`edge ${e} references a missing node`);
      edgeA[e] = a;
      edgeB[e] = bb;
      const len = b[l0 + e] | (b[l1 + e] << 8);
      if (len === LEN_ESCAPE) {
        if (escapes >= L) throw corrupt(`more long edges than the ${L} in the overflow table`);
        edgeLen[e] = u32At(b, o.edgeLenOverflow, L, escapes++);
      } else edgeLen[e] = len;
      const name = b[n0 + 2 * e] | (b[n0 + 2 * e + 1] << 8);
      if (name > K) throw corrupt(`edge ${e} has name index ${name} of ${K}`);
      edgeName[e] = name;
      if (edgeClass[e] > MAX_ROAD_CLASS) throw corrupt(`edge ${e} has road class ${edgeClass[e]}`);
      geom += u32At(b, o.edgeShapeCount, E, e);
      if (geom > G) throw corrupt(`shape counts pass ${G} at edge ${e}`);
      edgeGeom[e + 1] = geom;
    }
    if (geom !== G) throw corrupt(`shape counts add up to ${geom}, header says ${G}`);
    if (escapes !== L) throw corrupt(`${escapes} long edges, overflow table has ${L}`);
  }

  // Shapes: zigzag i16 differences, 2 planes each.
  const shapeDLat = new Int16Array(G);
  const shapeDLon = new Int16Array(G);
  for (const [out, off] of [
    [shapeDLat, o.shapeDLat],
    [shapeDLon, o.shapeDLon],
  ] as const) {
    const p1 = off + G;
    for (let i = 0; i < G; i++) {
      const z = b[off + i] | (b[p1 + i] << 8);
      out[i] = (z >>> 1) ^ -(z & 1);
    }
  }

  // Names: byte lengths, then the UTF-8 blob.
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const names: string[] = [''];
  let at = o.names;
  const blobEnd = o.names + blobBytes;
  for (let i = 0; i < K; i++) {
    const len = u32At(b, o.nameLength, K, i);
    if (len === 0 || at + len > blobEnd) throw corrupt(`name ${i} does not fit the blob`);
    try {
      names.push(decoder.decode(b.subarray(at, at + len)));
    } catch (cause) {
      throw new RoutingError('corrupt', `graph.bin: name ${i} is not valid UTF-8`, { cause });
    }
    at += len;
  }
  if (at !== blobEnd) throw corrupt('name lengths do not span the blob');

  return {
    nodeCount: N,
    edgeCount: E,
    shapeCount: G,
    coordScale,
    mainComponentNodes: h.mainComponentNodes,
    nodeLat,
    nodeLon,
    edgeA,
    edgeB,
    edgeLen,
    edgeName,
    edgeGeom,
    shapeDLat,
    shapeDLon,
    edgeClass,
    edgeFlags,
    names,
  };
}
