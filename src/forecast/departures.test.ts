import { describe, expect, it } from 'vitest';
import type { DepartureOption } from '../contracts';
import { fromLocal, localParts } from '../lib/time';
import { formatTemp, formatWind, shownSpan } from '../lib/format';
import { FIXTURE_HORIZON, FIXTURE_T0, makeRoute, place, station, syntheticForecast, ubMoron } from './__fixtures__/route';
import fixture from './__fixtures__/open-meteo-ub-moron.json';
import {
  BEST_DEPARTURES_MIN_GAP_S,
  DEPARTURE_SCORE,
  LONG_TRIP_S,
  bestDepartures,
  departureEntries,
  departureKey,
  departureLevel,
  isLongTrip,
  isNightStart,
  rankDepartures,
} from './departures';
import type { TripTotals } from './evaluate';
import { parseForecast } from './openMeteo';
import { END_STOP_ID, START_STOP_ID, nominalTimeAt, samplePoints } from './sample';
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
      // The darkness as the plan prints it: its dark stretches, each by its printed times.
      const dark = p.spans.filter((s) => s.kind === 'dark');
      expect(o.darkS).toBe(dark.reduce((a, s) => a + shownSpan(s.fromTime, s.toTime), 0));
      expect(Math.abs(o.darkS - p.darkS)).toBeLessThanOrEqual(60 * dark.length);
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
    // …but with calm weather only the night start separates them: two scores, two levels.
    for (const o of covered) {
      expect(o.level).toBe(isNightStart(o.departure) ? 1 : 0);
      expect(o.score).toBe(isNightStart(o.departure) ? 1 : 0);
    }
    // A short trip on the same forecast is still ranked by darkness.
    const fast = rankDepartures({ route, forecast: syntheticForecast(points, FIXTURE_T0, 96), from: FIXTURE_T0, to: FIXTURE_T0 + 30 * HOUR, speedFactor: 1 });
    expect(new Set(fast.filter((o) => o.covered && !isNightStart(o.departure)).map((o) => o.score)).size).toBeGreaterThan(2);
  });

  it('rates every option absolutely, from the same numbers it reports', () => {
    for (const o of options) {
      const other = Object.values(o.hazardS).reduce((a, s) => a + s, 0);
      const expected =
        o.severeS > 0 ? 2 : other > 0 || isNightStart(o.departure) || o.darkS > (o.arrival - o.departure) / 2 ? 1 : 0;
      expect(o.level).toBe(expected);
    }
    // The recorded forecast has −30° and fog: some hours are rated 1, and the best is not rated 2.
    expect(options.some((o) => o.level === 1)).toBe(true);
    expect(bestDepartures(options)[0].level).not.toBe(2);
  });

  it('returns nothing for an empty window and rejects a bad step', () => {
    expect(rankDepartures({ route, forecast, from: FIXTURE_T0 + HOUR, to: FIXTURE_T0, speedFactor: 1 })).toEqual([]);
    expect(() => rankDepartures({ route, forecast, from: FIXTURE_T0, to: FIXTURE_HORIZON, stepS: 0, speedFactor: 1 })).toThrow(
      RangeError,
    );
  });
});

