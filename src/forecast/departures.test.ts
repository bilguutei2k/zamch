import { describe, expect, it } from 'vitest';
import type { DepartureOption } from '../contracts';
import { fromLocal } from '../lib/time';
import { FIXTURE_HORIZON, FIXTURE_T0, makeRoute, syntheticForecast, ubMoron } from './__fixtures__/route';
import fixture from './__fixtures__/open-meteo-ub-moron.json';
import {
  BEST_DEPARTURES_MIN_GAP_S,
  DEPARTURE_SCORE,
  LONG_TRIP_S,
  bestDepartures,
  rankDepartures,
  scoreOf,
} from './departures';
import type { TripTotals } from './evaluate';
import { parseForecast } from './openMeteo';
import { samplePoints } from './sample';
import { planTrip } from './timeline';

const { route, forecast, points } = ubMoron();
const HOUR = 3600;
/** Ulaanbaatar wall-clock hour on 2026-12-08. */
const at = (h: number) => fromLocal(2026, 12, 8, h, 0);

describe('rankDepartures', () => {
  const options = rankDepartures({ route, forecast, from: FIXTURE_T0, to: FIXTURE_HORIZON, speedFactor: 1 });

  it('gives one option per hour in departure order', () => {
    expect(options).toHaveLength(96);
    options.forEach((o, i) => {
      expect(o.departure).toBe(FIXTURE_T0 + i * HOUR);
      expect(o.arrival).toBeCloseTo(o.departure + route.durationS, 6);
    });
    const custom = rankDepartures({ route, forecast, from: FIXTURE_T0, to: FIXTURE_T0 + 6 * HOUR, stepS: 1800, speedFactor: 1 });
    expect(custom.map((o) => o.departure - FIXTURE_T0)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((i) => i * 1800));
  });

  it('marks trips that end past the horizon as not covered, scored so they never win', () => {
    const lastCovered = FIXTURE_HORIZON - route.durationS;
    for (const o of options) {
      expect(o.covered).toBe(o.departure <= lastCovered);
      if (!o.covered) expect(o.score).toBe(Infinity);
      else expect(Number.isFinite(o.score)).toBe(true);
    }
    expect(options.some((o) => !o.covered)).toBe(true);
    for (const b of bestDepartures(options, 10)) expect(b.covered).toBe(true);
  });

  it('matches planTrip for the same departure', () => {
    for (const o of options.filter((_, i) => i % 7 === 0)) {
      const p = planTrip({
        route,
        departure: o.departure,
        speedFactor: 1,
        forecast,
        places: [],
        fuel: [],
        startLabel: 'Улаанбаатар',
        endLabel: 'Мөрөн',
      });
      expect(o.covered).toBe(p.coveredByForecast);
      expect(o.darkS).toBeCloseTo(p.darkS, 6);
      expect(o.minTemp).toBe(p.minTemp);
      expect(o.maxGust).toBe(p.maxGust);
      for (const kind of ['cold', 'visibility'] as const) {
        const fromSpans = p.spans.filter((s) => s.kind === kind).reduce((a, s) => a + s.toTime - s.fromTime, 0);
        expect(o.hazardS[kind] ?? 0).toBeCloseTo(fromSpans, 3);
      }
      expect(o.hazardS).not.toHaveProperty('dark');
    }
  });

  it('prefers departures that avoid a blizzard', () => {
    // A blizzard everywhere from hour 40 to hour 52 (local 2026-12-08 00:00–12:00).
    const f = syntheticForecast(points, FIXTURE_T0, 96, (_p, h) =>
      h >= 40 && h <= 52 ? { gust: 22, snowfall: 1.2 } : {},
    );
    const opts = rankDepartures({ route, forecast: f, from: FIXTURE_T0, to: FIXTURE_T0 + 60 * HOUR, speedFactor: 1 });
    const hit = opts.filter((o) => (o.hazardS.blizzard ?? 0) > 0);
    const clear = opts.filter((o) => o.covered && !o.hazardS.blizzard);
    expect(hit.length).toBeGreaterThan(0);
    expect(clear.length).toBeGreaterThan(0);
    const worstClear = Math.max(...clear.map((o) => o.score));
    for (const o of hit) {
      expect(o.severeS).toBeGreaterThan(0);
      if (o.hazardS.blizzard! >= 3600) expect(o.score).toBeGreaterThan(worstClear);
    }
    for (const b of bestDepartures(opts)) expect(b.hazardS.blizzard).toBeUndefined();
  });

  it('ranks trips longer than LONG_TRIP_S by weather, not by darkness', () => {
    // UB → Мөрөн driven at 25 km/h: about 26 hours nonstop.
    const slow = ubMoron([25]);
    expect(slow.route.durationS).toBeGreaterThan(LONG_TRIP_S);
    const calm = syntheticForecast(slow.points, FIXTURE_T0, 96);
    const opts = rankDepartures({ route: slow.route, forecast: calm, from: FIXTURE_T0, to: FIXTURE_T0 + 60 * HOUR, speedFactor: 1 });
    const covered = opts.filter((o) => o.covered);
    expect(covered.length).toBeGreaterThan(10);
    // Darkness still differs between departures and is still reported…
    expect(new Set(covered.map((o) => Math.round(o.darkS / 600))).size).toBeGreaterThan(1);
    // …but with calm weather only the night-departure penalty separates them.
    for (const o of covered) expect([0, DEPARTURE_SCORE.nightDeparture]).toContain(o.score);
    // A short trip on the same forecast is still ranked by darkness.
    const fast = rankDepartures({ route, forecast: syntheticForecast(points, FIXTURE_T0, 96), from: FIXTURE_T0, to: FIXTURE_T0 + 30 * HOUR, speedFactor: 1 });
    expect(fast.some((o) => o.covered && o.score > 0 && o.score !== DEPARTURE_SCORE.nightDeparture)).toBe(true);
  });

  it('returns nothing for an empty window and rejects a bad step', () => {
    expect(rankDepartures({ route, forecast, from: FIXTURE_T0 + HOUR, to: FIXTURE_T0, speedFactor: 1 })).toEqual([]);
    expect(() => rankDepartures({ route, forecast, from: FIXTURE_T0, to: FIXTURE_HORIZON, stepS: 0, speedFactor: 1 })).toThrow(
      RangeError,
    );
  });
});

