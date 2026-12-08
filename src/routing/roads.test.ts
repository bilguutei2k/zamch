import { describe, expect, it } from 'vitest';
import { ROAD_CLASS, type RoadClassId } from '../contracts';
import { encodeGraph, type FxEdge, type FxNode } from './__fixtures__/encode';
import { randomGraph, rng } from './__fixtures__/random';
import { RoutingEngine } from './engine';
import { decodeGraph } from './format';
import { MAX_ROAD_VERTICES, type RoadLinesResult, segmentMeetsBox } from './roads';

const ALL: RoadClassId[] = Object.values(ROAD_CLASS);

function engineFor(nodes: FxNode[], edges: FxEdge[]): RoutingEngine {
  return new RoutingEngine(decodeGraph(encodeGraph(nodes, edges)));
}

/** Reference: every edge, every segment, no index. Box in coordinate units, as roads() rounds it. */
function bruteForce(engine: RoutingEngine, bbox: [number, number, number, number], classes: RoadClassId[]): number[] {
  const net = engine.network;
  const s = net.scale;
  const [x0, y0, x1, y1] = [Math.floor(bbox[0] * s), Math.floor(bbox[1] * s), Math.ceil(bbox[2] * s), Math.ceil(bbox[3] * s)];
  const out: number[] = [];
  let pts: Float64Array = new Float64Array(64);
  for (let e = 0; e < net.edgeCount; e++) {
    if (!classes.includes(net.roadClass(e))) continue;
    pts = net.polyline(e, pts);
    const n = net.vertexCount(e);
    const u = (i: number) => [Math.round(pts[2 * i + 1] * s), Math.round(pts[2 * i] * s)];
    let hit = false;
    for (let i = 0; i < n && !hit; i++) {
      const [x, y] = u(i);
      if (x >= x0 && x <= x1 && y >= y0 && y <= y1) hit = true;
      if (i > 0 && !hit) {
        const [px, py] = u(i - 1);
        hit = segmentMeetsBox(px, py, x, y, x0, y0, x1, y1);
      }
    }
    if (hit) out.push(e);
  }
  return out;
}

/** Which edge each returned line is, by matching its geometry exactly. */
function lineEdges(engine: RoutingEngine, lines: RoadLinesResult): number[] {
  const net = engine.network;
  const byKey = new Map<string, number>();
  let pts: Float64Array = new Float64Array(64);
  for (let e = 0; e < net.edgeCount; e++) {
    pts = net.polyline(e, pts);
    const parts: number[] = [];
    for (let i = 0; i < net.vertexCount(e); i++) parts.push(Math.fround(pts[2 * i + 1]), Math.fround(pts[2 * i]));
    byKey.set(`${net.roadClass(e)}|${parts.join(',')}`, e);
  }
  const out: number[] = [];
  for (let l = 0; l < lines.roadClass.length; l++) {
    const coords = Array.from(lines.coords.subarray(lines.offsets[l] * 2, lines.offsets[l + 1] * 2));
    const e = byKey.get(`${lines.roadClass[l]}|${coords.join(',')}`);
    expect(e, `line ${l} matches an edge`).toBeDefined();
    out.push(e!);
  }
  return out;
}

function checkShape(lines: RoadLinesResult): void {
  const L = lines.roadClass.length;
  expect(lines.roadClass).toBeInstanceOf(Uint8Array);
  expect(lines.surface).toBeInstanceOf(Uint8Array);
  expect(lines.offsets).toBeInstanceOf(Uint32Array);
  expect(lines.coords).toBeInstanceOf(Float32Array);
  expect(lines.surface.length).toBe(L);
  expect(lines.offsets.length).toBe(L + 1);
  expect(lines.offsets[0]).toBe(0);
  expect(lines.offsets[L] * 2).toBe(lines.coords.length);
  for (let l = 0; l < L; l++) expect(lines.offsets[l + 1] - lines.offsets[l]).toBeGreaterThanOrEqual(2);
  // Each typed array owns its buffer, so all four can be transferred.
  const buffers = [lines.roadClass.buffer, lines.surface.buffer, lines.offsets.buffer, lines.coords.buffer];
  expect(new Set(buffers).size).toBe(4);
}

