/**
 * Integration test against the real data in public/data (built by
 * `npm run data`). Skipped when the data has not been built.
 */
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ROAD_CLASS, type FuelFile, type Place, type PlacesFile, type Profile, type RoadClassId } from '../contracts';
import { MONGOLIA_BBOX } from '../lib/geo';
import { PlaceIndex } from '../places/search';
import { RoutingEngine } from './engine';
import { FLAG_BUILT_UP, FLAG_CAPITAL, GRAPH_FILE, decodeGraph } from './format';
import { gunzip } from './load';

const dataDir = fileURLToPath(new URL('../../public/data/', import.meta.url));
const hasData = [GRAPH_FILE, 'places.json', 'fuel.json'].every((f) => existsSync(dataDir + f));

const ms = (t0: number) => Math.round((performance.now() - t0) * 10) / 10;

/** Best of a few runs after a warm-up, ms. */
function bench(f: () => void, runs = 5): number {
  f();
  let best = Infinity;
  for (let i = 0; i < runs; i++) {
    const t0 = performance.now();
    f();
    best = Math.min(best, performance.now() - t0);
  }
  return Math.round(best * 10) / 10;
}

describe.skipIf(!hasData)('real Mongolian road network', () => {
  const timings: Record<string, number> = {};
  let engine: RoutingEngine;
  let places: PlaceIndex;

  const aimagCentre = (name: string): Place => {
    const p = places.all.filter((x) => x.name === name && (x.kind === 'aimag' || x.kind === 'capital'));
    expect(p.length, name).toBeGreaterThan(0);
    return p.toSorted((a, b) => b.rank - a.rank)[0];
  };

  it('loads, decodes and indexes the graph', async () => {
    let t0 = performance.now();
    const gz = new Uint8Array(readFileSync(dataDir + GRAPH_FILE));
    const raw = await gunzip(gz);
    timings.gunzipMs = ms(t0);
    t0 = performance.now();
    const graph = decodeGraph(raw);
    timings.decodeMs = ms(t0);
    const placesFile = JSON.parse(readFileSync(dataDir + 'places.json', 'utf8')) as PlacesFile;
    const fuelFile = JSON.parse(readFileSync(dataDir + 'fuel.json', 'utf8')) as FuelFile;
    t0 = performance.now();
    engine = new RoutingEngine(graph, placesFile.places, fuelFile.stations);
    timings.buildMs = ms(t0);
    t0 = performance.now();
    places = new PlaceIndex(placesFile.places);
    timings.placeIndexMs = ms(t0);
    timings.gzBytes = gz.length;
    timings.rawBytes = raw.byteLength;
    timings.nodes = graph.nodeCount;
    timings.edges = graph.edgeCount;
    timings.shapePoints = graph.shapeCount;
    expect(graph.nodeCount).toBeGreaterThan(1000);
  });

  // UB – Мөрөн is 671 km by the Лүн – Дашинчилэн – Булган road, but OSM has
  // 61 km of unpaved road between Дашинчилэн and Булган, so the fastest route
  // is the all-paved one via Эрдэнэт and Булган (≈ 775 km, about an hour quicker).
  const trips: Array<[string, Profile, number, number]> = [
    ['Мөрөн', 'fastest', 650, 800],
    ['Өлгий', 'fastest', 1500, 1900],
    ['Даланзадгад', 'fastest', 520, 700],
    ['Чойбалсан', 'fastest', 600, 780],
    ['Өлгий', 'paved', 1500, 2100],
  ];
  for (const [to, profile, minKm, maxKm] of trips) {
    it(`routes Улаанбаатар → ${to} (${profile}) at a sane distance`, () => {
      const a = aimagCentre('Улаанбаатар');
      const b = aimagCentre(to);
      const t0 = performance.now();
      const res = engine.route(a, b, profile);
      const t = ms(t0);
      timings[`route UB→${to} ${profile} ms`] = t;
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      const r = res.route;
      const km = r.distanceM / 1000;
      timings[`route UB→${to} ${profile} km`] = Math.round(km);
      timings[`route UB→${to} ${profile} h`] = Math.round((r.durationS / 3600) * 10) / 10;
      timings[`route UB→${to} ${profile} paved km`] = Math.round(r.surfaceM.paved / 1000);
      expect(km).toBeGreaterThan(minKm);
      expect(km).toBeLessThan(maxKm);
      expect(r.snap.fromM).toBeLessThan(2000);
      expect(r.snap.toM).toBeLessThan(2000);
      expect(t).toBeLessThan(1000);
      for (let i = 1; i < r.cumDistM.length; i++) expect(r.cumDistM[i] >= r.cumDistM[i - 1]).toBe(true);
      expect(r.segments[r.segments.length - 1].endIdx).toBe(r.cumDistM.length - 1);

      const t1 = performance.now();
      const along = engine.placesAlong(r, 2000);
      const fuel = engine.fuelAlong(r, 500);
      timings[`along UB→${to} ${profile} ms`] = ms(t1);
      expect(along.length).toBeGreaterThan(2);
      expect(fuel.length).toBeGreaterThan(0);
    });
  }

  it('draws roads for the map fast enough for every moveend', () => {
    const all = Object.values(ROAD_CLASS) as RoadClassId[];
    const major: RoadClassId[] = [ROAD_CLASS.motorway, ROAD_CLASS.trunk, ROAD_CLASS.primary, ROAD_CLASS.secondary];
    // A z8 view centred on Улаанбаатар: 1440×900 px is 7.9° × 3.3°; 360×780 px is 2.0° × 2.9°.
    const z8desk: [number, number, number, number] = [102.97, 46.27, 110.87, 49.57];
    const z8phone: [number, number, number, number] = [105.93, 46.49, 107.91, 49.35];
    const cases: Array<[string, [number, number, number, number], RoadClassId[], number]> = [
      ['z8 desktop, all classes', z8desk, all, 30],
      ['z8 desktop, motorway–tertiary + track', z8desk, [...major, ROAD_CLASS.tertiary, ROAD_CLASS.track], 30],
      ['z8 phone, all classes', z8phone, all, 30],
      ['Mongolia, motorway–secondary', [...MONGOLIA_BBOX], major, 80],
    ];
    for (const [name, bbox, classes, budget] of cases) {
      let lines = engine.roads(bbox, classes);
      const t = bench(() => (lines = engine.roads(bbox, classes)));
      timings[`roads ${name} ms`] = t;
      timings[`roads ${name} lines`] = lines.roadClass.length;
      timings[`roads ${name} vertices`] = lines.coords.length / 2;
      expect(lines.roadClass.length).toBeGreaterThan(100);
      expect(lines.truncated).toBe(false);
      // Generous against a busy machine; the timings above are the real figures.
      expect(t).toBeLessThan(budget * 3);
    }
    const everything = engine.roads([...MONGOLIA_BBOX], all);
    timings['roads Mongolia all classes vertices'] = everything.coords.length / 2;
    timings['roads Mongolia all classes truncated'] = everything.truncated ? 1 : 0;
  });

  it('routes across Улаанбаатар at city speeds when the graph has built-up flags', () => {
    const flags = engine.network.graph.edgeFlags;
    let builtUp = 0;
    let capital = 0;
    for (const f of flags) {
      if (f & FLAG_BUILT_UP) builtUp++;
      if (f & FLAG_CAPITAL) capital++;
    }
    timings['edges built-up'] = builtUp;
    timings['edges Улаанбаатар'] = capital;
    // Улаанбаатар (centre) → Улиастай, Баянзүрх дүүрэг: the reviewers' example.
    const from = places.byId('n27547986');
    const to = places.byId('n11016639699');
    expect(from && to).toBeTruthy();
    if (!from || !to) return;
    const res = engine.route(from, to, 'fastest');
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const km = res.route.distanceM / 1000;
    const min = res.route.durationS / 60;
    timings['UB centre → Улиастай (district) km'] = Math.round(km * 10) / 10;
    timings['UB centre → Улиастай (district) min'] = Math.round(min);
    if (capital === 0) {
      console.log('[routing integration] graph.bin has no Улаанбаатар flags yet; city speeds not applied');
      return;
    }
    // 25 km/h is the cap; side streets are slower still.
    expect(km / (min / 60)).toBeLessThanOrEqual(26);
    expect(min).toBeGreaterThan(25);
  });

  it('reports timings', () => {
    console.log('[routing integration]', JSON.stringify(timings, null, 2));
  });
});
