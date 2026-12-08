import { describe, expect, it } from 'vitest';
import { ROAD_CLASS, type Profile, type Route } from '../contracts';
import { haversineM } from '../lib/geo';
import { encodeGraph, type FxEdge, type FxNode } from './__fixtures__/encode';
import { randomGraph, rng } from './__fixtures__/random';
import { RoutingEngine } from './engine';
import { decodeGraph } from './format';
import type { Snap } from './snap';
import { PAVED_PROFILE_PENALTY, speedKmh } from './speeds';

function engineFor(nodes: FxNode[], edges: FxEdge[]): RoutingEngine {
  return new RoutingEngine(decodeGraph(encodeGraph(nodes, edges)));
}

const fwd = (e: FxEdge) => e.oneway !== 'ba';
const bwd = (e: FxEdge) => e.oneway !== 'ab';

function edgeCost(e: FxEdge, profile: Profile): number {
  const surface = e.surface ?? 'unknown';
  const t = Math.fround(e.len!) / (speedKmh(e.cls ?? ROAD_CLASS.track, surface, e.area ?? 'open') / 3.6);
  if (profile === 'fastest' || surface === 'paved') return t;
  return t * PAVED_PROFILE_PENALTY[surface];
}

/**
 * Reference: plain O(V²) Dijkstra on an explicit graph with the two snapped
 * points as extra vertices, built independently of the engine's CSR.
 */
function bruteForce(nodes: FxNode[], edges: FxEdge[], src: Snap, dst: Snap, profile: Profile): number {
  const N = nodes.length;
  const S = N;
  const T = N + 1;
  const arcs: Array<Array<[number, number]>> = Array.from({ length: N + 2 }, () => []);
  edges.forEach((e) => {
    const c = edgeCost(e, profile);
    if (fwd(e)) arcs[e.a].push([e.b, c]);
    if (bwd(e)) arcs[e.b].push([e.a, c]);
  });
  const es = edges[src.edge];
  const cs = edgeCost(es, profile);
  if (src.frac === 0 || bwd(es)) arcs[S].push([es.a, cs * src.frac]);
  if (src.frac === 1 || fwd(es)) arcs[S].push([es.b, cs * (1 - src.frac)]);
  const et = edges[dst.edge];
  const ct = edgeCost(et, profile);
  if (dst.frac === 0 || fwd(et)) arcs[et.a].push([T, ct * dst.frac]);
  if (dst.frac === 1 || bwd(et)) arcs[et.b].push([T, ct * (1 - dst.frac)]);
  if (src.edge === dst.edge) {
    if (dst.frac >= src.frac && fwd(es)) arcs[S].push([T, cs * (dst.frac - src.frac)]);
    else if (dst.frac <= src.frac && bwd(es)) arcs[S].push([T, cs * (src.frac - dst.frac)]);
  }
  const dist = Array.from({ length: N + 2 }, () => Infinity);
  const done = Array.from({ length: N + 2 }, () => false);
  dist[S] = 0;
  for (;;) {
    let u = -1;
    for (let i = 0; i < N + 2; i++) if (!done[i] && dist[i] < Infinity && (u < 0 || dist[i] < dist[u])) u = i;
    if (u < 0 || u === T) break;
    done[u] = true;
    for (const [v, c] of arcs[u]) if (dist[u] + c < dist[v]) dist[v] = dist[u] + c;
  }
  return dist[T];
}

function checkRouteInvariants(route: Route): void {
  const n = route.coords.length / 2;
  expect(n).toBeGreaterThanOrEqual(2);
  expect(route.cumDistM.length).toBe(n);
  expect(route.cumTimeS.length).toBe(n);
  expect(route.cumDistM[0]).toBe(0);
  expect(route.cumTimeS[0]).toBe(0);
  for (let i = 1; i < n; i++) {
    expect(route.cumDistM[i]).toBeGreaterThanOrEqual(route.cumDistM[i - 1]);
    expect(route.cumTimeS[i]).toBeGreaterThanOrEqual(route.cumTimeS[i - 1]);
  }
  expect(route.distanceM).toBe(route.cumDistM[n - 1]);
  expect(route.durationS).toBe(route.cumTimeS[n - 1]);
  // Segments are contiguous and cover every vertex.
  expect(route.segments.length).toBeGreaterThan(0);
  expect(route.segments[0].startIdx).toBe(0);
  expect(route.segments[route.segments.length - 1].endIdx).toBe(n - 1);
  let dist = 0;
  let time = 0;
  route.segments.forEach((s, i) => {
    expect(s.endIdx).toBeGreaterThan(s.startIdx);
    if (i > 0) expect(s.startIdx).toBe(route.segments[i - 1].endIdx);
    if (i > 0) {
      const p = route.segments[i - 1];
      expect(p.roadClass === s.roadClass && p.surface === s.surface && p.name === s.name).toBe(false);
    }
    dist += s.distanceM;
    time += s.durationS;
  });
  expect(dist).toBeCloseTo(route.distanceM, 6);
  expect(time).toBeCloseTo(route.durationS, 6);
  const surf = route.surfaceM.paved + route.surfaceM.unpaved + route.surfaceM.unknown;
  expect(surf).toBeCloseTo(route.distanceM, 6);
  // Bounding box contains every vertex.
  const [w, s, e, nn] = route.bbox;
  for (let i = 0; i < n; i++) {
    expect(route.coords[2 * i]).toBeGreaterThanOrEqual(w);
    expect(route.coords[2 * i]).toBeLessThanOrEqual(e);
    expect(route.coords[2 * i + 1]).toBeGreaterThanOrEqual(s);
    expect(route.coords[2 * i + 1]).toBeLessThanOrEqual(nn);
  }
}

