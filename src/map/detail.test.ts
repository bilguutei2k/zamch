import { describe, expect, it } from 'vitest';
import type { Place, Route, TimelineStop } from '../contracts';
import { SNAP_NOTE_M } from '../lib/format';
import { bearingAt, boxWith, focusFeatures, isMainStop, snapLinks, stopMarks } from './data';
import { pointAtDist } from './geometry';
import { PALETTES } from './palette';
import { ringRadiusMax } from './marks';
import { buildStyle, CASING_STOPS, LABEL_PAD, MARKS, RING_KEEP } from './style';

/** 0 → 1000 → 3000 m east along 47° N. */
const route: Route = {
  profile: 'fastest',
  distanceM: 3000,
  durationS: 300,
  coords: new Float64Array([100, 47, 101, 47, 103, 47]),
  cumDistM: new Float64Array([0, 1000, 3000]),
  cumTimeS: new Float64Array([0, 100, 300]),
  segments: [],
  surfaceM: { paved: 3000, unpaved: 0, unknown: 0 },
  snap: { fromM: 0, toM: 0 },
  bbox: [100, 47, 103, 47],
};

const place = (name: string, kind: Place['kind'], rank: number): Place => ({
  id: name,
  name,
  kind,
  lat: 47,
  lon: 101,
  rank,
  node: 0,
  snapM: 0,
});

describe('which stops are named at the whole-route view', () => {
  const stops: TimelineStop[] = [
    { kind: 'start', distM: 0, eta: 0, label: 'Улаанбаатар' },
    { kind: 'pass', distM: 500, eta: 0, label: 'Тахилтын даваа', place: place('Тахилтын даваа', 'pass', 25) },
    { kind: 'place', distM: 1000, eta: 0, label: 'Хутаг', place: place('Хутаг', 'town', 70) },
    { kind: 'place', distM: 2000, eta: 0, label: 'Булган', place: place('Булган', 'aimag', 90) },
    { kind: 'end', distM: 3000, eta: 0, label: 'Мөрөн' },
  ];

  it('names the ends and aimag centres at any zoom, towns and passes from zoom 7', () => {
    expect(stops.map(isMainStop)).toEqual([false, false, false, true, false]);
    const marks = stopMarks(route, stops, (d) => pointAtDist(route, d));
    expect(marks.map((m) => [m.role, m.label.split(' ')[0]])).toEqual([
      ['end', 'Улаанбаатар'],
      ['end', 'Мөрөн'],
      ['stop', 'Тахилтын'],
      ['stop', 'Хутаг'],
      ['main', 'Булган'],
    ]);
    // Within a role, a town is placed before a pass.
    const [pass, town] = marks.slice(2);
    expect(town.sort).toBeLessThan(pass.sort);
  });
});

const layer = (id: string) => buildStyle('dark').layers.find((l) => l.id === id) as { paint?: Record<string, unknown> };

describe('trip labels keep off the route and off other rings', () => {
  /** Half the widest casing (the corridor), px. */
  const corridorHalf = Math.max(...CASING_STOPS.filter((_, i) => i % 2 === 1)) / 2;

  it('places every label position clear of its own ring and of the route corridor', () => {
    for (const [role, m] of Object.entries(MARKS)) {
      // The ring's collision square: its stroke is drawn outside the radius.
      const ring = ringRadiusMax(role as keyof typeof MARKS) + RING_KEEP;
      const beside = m.besideEm * m.minLabelPx - LABEL_PAD;
      // Above or below, centred or aligned with the ring's edge: the gap is across the route.
      const across = m.acrossEm * m.minLabelPx - LABEL_PAD;
      // A diagonal box's corner, as far out on both axes.
      const diagonal = m.diagEm * m.minLabelPx - LABEL_PAD;
      for (const gap of [beside, across, diagonal]) expect(gap, role).toBeGreaterThan(ring);
      // Beside or across a straight stretch through the ring, and off a 45° one past the corner.
      for (const gap of [beside, across, diagonal * Math.SQRT2]) expect(gap, role).toBeGreaterThan(corridorHalf);
    }
  });

  it('places the collision symbols first and draws darkness as a plain band under the casing', () => {
    const ids = buildStyle('light').layers.map((l) => l.id);
    const top = ids.slice(-5);
    expect(top).toEqual(['trip-rings-stop', 'trip-rings-main', 'trip-rings-end', 'trip-snap-corridor', 'trip-corridor']);
    const at = (id: string) => ids.indexOf(id);
    expect(at('trip-dark')).toBeLessThan(at('trip-casing'));
    expect(at('trip-focus-band')).toBeGreaterThan(at('trip-dark'));
    expect(at('trip-focus-band')).toBeLessThan(at('trip-casing'));
    expect(at('trip-fuel')).toBeGreaterThan(at('trip-casing'));
    expect(at('trip-fuel')).toBeLessThan(at('trip-line'));
    for (const label of ['trip-end-labels', 'trip-main-labels', 'trip-stop-labels', 'place-aimag']) {
      expect(at(label)).toBeLessThan(at('trip-corridor'));
    }
    expect(layer('trip-dark').paint?.['line-dasharray']).toBeUndefined();
    // The railway is a thin line with ticks, not dashed like a track.
    expect(layer('rail').paint?.['line-dasharray']).toBeUndefined();
  });
});