describe('scoring', () => {
  const zero: TripTotals = {
    darkS: 0,
    coldS: 0,
    windS: 0,
    snowS: 0,
    blizzardS: 0,
    visibilityS: 0,
    severeS: 0,
    minTemp: null,
    maxGust: null,
    minTempK: -1,
    maxGustK: -1,
    covered: true,
  };
  const min = (over: Partial<TripTotals>) => scoreOf({ ...zero, ...over }, false);

  it('weighs severe time most, then hazards by kind, then darkness', () => {
    expect(min({ severeS: 60, coldS: 60 })).toBeGreaterThan(min({ blizzardS: 60 }));
    expect(min({ blizzardS: 60 })).toBeGreaterThan(min({ visibilityS: 60 }));
    expect(min({ visibilityS: 60 })).toBeGreaterThan(min({ snowS: 60 }));
    expect(min({ snowS: 60 })).toBeGreaterThan(min({ windS: 60 }));
    expect(min({ windS: 60 })).toBeGreaterThan(min({ coldS: 60 }));
    expect(min({ coldS: 60 })).toBeGreaterThan(min({ darkS: 60 }));
    expect(min({ darkS: 60 })).toBeGreaterThan(0);
  });

  it('leaves darkness out when asked (long trips)', () => {
    expect(scoreOf({ ...zero, darkS: 3600 }, false, false)).toBe(0);
    expect(scoreOf({ ...zero, darkS: 3600, coldS: 60 }, false, false)).toBe(min({ coldS: 60 }));
    expect(scoreOf({ ...zero, darkS: 3600 }, true, false)).toBe(DEPARTURE_SCORE.nightDeparture);
  });

  it('adds a mild penalty for leaving between 23:00 and 05:00', () => {
    expect(scoreOf(zero, true) - scoreOf(zero, false)).toBe(DEPARTURE_SCORE.nightDeparture);
    // Same weather and the same darkness, different hour: a short trip before dawn.
    const short = makeRoute([[47.9, 106.9], [47.9, 106.92]]).route;
    const f = syntheticForecast(
      [
        { lat: 47.9, lon: 106.9, distM: 0 },
        { lat: 47.9, lon: 106.92, distM: short.cumDistM[short.cumDistM.length - 1] },
      ],
      FIXTURE_T0,
      96,
    );
    const opts = rankDepartures({ route: short, forecast: f, from: at(4), to: at(5), speedFactor: 1 });
    expect(opts[0].darkS).toBeCloseTo(opts[1].darkS, 6);
    expect(opts[0].score - opts[1].score).toBeCloseTo(DEPARTURE_SCORE.nightDeparture, 6);
    const hovd = rankDepartures({ route: short, forecast: f, from: at(5), to: at(5), speedFactor: 1, utcOffsetS: 7 * HOUR });
    expect(hovd[0].score).toBeCloseTo(opts[0].score, 6); // 05:00 UB is 04:00 in Ховд
  });
});

