import { describe, expect, it } from 'vitest';
import { ROAD_CLASS } from '../contracts';
import { encodeGraph, type FxEdge, type FxNode } from './__fixtures__/encode';
import { RoutingError } from './errors';
import { decodeGraph, FLAG_ONEWAY_AB, FLAG_ONEWAY_BA, graphLayout, readGraphHeader } from './format';

const nodes: FxNode[] = [
  { lat: 47.91843, lon: 106.91758 },
  { lat: 47.95, lon: 106.5 },
  { lat: 49.63, lon: 100.16 },
];
const edges: FxEdge[] = [
  {
    a: 0,
    b: 1,
    cls: ROAD_CLASS.trunk,
    surface: 'paved',
    name: 'Улаанбаатар – Дархан',
    shape: [
      [47.93, 106.8],
      [47.94, 106.6],
    ],
  },
  // Long edge: deltas need i16 splitting (≈ 6.3° of longitude).
  { a: 1, b: 2, cls: ROAD_CLASS.track, surface: 'unpaved', oneway: 'ab' },
  { a: 2, b: 0, cls: ROAD_CLASS.primary, oneway: 'ba', name: 'Мөрөн зам', len: 123.5 },
];

function decodeError(buf: ArrayBuffer): RoutingError {
  try {
    decodeGraph(buf);
  } catch (e) {
    expect(e).toBeInstanceOf(RoutingError);
    return e as RoutingError;
  }
  throw new Error('expected decodeGraph to throw');
}

