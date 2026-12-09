import { describe, expect, it } from 'vitest';
import { validateStyleMin } from '@maplibre/maplibre-gl-style-spec';
import type { HazardSpan, OutlineFile, Place, RoadLines, Route, TimelineStop } from '../contracts';
import {
  darkRanges,
  endPlace,
  hiddenPlaces,
  keepDots,
  labelPlace,
  legendFacts,
  placeFeatures,
  routePieces,
  stopLabel,
  stopMarks,
  stopSummary,
  surfaceRuns,
} from './data';
import { fitInsets, fittedZoom, TILES_MINZOOM } from './fit';
import { pointAtDist, segmentIndex, sliceByDist, timeAtDist } from './geometry';
import { isOutlineFile, maskFeature, simplify, withinPolygon } from './outline';
import { paletteVars } from './palette';
import { atLeast, fitView, mercY, pathData, project } from './projection';
import { classesForZoom, isDashed, roadFeatures } from './roads';
import { buildStyle, paintUpdates, tripAnchorOffsets } from './style';
import { conditionsLine } from '../features/planner/results/logic';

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
      surfaceM: { paved: 1000, unpaved: 0, unknown: 2000 },
    };
    expect(routePieces(r, []).map((x) => x.surface)).toEqual(['paved', 'unknown']);
    expect(legendFacts(r, [], ['cold']).surfaces).toEqual(['paved', 'unknown']);
    // The legend lists what the summary lists: a few hundred metres of a surface are left out.
    expect(legendFacts({ surfaceM: { paved: 8000, unpaved: 499, unknown: 780 } }, [], []).surfaces).toEqual(['paved', 'unknown']);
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

/** The anchors by `place`, tried when the layout has given no `pos` (the last arm of the `pos` match). */
function byPlace(role: 'end' | 'main' | 'stop'): unknown[] {
  const m = tripAnchorOffsets(role) as unknown as unknown[];
  return m[m.length - 1] as unknown[];
}

/** The first anchor tried for a trip label at a given `place`. */
function firstAnchor(place: string, role: 'end' | 'main' | 'stop' = 'main'): unknown {
  const m = byPlace(role);
  const i = m.indexOf(place);
  const list = (i > 0 ? m[i + 1] : m[m.length - 1]) as ['literal', unknown[]];
  return list[1][0];
}

/** The anchors an end label tries at a given `place`, in order. */
function endAnchors(place: string): unknown[] {
  const m = byPlace('end');
  return (m[m.indexOf(place) + 1] as ['literal', unknown[]])[1].filter((x) => typeof x === 'string');
}

