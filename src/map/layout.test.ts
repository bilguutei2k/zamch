/**
 * The map layout on real trips (public/data, built by `npm run data`):
 * routed on the real road network, with the stops the planner makes. Skipped
 * when the data has not been built.
 */
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import type { FuelFile, OutlineFile, Place, PlacesFile, Route, TimelineStop } from '../contracts';
import { STOP_MAX_OFFSET_M } from '../forecast';
import { nominalTimeAt } from '../forecast/sample';
import { stopDrafts } from '../forecast/timeline';
import { RoutingEngine } from '../routing/engine';
import { GRAPH_FILE, decodeGraph } from '../routing/format';
import { gunzip } from '../routing/load';
import { viewZoom } from './fit';
import { distToBox, overlaps, polylineHitsBox } from './labels';
import { sortedCopy } from '../ui/sort';
import { homeView, layoutMap, routePixels, tripView, type MapLayout } from './layout';
import type { MapTrip } from './trip';

const dataDir = fileURLToPath(new URL('../../public/data/', import.meta.url));
const hasData = [GRAPH_FILE, 'places.json', 'fuel.json', 'outline.json'].every((f) => existsSync(dataDir + f));
const read = (f: string) => JSON.parse(readFileSync(dataDir + f, 'utf8'));

/** Text width as the canvas gives it in the page font, estimated: about 0.57 em a letter (measured 0.52–0.58). */
const measure = (text: string, size: number, weight: number) => text.length * size * (weight >= 600 ? 0.58 : 0.57);

const named = (l: MapLayout) => new Map(l.marks.filter((m) => m.label).map((m) => [m.texts[0].split(' ')[0], m]));

/** Every rule a drawn layout keeps. */
function expectClean(t: MapTrip, l: MapLayout, w: number, h: number) {
  const route = routePixels(t.route, l.view, w, h);
  const labels = l.marks.filter((m) => m.label);
  for (const m of l.marks) {
    // Every drawn ring on the route that names a place is named; a dropped one is not drawn.
    if ((m.kind === 'main' || m.kind === 'place') && !m.hidden) expect(m.label, m.id).toBeDefined();
  }
  for (const m of labels) {
    const b = m.label!.box;
    expect(b.x0 >= 8 && b.y0 >= 4 && b.x1 <= w - 8 && b.y1 <= h - 4, `${m.texts[0]} inside the map`).toBe(true);
    // Never on the route (the trip's ends included).
    expect(polylineHitsBox(route, { x0: b.x0 - 4, y0: b.y0 - 4, x1: b.x1 + 4, y1: b.y1 + 4 }), `${m.texts[0]} off the route`).toBe(false);
    // By its own mark.
    expect(distToBox(m.x, m.y, b) - m.r, m.texts[0]).toBeLessThan(m.size);
    for (const o of labels) if (o !== m) expect(overlaps(b, o.label!.box), `${m.texts[0]} / ${o.texts[0]}`).toBe(false);
  }
}

