/**
 * Ranking departure times across the forecast window.
 *
 * Every departure gets an absolute level (the same words for the same trip
 * whatever the other hours are like) and a place in one strict order:
 *
 * 1. level: 2 = a severe condition somewhere on the road; 1 = any other
 *    weather condition, a night start, or (trips up to LONG_TRIP_S) more
 *    than half of the driving in the dark; 0 = none of these;
 * 2. then less driving in severe conditions;
 * 3. then less driving in the other conditions (the minutes of each kind,
 *    added up, as the reasons beside a departure show them);
 * 4. then less driving in the dark, a night start counting as
 *    DEPARTURE_SCORE.nightDarkS more (darkness left out for long trips).
 *
 * A later step only separates departures that tie on every earlier one.
 * `score` is the position in that order (0 = best; equal departures share
 * a score), so it is one number that sorts exactly like the rule.
 */
import type { DepartureOption, Forecast, HazardKind, Route } from '../contracts';
import { UB_OFFSET_S, localParts } from '../lib/time';
import { createTripContext, evaluateTrip, sunTableFor, type TripTotals } from './evaluate';

export const DEPARTURE_SCORE = {
  /** A night start: local hour ≥ nightFromHour or < nightToHour (23:00–04:59). */
  nightFromHour: 23,
  nightToHour: 5,
  /** In the darkness step a night start counts as this many more seconds in the dark. */
  nightDarkS: 3600,
} as const;

/**
 * Driving time beyond which the nonstop timeline stops being a plan: nobody
 * should drive that long without a night's rest, and a rest moves every
 * later hour of the trip. For such trips the ranking ignores darkness (where
 * the darkness falls depends on where one stops, which the timeline does not
 * know): it plays no part in the level nor in the order, only the night
 * start does. The UI says the times assume no stops and suggests an
 * overnight stop.
 */
export const LONG_TRIP_S = 14 * 3600;

/** Options chosen by bestDepartures are at least this far apart. */
export const BEST_DEPARTURES_MIN_GAP_S = 3 * 3600;

export interface RankDeparturesInput {
  route: Route;
  forecast: Forecast;
  /** First departure, unix seconds. */
  from: number;
  /** Last departure (inclusive), unix seconds. */
  to: number;
  /** Default 3600. */
  stepS?: number;
  speedFactor: number;
  /** Clock used for the night start. Default Ulaanbaatar (UTC+8). */
  utcOffsetS?: number;
}

/** Leaving between 23:00 and 05:00 on the given clock. */
export function isNightStart(departure: number, utcOffsetS: number = UB_OFFSET_S): boolean {
  const h = localParts(departure, utcOffsetS).hour;
  return h >= DEPARTURE_SCORE.nightFromHour || h < DEPARTURE_SCORE.nightToHour;
}

/** Trips longer than this leave darkness out of the level and the order. */
export function isLongTrip(durationS: number): boolean {
  return durationS > LONG_TRIP_S;
}

/** Seconds in each weather condition (not darkness), added up. */
function otherHazardS(t: TripTotals): number {
  return t.coldS + t.windS + t.snowS + t.blizzardS + t.visibilityS;
}

/** The absolute level of one departure (see the module comment). */
export function departureLevel(t: TripTotals, durationS: number, night: boolean): 0 | 1 | 2 {
  if (t.severeS > 0) return 2;
  if (otherHazardS(t) > 0 || night) return 1;
  if (!isLongTrip(durationS) && t.darkS > durationS / 2) return 1;
  return 0;
}

/**
 * The sort key of one departure: level, severe seconds, other-condition
 * seconds, darkness seconds (+ the night start). Seconds are whole, so two
 * departures that differ by rounding noise tie.
 */
export function departureKey(t: TripTotals, durationS: number, night: boolean): [number, number, number, number] {
  const dark = (isLongTrip(durationS) ? 0 : t.darkS) + (night ? DEPARTURE_SCORE.nightDarkS : 0);
  return [departureLevel(t, durationS, night), Math.round(t.severeS), Math.round(otherHazardS(t)), Math.round(dark)];
}

function compareKeys(a: readonly number[], b: readonly number[]): number {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

/**
 * One option per stepS from `from` to `to` inclusive, in departure order
 * (ready for an hour grid). Options whose trip leaves the forecast window
 * have covered=false and score=Infinity, so they never beat a covered
 * option; their other numbers, the level included, describe only the
 * covered part of the trip (darkS is always complete).
 */
export function rankDepartures(input: RankDeparturesInput): DepartureOption[] {
  const stepS = input.stepS ?? 3600;
  if (!(stepS > 0)) throw new RangeError('stepS must be positive');
  if (!Number.isFinite(input.from) || !Number.isFinite(input.to)) throw new RangeError('from and to must be finite');
  if (!(input.to >= input.from)) return [];
  const offset = input.utcOffsetS ?? UB_OFFSET_S;
  const ctx = createTripContext(input.route, input.speedFactor, input.forecast);
  const sun = sunTableFor(ctx, input.from, input.to);
  const out: DepartureOption[] = [];
  const keys: ([number, number, number, number] | null)[] = [];
  for (let dep = input.from; dep <= input.to; dep += stepS) {
    const t = evaluateTrip(ctx, sun, dep);
    const night = isNightStart(dep, offset);
    const key = departureKey(t, ctx.durationS, night);
    const hazardS: Partial<Record<HazardKind, number>> = {};
    if (t.blizzardS > 0) hazardS.blizzard = t.blizzardS;
    if (t.visibilityS > 0) hazardS.visibility = t.visibilityS;
    if (t.snowS > 0) hazardS.snow = t.snowS;
    if (t.windS > 0) hazardS.wind = t.windS;
    if (t.coldS > 0) hazardS.cold = t.coldS;
    out.push({
      departure: dep,
      arrival: dep + ctx.durationS,
      score: Infinity,
      darkS: t.darkS,
      hazardS,
      severeS: t.severeS,
      minTemp: t.minTemp,
      maxGust: t.maxGust,
      covered: t.covered,
      level: key[0] as 0 | 1 | 2,
    });
    keys.push(t.covered ? key : null);
  }

  // score = position in the order; equal keys share it.
  const order = keys.flatMap((k, i) => (k ? [i] : []));
  // Sorting a fresh array; toSorted() needs Chrome 110+.
  // oxlint-disable-next-line unicorn/no-array-sort
  order.sort((a, b) => compareKeys(keys[a]!, keys[b]!) || a - b);
  let rank = -1;
  order.forEach((i, pos) => {
    if (pos === 0 || compareKeys(keys[i]!, keys[order[pos - 1]]!) !== 0) rank++;
    out[i].score = rank;
  });
  return out;
}

/**
 * The n best covered options, each at least 3 hours from the others, best
 * first. Ties go to the earlier departure.
 */
export function bestDepartures(options: readonly DepartureOption[], n = 3): DepartureOption[] {
  const ranked = options.filter((o) => o.covered && Number.isFinite(o.score));
  // Sorting a fresh array; toSorted() needs Chrome 110+.
  // oxlint-disable-next-line unicorn/no-array-sort
  ranked.sort((a, b) => a.score - b.score || a.departure - b.departure);
  const picked: DepartureOption[] = [];
  for (const o of ranked) {
    if (picked.length >= n) break;
    if (picked.every((p) => Math.abs(p.departure - o.departure) >= BEST_DEPARTURES_MIN_GAP_S)) picked.push(o);
  }
  return picked;
}