describe('A* against brute-force Dijkstra', () => {
  for (const seed of [1, 2, 3, 4, 5, 6]) {
    it(`finds optimal costs on random graph #${seed}`, () => {
      const { nodes, edges } = randomGraph(seed, 10);
      const engine = engineFor(nodes, edges);
      const r = rng(seed * 7919);
      let compared = 0;
      for (let q = 0; q < 40; q++) {
        // Half the queries start/end exactly at nodes, half anywhere nearby.
        const pick = () => {
          if (r() < 0.5) return nodes[Math.floor(r() * nodes.length)];
          return { lat: 47 + r() * 0.18, lon: 106 + r() * 0.18 };
        };
        const a = pick();
        const b = pick();
        const src = engine.snap(a);
        const dst = engine.snap(b);
        expect(src).not.toBeNull();
        expect(dst).not.toBeNull();
        for (const profile of ['fastest', 'paved'] as const) {
          const expected = bruteForce(nodes, edges, src!, dst!, profile);
          const got = engine.findPath(src!, dst!, profile);
          if (expected === Infinity) {
            expect(got).toBeNull();
          } else {
            expect(got).not.toBeNull();
            expect(got!.cost).toBeCloseTo(expected, 6);
            compared++;
          }
        }
        // The assembled route reports the same nominal time as the 'fastest' cost.
        const res = engine.route(a, b, 'fastest');
        if (res.ok) {
          checkRouteInvariants(res.route);
          expect(res.route.durationS).toBeCloseTo(engine.findPath(src!, dst!, 'fastest')!.cost, 6);
        }
      }
      expect(compared).toBeGreaterThan(40);
    });
  }
});

// A square: 0 —— 1
//           |    |
//           3 —— 2
// with 0→1 oneway, so 1 → 0 must go round through 2 and 3.
const square: FxNode[] = [
  { lat: 47.0, lon: 106.0 },
  { lat: 47.0, lon: 106.1 },
  { lat: 46.9, lon: 106.1 },
  { lat: 46.9, lon: 106.0 },
];
const squareEdges: FxEdge[] = [
  { a: 0, b: 1, oneway: 'ab', cls: ROAD_CLASS.primary, surface: 'paved', name: 'Хойд зам' },
  { a: 1, b: 2, cls: ROAD_CLASS.primary, surface: 'paved' },
  { a: 2, b: 3, cls: ROAD_CLASS.track, surface: 'unpaved' },
  { a: 3, b: 0, cls: ROAD_CLASS.primary, surface: 'paved' },
];

