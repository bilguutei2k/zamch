import { describe, expect, it } from 'vitest';
import type { AlongItem, Place, TripPlan } from '../contracts';
import { fromLocal } from '../lib/time';
import {
  FIXTURE_HORIZON,
  FIXTURE_T0,
  makeRoute,
  place,
  station,
  syntheticForecast,
  ubMoron,
} from './__fixtures__/route';
import { conditionsAt } from './conditions';
import { positionAt } from './sample';
import { ENDPOINT_MERGE_M, buildStops, longestFuelGap } from './stops';
import { solarAltitude } from './sun';
import { planTrip, type PlanTripInput } from './timeline';

const um = ubMoron();
const { route, forecast, points } = um;
const total = route.cumDistM[route.cumDistM.length - 1];
/** 2026-12-07 08:00 Улаанбаатар time. */
const MORNING = fromLocal(2026, 12, 7, 8, 0);
/** 2026-12-07 12:00 Улаанбаатар time: arrives after dark. */
const NOON = fromLocal(2026, 12, 7, 12, 0);

function plan(over: Partial<PlanTripInput> = {}): TripPlan {
  return planTrip({
    route,
    departure: MORNING,
    speedFactor: 1,
    forecast,
    places: [],
    fuel: [],
    startLabel: 'Улаанбаатар',
    endLabel: 'Мөрөн',
    ...over,
  });
}

describe('planTrip with the recorded forecast', () => {
  const p = plan({ departure: NOON });

  it('times the trip from cumTimeS and the speed factor', () => {
    expect(p.departure).toBe(NOON);
    expect(p.durationS).toBeCloseTo(route.durationS, 6);
    expect(p.arrival).toBeCloseTo(NOON + route.durationS, 6);
    const slow = plan({ departure: NOON, speedFactor: 0.8 });
    expect(slow.durationS).toBeCloseTo(route.durationS / 0.8, 6);
    expect(slow.speedFactor).toBe(0.8);
  });

  it('is covered and has conditions at every stop', () => {
    expect(p.coveredByForecast).toBe(true);
    expect(p.stops[0]).toMatchObject({ kind: 'start', label: 'Улаанбаатар', distM: 0, eta: NOON });
    const end = p.stops[p.stops.length - 1];
    expect(end).toMatchObject({ kind: 'end', label: 'Мөрөн', distM: total });
    expect(end.eta).toBeCloseTo(p.arrival, 6);
    for (const s of p.stops) expect(s.conditions).toBeDefined();
    expect(p.stops[0].conditions).toEqual(conditionsAt(forecast, 0, NOON, positionAt(route, 0)));
  });

  it('reports the coldest temperature and strongest gust along the way', () => {
    expect(p.minTemp).not.toBeNull();
    expect(p.maxGust).not.toBeNull();
    for (const s of p.stops) {
      expect(p.minTemp!).toBeLessThanOrEqual(s.conditions!.temp + 1e-9);
      expect(p.maxGust!).toBeGreaterThanOrEqual(s.conditions!.gust - 1e-9);
    }
  });

  it('marks darkness where the sun is below −6° at the actual place and time', () => {
    const dark = p.spans.filter((s) => s.kind === 'dark');
    expect(dark).toHaveLength(1);
    const d = dark[0];
    expect(d.toDistM).toBe(total);
    expect(d.toTime).toBeCloseTo(p.arrival, 6);
    expect(d.severe).toBe(false);
    expect(d.peak).toBeUndefined();
    // The span starts at civil dusk, to within the sampling step.
    const at = positionAt(route, d.fromDistM);
    expect(Math.abs(solarAltitude(at.lat, at.lon, d.fromTime) + 6)).toBeLessThan(0.5);
    expect(p.darkS).toBeCloseTo(d.toTime - d.fromTime, 6);
  });

  it('produces well-formed spans in route order', () => {
    expect(p.spans.length).toBeGreaterThan(0);
    for (let i = 0; i < p.spans.length; i++) {
      const s = p.spans[i];
      expect(s.fromDistM).toBeGreaterThanOrEqual(0);
      expect(s.toDistM).toBeLessThanOrEqual(total);
      expect(s.toDistM).toBeGreaterThan(s.fromDistM);
      expect(s.toTime).toBeGreaterThan(s.fromTime);
      if (i > 0) expect(s.fromDistM).toBeGreaterThanOrEqual(p.spans[i - 1].fromDistM);
      if (s.kind === 'cold') expect(s.peak!).toBeLessThanOrEqual(-30);
      if (s.kind === 'visibility') expect(s.peak!).toBeLessThan(1000);
    }
  });
});

