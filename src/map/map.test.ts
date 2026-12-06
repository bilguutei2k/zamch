import { describe, expect, it } from 'vitest';
import { validateStyleMin } from '@maplibre/maplibre-gl-style-spec';
import type { Place, Route, TimelineStop } from '../contracts';
import { hazardFeatures, isTripEnd, placeFeatures, routeFeatures, stopFeatures } from './data';
import { pointAtDist, segmentIndex, sliceByDist, timeAtDist } from './geometry';
import { buildStyle, paintUpdates } from './style';

/** A three-vertex test route along a parallel: 0 → 1000 → 3000 m. */
const route: Route = {
  profile: 'fastest',
  distanceM: 3000,
  durationS: 300,
  coords: new Float64Array([100, 47, 101, 47, 103, 47]),
  cumDistM: new Float64Array([0, 1000, 3000]),
  cumTimeS: new Float64Array([0, 100, 300]),
  segments: [
    { startIdx: 0, endIdx: 1, roadClass: 1, surface: 'paved', distanceM: 1000, durationS: 100 },
    { startIdx: 1, endIdx: 2, roadClass: 6, surface: 'unpaved', distanceM: 2000, durationS: 200 },
  ],
  surfaceM: { paved: 1000, unpaved: 2000, unknown: 0 },
  snap: { fromM: 0, toM: 0 },
  bbox: [100, 47, 103, 47],
};

const p = (kind: Place['kind']): Place => ({ id: kind, name: kind, kind, lat: 1, lon: 2, rank: 3, node: 0, snapM: 0 });
const at = (name: string, lon: number, lat: number): Place => ({ ...p('town'), name, lon, lat });

describe('geometry', () => {
  it('finds segments and interpolates', () => {
    expect(segmentIndex(route.cumDistM, -5)).toBe(0);
    expect(segmentIndex(route.cumDistM, 1000)).toBe(1);
    expect(segmentIndex(route.cumDistM, 9999)).toBe(1);
    expect(pointAtDist(route, 500)).toEqual([100.5, 47]);
    expect(pointAtDist(route, 2000)).toEqual([102, 47]);
    expect(timeAtDist(route, 2000)).toBe(200);
  });

  it('slices between distances with exact ends', () => {
    expect(sliceByDist(route, 500, 2000)).toEqual([
      [100.5, 47],
      [101, 47],
      [102, 47],
    ]);
    expect(sliceByDist(route, 2000, 500)).toHaveLength(3);
    expect(sliceByDist(route, 1200, 1800)).toEqual([
      [101.2, 47],
      [101.8, 47],
    ]);
  });
});

describe('map data', () => {
  it('splits the route by surface', () => {
    const fc = routeFeatures(route);
    expect(fc.features.map((f) => f.properties.surface)).toEqual(['paved', 'unpaved']);
    expect(fc.features[1].geometry.coordinates).toEqual([
      [101, 47],
      [103, 47],
    ]);
  });

  it('marks hazards with their tone, severe on top', () => {
    const fc = hazardFeatures(route, [
      { kind: 'dark', severe: false, fromDistM: 0, toDistM: 1000, fromTime: 0, toTime: 1 },
      { kind: 'wind', severe: true, fromDistM: 1000, toDistM: 2000, fromTime: 0, toTime: 1, peak: 22 },
      { kind: 'cold', severe: false, fromDistM: 5, toDistM: 5, fromTime: 0, toTime: 0 },
    ]);
    expect(fc.features.map((f) => f.properties)).toEqual([
      { tone: 'dark', order: 0 },
      { tone: 'severe', order: 3 },
    ]);
  });

  it('places stop rings on the route and both ends', () => {
    const stops: TimelineStop[] = [
      { kind: 'start', distM: 0, eta: 0, label: 'A' },
      { kind: 'place', distM: 2000, eta: 0, label: 'B' },
      { kind: 'fuel', distM: 2500, eta: 0, label: 'ШТС' },
      { kind: 'end', distM: 3000, eta: 0, label: 'C' },
    ];
    const fc = stopFeatures(route, stops);
    expect(fc.features.map((f) => [f.properties.kind, f.geometry.coordinates])).toEqual([
      ['stop', [102, 47]],
      ['end', [100, 47]],
      ['end', [103, 47]],
    ]);
  });

  it('labels only settlements', () => {
    const fc = placeFeatures([p('aimag'), p('lake'), p('village'), p('pass')]);
    expect(fc.features.map((f) => f.properties.kind)).toEqual(['aimag', 'village']);
  });

  it('recognises the places at the two ends by name and position', () => {
    const stops: TimelineStop[] = [
      { kind: 'start', distM: 0, eta: 0, label: 'A' },
      { kind: 'end', distM: 3000, eta: 0, label: 'C' },
    ];
    const isEnd = isTripEnd(route, stops);
    expect(isEnd(at('A', 100.01, 47))).toBe(true);
    expect(isEnd(at('C', 103, 47.02))).toBe(true);
    expect(isEnd(at('A', 103, 47))).toBe(false); // same name, other end
    expect(isEnd(at('B', 100, 47))).toBe(false);
    expect(placeFeatures([at('A', 100, 47), at('B', 100, 47)], isEnd).features.map((f) => f.properties.name)).toEqual(['B']);
  });
});

describe('style', () => {
  it('is a valid MapLibre style in both themes', () => {
    for (const theme of ['light', 'dark'] as const) {
      const errors = validateStyleMin(buildStyle(theme, 'https://example.org/fonts/{fontstack}/{range}.pbf'));
      expect(errors.map((e) => e.message)).toEqual([]);
    }
  });

  it('has no tile place labels', () => {
    const style = buildStyle('light', 'x/{fontstack}/{range}.pbf');
    const fromTiles = style.layers.filter(
      (l) => 'source-layer' in l && (l['source-layer'] === 'place' || l['source-layer'] === 'transportation_name'),
    );
    expect(fromTiles).toEqual([]);
  });

  it('switches themes through colour paint properties only', () => {
    const dark = paintUpdates('dark');
    expect(dark.length).toBeGreaterThan(10);
    expect(dark.find((u) => u.layer === 'land')?.value).toBe('#16191d');
    expect(dark.every((u) => u.prop.endsWith('color'))).toBe(true);
  });
});