describe('a route that ends short of the chosen place', () => {
  // About 16 km north of the route's end.
  const lake = { lat: 47 + 16000 / 111195, lon: 103 };
  const far: Route = { ...route, snap: { fromM: 40, toM: 16000 } };

  it('joins the end to the place with a connector beyond SNAP_NOTE_M', () => {
    const fc = snapLinks(far, { lat: 47, lon: 100 }, lake);
    expect(fc.features.map((f) => [f.properties.end, f.geometry.type])).toEqual([
      ['to', 'LineString'],
      ['to', 'Point'],
    ]);
    expect(fc.features[0].geometry.coordinates[0]).toEqual([103, 47]);
  });

  it('draws nothing within SNAP_NOTE_M, or for a place this route was not planned for', () => {
    const near = { lat: 47 + (SNAP_NOTE_M - 100) / 111195, lon: 103 };
    expect(snapLinks({ ...route, snap: { fromM: 0, toM: SNAP_NOTE_M - 100 } }, null, near).features).toEqual([]);
    // A new place chosen while the old route is still shown.
    expect(snapLinks(far, null, { lat: 48, lon: 110 }).features).toEqual([]);
  });

  it('grows the fitted box to take in the place', () => {
    expect(boxWith(route.bbox, [[103, 47.2]])).toEqual([100, 47, 103, 47.2]);
  });
});

describe('what the results column points at', () => {
  it('is a point for a row, a stretch for a span, clamped to the route', () => {
    expect(focusFeatures(route, null).features).toEqual([]);
    const pt = focusFeatures(route, { fromM: 1000 }).features[0].geometry;
    expect(pt).toEqual({ type: 'Point', coordinates: [101, 47] });
    const line = focusFeatures(route, { fromM: 500, toM: 9000 }).features[0].geometry;
    expect(line.type).toBe('LineString');
    expect((line.coordinates as number[][]).at(-1)).toEqual([103, 47]);
  });

  it('marks each end of a stretch with a bar across the route', () => {
    const fc = focusFeatures(route, { fromM: 500, toM: 2500 });
    const ticks = fc.features.filter((f) => f.properties.tick !== undefined);
    expect(ticks.map((f) => f.geometry.coordinates)).toEqual([pointAtDist(route, 500), pointAtDist(route, 2500)]);
    // The route runs east: a bearing of 90°, which turns the bar (drawn along x) to north–south.
    for (const t of ticks) expect(t.properties.tick).toBeCloseTo(90, 0);
    expect(bearingAt(route, 1500)).toBeCloseTo(90, 0);
  });

  it('draws a pointed-at stretch in a style no legend entry uses', () => {
    const band = layer('trip-focus-band') as { paint: Record<string, unknown>; layout?: Record<string, unknown> };
    expect(band.paint['line-color']).toBe(PALETTES.dark.focus);
    expect(band.paint['line-color']).not.toBe(PALETTES.dark.nightBand);
    expect(band.paint['line-opacity']).toBeLessThan(1);
    expect(layer('trip-focus-ring').paint?.['circle-stroke-color']).toBe(PALETTES.dark.focus);
  });
});
