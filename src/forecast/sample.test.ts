import { describe, expect, it } from 'vitest';
import { haversineM } from '../lib/geo';
import { makeRoute, place, ubMoron } from './__fixtures__/route';
import { sampleRoute, SAMPLE_MAX_DRIVE_S, SAMPLE_STEP_M } from './evaluate';
import { cellKey } from './cache';
import {
  END_STOP_ID,
  FORECAST_MAX_LOCATIONS,
  START_STOP_ID,
  nominalTimeAt,
  positionAt,
  samplePoints,
  SAMPLE_MAX_POINTS,
  SAMPLE_SPACING_M,
} from './sample';

const { route } = ubMoron();
const total = route.cumDistM[route.cumDistM.length - 1];

/** A place `side` metres north of the route at distance d. */
function at(name: string, kind: Parameters<typeof place>[1], d: number, side = 600, rank = 1) {
  const p = positionAt(route, d);
  return place(name, kind, d, side, { lat: p.lat + side / 111_000, lon: p.lon, rank });
}

describe('samplePoints', () => {
  it('spaces points evenly, at most 50 km apart, including both ends', () => {
    const pts = samplePoints(route);
    expect(pts[0]).toEqual({ lat: 47.918, lon: 106.917, distM: 0, stopId: START_STOP_ID });
    const last = pts[pts.length - 1];
    expect(last.distM).toBe(total);
    expect(last.stopId).toBe(END_STOP_ID);
    expect(pts.slice(1, -1).every((p) => p.stopId === undefined)).toBe(true);
    expect(last.lat).toBeCloseTo(49.64, 9);
    expect(last.lon).toBeCloseTo(100.16, 9);
    expect(pts.length).toBe(Math.ceil(total / SAMPLE_SPACING_M) + 1);
    const gaps = pts.slice(1).map((p, i) => p.distM - pts[i].distM);
    for (const g of gaps) {
      expect(g).toBeLessThanOrEqual(SAMPLE_SPACING_M);
      expect(g).toBeCloseTo(gaps[0], 6);
    }
  });

  it('never asks for more than SAMPLE_MAX_POINTS, spreading them over a long route', () => {
    // Улаанбаатар → Ховд → Өлгий, about 1700 km.
    const long = makeRoute([
      [47.918, 106.917],
      [46.26, 102.78],
      [46.37, 96.26],
      [48.0, 91.64],
      [48.97, 89.96],
    ]).route;
    const len = long.cumDistM[long.cumDistM.length - 1];
    expect(len).toBeGreaterThan(SAMPLE_SPACING_M * SAMPLE_MAX_POINTS);
    const pts = samplePoints(long);
    expect(pts).toHaveLength(SAMPLE_MAX_POINTS);
    expect(pts[0].distM).toBe(0);
    expect(pts[SAMPLE_MAX_POINTS - 1].distM).toBe(len);
    expect(samplePoints(route, { spacingM: 1000, maxPoints: 60 }).length).toBeLessThanOrEqual(60);
  });

  it('drops a point that falls in the same 0.1° cell as an earlier one, but keeps both ends', () => {
    // Out and back along the same road: the way back passes the same cells.
    const outBack = makeRoute([
      [47.9, 106.9],
      [47.9, 106.3],
      [47.9, 106.86],
    ]).route;
    const len = outBack.cumDistM[outBack.cumDistM.length - 1];
    const dense = samplePoints(outBack, { spacingM: 4000, maxPoints: 60 });
    const cells = dense.map((p) => cellKey(p.lat, p.lon));
    // Every point but the end has a cell of its own.
    expect(new Set(cells.slice(0, -1)).size).toBe(cells.length - 1);
    expect(dense[0].distM).toBe(0);
    expect(dense[dense.length - 1].distM).toBe(len);
    // Evenly spaced, there would have been about twice as many.
    expect(dense.length).toBeLessThan(Math.ceil(len / 4000) * 0.7);
  });

  it('gives start and end for a route shorter than the spacing, even inside one cell', () => {
    const short = makeRoute([[47.91, 106.91], [47.92, 106.92]]).route;
    expect(cellKey(47.91, 106.91)).toBe(cellKey(47.92, 106.92));
    const pts = samplePoints(short);
    expect(pts).toHaveLength(2);
    expect(pts[0].distM).toBe(0);
    expect(pts[1].distM).toBe(short.cumDistM[short.cumDistM.length - 1]);
  });

  it('adds a point at each included distance (a pass) unless its cell already has one', () => {
    const base = samplePoints(route);
    const pass = (base[3].distM + base[4].distM) / 2;
    const withPass = samplePoints(route, { include: [pass, base[5].distM + 10, -5, Number.NaN] });
    expect(withPass).toHaveLength(base.length + 1);
    expect(withPass.some((p) => p.distM === pass)).toBe(true);
    const ds = withPass.map((p) => p.distM);
    for (let i = 1; i < ds.length; i++) expect(ds[i]).toBeGreaterThan(ds[i - 1]);
    // At the limit, it replaces the nearest evenly spaced point; ends stay.
    const capped = samplePoints(route, { maxPoints: base.length, include: [pass] });
    expect(capped).toHaveLength(base.length);
    expect(capped.some((p) => p.distM === pass)).toBe(true);
    expect(capped[0].distM).toBe(0);
    expect(capped[capped.length - 1].distM).toBe(total);
  });

  describe('with the places along the route', () => {

    it('gives each named stop a point at its own coordinates, tagged with its id', () => {
      const bulgan = at('Булган', 'aimag', 330_000, 900);
      const town = at('Хутаг-Өндөр', 'town', 420_000, 1500);
      const pass = at('Тахилтын даваа', 'pass', 122_000, 1200);
      const village = at('Тосонцэнгэл', 'village', 200_000, 300);
      const farTown = at('Алс', 'town', 250_000, 2500);
      const farPass = at('Алсын даваа', 'pass', 260_000, 1600);
      const pts = samplePoints(route, { places: [bulgan, town, pass, village, farTown, farPass] });
      const named = pts.filter((p) => p.stopId && p.stopId !== START_STOP_ID && p.stopId !== END_STOP_ID);
      expect(named.map((p) => p.stopId)).toEqual([pass.item.id, bulgan.item.id, town.item.id]);
      for (const p of named) {
        const a = [bulgan, town, pass].find((x) => x.item.id === p.stopId)!;
        expect(p).toEqual({ lat: a.item.lat, lon: a.item.lon, distM: a.distM, stopId: a.item.id });
      }
      // Sorted by distance; no stretch between points longer than the spacing.
      const ds = pts.map((p) => p.distM);
      for (let i = 1; i < ds.length; i++) {
        expect(ds[i]).toBeGreaterThanOrEqual(ds[i - 1]);
        expect(ds[i] - ds[i - 1]).toBeLessThanOrEqual(SAMPLE_SPACING_M + 1e-6);
      }
      // The named stops stand in for evenly spaced points near them: not many more points than without them.
      expect(pts.length).toBeLessThanOrEqual(samplePoints(route).length + 3);
    });

    it('leaves a place at a route end to the end point', () => {
      const ub = place('Улаанбаатар', 'capital', 0, 50, { lat: 47.9182, lon: 106.9172 });
      const pts = samplePoints(route, { places: [ub] });
      expect(pts.some((p) => p.stopId === ub.item.id)).toBe(false);
      expect(pts[0].stopId).toBe(START_STOP_ID);
    });

    it(`asks for at most ${FORECAST_MAX_LOCATIONS} locations, dropping towns first, then passes`, () => {
      const towns = Array.from({ length: 50 }, (_, i) => at(`Сум ${i}`, 'town', 5_000 + i * 10_000, 500, i));
      const aimag = at('Булган', 'aimag', 330_000);
      const pass = at('Даваа', 'pass', 125_000);
      const pts = samplePoints(route, { places: [...towns, aimag, pass] });
      expect(pts).toHaveLength(FORECAST_MAX_LOCATIONS);
      const ids = new Set(pts.map((p) => p.stopId));
      expect(ids.has(aimag.item.id)).toBe(true);
      expect(ids.has(pass.item.id)).toBe(true);
      expect(ids.has(START_STOP_ID) && ids.has(END_STOP_ID)).toBe(true);
      // The highest-ranked towns stay.
      const keptTowns = towns.filter((t) => ids.has(t.item.id)).map((t) => t.item.rank);
      expect(keptTowns.length).toBeGreaterThan(20);
      expect(Math.min(...keptTowns)).toBe(50 - keptTowns.length);
      // Still no long stretch without a point.
      const ds = pts.map((p) => p.distM);
      for (let i = 1; i < ds.length; i++) expect(ds[i] - ds[i - 1]).toBeLessThanOrEqual(SAMPLE_SPACING_M + 1e-6);
    });
  });

  it('puts points on the route geometry', () => {
    for (const p of samplePoints(route)) {
      const back = positionAt(route, p.distM);
      expect(haversineM(p.lat, p.lon, back.lat, back.lon)).toBeLessThan(0.01);
    }
  });

  it('rejects nonsense arguments', () => {
    expect(() => samplePoints(route, { spacingM: 0 })).toThrow(RangeError);
    expect(() => samplePoints(route, { spacingM: 1000, maxPoints: 1 })).toThrow(RangeError);
  });
});

