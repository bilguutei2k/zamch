/**
 * Integration test against the real data in public/data (built by
 * `npm run data`). Skipped when the data has not been built.
 */
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { FuelFile, Place, PlacesFile, Profile } from '../contracts';
import { PlaceIndex } from '../places/search';
import { RoutingEngine } from './engine';
import { decodeGraph } from './format';
import { gunzip } from './load';

const dataDir = fileURLToPath(new URL('../../public/data/', import.meta.url));
const hasData = ['graph.bin.gz', 'places.json', 'fuel.json'].every((f) => existsSync(dataDir + f));

const ms = (t0: number) => Math.round((performance.now() - t0) * 10) / 10;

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
    const gz = new Uint8Array(readFileSync(dataDir + 'graph.bin.gz'));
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

  it('reports timings', () => {
    console.log('[routing integration]', JSON.stringify(timings, null, 2));
  });
});
