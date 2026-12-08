import { describe, expect, it } from 'vitest';
import { validateStyleMin } from '@maplibre/maplibre-gl-style-spec';
import type { HazardSpan, OutlineFile, Place, RoadLines, Route, TimelineStop } from '../contracts';
import {
  darkRanges,
  hiddenPlaces,
  labelPlace,
  legendFacts,
  placeFeatures,
  routePieces,
  stopMarks,
  stopSummary,
  surfaceRuns,
} from './data';
import { pointAtDist, segmentIndex, sliceByDist, timeAtDist } from './geometry';
import { overlaps, placeLabels, polylineHitsBox, segmentHitsBox, segmentsCross, type LabelItem } from './labels';
import { isOutlineFile, maskFeature, simplify, withinPolygon } from './outline';
import { paletteVars } from './palette';
import { atLeast, fitView, mercY, pathData, project } from './projection';
import { classesForZoom, isDashed, roadFeatures } from './roads';
import { buildStyle, paintUpdates, tripAnchorOffsets } from './style';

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
const at = (name: string, lon: number, lat: number): Place => ({ ...p('town'), id: name, name, lon, lat });
const span = (kind: HazardSpan['kind'], fromDistM: number, toDistM: number, severe = false): HazardSpan => ({
  kind,
  severe,
  fromDistM,
  toDistM,
  fromTime: 0,
  toTime: 1,
});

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

describe('route pieces', () => {
  it('splits by surface', () => {
    expect(surfaceRuns(route)).toEqual([
      { fromM: 0, toM: 1000, surface: 'paved' },
      { fromM: 1000, toM: 3000, surface: 'unpaved' },
    ]);
    expect(routePieces(route, [])).toEqual([
      { fromM: 0, toM: 1000, surface: 'paved', tone: 'none' },
      { fromM: 1000, toM: 3000, surface: 'unpaved', tone: 'none' },
    ]);
  });

  it('colours the route itself where a condition applies, the worst one winning', () => {
    const pieces = routePieces(route, [span('cold', 500, 2000), span('wind', 1500, 2500, true), span('dark', 0, 3000)]);
    expect(pieces).toEqual([
      { fromM: 0, toM: 500, surface: 'paved', tone: 'none' },
      { fromM: 500, toM: 1000, surface: 'paved', tone: 'cold' },
      { fromM: 1000, toM: 1500, surface: 'unpaved', tone: 'cold' },
      { fromM: 1500, toM: 2500, surface: 'unpaved', tone: 'severe' },
      { fromM: 2500, toM: 3000, surface: 'unpaved', tone: 'none' },
    ]);
  });

  it('keeps unknown surface apart from paved', () => {
    const r: Route = {
      ...route,
      segments: [
        { startIdx: 0, endIdx: 1, roadClass: 1, surface: 'paved', distanceM: 1000, durationS: 100 },
        { startIdx: 1, endIdx: 2, roadClass: 4, surface: 'unknown', distanceM: 2000, durationS: 200 },
      ],
    };
    expect(routePieces(r, []).map((x) => x.surface)).toEqual(['paved', 'unknown']);
    expect(legendFacts(r, [], ['cold']).surfaces).toEqual(['paved', 'unknown']);
  });

  it('treats a route without segments as unknown surface', () => {
    expect(routePieces({ ...route, segments: [] }, [])).toEqual([{ fromM: 0, toM: 3000, surface: 'unknown', tone: 'none' }]);
  });

  it('lists darkness separately', () => {
    expect(darkRanges([span('dark', 10, 20), span('cold', 0, 5), span('dark', 7, 7)])).toEqual([{ fromM: 10, toM: 20 }]);
  });

  it('builds the legend from what is on the trip only', () => {
    const facts = legendFacts(route, [span('dark', 0, 10), span('wind', 0, 5), span('wind', 6, 9, true), span('snow', 4, 4)], [
      'blizzard',
      'wind',
      'snow',
      'cold',
      'dark',
    ]);
    expect(facts).toEqual({ surfaces: ['paved', 'unpaved'], dark: true, hazards: [{ kind: 'wind', severe: true }] });
  });
});

/** The first anchor tried for a trip label at a given `place`. */
function firstAnchor(place: string): unknown {
  const m = tripAnchorOffsets(0.6) as unknown as unknown[];
  const i = m.indexOf(place);
  const list = (i > 0 ? m[i + 1] : m[m.length - 1]) as ['literal', unknown[]];
  return list[1][0];
}

