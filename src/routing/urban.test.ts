import { describe, expect, it } from 'vitest';
import { ROAD_CLASS, type RoadClassName } from '../contracts';
import { haversineM } from '../lib/geo';
import { encodeGraph, type FxEdge, type FxNode } from './__fixtures__/encode';
import { RoutingEngine } from './engine';
import { FLAG_BUILT_UP, FLAG_CAPITAL, decodeGraph, urbanArea } from './format';
import { SPEED_TABLE, URBAN_CAP_KMH, speedKmh } from './speeds';

describe('urban speed caps', () => {
  it('caps every class inside settlements, and never speeds a road up', () => {
    for (const [name, id] of Object.entries(ROAD_CLASS)) {
      const row = SPEED_TABLE[name as RoadClassName];
      for (const surface of ['paved', 'unpaved', 'unknown'] as const) {
        const open = row[surface];
        expect(speedKmh(id, surface)).toBe(open);
        expect(speedKmh(id, surface, 'open')).toBe(open);
        expect(speedKmh(id, surface, 'builtUp')).toBe(Math.min(open, URBAN_CAP_KMH.builtUp));
        expect(speedKmh(id, surface, 'capital')).toBe(Math.min(open, URBAN_CAP_KMH.capital));
      }
    }
    expect(speedKmh(ROAD_CLASS.trunk, 'paved', 'capital')).toBe(25);
    expect(speedKmh(ROAD_CLASS.trunk, 'paved', 'builtUp')).toBe(40);
    // Already slow streets stay as they are.
    expect(speedKmh(ROAD_CLASS.service, 'paved', 'capital')).toBe(SPEED_TABLE.service.paved);
    expect(speedKmh(ROAD_CLASS.track, 'unpaved', 'builtUp')).toBe(SPEED_TABLE.track.unpaved);
    expect(URBAN_CAP_KMH.capital).toBeLessThan(URBAN_CAP_KMH.builtUp);
  });

  it('reads the area from edgeFlags bits 4 and 5', () => {
    expect(FLAG_BUILT_UP).toBe(16);
    expect(FLAG_CAPITAL).toBe(32);
    expect(urbanArea(0)).toBe('open');
    expect(urbanArea(0b0000_1111)).toBe('open');
    expect(urbanArea(0b0001_0001)).toBe('builtUp');
    expect(urbanArea(0b0011_0010)).toBe('capital');
    // Bit 5 alone still means the capital.
    expect(urbanArea(0b0010_0000)).toBe('capital');
  });
});

/** A straight east–west road of `km` kilometres at latitude 47.92, cut into 1 km edges. */
function straightRoad(km: number, area?: FxEdge['area']): { nodes: FxNode[]; edges: FxEdge[] } {
  const lat = 47.92;
  const dLon = 1 / (111.195 * Math.cos((lat * Math.PI) / 180));
  const nodes: FxNode[] = [];
  for (let i = 0; i <= km; i++) nodes.push({ lat, lon: 106.75 + i * dLon });
  const edges: FxEdge[] = [];
  for (let i = 0; i < km; i++) edges.push({ a: i, b: i + 1, cls: ROAD_CLASS.trunk, surface: 'paved', area });
  return { nodes, edges };
}

describe('routing with urban caps', () => {
  it('exposes the flags through the decoder and the network', () => {
    const { nodes, edges } = straightRoad(3);
    edges[0].area = 'builtUp';
    edges[1].area = 'capital';
    const graph = decodeGraph(encodeGraph(nodes, edges));
    expect(Array.from(graph.edgeFlags, (f) => urbanArea(f))).toEqual(['builtUp', 'capital', 'open']);
    const engine = new RoutingEngine(graph);
    expect([0, 1, 2].map((e) => engine.network.area(e))).toEqual(['builtUp', 'capital', 'open']);
    // Surface bits are untouched by the urban bits.
    expect([0, 1, 2].map((e) => engine.network.surface(e))).toEqual(['paved', 'paved', 'paved']);
  });

  it('takes about 34 minutes for 14 km across Улаанбаатар instead of 11', () => {
    const city = straightRoad(14, 'capital');
    const open = straightRoad(14);
    const from = city.nodes[0];
    const to = city.nodes[14];
    const inCity = new RoutingEngine(decodeGraph(encodeGraph(city.nodes, city.edges))).route(from, to, 'fastest');
    const outside = new RoutingEngine(decodeGraph(encodeGraph(open.nodes, open.edges))).route(from, to, 'fastest');
    expect(inCity.ok && outside.ok).toBe(true);
    if (!inCity.ok || !outside.ok) return;
    const km = inCity.route.distanceM / 1000;
    expect(km).toBeCloseTo(14, 1);
    expect(inCity.route.durationS / 60).toBeCloseTo((km / 25) * 60, 1);
    expect(outside.route.durationS / 60).toBeCloseTo((km / 75) * 60, 1);
    // Segments carry the capped times too.
    const segSum = inCity.route.segments.reduce((s, x) => s + x.durationS, 0);
    expect(segSum).toBeCloseTo(inCity.route.durationS, 6);
  });

  it('slows a trunk road through an aimag centre to 40 km/h for the town part only', () => {
    const road = straightRoad(10);
    for (const i of [4, 5]) road.edges[i].area = 'builtUp';
    const engine = new RoutingEngine(decodeGraph(encodeGraph(road.nodes, road.edges)));
    const res = engine.route(road.nodes[0], road.nodes[10], 'fastest');
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const kmOf = (i: number) =>
      haversineM(road.nodes[i].lat, road.nodes[i].lon, road.nodes[i + 1].lat, road.nodes[i + 1].lon) / 1000;
    let expected = 0;
    for (let i = 0; i < 10; i++) expected += (kmOf(i) / (i === 4 || i === 5 ? 40 : 75)) * 3600;
    expect(res.route.durationS).toBeCloseTo(expected, 0);
  });

  it('takes the ring road round the city when that is quicker', () => {
    // Straight through the capital: 10 km at 25 km/h = 24 min.
    // Round it: about 14 km at 75 km/h = 11 min.
    const lat = 47.92;
    const kmLon = 1 / (111.195 * Math.cos((lat * Math.PI) / 180));
    const kmLat = 1 / 111.195;
    const nodes: FxNode[] = [
      { lat, lon: 106.8 },
      { lat, lon: 106.8 + 10 * kmLon },
      { lat: lat + 2 * kmLat, lon: 106.8 + 2 * kmLon },
      { lat: lat + 2 * kmLat, lon: 106.8 + 8 * kmLon },
    ];
    const edges: FxEdge[] = [
      { a: 0, b: 1, cls: ROAD_CLASS.trunk, surface: 'paved', area: 'capital', name: 'Энхтайвны өргөн чөлөө' },
      { a: 0, b: 2, cls: ROAD_CLASS.trunk, surface: 'paved', name: 'Тойруу' },
      { a: 2, b: 3, cls: ROAD_CLASS.trunk, surface: 'paved', name: 'Тойруу' },
      { a: 3, b: 1, cls: ROAD_CLASS.trunk, surface: 'paved', name: 'Тойруу' },
    ];
    const engine = new RoutingEngine(decodeGraph(encodeGraph(nodes, edges)));
    const res = engine.route(nodes[0], nodes[1], 'fastest');
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.route.segments.map((s) => s.name)).toEqual(['Тойруу']);
    expect(res.route.durationS / 60).toBeLessThan(13);
  });
});