describe('oneway handling', () => {
  const engine = engineFor(square, squareEdges);

  it('drives a oneway edge in its own direction', () => {
    const res = engine.route(square[0], square[1], 'fastest');
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.route.segments).toHaveLength(1);
    expect(res.route.segments[0].name).toBe('Хойд зам');
    expect(res.route.distanceM).toBeCloseTo(haversineM(47, 106, 47, 106.1), 0);
  });

  it('goes round instead of against the oneway', () => {
    const res = engine.route(square[1], square[0], 'fastest');
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    checkRouteInvariants(res.route);
    const c = res.route.coords;
    expect(c.length / 2).toBe(4); // 1 → 2 → 3 → 0
    expect([c[2], c[3]]).toEqual([106.1, 46.9]);
    expect([c[4], c[5]]).toEqual([106.0, 46.9]);
    expect(res.route.segments.map((s) => s.surface)).toEqual(['paved', 'unpaved', 'paved']);
    expect(res.route.surfaceM.unpaved).toBeCloseTo(haversineM(46.9, 106, 46.9, 106.1), 0);
  });

  it('starts mid-way along a oneway in its direction only', () => {
    // Midpoint of the oneway 0 → 1, heading to node 0: forward to 1, then round.
    const res = engine.route({ lat: 47.0, lon: 106.05 }, square[0], 'fastest');
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const c = res.route.coords;
    expect([c[0], c[1]]).toEqual([106.05, 47.0]);
    expect([c[2], c[3]]).toEqual([106.1, 47.0]);
    expect(res.route.distanceM).toBeGreaterThan(30_000);
  });

  it('reports no-route when a oneway leads into a dead end', () => {
    const e = engineFor(
      [
        { lat: 47, lon: 106 },
        { lat: 47, lon: 106.1 },
        { lat: 47, lon: 106.2 },
      ],
      [
        { a: 0, b: 1 },
        { a: 2, b: 1, oneway: 'ab' },
      ],
    );
    expect(e.route({ lat: 47, lon: 106 }, { lat: 47, lon: 106.2 }, 'fastest')).toEqual({ ok: false, reason: 'no-route' });
    expect(e.route({ lat: 47, lon: 106.2 }, { lat: 47, lon: 106 }, 'fastest').ok).toBe(true);
  });
});

describe('snapping', () => {
  const nodes: FxNode[] = [
    { lat: 47.0, lon: 106.0 },
    { lat: 47.0, lon: 106.2 },
    { lat: 47.0, lon: 106.4 },
  ];
  const edges: FxEdge[] = [
    { a: 0, b: 1, cls: ROAD_CLASS.trunk, surface: 'paved', shape: [[47.0, 106.1]] },
    { a: 1, b: 2, cls: ROAD_CLASS.trunk, surface: 'paved' },
  ];
  const engine = engineFor(nodes, edges);

  it('projects onto the nearest shape segment and splits the edge there', () => {
    const p = { lat: 47.01, lon: 106.05 }; // ~1.1 km north of the first segment
    const s = engine.snap(p)!;
    expect(s.edge).toBe(0);
    expect(s.seg).toBe(0);
    expect(s.t).toBeCloseTo(0.5, 3);
    expect(s.frac).toBeCloseTo(0.25, 3);
    expect(s.lat).toBeCloseTo(47.0, 6);
    expect(s.lon).toBeCloseTo(106.05, 6);
    expect(s.distM).toBeCloseTo(haversineM(47.01, 106.05, 47.0, 106.05), 3);
  });

  it('routes from the snapped point, not from the edge ends', () => {
    const res = engine.route({ lat: 47.01, lon: 106.05 }, { lat: 46.99, lon: 106.3 }, 'fastest');
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const r = res.route;
    checkRouteInvariants(r);
    const n = r.coords.length / 2;
    expect(r.coords[0]).toBeCloseTo(106.05, 6);
    expect(r.coords[1]).toBeCloseTo(47.0, 6);
    expect(r.coords[2 * n - 2]).toBeCloseTo(106.3, 6);
    expect(r.distanceM).toBeCloseTo(haversineM(47, 106.05, 47, 106.3), -1);
    // Vertices: snap, shape point, node 1, snap at the end.
    expect(n).toBe(4);
    expect(r.snap.fromM).toBeCloseTo(1112, -1);
    expect(r.snap.toM).toBeCloseTo(1112, -1);
    // Same class, surface and (no) name throughout: one segment.
    expect(r.segments).toHaveLength(1);
    expect(r.bbox[0]).toBeCloseTo(106.05, 6);
    expect(r.bbox[2]).toBeCloseTo(106.3, 6);
  });

  it('routes directly along a single edge in both directions', () => {
    const a = { lat: 47.0, lon: 106.25 };
    const b = { lat: 47.0, lon: 106.35 };
    for (const [from, to] of [
      [a, b],
      [b, a],
    ]) {
      const res = engine.route(from, to, 'fastest');
      expect(res.ok).toBe(true);
      if (!res.ok) continue;
      expect(res.route.coords.length).toBe(4);
      expect(res.route.distanceM).toBeCloseTo(haversineM(47, 106.25, 47, 106.35), -1);
      checkRouteInvariants(res.route);
    }
  });

  it('rejects points too far from any road', () => {
    expect(engine.route({ lat: 47.5, lon: 106.1 }, nodes[2], 'fastest')).toEqual({
      ok: false,
      reason: 'too-far-from-road',
    });
    expect(engine.snap({ lat: 47.2, lon: 106.1 })).not.toBeNull(); // ~22 km
    expect(engine.snap({ lat: 47.24, lon: 106.1 })).toBeNull(); // ~27 km
  });

  it('rejects ends at the same spot', () => {
    expect(engine.route(nodes[1], { lat: 47.0002, lon: 106.2 }, 'fastest')).toEqual({ ok: false, reason: 'same-point' });
    // Far apart, but both snap to the same point on the road.
    expect(engine.route({ lat: 47.05, lon: 106.2 }, { lat: 46.95, lon: 106.2 }, 'fastest')).toEqual({
      ok: false,
      reason: 'same-point',
    });
  });
});