/** Negative when key a sorts before (is better than) key b. */
function cmp(a: readonly number[], b: readonly number[]): number {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

describe('level and order', () => {
  const zero: TripTotals = {
    darkS: 0,
    darkShownS: 0,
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
  const NINE_H = 9 * HOUR;
  const t = (over: Partial<TripTotals>): TripTotals => ({ ...zero, ...over });
  const level = (over: Partial<TripTotals>, night = false, durationS = NINE_H) => departureLevel(t(over), durationS, night);
  const key = (over: Partial<TripTotals>, night = false, durationS = NINE_H) => departureKey(t(over), durationS, night);

  it('rates a departure absolutely: severe 2, any other condition or a night start 1, else 0', () => {
    expect(level({})).toBe(0);
    expect(level({ severeS: 60, coldS: 60 })).toBe(2);
    for (const k of ['coldS', 'windS', 'snowS', 'blizzardS', 'visibilityS'] as const) expect(level({ [k]: 60 })).toBe(1);
    expect(level({}, true)).toBe(1);
    expect(level({ severeS: 60 }, true)).toBe(2);
  });

  it('counts darkness in the level only when it is most of a short trip', () => {
    expect(level({ darkS: NINE_H / 2 })).toBe(0);
    expect(level({ darkS: NINE_H / 2 + 60 })).toBe(1);
    const long = LONG_TRIP_S + HOUR;
    expect(level({ darkS: long * 0.9 }, false, long)).toBe(0);
    expect(level({ darkS: long * 0.9 }, true, long)).toBe(1);
  });

  it('orders strictly: level, then severe time, then other conditions, then darkness', () => {
    // The review's case: 25 min of extreme cold never beats an hour of darkness alone.
    expect(cmp(key({ darkS: HOUR }), key({ coldS: 25 * 60 }))).toBeLessThan(0);
    // An hour with a condition never beats one without, however dark.
    expect(cmp(key({ darkS: NINE_H / 2 }), key({ windS: 60 }))).toBeLessThan(0);
    // Within a level: less severe time first, whatever else.
    expect(cmp(key({ severeS: 60, coldS: 5 * HOUR, darkS: 5 * HOUR }), key({ severeS: 120 }))).toBeLessThan(0);
    // Then less time in the other conditions, the kinds added up.
    expect(cmp(key({ coldS: 30 * 60, windS: 30 * 60 }), key({ blizzardS: 61 * 60 }))).toBeLessThan(0);
    expect(cmp(key({ coldS: 60, darkS: 5 * HOUR }), key({ coldS: 120 }))).toBeLessThan(0);
    // Then darkness.
    expect(cmp(key({ coldS: 60, darkS: 60 }), key({ coldS: 60, darkS: 120 }))).toBeLessThan(0);
    // Rounding noise does not separate equal trips.
    expect(cmp(key({ darkS: 600 }), key({ darkS: 600 + 1e-9 }))).toBe(0);
  });

  it('counts a night start as an hour more in the dark, and leaves darkness out for long trips', () => {
    expect(key({ darkS: 600 }, true)).toEqual([1, 0, 0, 600 + DEPARTURE_SCORE.nightDarkS]);
    const long = LONG_TRIP_S + HOUR;
    expect(key({ darkS: 5 * HOUR }, false, long)).toEqual([0, 0, 0, 0]);
    expect(key({ darkS: 5 * HOUR }, true, long)).toEqual([1, 0, 0, DEPARTURE_SCORE.nightDarkS]);
    expect(isLongTrip(LONG_TRIP_S)).toBe(false);
    expect(isLongTrip(LONG_TRIP_S + 1)).toBe(true);
  });

  it('treats 23:00–04:59 Ulaanbaatar time as a night start', () => {
    expect([22, 23, 0, 4, 5].map((h) => isNightStart(at(h)))).toEqual([false, true, true, true, false]);
    expect(isNightStart(at(5), 7 * HOUR)).toBe(true); // 05:00 UB is 04:00 in Ховд
  });

  it('gives rankDepartures scores in exactly that order, equal trips sharing one', () => {
    // The same calm weather all day on a 2 km trip: only the hour differs.
    const short = makeRoute([[47.9, 106.9], [47.9, 106.92]]).route;
    const f = syntheticForecast(
      [
        { lat: 47.9, lon: 106.9, distM: 0 },
        { lat: 47.9, lon: 106.92, distM: short.cumDistM[short.cumDistM.length - 1] },
      ],
      FIXTURE_T0,
      96,
    );
    const opts = rankDepartures({ route: short, forecast: f, from: at(3), to: at(14), speedFactor: 1 });
    const byHour = new Map(opts.map((o) => [localParts(o.departure, 8 * HOUR).hour, o]));
    // 04:00 and 05:00 are both in the dark; only 04:00 is a night start.
    expect(byHour.get(4)!.darkS).toBeCloseTo(byHour.get(5)!.darkS, 6);
    expect(byHour.get(4)!.level).toBe(1);
    expect(byHour.get(5)!.level).toBe(1); // the whole short trip in the dark
    expect(byHour.get(4)!.score).toBeGreaterThan(byHour.get(5)!.score);
    // Daylight hours without weather tie for the best.
    expect(byHour.get(11)!.level).toBe(0);
    expect(byHour.get(11)!.score).toBe(0);
    expect(byHour.get(12)!.score).toBe(0);
    // Scores are dense ranks from 0.
    const scores = [...new Set(opts.map((o) => o.score))].toSorted((a, b) => a - b);
    expect(scores).toEqual(scores.map((_, i) => i));
    const hovd = rankDepartures({ route: short, forecast: f, from: at(5), to: at(5), speedFactor: 1, utcOffsetS: 7 * HOUR });
    expect(hovd[0].level).toBe(1);
  });
});

describe('the numbers of a departure', () => {
  it('are the numbers of the plan it opens, a stop between two samples included', () => {
    // Samples lie every 2 km; a station at 101 km is reached exactly on the
    // hour when the nearest point is coldest, the samples a minute either side.
    const f = syntheticForecast(points, FIXTURE_T0, 96, (_p, h) => (h === 30 ? { temp: -30, gust: 15 } : {}));
    const stops = { places: [], fuel: [station(101_000)], startLabel: 'Улаанбаатар', endLabel: 'Мөрөн' };
    const dep = FIXTURE_T0 + 30 * HOUR - nominalTimeAt(route, 101_000);
    const [o] = rankDepartures({ route, forecast: f, from: dep, to: dep, speedFactor: 1, ...stops });
    const p = planTrip({ route, departure: dep, speedFactor: 1, forecast: f, ...stops });
    expect(p.minTemp).toBe(-30);
    expect(p.maxGust).toBe(15);
    expect(o.minTemp).toBe(p.minTemp);
    expect(o.maxGust).toBe(p.maxGust);
    // Without the stops only the samples count: milder than the plan (the bug this guards against).
    const [bare] = rankDepartures({ route, forecast: f, from: dep, to: dep, speedFactor: 1 });
    expect(bare.minTemp!).toBeGreaterThan(-30);
  });

  it('agree with the plan for every departure on the recorded forecast, fuel and places included', () => {
    // The recorded points, the ends and two places tagged as their own points.
    const lun = place('Лүн', 'town', points[3].distM, 900);
    const bulgan = place('Булган', 'aimag', points[7].distM + 1200, 300);
    const village = place('Дашинчилэн', 'village', points[5].distM + 13_000, 800);
    const tags = new Map([[0, START_STOP_ID], [3, lun.item.id], [7, bulgan.item.id], [11, END_STOP_ID]]);
    const tagged = points.map((pt, i) => (tags.has(i) ? { ...pt, stopId: tags.get(i)! } : pt));
    const f = parseForecast(fixture, tagged, FIXTURE_T0 + 20 * HOUR);
    // Stations at odd distances fall between samples and on the hours of the forecast.
    const fuel = Array.from({ length: 90 }, (_, i) => station(3_700 + i * 7_919));
    const stops = { places: [lun, bulgan, village], fuel, startLabel: 'Улаанбаатар', endLabel: 'Мөрөн' };
    const opts = rankDepartures({ route, forecast: f, from: FIXTURE_T0, to: FIXTURE_HORIZON, speedFactor: 1, ...stops });
    for (const o of opts) {
      const p = planTrip({ route, departure: o.departure, speedFactor: 1, forecast: f, ...stops });
      expect(o.minTemp).toBe(p.minTemp);
      expect(o.maxGust).toBe(p.maxGust);
    }
    // The departure a reader picks prints exactly what the summary prints.
    const chosen = bestDepartures(opts)[0];
    const p = planTrip({ route, departure: chosen.departure, speedFactor: 1, forecast: f, ...stops });
    expect(formatTemp(chosen.minTemp!)).toBe(formatTemp(p.minTemp!));
    expect(formatWind(chosen.maxGust!)).toBe(formatWind(p.maxGust!));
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

/** bestDepartures' entries as fixture hours. */
const hours = (best: DepartureOption[]) => departureEntries(best).map((e) => e.map((o) => (o.departure - FIXTURE_T0) / HOUR));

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
    expect(departureEntries(best)).toEqual(best.map((o) => [o]));
  });

  it('makes options equal on every step one entry, never ordering them', () => {
    // 0, 1, 2 and 6 tie for the best: one entry, in departure order, adjacent hours included,
    // and it ends the list (9 is worse, and the reader has a choice of equal hours already).
    const opts = [opt(6, 0), opt(0, 0), opt(1, 0), opt(2, 0), opt(9, 1), opt(10, 3, false)];
    expect(hours(bestDepartures(opts))).toEqual([[0, 1, 2, 6]]);
    // After a single best, a later score keeps the 3-hour gap from every hour already named,
    // and a score with nothing left is skipped (2 and 3 are too close to 1).
    expect(hours(bestDepartures([opt(1, 0), opt(2, 1), opt(3, 1), opt(9, 2), opt(14, 3)]))).toEqual([[1], [9], [14]]);
    // A score partly too close keeps its other options; a tie ends the list.
    expect(hours(bestDepartures([opt(0, 0), opt(2, 1), opt(7, 1), opt(11, 1), opt(16, 2)]))).toEqual([[0], [7, 11]]);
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
