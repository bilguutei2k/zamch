/** Seeded random road graphs for property tests. */
import type { RoadClassId, Surface } from '../../contracts';
import type { FxEdge, FxNode } from './encode';
import { polylineLengthM } from './encode';

/** mulberry32: small, fast, deterministic PRNG. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SURFACES: Surface[] = ['paved', 'unpaved', 'unknown'];

/**
 * A jittered grid of `side × side` nodes around central Mongolia, each node
 * linked to its right and lower neighbours (some links dropped, some
 * diagonals added), with random classes, surfaces, oneways and shape points.
 */
export function randomGraph(seed: number, side = 12): { nodes: FxNode[]; edges: FxEdge[] } {
  const r = rng(seed);
  // Urban flags from their own stream, so the graphs are otherwise what they always were.
  const rArea = rng(seed ^ 0x5eed);
  const nodes: FxNode[] = [];
  const step = 0.02; // ~2 km
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      nodes.push({ lat: 47 + y * step + (r() - 0.5) * step * 0.6, lon: 106 + x * step + (r() - 0.5) * step * 0.6 });
    }
  }
  const edges: FxEdge[] = [];
  const link = (a: number, b: number) => {
    const shape: Array<[number, number]> = [];
    const nShape = Math.floor(r() * 3);
    for (let k = 1; k <= nShape; k++) {
      const f = k / (nShape + 1);
      shape.push([
        nodes[a].lat + (nodes[b].lat - nodes[a].lat) * f + (r() - 0.5) * step * 0.3,
        nodes[a].lon + (nodes[b].lon - nodes[a].lon) * f + (r() - 0.5) * step * 0.3,
      ]);
    }
    const o = r();
    const edge: FxEdge = {
      a,
      b,
      cls: Math.floor(r() * 11) as RoadClassId,
      surface: SURFACES[Math.floor(r() * 3)],
      oneway: o < 0.1 ? 'ab' : o < 0.2 ? 'ba' : undefined,
      shape,
    };
    const u = rArea();
    if (u < 0.15) edge.area = 'capital';
    else if (u < 0.35) edge.area = 'builtUp';
    // Real lengths follow the full-resolution geometry, so they are at least the polyline length;
    // graph.bin stores whole metres.
    edge.len = Math.ceil(polylineLengthM(nodes, edge) * (1 + r() * 0.3));
    edges.push(edge);
  };
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      const i = y * side + x;
      if (x + 1 < side && r() < 0.85) link(i, i + 1);
      if (y + 1 < side && r() < 0.85) link(i, i + side);
      if (x + 1 < side && y + 1 < side && r() < 0.15) link(i, i + side + 1);
    }
  }
  return { nodes, edges };
}