describe('stops and labels', () => {
  const bulgan = { ...at('Булган', 102, 47), kind: 'aimag' as const };
  const stops: TimelineStop[] = [
    { kind: 'start', distM: 0, eta: 0, label: 'Улаанбаатар' },
    { kind: 'place', distM: 2000, eta: 3 * 3600 + 20 * 60, label: 'Булган', place: bulgan },
    { kind: 'place', distM: 2500, eta: 3 * 3600 + 40 * 60, label: 'Хутаг', place: at('Хутаг', 102.5, 47) },
    { kind: 'fuel', distM: 2600, eta: 0, label: 'ШТС' },
    { kind: 'end', distM: 3000, eta: 4 * 3600, label: 'Мөрөн орчим' },
  ];

  it('labels stops with name and Ulaanbaatar time, main stops apart', () => {
    const marks = stopMarks(route, stops, (d) => pointAtDist(route, d));
    expect(marks.map((m) => [m.role, m.label, m.lon])).toEqual([
      ['end', 'Улаанбаатар 08:00', 100],
      ['end', 'Мөрөн орчим 12:00', 103],
      ['main', 'Булган 11:20', 102],
      ['stop', 'Хутаг 11:40', 102.5],
    ]);
  });

  it('puts a stop label across the route and towards its middle', () => {
    const at2 = (d: number) => pointAtDist(route, d);
    // The test route runs east along a parallel: labels go above or below.
    expect(labelPlace(route, 0, at2)).toBe('hw');
    expect(labelPlace(route, 3000, at2)).toBe('he');
    const north: Route = {
      ...route,
      coords: new Float64Array([100, 45, 100, 46, 100.01, 47]),
      bbox: [100, 45, 100.01, 47],
    };
    expect(labelPlace(north, 500, (d) => pointAtDist(north, d))).toBe('vw');
    expect(stopMarks(route, stops, at2).map((m) => m.place)).toEqual(['hw', 'he', 'he', 'he']);
    // Each place's first choice: below a horizontal stretch, inward beside a vertical one.
    expect(['he', 'hw', 've', 'vw'].map(firstAnchor)).toEqual(['top', 'top', 'right', 'left']);
  });

  it('says a tapped stop’s time and, where forecast, its weather', () => {
    const marks = stopMarks(route, stops, (d) => pointAtDist(route, d));
    expect(marks.map((m) => m.stop)).toEqual([0, 4, 1, 2]);
    const c = { time: 0, temp: -29.6, feels: -38, wind: 3.4, gust: 6, windDir: 0, snowfall: 0, precip: 0, code: 0 };
    const withWeather = { ...stops[1], conditions: { ...c, visibility: null, snowDepth: null, sunAltitude: 10, hazards: [] } };
    expect(stopSummary(withWeather)).toEqual({ title: 'Булган 11:20', weather: '−30° · салхи 3\u00a0м/с' });
    expect(stopSummary(stops[2]).weather).toBeNull();
  });

  it('hides place labels near a trip end and for places passed as stops', () => {
    const hide = hiddenPlaces([{ lat: 47, lon: 100 }], stops);
    expect(hide(at('Мөрөн', 100.02, 47))).toBe(true); // about 1.5 km from the end
    expect(hide(at('Хол', 100.1, 47))).toBe(false); // 7.6 km
    expect(hide(bulgan)).toBe(true);
    expect(placeFeatures([at('А', 100, 47), at('Б', 101, 47)], hide).features.map((f) => f.properties.name)).toEqual(['Б']);
  });

  it('labels only settlements', () => {
    const fc = placeFeatures([p('aimag'), p('lake'), p('village'), p('pass')]);
    expect(fc.features.map((f) => f.properties.kind)).toEqual(['aimag', 'village']);
  });
});

describe('style', () => {
  it('is a valid MapLibre style in both themes, with no glyph download', () => {
    for (const theme of ['light', 'dark'] as const) {
      const style = buildStyle(theme);
      expect(validateStyleMin(style).map((e) => e.message)).toEqual([]);
      expect(style.glyphs).toBeUndefined();
    }
  });

  it('has no tile place labels and no tile roads inside Mongolia by default', () => {
    const style = buildStyle('light');
    const fromTiles = style.layers.filter(
      (l) => 'source-layer' in l && (l['source-layer'] === 'place' || l['source-layer'] === 'transportation_name'),
    );
    expect(fromTiles).toEqual([]);
    const tileRoads = style.layers.filter((l) => 'source-layer' in l && l['source-layer'] === 'transportation' && l.id !== 'rail');
    expect(tileRoads.every((l) => (l.layout as { visibility?: string }).visibility === 'none')).toBe(true);
  });

  it('uses no tiles below zoom 6', () => {
    const style = buildStyle('light');
    const tiles = style.layers.filter((l) => 'source' in l && l.source === 'omt');
    expect(tiles.every((l) => (l.minzoom ?? 0) >= 6)).toBe(true);
  });

  it('switches themes through colour paint properties (and the mask) only', () => {
    const dark = paintUpdates('dark');
    expect(dark.length).toBeGreaterThan(10);
    expect(dark.find((u) => u.layer === 'land')?.value).toBe('#181b1f');
    expect(dark.every((u) => u.prop.endsWith('color') || u.prop === 'fill-opacity')).toBe(true);
  });

  it('exposes the palette as CSS custom properties', () => {
    const v = paletteVars('dark');
    expect(v['--m-land']).toBe('#181b1f');
    expect(v['--m-road-major']).toBeDefined();
    expect(v['--m-mask-opacity']).toBeUndefined();
  });
});