describe('roads()', () => {
  for (const seed of [1, 2, 3, 4]) {
    it(`returns exactly the edges meeting the box, with their full geometry (graph #${seed})`, () => {
      const { nodes, edges } = randomGraph(seed, 20);
      const engine = engineFor(nodes, edges);
      const r = rng(seed * 31);
      for (let k = 0; k < 25; k++) {
        // Boxes from a few hundred metres to the whole graph (about 0.4°).
        const w = 105.98 + r() * 0.4;
        const s = 46.98 + r() * 0.4;
        const size = 0.003 + r() ** 2 * 0.4;
        const bbox: [number, number, number, number] = [w, s, w + size * (0.5 + r()), s + size * (0.5 + r())];
        const classes = k % 3 === 0 ? ALL : ALL.filter(() => r() < 0.5);
        const lines = engine.roads(bbox, classes);
        checkShape(lines);
        expect(lines.truncated).toBe(false);
        const got = lineEdges(engine, lines);
        expect(new Set(got).size).toBe(got.length);
        expect(got.toSorted((a, b) => a - b)).toEqual(bruteForce(engine, bbox, classes));
        for (let l = 0; l < got.length; l++) {
          expect(lines.surface[l]).toBe({ unknown: 0, paved: 1, unpaved: 2 }[engine.network.surface(got[l])]);
        }
      }
    });
  }

  it('groups lines by class in the order asked for', () => {
    const { nodes, edges } = randomGraph(9, 16);
    const engine = engineFor(nodes, edges);
    const order: RoadClassId[] = [ROAD_CLASS.track, ROAD_CLASS.trunk, ROAD_CLASS.residential, ROAD_CLASS.track];
    const lines = engine.roads([105, 46, 108, 49], order);
    const seq = Array.from(lines.roadClass);
    expect(seq.length).toBeGreaterThan(5);
    const firstIdx = (c: number) => seq.indexOf(c);
    const lastIdx = (c: number) => seq.lastIndexOf(c);
    expect(lastIdx(ROAD_CLASS.track)).toBeLessThan(firstIdx(ROAD_CLASS.trunk));
    expect(lastIdx(ROAD_CLASS.trunk)).toBeLessThan(firstIdx(ROAD_CLASS.residential));
    expect(new Set(seq)).toEqual(new Set([ROAD_CLASS.track, ROAD_CLASS.trunk, ROAD_CLASS.residential]));
  });

  it('finds a long straight edge that crosses the box without a vertex in it', () => {
    const nodes: FxNode[] = [
      { lat: 46.0, lon: 100.0 },
      { lat: 46.2, lon: 100.2 },
      { lat: 47.0, lon: 100.0 },
      { lat: 47.0, lon: 100.01 },
    ];
    const edges: FxEdge[] = [
      { a: 0, b: 1, cls: ROAD_CLASS.trunk, surface: 'paved' },
      { a: 2, b: 3, cls: ROAD_CLASS.track, surface: 'unpaved' },
    ];
    const engine = engineFor(nodes, edges);
    // A small box on the diagonal, far from both ends.
    const hit = engine.roads([100.099, 46.099, 100.101, 46.101], ALL);
    expect(Array.from(hit.roadClass)).toEqual([ROAD_CLASS.trunk]);
    expect(Array.from(hit.coords)).toEqual([100, 46, 100.2, 46.2].map(Math.fround));
    // Inside the segment's bounding box, but off the line.
    expect(engine.roads([100.15, 46.02, 100.16, 46.03], ALL).roadClass.length).toBe(0);
  });

  it('answers empty for empty, inverted or invalid requests', () => {
    const { nodes, edges } = randomGraph(5, 10);
    const engine = engineFor(nodes, edges);
    for (const lines of [
      engine.roads([90, 42, 91, 43], ALL),
      engine.roads([106.3, 47.3, 106.0, 47.0], ALL),
      engine.roads([Number.NaN, 46, 108, 49], ALL),
      engine.roads([105, 46, 108, 49], []),
      engine.roads([105, 46, 108, 49], [99 as RoadClassId]),
    ]) {
      checkShape(lines);
      expect(lines.roadClass.length).toBe(0);
      expect(lines.truncated).toBe(false);
    }
  });

  it('drops whole classes from the end of the list to stay under the vertex cap', () => {
    const { nodes, edges } = randomGraph(11, 16);
    const engine = engineFor(nodes, edges);
    const bbox: [number, number, number, number] = [105, 46, 108, 49];
    const order: RoadClassId[] = [ROAD_CLASS.trunk, ROAD_CLASS.primary, ROAD_CLASS.track];
    const full = engine.roads(bbox, order);
    const verts = (c: number) => {
      let v = 0;
      for (let l = 0; l < full.roadClass.length; l++) {
        if (full.roadClass[l] === c) v += full.offsets[l + 1] - full.offsets[l];
      }
      return v;
    };
    const two = verts(ROAD_CLASS.trunk) + verts(ROAD_CLASS.primary);
    const capped = engine.roads(bbox, order, two);
    expect(capped.truncated).toBe(true);
    expect(new Set(capped.roadClass)).toEqual(new Set([ROAD_CLASS.trunk, ROAD_CLASS.primary]));
    expect(capped.coords.length).toBe(2 * two);
    expect(engine.roads(bbox, order, two + verts(ROAD_CLASS.track)).truncated).toBe(false);

    // The first class alone over the cap: cut, never more than the cap.
    const tiny = engine.roads(bbox, order, 7);
    expect(tiny.truncated).toBe(true);
    expect(tiny.coords.length / 2).toBeLessThanOrEqual(7);
    expect(new Set(tiny.roadClass)).toEqual(new Set([ROAD_CLASS.trunk]));
    expect(MAX_ROAD_VERTICES).toBe(400_000);
  });
});

describe('segmentMeetsBox', () => {
  it('clips segments against a box', () => {
    expect(segmentMeetsBox(-1, -1, 2, 2, 0, 0, 1, 1)).toBe(true);
    expect(segmentMeetsBox(-1, 0.5, 2, 0.5, 0, 0, 1, 1)).toBe(true);
    expect(segmentMeetsBox(-1, 2, 2, 2, 0, 0, 1, 1)).toBe(false);
    expect(segmentMeetsBox(-1, 1.5, 1.5, -1, 0, 0, 1, 1)).toBe(true);
    expect(segmentMeetsBox(-1, 0.9, 0.1, 2, 0, 0, 1, 1)).toBe(false);
    // Touching an edge or a corner counts.
    expect(segmentMeetsBox(-1, 1, 2, 1, 0, 0, 1, 1)).toBe(true);
    expect(segmentMeetsBox(0, 2, 2, 0, 0, 0, 1, 1)).toBe(true);
    // Degenerate segment = a point.
    expect(segmentMeetsBox(0.5, 0.5, 0.5, 0.5, 0, 0, 1, 1)).toBe(true);
    expect(segmentMeetsBox(2, 2, 2, 2, 0, 0, 1, 1)).toBe(false);
  });
});