describe('planTrip coverage', () => {
  it('works without a forecast: darkness only', () => {
    const p = plan({ departure: NOON, forecast: null });
    expect(p.coveredByForecast).toBe(false);
    expect(p.minTemp).toBeNull();
    expect(p.maxGust).toBeNull();
    expect(p.stops.every((s) => s.conditions === undefined)).toBe(true);
    expect(p.spans.every((s) => s.kind === 'dark')).toBe(true);
    expect(p.darkS).toBeCloseTo(plan({ departure: NOON }).darkS, 6);
  });

  it('is not covered when the trip runs past the horizon', () => {
    const dep = FIXTURE_HORIZON - 3 * 3600;
    const p = plan({ departure: dep });
    expect(p.coveredByForecast).toBe(false);
    expect(p.stops[0].conditions).toBeDefined();
    expect(p.stops[p.stops.length - 1].conditions).toBeUndefined();
    for (const s of p.spans) if (s.kind !== 'dark') expect(s.fromTime).toBeLessThanOrEqual(FIXTURE_HORIZON);
    expect(plan({ departure: FIXTURE_T0 - 60 }).coveredByForecast).toBe(false);
  });

  it('rejects a non-positive speed factor', () => {
    expect(() => plan({ speedFactor: 0 })).toThrow(RangeError);
    expect(() => plan({ speedFactor: Number.NaN })).toThrow(RangeError);
  });
});

describe('hazard spans', () => {
  // Cold at sample points 3..5 (Лүн and beyond), severe at point 4; wind at point 8.
  const f = syntheticForecast(points, FIXTURE_T0, 96, (pt) => ({
    temp: pt === 4 ? -41 : pt >= 3 && pt <= 5 ? -33 : -20,
    gust: pt === 8 ? 18 : 6,
  }));
  const p = plan({ forecast: f });
  const mid = (a: number, b: number) => (points[a].distM + points[b].distM) / 2;

  it('merges consecutive samples into one span per stretch, with severity and peak', () => {
    const cold = p.spans.filter((s) => s.kind === 'cold');
    expect(cold).toHaveLength(1);
    expect(cold[0].severe).toBe(true);
    expect(cold[0].peak).toBe(-41);
    expect(Math.abs(cold[0].fromDistM - mid(2, 3))).toBeLessThan(2000);
    expect(Math.abs(cold[0].toDistM - mid(5, 6))).toBeLessThan(2000);
    const wind = p.spans.filter((s) => s.kind === 'wind');
    expect(wind).toHaveLength(1);
    expect(wind[0]).toMatchObject({ severe: false, peak: 18 });
    expect(p.minTemp).toBe(-41);
    expect(p.maxGust).toBe(18);
  });

  it('gives span times from the ETA at the span ends', () => {
    const cold = p.spans.find((s) => s.kind === 'cold')!;
    const atFrom = MORNING + (cold.fromDistM / 70000) * 3600;
    expect(Math.abs(cold.fromTime - atFrom)).toBeLessThan(60);
  });

  it('reports blizzard instead of snow, and wind alongside', () => {
    const g = syntheticForecast(points, FIXTURE_T0, 96, (pt) =>
      pt === 6 ? { snowfall: 0.5, gust: 16 } : pt === 7 ? { snowfall: 0.5, gust: 4 } : {},
    );
    const kinds = plan({ forecast: g }).spans.map((s) => s.kind);
    expect(kinds.filter((k) => k === 'blizzard')).toHaveLength(1);
    expect(kinds.filter((k) => k === 'wind')).toHaveLength(1);
    expect(kinds.filter((k) => k === 'snow')).toHaveLength(1);
  });
});