describe('roads from the graph', () => {
  it('asks for more classes as the map zooms in', () => {
    expect(classesForZoom(4)).toEqual([]);
    expect(classesForZoom(5)).toEqual([0, 1, 2]);
    expect(classesForZoom(8)).toEqual([0, 1, 2, 3, 4]);
    expect(classesForZoom(12.5)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 9, 10]);
  });

  it('dashes tracks, unpaved roads and unclassified roads not known to be paved', () => {
    expect(isDashed(6, 0)).toBe(true);
    expect(isDashed(6, 1)).toBe(false);
    expect(isDashed(1, 2)).toBe(true);
    expect(isDashed(1, 0)).toBe(false);
    expect(isDashed(5, 0)).toBe(true);
    expect(isDashed(5, 1)).toBe(false);
  });

  it('groups lines by class and dash, thinning close points but keeping ends', () => {
    const lines: RoadLines = {
      roadClass: new Uint8Array([1, 1, 6]),
      surface: new Uint8Array([1, 1, 2]),
      offsets: new Uint32Array([0, 4, 6, 8]),
      coords: new Float32Array([100, 47, 100.001, 47, 100.002, 47, 101, 47, 101, 47, 102, 47, 103, 47, 104, 47]),
    };
    const fc = roadFeatures(lines, 0.01);
    expect(fc.features.map((f) => f.properties)).toEqual([
      { c: 1, d: 0 },
      { c: 6, d: 1 },
    ]);
    expect(fc.features[0].geometry.coordinates[0]).toHaveLength(2);
    expect(fc.features[0].geometry.coordinates).toHaveLength(2);
  });
});

const ringArea = (r: number[][]) => r.reduce((a, pt, i) => (i ? a + (r[i - 1][0] - pt[0]) * (r[i - 1][1] + pt[1]) : a), 0);

describe('outline', () => {
  const square = [
    [100, 45],
    [110, 45],
    [110, 50],
    [100, 50],
    [100, 45],
  ];
  const outline: OutlineFile = { version: 1, country: [square], aimags: [], lakes: [], roads: [] };

  it('validates the file', () => {
    expect(isOutlineFile(outline)).toBe(true);
    expect(isOutlineFile({ ...outline, country: [] })).toBe(false);
    expect(isOutlineFile({ version: 2 })).toBe(false);
  });

  it('builds a mask with Mongolia as a hole wound against the world', () => {
    const mask = maskFeature(outline);
    const [world, hole] = mask.geometry.coordinates;
    expect(Math.sign(ringArea(world))).toBe(-Math.sign(ringArea(hole)));
    expect(withinPolygon(outline).coordinates[0]).toHaveLength(5);
  });

  it('simplifies with Douglas–Peucker', () => {
    expect(
      simplify(
        [
          [0, 0],
          [1, 0.001],
          [2, 0],
          [3, 1],
        ],
        0.01,
      ),
    ).toEqual([
      [0, 0],
      [2, 0],
      [3, 1],
    ]);
  });
});

describe('projection', () => {
  it('fits a box and keeps north up', () => {
    const v = fitView([87.7, 41.6, 119.9, 52.1], 360, 312, { top: 8, right: 8, bottom: 8, left: 8 });
    const [x0, y0] = project(v, 87.7, 52.1);
    const [x1, y1] = project(v, 119.9, 41.6);
    expect(x0).toBeCloseTo(8, 5);
    expect(x1).toBeCloseTo(352, 5);
    expect(y0).toBeLessThan(y1);
    expect((y0 + y1) / 2).toBeCloseTo(156, 5);
    expect(mercY(0)).toBeCloseTo(0, 9);
  });

  it('writes pixel paths and drops points closer than a pixel', () => {
    const v = fitView([0, 0, 10, 10], 100, 100, { top: 0, right: 0, bottom: 0, left: 0 });
    expect(
      pathData(
        v,
        [
          [
            [0, 0],
            [0.001, 0],
            [10, 0],
          ],
        ],
        false,
      ),
    ).toMatch(/^M[\d.]+ [\d.]+L[\d.]+ [\d.]+$/);
    atLeast([1, 1, 1.1, 1.1], 2).forEach((n, i) => expect(n).toBeCloseTo([0.05, 0.39, 2.05, 1.71][i], 9));
  });
});