function opt(h: number, score: number, covered = true): DepartureOption {
  return {
    departure: FIXTURE_T0 + h * HOUR,
    arrival: FIXTURE_T0 + (h + 9) * HOUR,
    score: covered ? score : Infinity,
    darkS: 0,
    hazardS: {},
    severeS: 0,
    minTemp: null,
    maxGust: null,
    covered,
  };
}

describe('bestDepartures', () => {

  it('picks the best options at least 3 hours apart, best first', () => {
    const opts = [opt(0, 5), opt(1, 1), opt(2, 2), opt(3, 9), opt(4, 1.5), opt(5, 3), opt(8, 4), opt(9, 0, false)];
    const best = bestDepartures(opts);
    expect(best.map((o) => o.departure - FIXTURE_T0)).toEqual([1, 4, 8].map((h) => h * HOUR));
    for (let i = 0; i < best.length; i++) {
      for (let j = i + 1; j < best.length; j++) {
        expect(Math.abs(best[i].departure - best[j].departure)).toBeGreaterThanOrEqual(BEST_DEPARTURES_MIN_GAP_S);
      }
    }
    expect(bestDepartures(opts, 1)).toEqual([opt(1, 1)]);
  });

  it('breaks ties by the earlier departure', () => {
    const best = bestDepartures([opt(6, 0), opt(0, 0), opt(3, 0), opt(9, 0)], 2);
    expect(best.map((o) => o.departure - FIXTURE_T0)).toEqual([0, 3 * HOUR]);
  });

  it('returns fewer when not enough covered options exist', () => {
    expect(bestDepartures([opt(0, 1), opt(1, 2), opt(2, 0, false)])).toHaveLength(1);
    expect(bestDepartures([])).toEqual([]);
  });
});

describe('performance', () => {
  it('ranks 96 departures on a 1600 km route quickly', () => {
    // Улаанбаатар → Арвайхээр → Баянхонгор → Алтай → Ховд → Өлгий, vertices every 200 m.
    const long = makeRoute(
      [
        [47.918, 106.917],
        [46.26, 102.78],
        [46.19, 100.72],
        [46.37, 96.26],
        [48.0, 91.64],
        [48.97, 89.96],
        [49.98, 92.07],
      ],
      200,
      [60],
    ).route;
    const km = long.cumDistM[long.cumDistM.length - 1] / 1000;
    expect(km).toBeGreaterThan(1550);
    // Far more points than the app asks for (at most SAMPLE_MAX_POINTS): a worst case.
    const pts = samplePoints(long, { spacingM: 20000, maxPoints: 60 });
    expect(pts.length).toBeGreaterThan(55);
    // Real hourly series from the recording, reused along the longer route.
    const f = parseForecast(
      pts.map((_, i) => fixture[i % fixture.length]),
      pts,
      FIXTURE_T0,
    );
    const input = { route: long, forecast: f, from: FIXTURE_T0, to: FIXTURE_T0 + 95 * HOUR, speedFactor: 1 };
    rankDepartures(input); // warm up
    const times: number[] = [];
    let n = 0;
    for (let run = 0; run < 7; run++) {
      const t = performance.now();
      n = rankDepartures(input).length;
      times.push(performance.now() - t);
    }
    times.sort((a, b) => a - b);
    const median = times[3];
    const t = performance.now();
    planTrip({ route: long, departure: FIXTURE_T0, speedFactor: 1, forecast: f, places: [], fuel: [], startLabel: 'А', endLabel: 'Б' });
    const planMs = performance.now() - t;
    console.info(
      `rankDepartures: ${n} departures, ${km.toFixed(0)} km, ${long.cumDistM.length} vertices: median ${median.toFixed(1)} ms (min ${times[0].toFixed(1)}); planTrip ${planMs.toFixed(1)} ms`,
    );
    expect(n).toBe(96);
    expect(median).toBeLessThan(50);
  });
});