describe('stops', () => {
  const places: AlongItem<Place>[] = [
    place('Улаанбаатар', 'capital', 3000, 500), // the start itself, a few km on
    place('Лүн', 'town', points[3].distM, 1200),
    place('Лүн', 'town', points[3].distM + 200, 100), // duplicate node
    place('Хөтөл', 'village', 150000, 2500), // too far off the road
    place('Баянзүрх', 'district', 1000, 0), // not a settlement stop
    place('Ар Гүнт', 'pass', 250000, 1400),
    place('Хар даваа', 'pass', 260000, 1600), // too far off
    place('Мөрөн', 'aimag', total - 800, 300), // the end itself
    place('Хутаг-Өндөр', 'town', -10, 100), // clamped
  ];
  const fuel = [
    station(5000, 50, { name: 'Шунхлай', brand: 'Shunkhlai' }),
    station(5100, 60, { name: 'Шунхлай', brand: 'Shunkhlai' }), // other side of the road
    station(5150, 60, { brand: 'Petrovis' }),
    station(points[3].distM, 40),
    station(300000, 1500), // too far off the road
  ];
  const p = plan({ places, fuel });

  it('keeps settlements within 2 km, passes within 1.5 km and fuel within 1 km', () => {
    const labels = p.stops.map((s) => `${s.kind}:${s.label}`);
    expect(labels).toEqual([
      'start:Улаанбаатар',
      'place:Хутаг-Өндөр',
      'fuel:Шунхлай',
      'fuel:Petrovis',
      'place:Лүн',
      'fuel:ШТС',
      'pass:Ар Гүнт',
      'end:Мөрөн',
    ]);
  });

  it('folds a place named like the start or end into that stop', () => {
    expect(p.stops[0].place?.kind).toBe('capital');
    expect(p.stops[p.stops.length - 1].place?.kind).toBe('aimag');
    const far = buildStops({
      totalM: total,
      startLabel: 'Улаанбаатар',
      endLabel: 'Мөрөн',
      places: [place('Улаанбаатар', 'capital', ENDPOINT_MERGE_M + 1)],
      fuel: [],
    });
    expect(far.map((s) => s.kind)).toEqual(['start', 'place', 'end']);
  });

  it('gives every stop its ETA', () => {
    for (const s of p.stops) {
      expect(s.eta).toBeCloseTo(MORNING + (s.distM / 70000) * 3600, 0);
      expect(s.distM).toBeGreaterThanOrEqual(0);
      expect(s.distM).toBeLessThanOrEqual(total);
    }
  });
});

describe('fuel gaps', () => {
  it('is the whole route when no station is known', () => {
    expect(longestFuelGap([], 500000)).toEqual({ fromDistM: 0, toDistM: 500000, lengthM: 500000 });
    expect(longestFuelGap([], 0)).toBeNull();
  });

  it('counts the stretch from the start and to the end', () => {
    const a = station(100000);
    const b = station(150000);
    const first = longestFuelGap([b, a], 230000)!;
    expect(first).toEqual({ fromDistM: 0, toDistM: 100000, lengthM: 100000, to: a.item });
    const last = longestFuelGap([a, b], 300000)!;
    expect(last).toEqual({ fromDistM: 150000, toDistM: 300000, lengthM: 150000, from: b.item });
  });

  it('finds the longest stretch between stations, ignoring stations far off the road', () => {
    const s = [station(20000), station(60000), station(250000, 3000), station(400000), station(420000)];
    const g = longestFuelGap(s, 450000)!;
    expect(g).toEqual({ fromDistM: 60000, toDistM: 400000, lengthM: 340000, from: s[1].item, to: s[3].item });
  });

  it('is part of the plan', () => {
    const r = makeRoute([[47.9, 106.9], [47.9, 105.9]]).route;
    const len = r.cumDistM[r.cumDistM.length - 1];
    const p = planTrip({
      route: r,
      departure: MORNING,
      speedFactor: 1,
      forecast: null,
      places: [],
      fuel: [station(len / 4)],
      startLabel: 'А',
      endLabel: 'Б',
    });
    expect(p.fuelGap!.lengthM).toBeCloseTo((len * 3) / 4, 6);
    expect(p.fuelGap!.to).toBeUndefined();
  });
});