/** The anchors tried when the layout chose `pos`. */
function posAnchors(pos: string, role: 'end' | 'main' | 'stop' = 'main'): unknown[] {
  const m = tripAnchorOffsets(role) as unknown as unknown[];
  return (m[m.indexOf(pos) + 1] as ['literal', unknown[]])[1].filter((x) => typeof x === 'string');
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
    // The ends' labels grow towards the middle of the route: east from the start, west from the end.
    expect(stopMarks(route, stops, at2).map((m) => m.place)).toEqual(['end-es', 'end-ws', 'he', 'he']);
    // Each place's first choice: below a horizontal stretch, inward beside a vertical one.
    expect(['he', 'hw', 've', 'vw'].map((place) => firstAnchor(place))).toEqual(['top', 'top', 'right', 'left']);
  });

  it('never lets an end label reach out past its ring before every inward position is tried', () => {
    expect(endPlace(route, 100, 47.5)).toBe('end-es');
    expect(endPlace(route, 103, 46.5)).toBe('end-wn');
    const list = endAnchors;
    // Growing east: beside, then below and above with the text running east, before anything centred or westward.
    expect(list('end-es').slice(0, 3)).toEqual(['left', 'top-left', 'bottom-left']);
    expect(list('end-wn').slice(0, 3)).toEqual(['right', 'bottom-right', 'top-right']);
    for (const place of ['end-en', 'end-es', 'end-wn', 'end-ws']) expect(new Set(list(place)).size).toBe(8);
    // The layout's choice alone (below the ring, the text running east from its west edge):
    // MapLibre would keep a label where it was before rather than move it there.
    expect(posAnchors('belowE', 'end')).toEqual(['top-left']);
  });

  it('says a tapped stop’s time and, where forecast, its weather', () => {
    const marks = stopMarks(route, stops, (d) => pointAtDist(route, d));
    expect(marks.map((m) => m.stop)).toEqual([0, 4, 1, 2]);
    const c = { time: 0, temp: -29.6, feels: -38, wind: 3.4, gust: 6, windDir: 0, snowfall: 0, precip: 0, code: 0 };
    const withWeather = { ...stops[1], conditions: { ...c, visibility: null, snowDepth: null, sunAltitude: 10, hazards: [] } };
    // The timeline's own weather line, not a second wording of it.
    expect(stopSummary(withWeather)).toEqual({ title: 'Булган 11:20', weather: keepDots(conditionsLine(withWeather.conditions)) });
    // A wrapped popover line never starts with the separator.
    expect(stopSummary(withWeather).weather).not.toMatch(/ ·/);
    expect(stopSummary(withWeather).weather).toMatch(/\u00a0· /);
    expect(stopSummary({ ...withWeather, conditions: { ...withWeather.conditions, wind: 0.4, feels: -30 } }).weather).toMatch(/салхигүй$/);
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
    const tileRoads = style.layers.filter((l) => 'source-layer' in l && l['source-layer'] === 'transportation' && !l.id.startsWith('rail'));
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

describe('stop labels', () => {
  it('name the day when the trip passes a stop on another day than it left', () => {
    const ub = 8 * 3600;
    const dep = Math.floor((Date.now() / 1000 + ub) / 86400) * 86400 - ub + 12 * 3600; // 12:00 today, Ulaanbaatar
    const stop = { kind: 'end', label: 'Өлгий', eta: dep + 16 * 3600 + 30 * 60 } as TimelineStop;
    expect(stopLabel(stop, dep)).toBe('Өлгий маргааш 04:30');
    expect(stopLabel({ ...stop, eta: dep + 3600 }, dep)).toBe('Өлгий 13:00');
    expect(stopLabel(stop)).toBe('Өлгий 04:30');
  });
});

describe('framing a route', () => {
  const none = { top: 0, right: 0, bottom: 0, left: 0 };

  it('lets a long route span about three quarters of a phone map, with room for a label line above and below', () => {
    const pad = fitInsets(360, 270, none);
    const width = 360 - pad.left - pad.right;
    expect(width / 360).toBeGreaterThan(0.72);
    expect(width / 360).toBeLessThan(0.82);
    expect(pad.top).toBeGreaterThanOrEqual(34);
    // The dock over the bottom of the map is kept clear.
    expect(fitInsets(360, 270, { ...none, bottom: 60 }).bottom).toBeGreaterThan(pad.bottom);
  });

  it('knows, without MapLibre, when a phone would see the whole route only below the tiles’ zoom', () => {
    const phone = (bbox: [number, number, number, number]) => fittedZoom(bbox, 360, 262, fitInsets(360, 262, none));
    // Улаанбаатар → Мөрөн, Улаанбаатар → Өлгий: the outline only, as on the overview.
    expect(phone([100.17, 47.9, 106.92, 49.63])).toBeLessThan(TILES_MINZOOM);
    expect(phone([89.96, 46.1, 106.92, 48.97])).toBeLessThan(TILES_MINZOOM);
    // Across the city: streets.
    expect(phone([106.84, 47.88, 106.92, 47.92])).toBeGreaterThan(TILES_MINZOOM);
    // A desktop map fits Мөрөн with tiles.
    expect(fittedZoom([100.17, 47.9, 106.92, 49.63], 920, 820, fitInsets(920, 820, none))).toBeGreaterThan(TILES_MINZOOM);
  });
});