describe('decodeGraph', () => {
  it('decodes counts, coordinates, attributes and names', () => {
    const g = decodeGraph(encodeGraph(nodes, edges));
    expect(g.nodeCount).toBe(3);
    expect(g.edgeCount).toBe(3);
    expect(g.coordScale).toBe(100000);
    expect(g.mainComponentNodes).toBe(3);
    expect(g.nodeLat[0]).toBe(4791843);
    expect(g.nodeLon[2]).toBe(10016000);
    expect(Array.from(g.edgeA)).toEqual([0, 1, 2]);
    expect(Array.from(g.edgeB)).toEqual([1, 2, 0]);
    expect(g.edgeClass[0]).toBe(ROAD_CLASS.trunk);
    expect(g.edgeFlags[0] & 3).toBe(1);
    expect(g.edgeFlags[1] & 3).toBe(2);
    expect(g.edgeFlags[1] & FLAG_ONEWAY_AB).toBeTruthy();
    expect(g.edgeFlags[2] & FLAG_ONEWAY_BA).toBeTruthy();
    expect(g.edgeLen[2]).toBe(124); // whole metres
    expect(g.names).toEqual(['', 'Улаанбаатар – Дархан', 'Мөрөн зам']);
    expect(g.names[g.edgeName[0]]).toBe('Улаанбаатар – Дархан');
    expect(g.edgeName[1]).toBe(0);
    expect(g.names[g.edgeName[2]]).toBe('Мөрөн зам');
  });

  it('chains shape deltas from node A, including split long segments', () => {
    const g = decodeGraph(encodeGraph(nodes, edges));
    expect(g.edgeGeom[0]).toBe(0);
    expect(g.edgeGeom[1] - g.edgeGeom[0]).toBe(2);
    expect(g.edgeGeom[3]).toBe(g.shapeCount);
    // Edge 0: absolute second shape point.
    let lat = g.nodeLat[0];
    let lon = g.nodeLon[0];
    for (let k = g.edgeGeom[0]; k < g.edgeGeom[1]; k++) {
      lat += g.shapeDLat[k];
      lon += g.shapeDLon[k];
    }
    expect([lat, lon]).toEqual([4794000, 10660000]);
    // Edge 1: interpolated points end within one delta of node B.
    lat = g.nodeLat[1];
    lon = g.nodeLon[1];
    expect(g.edgeGeom[2] - g.edgeGeom[1]).toBeGreaterThan(10);
    for (let k = g.edgeGeom[1]; k < g.edgeGeom[2]; k++) {
      lat += g.shapeDLat[k];
      lon += g.shapeDLon[k];
    }
    expect(Math.abs(g.nodeLon[2] - lon)).toBeLessThanOrEqual(32767);
    expect(Math.abs(g.nodeLat[2] - lat)).toBeLessThanOrEqual(32767);
  });

  it('decodes an empty graph', () => {
    const g = decodeGraph(encodeGraph([], []));
    expect(g.nodeCount).toBe(0);
    expect(g.edgeCount).toBe(0);
    expect(g.names).toEqual(['']);
  });

  it('rejects a wrong magic as corrupt', () => {
    expect(decodeError(encodeGraph(nodes, edges, { magic: 'ZMCX' })).kind).toBe('corrupt');
  });

  it('rejects other format versions as unsupported', () => {
    expect(decodeError(encodeGraph(nodes, edges, { version: 1 })).kind).toBe('unsupported');
    expect(decodeError(encodeGraph(nodes, edges, { version: 3 })).kind).toBe('unsupported');
  });

  it('keeps lengths of 65 535 m and more in the overflow table', () => {
    const far: FxEdge[] = [
      { a: 0, b: 1, len: 70_000 },
      { a: 1, b: 2, len: 65_535 },
      { a: 2, b: 0, len: 65_534 },
    ];
    const buf = encodeGraph(nodes, far);
    expect(readGraphHeader(buf).lenOverflow).toBe(2);
    expect(Array.from(decodeGraph(buf).edgeLen)).toEqual([70_000, 65_535, 65_534]);
    // An escape without a table entry is corrupt.
    const short = new Uint8Array(encodeGraph(nodes, far));
    new DataView(short.buffer).setUint32(36, 1, true);
    expect(decodeError(short.buffer.slice(0, short.byteLength - 4)).kind).toBe('corrupt');
  });

  it('decodes edges in any order and orientation (differences are mod 2^32)', () => {
    const g = decodeGraph(encodeGraph(nodes, [edges[2], edges[0], { a: 2, b: 1 }]));
    expect(Array.from(g.edgeA)).toEqual([2, 0, 2]);
    expect(Array.from(g.edgeB)).toEqual([0, 1, 1]);
  });

  it('rejects truncated data and short headers', () => {
    const buf = encodeGraph(nodes, edges);
    expect(decodeError(buf.slice(0, buf.byteLength - 1)).kind).toBe('corrupt');
    expect(decodeError(buf.slice(0, 40)).kind).toBe('corrupt');
    expect(decodeError(new ArrayBuffer(0)).kind).toBe('corrupt');
  });

  it('rejects trailing garbage', () => {
    const buf = encodeGraph(nodes, edges);
    const longer = new Uint8Array(buf.byteLength + 64);
    longer.set(new Uint8Array(buf));
    expect(decodeError(longer.buffer).kind).toBe('corrupt');
  });

  it('accepts zero padding up to the next 4-byte boundary', () => {
    const buf = encodeGraph(nodes.slice(0, 2), [{ a: 0, b: 1, name: 'Ж' }]);
    expect(buf.byteLength % 4).toBe(2);
    const padded = new Uint8Array((buf.byteLength + 3) & ~3);
    padded.set(new Uint8Array(buf));
    const g = decodeGraph(padded.buffer);
    expect(g.names).toEqual(['', 'Ж']);
  });

  it('rejects edges that point at missing nodes', () => {
    const buf = encodeGraph(nodes, edges);
    const { offsets } = graphLayout(readGraphHeader(buf));
    new Uint8Array(buf)[offsets.edgeA] = 99; // low byte of edgeA[0]
    expect(decodeError(buf).message).toMatch(/missing node/);
  });

  it('rejects unknown road classes, name indexes and shape counts that do not add up', () => {
    const buf = encodeGraph(nodes, edges);
    const { offsets } = graphLayout(readGraphHeader(buf));
    const badClass = buf.slice(0);
    new Uint8Array(badClass)[offsets.edgeClass] = 42;
    expect(decodeError(badClass).message).toMatch(/road class/);
    const badName = buf.slice(0);
    new Uint8Array(badName)[offsets.edgeName] = 9;
    expect(decodeError(badName).message).toMatch(/name index/);
    const badGeom = buf.slice(0);
    new Uint8Array(badGeom)[offsets.edgeShapeCount + 2] += 1; // one shape point more than G
    expect(decodeError(badGeom).kind).toBe('corrupt');
  });

  it('rejects invalid UTF-8 in names', () => {
    const buf = encodeGraph(nodes, edges);
    const bytes = new Uint8Array(buf);
    // The blob is the last section; break its first byte.
    const g = decodeGraph(buf.slice(0));
    const blobStart = buf.byteLength - new TextEncoder().encode(g.names.slice(1).join('')).length;
    bytes[blobStart] = 0xff;
    expect(decodeError(buf).kind).toBe('corrupt');
  });
});