/** The 21 aimag centres and the capital (OSM positions). */
const CENTRES: [string, number, number][] = [
  ['Улаанбаатар', 106.9177, 47.91847],
  ['Алтай', 96.25325, 46.36434],
  ['Арвайхээр', 102.78631, 46.26819],
  ['Баруун-Урт', 113.28455, 46.68077],
  ['Баянхонгор', 100.71427, 46.19366],
  ['Булган', 103.53228, 48.81292],
  ['Даланзадгад', 104.42595, 43.5717],
  ['Дархан', 105.93616, 49.49224],
  ['Зуунмод', 106.95449, 47.70827],
  ['Мандалговь', 106.27041, 45.76304],
  ['Мөрөн', 100.17456, 49.62848],
  ['Сайншанд', 110.14313, 44.88839],
  ['Сүхбаатар', 106.20949, 50.23589],
  ['Улаангом', 92.06885, 49.98003],
  ['Улиастай', 96.84748, 47.74156],
  ['Ховд', 91.64524, 48.00064],
  ['Цэцэрлэг', 101.45329, 47.4766],
  ['Чингис хот', 110.66491, 47.32561],
  ['Чойбалсан', 114.52414, 48.06882],
  ['Чойр', 108.36155, 46.35812],
  ['Эрдэнэт', 104.04439, 49.0276],
  ['Өлгий', 89.9621, 48.96816],
];

describe('overview labels', () => {
  it('finds room for every aimag centre and the capital on a 360 px phone', () => {
    const W = 360;
    const H = 312;
    const v = fitView([87.73, 41.58, 119.93, 52.15], W, H, { top: 8, right: 8, bottom: 8, left: 8 });
    const items: LabelItem[] = CENTRES.map(([name, lon, lat], i) => {
      const [x, y] = project(v, lon, lat);
      const size = i === 0 ? 12 : 11;
      return { id: name, x, y, r: 2.5, w: name.length * size * 0.58 + 2, h: Math.ceil(size * 1.25), priority: i === 0 ? 300 : 200 };
    });
    const attribution = { x0: W - 110, y0: H - 24, x1: W, y1: H };
    const placed = placeLabels(items, { x0: 2, y0: 2, x1: W - 2, y1: H - 2 }, [attribution]);
    expect(placed).toHaveLength(CENTRES.length);
    for (const a of placed) {
      expect(overlaps(a.box, attribution)).toBe(false);
      for (const b of placed) if (a !== b) expect(overlaps(a.box, b.box)).toBe(false);
    }
  });

  it('drops the least important label when two cannot both fit', () => {
    const items: LabelItem[] = [
      { id: 'a', x: 50, y: 10, r: 2, w: 90, h: 12, priority: 1 },
      { id: 'b', x: 50, y: 10, r: 2, w: 90, h: 12, priority: 2 },
    ];
    const placed = placeLabels(items, { x0: 0, y0: 0, x1: 200, y1: 20 });
    expect(placed.map((l) => l.id)).toEqual(['b']);
  });

  it('detects segments crossing a box', () => {
    const b = { x0: 0, y0: 0, x1: 10, y1: 10 };
    expect(segmentHitsBox(-5, 5, 15, 5, b)).toBe(true);
    expect(segmentHitsBox(-5, -5, -1, 20, b)).toBe(false);
    expect(polylineHitsBox([-20, -20, -5, 5, 15, 5], b)).toBe(true);
    expect(polylineHitsBox([-20, -20, -5, -5, 30, -5], b)).toBe(false);
  });

  it('never lets two leader lines cross', () => {
    expect(segmentsCross([0, 0, 10, 10], [0, 10, 10, 0])).toBe(true);
    expect(segmentsCross([0, 0, 10, 0], [0, 5, 10, 5])).toBe(false);
    expect(segmentsCross([0, 0, 10, 10], [10, 10, 20, 0])).toBe(false);
  });

  it('keeps a label off the route when there is room elsewhere', () => {
    // A route running east through the marker: the label goes above or below, not along it.
    const item: LabelItem = { id: 'a', x: 100, y: 50, r: 3, w: 60, h: 14, priority: 1 };
    const area = { x0: 0, y0: 0, x1: 200, y1: 100 };
    const [free] = placeLabels([item], area);
    expect(free.box.y0 < 50 && free.box.y1 > 50).toBe(true);
    const [kept] = placeLabels([item], area, [], [[0, 50, 200, 50]]);
    expect(polylineHitsBox([0, 50, 200, 50], kept.box)).toBe(false);
  });
});