describe.skipIf(!hasData)('the map layout on real trips', () => {
  let engine: RoutingEngine;
  let places: Place[];
  let outline: OutlineFile;
  const centre = (name: string) =>
    sortedCopy(places.filter((p) => p.name === name && (p.kind === 'aimag' || p.kind === 'capital')), (a, b) => b.rank - a.rank)[0];

  beforeAll(async () => {
    const graph = decodeGraph(await gunzip(new Uint8Array(readFileSync(dataDir + GRAPH_FILE))));
    places = (read('places.json') as PlacesFile).places;
    outline = read('outline.json') as OutlineFile;
    engine = new RoutingEngine(graph, places, (read('fuel.json') as FuelFile).stations);
  }, 30_000);

  /** A trip as the planner makes it (no forecast): the route, its stops with times, its stations. */
  function trip(from: string, to: string): MapTrip {
    const a = centre(from);
    const b = centre(to);
    const res = engine.route(a, b, 'fastest');
    if (!res.ok) throw new Error(`no route ${from} → ${to}`);
    const route: Route = res.route;
    const along = engine.placesAlong(route, Math.max(STOP_MAX_OFFSET_M.settlement, STOP_MAX_OFFSET_M.pass));
    const fuel = engine.fuelAlong(route, 1000);
    const departure = Date.UTC(2026, 11, 8, 3) / 1000; // 11:00 in Улаанбаатар
    const stops: TimelineStop[] = stopDrafts(route, { places: along, fuel, startLabel: a.name, endLabel: b.name }).map((s) => ({
      ...s,
      eta: departure + nominalTimeAt(route, s.distM),
    }));
    return { route, spans: [], stops, fuel };
  }

  /** The phone map under a summary: 360 px wide, the overview box less its strip. */
  function phone(t: MapTrip, height = 241): MapLayout {
    const view = tripView({ trip: t, from: null, to: null, width: 360, height, overlay: { top: 0, right: 0, bottom: 0, left: 0 }, controls: 0, measure });
    return layoutMap({ view, width: 360, height, outline, places, trip: t, from: null, to: null, measure });
  }

  it('names the aimag centres an Улаанбаатар → Өлгий trip passes on a phone', () => {
    const t = trip('Улаанбаатар', 'Өлгий');
    const l = phone(t);
    const n = named(l);
    for (const name of ['Улаанбаатар', 'Өлгий', 'Арвайхээр', 'Баянхонгор', 'Алтай', 'Ховд']) expect(n.has(name), name).toBe(true);
    expectClean(t, l, 360, 241);
    // The ends keep their times.
    expect(n.get('Өлгий')!.label!.variant).toBe(0);
    expect(n.get('Улаанбаатар')!.label!.variant).toBe(0);
  });

  it('names Эрдэнэт on an Улаанбаатар → Мөрөн trip on a phone, and keeps the arrival time', () => {
    const t = trip('Улаанбаатар', 'Мөрөн');
    const l = phone(t);
    const n = named(l);
    for (const name of ['Улаанбаатар', 'Мөрөн', 'Эрдэнэт', 'Булган']) expect(n.has(name), name).toBe(true);
    expect(n.get('Мөрөн')!.label!.variant).toBe(0);
    expectClean(t, l, 360, 241);
  });

  it('lays out a desktop map the same way, ends with their times', () => {
    const t = trip('Улаанбаатар', 'Мөрөн');
    const view = tripView({ trip: t, from: null, to: null, width: 920, height: 803, overlay: { top: 0, right: 0, bottom: 0, left: 0 }, controls: 46, measure });
    const l = layoutMap({ view, width: 920, height: 803, outline, places, trip: t, from: null, to: null, controls: 46, measure });
    const n = named(l);
    expect(n.get('Мөрөн')!.label!.variant).toBe(0);
    expect(n.get('Улаанбаатар')!.label!.variant).toBe(0);
    expect(viewZoom(view)).toBeGreaterThan(5);
    expectClean(t, l, 920, 803);
  });

  it('names every dot it draws on the home map, across the whole country', () => {
    const view = homeView(outline, 360, 180);
    const l = layoutMap({ view, width: 360, height: 180, outline, places, trip: null, from: null, to: null, measure });
    const drawn = l.marks.filter((m) => !m.hidden);
    for (const m of drawn) expect(m.label, m.texts[0]).toBeDefined();
    expect(named(l).has('Улаанбаатар')).toBe(true);
    // As many as the box holds (21 centres do not fit 360 × 180), in the west, the middle and the east alike.
    expect(drawn.length).toBeGreaterThanOrEqual(9);
    for (const third of [0, 1, 2]) expect(drawn.filter((m) => Math.floor((m.x / 360) * 3) === third).length, `third ${third}`).toBeGreaterThanOrEqual(3);
    const boxes = drawn.map((m) => m.label!.box);
    for (const [i, b] of boxes.entries()) {
      expect(b.x0 >= 0 && b.y0 >= 0 && b.x1 <= 360 && b.y1 <= 180).toBe(true);
      for (const o of boxes.slice(i + 1)) expect(overlaps(b, o)).toBe(false);
    }
  });
});
