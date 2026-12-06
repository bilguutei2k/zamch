import { describe, expect, it } from 'vitest';
import { haversineM } from '../lib/geo';
import { rng } from './__fixtures__/random';
import { itemsAlong, type RouteLine } from './corridor';

/** Route through the given [lon, lat] vertices with great-circle cumulative distances. */
function line(points: Array<[number, number]>): RouteLine {
  const coords = new Float64Array(points.flat());
  const cumDistM = new Float64Array(points.length);
  for (let i = 1; i < points.length; i++) {
    cumDistM[i] = cumDistM[i - 1] + haversineM(points[i - 1][1], points[i - 1][0], points[i][1], points[i][0]);
  }
  return { coords, cumDistM };
}

interface Item {
  id: string;
  lat: number;
  lon: number;
}

describe('itemsAlong', () => {
  // East along latitude 47 from 106.0 to 107.0, a vertex every 0.1°.
  const east = line(Array.from({ length: 11 }, (_, i) => [106 + i / 10, 47] as [number, number]));
  const items: Item[] = [
    { id: 'north', lat: 47.005, lon: 106.25 },
    { id: 'south', lat: 46.99, lon: 106.8 },
    { id: 'far', lat: 47.1, lon: 106.5 },
    { id: 'before', lat: 47.0, lon: 105.99 },
    { id: 'end', lat: 47.0, lon: 107.0 },
    { id: 'outside', lat: 40, lon: 90 },
  ];

  it('returns items inside the corridor with distance along and lateral offset', () => {
    const res = itemsAlong(east, items, 1000);
    expect(res.map((r) => r.item.id)).toEqual(['before', 'north', 'end']);
    const north = res[1];
    expect(north.offsetM).toBeCloseTo(haversineM(47, 106.25, 47.005, 106.25), -1);
    expect(north.distM).toBeCloseTo(haversineM(47, 106, 47, 106.25), -1);
    expect(res[0].distM).toBe(0);
    expect(res[0].offsetM).toBeCloseTo(haversineM(47, 105.99, 47, 106), -1);
    expect(res[2].distM).toBeCloseTo(east.cumDistM[10], 3);
    expect(res[2].offsetM).toBeLessThan(0.01);
  });

  it('widens with maxOffsetM and stays sorted by distance', () => {
    const res = itemsAlong(east, items, 2000);
    expect(res.map((r) => r.item.id)).toEqual(['before', 'north', 'south', 'end']);
    for (let i = 1; i < res.length; i++) expect(res[i].distM).toBeGreaterThanOrEqual(res[i - 1].distM);
    expect(itemsAlong(east, items, 20_000).map((r) => r.item.id)).toContain('far');
  });

  it('takes the closest pass of a route that comes back the same way', () => {
    const outAndBack = line([
      [106, 47],
      [106.5, 47],
      [106.5, 47.004],
      [106, 47.004],
    ]);
    const res = itemsAlong(outAndBack, [{ id: 'x', lat: 47.0035, lon: 106.2 }], 1000);
    expect(res).toHaveLength(1);
    // Nearer to the return leg (0.5 · 111 m ≈ 56 m) than to the outbound one (≈ 389 m).
    expect(res[0].offsetM).toBeCloseTo(56, -1);
    expect(res[0].distM).toBeGreaterThan(outAndBack.cumDistM[2]);
  });

  it('handles long diagonal segments and wide corridors', () => {
    const diag = line([
      [100, 45],
      [100.3, 45.3],
    ]);
    const mid = { id: 'mid', lat: 45.15, lon: 100.15 };
    const side = { id: 'side', lat: 45.15 + 0.1, lon: 100.15 - 0.1 }; // ≈ 13 km off the line
    expect(itemsAlong(diag, [mid, side], 500).map((r) => r.item.id)).toEqual(['mid']);
    const wide = itemsAlong(diag, [mid, side], 15_000);
    expect(wide.map((r) => r.item.id).toSorted()).toEqual(['mid', 'side']);
    const s = wide.find((r) => r.item.id === 'side')!;
    expect(s.offsetM).toBeGreaterThan(12_000);
    expect(s.offsetM).toBeLessThan(14_000);
    // Closest point found by dense sampling of the segment.
    let bestK = 0;
    let best = Infinity;
    for (let k = 0; k <= 1000; k++) {
      const d = haversineM(side.lat, side.lon, 45 + (0.3 * k) / 1000, 100 + (0.3 * k) / 1000);
      if (d < best) {
        best = d;
        bestK = k;
      }
    }
    expect(Math.abs(s.distM - (diag.cumDistM[1] * bestK) / 1000)).toBeLessThan(200);
    expect(Math.abs(s.offsetM - best)).toBeLessThan(best * 0.005);
  });

  it('returns nothing for an empty route or no items', () => {
    expect(itemsAlong({ coords: new Float64Array(0), cumDistM: new Float64Array(0) }, items, 1000)).toEqual([]);
    expect(itemsAlong(east, [], 1000)).toEqual([]);
  });

  it('matches a brute-force scan on a random route', () => {
    const r = rng(42);
    const pts: Array<[number, number]> = [[105, 46]];
    for (let i = 0; i < 400; i++) {
      const [lon, lat] = pts[pts.length - 1];
      pts.push([lon + (r() - 0.3) * 0.02, lat + (r() - 0.5) * 0.02]);
    }
    const route = line(pts);
    const randomItems: Item[] = Array.from({ length: 500 }, (_, i) => ({
      id: String(i),
      lat: 45.8 + r() * 0.6,
      lon: 104.9 + r() * 2.5,
    }));
    const maxOffset = 3000;
    const got = itemsAlong(route, randomItems, maxOffset);
    // Reference: densely sample the polyline.
    const expected = new Set<string>();
    for (const item of randomItems) {
      let best = Infinity;
      for (let i = 0; i < pts.length - 1; i++) {
        for (let k = 0; k <= 20; k++) {
          const lon = pts[i][0] + ((pts[i + 1][0] - pts[i][0]) * k) / 20;
          const lat = pts[i][1] + ((pts[i + 1][1] - pts[i][1]) * k) / 20;
          best = Math.min(best, haversineM(item.lat, item.lon, lat, lon));
        }
      }
      if (best <= maxOffset * 0.995) expected.add(item.id);
    }
    const gotIds = new Set(got.map((g) => g.item.id));
    for (const id of expected) expect(gotIds.has(id)).toBe(true);
    for (const g of got) expect(g.offsetM).toBeLessThanOrEqual(maxOffset);
    expect(got.length).toBeGreaterThan(10);
  });
});
