import { describe, expect, it } from 'vitest';
import { haversineM } from '../lib/geo';
import { makeRoute, ubMoron } from './__fixtures__/route';
import { sampleRoute, SAMPLE_MAX_DRIVE_S, SAMPLE_STEP_M } from './evaluate';
import { nominalTimeAt, positionAt, samplePoints } from './sample';

const { route } = ubMoron();
const total = route.cumDistM[route.cumDistM.length - 1];

describe('samplePoints', () => {
  it('spaces points evenly, at most 30 km apart, including both ends', () => {
    const pts = samplePoints(route);
    expect(pts[0]).toEqual({ lat: 47.918, lon: 106.917, distM: 0 });
    const last = pts[pts.length - 1];
    expect(last.distM).toBe(total);
    expect(last.lat).toBeCloseTo(49.64, 9);
    expect(last.lon).toBeCloseTo(100.16, 9);
    expect(pts.length).toBe(Math.ceil(total / 30000) + 1);
    const gaps = pts.slice(1).map((p, i) => p.distM - pts[i].distM);
    for (const g of gaps) {
      expect(g).toBeLessThanOrEqual(30000);
      expect(g).toBeCloseTo(gaps[0], 6);
    }
  });

  it('caps the count at maxPoints', () => {
    const pts = samplePoints(route, 1000, 60);
    expect(pts).toHaveLength(60);
    expect(pts[59].distM).toBe(total);
  });

  it('gives start and end for a route shorter than the spacing', () => {
    const short = makeRoute([[47.9, 106.9], [47.91, 106.92]]).route;
    const pts = samplePoints(short);
    expect(pts).toHaveLength(2);
    expect(pts[0].distM).toBe(0);
    expect(pts[1].distM).toBe(short.cumDistM[short.cumDistM.length - 1]);
  });

  it('puts points on the route geometry', () => {
    for (const p of samplePoints(route)) {
      const back = positionAt(route, p.distM);
      expect(haversineM(p.lat, p.lon, back.lat, back.lon)).toBeLessThan(0.01);
    }
  });

  it('rejects nonsense arguments', () => {
    expect(() => samplePoints(route, 0)).toThrow(RangeError);
    expect(() => samplePoints(route, 1000, 1)).toThrow(RangeError);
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
