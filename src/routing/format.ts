import { RoutingError } from './errors';
import type { UrbanArea } from './speeds';

/**
 * Decoder for graph.bin format v1 (see docs/ARCHITECTURE.md). The typed arrays
 * are zero-copy views into the buffer on little-endian platforms (all real
 * ones); a byte-swapping copy is made otherwise.
 */

export const GRAPH_MAGIC = 'ZMCH';
export const GRAPH_VERSION = 1;
export const GRAPH_HEADER_BYTES = 64;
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
  /** Metres along the full-resolution OSM geometry. */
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

const LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

function corrupt(message: string): RoutingError {
  return new RoutingError('corrupt', `graph.bin: ${message}`);
}

function align4(n: number): number {
  return (n + 3) & ~3;
}

type TypedCtor<T> = {
  new (buffer: ArrayBuffer, byteOffset: number, length: number): T;
  new (length: number): T;
  readonly BYTES_PER_ELEMENT: number;
};

export function decodeGraph(buf: ArrayBuffer): Graph {
  if (buf.byteLength < GRAPH_HEADER_BYTES) throw corrupt(`too short (${buf.byteLength} bytes)`);
  const dv = new DataView(buf);
  const magic = String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3));
  if (magic !== GRAPH_MAGIC) throw corrupt('bad magic');
  const version = dv.getUint32(4, true);
  if (version !== GRAPH_VERSION) {
    throw new RoutingError('unsupported', `graph.bin: format version ${version}, expected ${GRAPH_VERSION}`);
  }
  const N = dv.getUint32(8, true);
  const E = dv.getUint32(12, true);
  const G = dv.getUint32(16, true);
  const K = dv.getUint32(20, true);
  const blobLen = dv.getUint32(24, true);
  const coordScale = dv.getUint32(28, true);
  const mainComponentNodes = dv.getUint32(32, true);
  if (coordScale === 0) throw corrupt('coordScale is 0');
  if (E > 0x7fffffff) throw corrupt('too many edges');

  // Section layout; every section starts at a 4-byte-aligned offset.
  let off = GRAPH_HEADER_BYTES;
  const sections: number[] = [];
  const sizes = [N * 4, N * 4, E * 4, E * 4, E * 4, E * 4, (E + 1) * 4, G * 2, G * 2, E, E, (K + 1) * 4, blobLen];
  for (const size of sizes) {
    sections.push(off);
    off = align4(off + size);
  }
  const end = sections[sections.length - 1] + blobLen;
  if (buf.byteLength < end) throw corrupt(`truncated: ${buf.byteLength} bytes, header says ${end}`);
  if (buf.byteLength > align4(end)) throw corrupt(`${buf.byteLength - end} unexpected trailing bytes`);

  const view = <T extends ArrayLike<number>>(ctor: TypedCtor<T>, offset: number, count: number): T => {
    if (LITTLE_ENDIAN || ctor.BYTES_PER_ELEMENT === 1) return new ctor(buf, offset, count);
    return swapCopy(dv, ctor, offset, count);
  };

  const nodeLat = view(Int32Array, sections[0], N);
  const nodeLon = view(Int32Array, sections[1], N);
  const edgeA = view(Uint32Array, sections[2], E);
  const edgeB = view(Uint32Array, sections[3], E);
  const edgeLen = view(Float32Array, sections[4], E);
  const edgeName = view(Uint32Array, sections[5], E);
  const edgeGeom = view(Uint32Array, sections[6], E + 1);
  const shapeDLat = view(Int16Array, sections[7], G);
  const shapeDLon = view(Int16Array, sections[8], G);
  const edgeClass = view(Uint8Array, sections[9], E);
  const edgeFlags = view(Uint8Array, sections[10], E);
  const nameOffsets = view(Uint32Array, sections[11], K + 1);
  const blob = new Uint8Array(buf, sections[12], blobLen);

  // Structural validation: O(E + K), cheap next to the download.
  if (edgeGeom[0] !== 0 || edgeGeom[E] !== G) throw corrupt('edgeGeom does not span the shape arrays');
  for (let e = 0; e < E; e++) {
    if (edgeA[e] >= N || edgeB[e] >= N) throw corrupt(`edge ${e} references a missing node`);
    if (edgeGeom[e + 1] < edgeGeom[e]) throw corrupt(`edgeGeom not monotone at edge ${e}`);
    const len = edgeLen[e];
    if (!(len >= 0) || !Number.isFinite(len)) throw corrupt(`edge ${e} has length ${len}`);
    if (edgeName[e] > K) throw corrupt(`edge ${e} has name index ${edgeName[e]} of ${K}`);
    if (edgeClass[e] > MAX_ROAD_CLASS) throw corrupt(`edge ${e} has road class ${edgeClass[e]}`);
  }
  if (nameOffsets[0] !== 0 || nameOffsets[K] !== blobLen) throw corrupt('name offsets do not span the blob');
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const names: string[] = [''];
  for (let i = 0; i < K; i++) {
    const a = nameOffsets[i];
    const b = nameOffsets[i + 1];
    if (b < a) throw corrupt(`name offsets not monotone at ${i}`);
    try {
      names.push(decoder.decode(blob.subarray(a, b)));
    } catch (cause) {
      throw new RoutingError('corrupt', `graph.bin: name ${i} is not valid UTF-8`, { cause });
    }
  }

  return {
    nodeCount: N,
    edgeCount: E,
    shapeCount: G,
    coordScale,
    mainComponentNodes,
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

/** Big-endian hosts only: copy a little-endian section into native order. */
function swapCopy<T extends ArrayLike<number>>(dv: DataView, ctor: TypedCtor<T>, offset: number, count: number): T {
  const out = new ctor(count) as unknown as { [i: number]: number };
  const size = ctor.BYTES_PER_ELEMENT;
  const read =
    (ctor as unknown) === Int32Array
      ? (o: number) => dv.getInt32(o, true)
      : (ctor as unknown) === Uint32Array
        ? (o: number) => dv.getUint32(o, true)
        : (ctor as unknown) === Float32Array
          ? (o: number) => dv.getFloat32(o, true)
          : (o: number) => dv.getInt16(o, true);
  for (let i = 0; i < count; i++) out[i] = read(offset + i * size);
  return out as unknown as T;
}