describe('route assembly', () => {
  const nodes: FxNode[] = [
    { lat: 47.9, lon: 106.9 },
    { lat: 47.9, lon: 106.8 },
    { lat: 47.9, lon: 106.7 },
    { lat: 47.9, lon: 106.6 },
    { lat: 47.9, lon: 106.5 },
  ];
  const edges: FxEdge[] = [
    { a: 0, b: 1, cls: ROAD_CLASS.trunk, surface: 'paved', name: 'А0501', shape: [[47.901, 106.85]] },
    { a: 1, b: 2, cls: ROAD_CLASS.trunk, surface: 'paved', name: 'А0501' },
    { a: 2, b: 3, cls: ROAD_CLASS.trunk, surface: 'unpaved', name: 'А0501' },
    { a: 4, b: 3, cls: ROAD_CLASS.track, surface: 'unpaved', shape: [[47.899, 106.55]] },
  ];
  const engine = engineFor(nodes, edges);

  it('merges consecutive steps by class, surface and name', () => {
    const res = engine.route(nodes[0], nodes[4], 'fastest');
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const r = res.route;
    checkRouteInvariants(r);
    expect(r.coords.length / 2).toBe(7);
    expect(r.segments.map((s) => [s.startIdx, s.endIdx, s.surface, s.name ?? null])).toEqual([
      [0, 3, 'paved', 'А0501'],
      [3, 4, 'unpaved', 'А0501'],
      [4, 6, 'unpaved', null],
    ]);
    // Edge traversed B → A: geometry reversed, shape point in the middle.
    expect(r.coords[10]).toBeCloseTo(106.55, 6);
    expect(r.coords[11]).toBeCloseTo(47.899, 6);
    // Durations use the speed table.
    const s0 = r.segments[0];
    expect(s0.durationS).toBeCloseTo(s0.distanceM / (speedKmh(ROAD_CLASS.trunk, 'paved') / 3.6), 6);
    expect(r.surfaceM.paved).toBeCloseTo(s0.distanceM, 6);
    expect(r.profile).toBe('fastest');
  });

  it('keeps edge lengths from the file, spread along the geometry', () => {
    const custom = engineFor(nodes.slice(0, 2), [{ a: 0, b: 1, len: 9000, shape: [[47.9, 106.85]] }]);
    const res = custom.route(nodes[0], nodes[1], 'fastest');
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.route.distanceM).toBeCloseTo(9000, 2);
    expect(res.route.cumDistM[1]).toBeCloseTo(4500, 0);
  });
});

describe('profiles', () => {
  // Paved detour (0-1-2) of ~34 km against a 10 km unpaved shortcut (0-2).
  const nodes: FxNode[] = [
    { lat: 47, lon: 106 },
    { lat: 47.15, lon: 106.065 },
    { lat: 47, lon: 106.13 },
  ];
  const edges: FxEdge[] = [
    { a: 0, b: 1, cls: ROAD_CLASS.trunk, surface: 'paved' },
    { a: 1, b: 2, cls: ROAD_CLASS.trunk, surface: 'paved' },
    { a: 0, b: 2, cls: ROAD_CLASS.track, surface: 'unpaved' },
  ];
  const engine = engineFor(nodes, edges);

  it('fastest takes the short track, paved takes the asphalt', () => {
    const fast = engine.route(nodes[0], nodes[2], 'fastest');
    const paved = engine.route(nodes[0], nodes[2], 'paved');
    expect(fast.ok && paved.ok).toBe(true);
    if (!fast.ok || !paved.ok) return;
    expect(fast.route.surfaceM.unpaved).toBeGreaterThan(9000);
    expect(paved.route.surfaceM.unpaved).toBe(0);
    expect(paved.route.profile).toBe('paved');
    // Reported time is nominal, not the penalised cost.
    expect(paved.route.durationS).toBeCloseTo(paved.route.distanceM / (75 / 3.6), 3);
  });
});