describe('nominalTimeAt', () => {
  it('interpolates cumulative time by distance', () => {
    expect(nominalTimeAt(route, 0)).toBe(0);
    expect(nominalTimeAt(route, total)).toBeCloseTo(route.cumTimeS[route.cumTimeS.length - 1], 6);
    expect(nominalTimeAt(route, 70000)).toBeCloseTo(3600, 0); // 70 km at 70 km/h
    expect(nominalTimeAt(route, -5)).toBe(0);
  });
});

describe('sampleRoute', () => {
  it('samples at most every 2 km and every 5 minutes of driving, ending at the end', () => {
    const slow = makeRoute([[47.9, 106.9], [47.9, 107.5]], 5000, [15]).route; // 45 km at 15 km/h, sparse vertices
    for (const [r, factor] of [[route, 1], [slow, 1], [slow, 0.5]] as const) {
      const s = sampleRoute(r, factor);
      expect(s.dist[0]).toBe(0);
      expect(s.dist[s.n - 1]).toBe(r.cumDistM[r.cumDistM.length - 1]);
      for (let k = 1; k < s.n; k++) {
        expect(s.dist[k] - s.dist[k - 1]).toBeLessThanOrEqual(SAMPLE_STEP_M + 1e-6);
        expect((s.nomT[k] - s.nomT[k - 1]) / factor).toBeLessThanOrEqual(SAMPLE_MAX_DRIVE_S + 1e-6);
        expect(s.dist[k]).toBeGreaterThan(s.dist[k - 1]);
      }
      // Windows tile the whole trip.
      expect(s.bT[0]).toBe(0);
      expect(s.bT[s.n]).toBe(r.cumTimeS[r.cumTimeS.length - 1]);
    }
  });
});
