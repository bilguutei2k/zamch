/**
 * Ranking departure times across the forecast window.
 */
import type { DepartureOption, Forecast, HazardKind, Route } from '../contracts';
import { UB_OFFSET_S, localParts } from '../lib/time';
import { createTripContext, evaluateTrip, sunTableFor, type TripTotals } from './evaluate';

/**
 * Score weights, in points per minute of driving (lower score is better).
 * Severe-threshold time weighs most; then hazard time by kind; then
 * darkness (not for trips longer than LONG_TRIP_S); then a fixed penalty for
 * leaving in the middle of the night, when people are tired and help is far.
 */
export const DEPARTURE_SCORE = {
  severePerMin: 10,
  hazardPerMin: { blizzard: 6, visibility: 4, snow: 3, wind: 2, cold: 1 },
  darkPerMin: 0.5,
  /** Added once for a departure at local hour ≥ nightFromHour or < nightToHour. */
  nightDeparture: 30,
  nightFromHour: 23,
  nightToHour: 5,
} as const;

/**
 * Driving time beyond which the nonstop timeline stops being a plan: nobody
 * should drive that long without a night's rest, and a rest moves every
 * later hour of the trip. For such trips the ranking ignores darkness (where
 * the darkness falls depends on where one stops, which the timeline does not
 * know) and ranks by weather and the night-departure penalty only. The UI
 * says the times assume no stops and suggests an overnight stop.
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
  /** Clock used for the night-departure penalty. Default Ulaanbaatar (UTC+8). */
  utcOffsetS?: number;
}

function isNight(departure: number, utcOffsetS: number): boolean {
  const h = localParts(departure, utcOffsetS).hour;
  return h >= DEPARTURE_SCORE.nightFromHour || h < DEPARTURE_SCORE.nightToHour;
}

/** Score of one departure; `countDark` false leaves darkness out (long trips). */
export function scoreOf(t: TripTotals, night: boolean, countDark = true): number {
  const w = DEPARTURE_SCORE.hazardPerMin;
  return (
    (t.severeS * DEPARTURE_SCORE.severePerMin +
      t.blizzardS * w.blizzard +
      t.visibilityS * w.visibility +
      t.snowS * w.snow +
      t.windS * w.wind +
      t.coldS * w.cold +
      (countDark ? t.darkS * DEPARTURE_SCORE.darkPerMin : 0)) /
      60 +
    (night ? DEPARTURE_SCORE.nightDeparture : 0)
  );
}

/**
 * One option per stepS from `from` to `to` inclusive, in departure order
 * (ready for an hour grid). Options whose trip leaves the forecast window
 * have covered=false and score=Infinity, so they never beat a covered
 * option; their other numbers describe only the covered part of the trip
 * (darkS is always complete).
 */
export function rankDepartures(input: RankDeparturesInput): DepartureOption[] {
  const stepS = input.stepS ?? 3600;
  if (!(stepS > 0)) throw new RangeError('stepS must be positive');
  if (!Number.isFinite(input.from) || !Number.isFinite(input.to)) throw new RangeError('from and to must be finite');
  if (!(input.to >= input.from)) return [];
  const offset = input.utcOffsetS ?? UB_OFFSET_S;
  const ctx = createTripContext(input.route, input.speedFactor, input.forecast);
  const sun = sunTableFor(ctx, input.from, input.to);
  const countDark = ctx.durationS <= LONG_TRIP_S;
  const out: DepartureOption[] = [];
  for (let dep = input.from; dep <= input.to; dep += stepS) {
    const t = evaluateTrip(ctx, sun, dep);
    const hazardS: Partial<Record<HazardKind, number>> = {};
    if (t.blizzardS > 0) hazardS.blizzard = t.blizzardS;
    if (t.visibilityS > 0) hazardS.visibility = t.visibilityS;
    if (t.snowS > 0) hazardS.snow = t.snowS;
    if (t.windS > 0) hazardS.wind = t.windS;
    if (t.coldS > 0) hazardS.cold = t.coldS;
    out.push({
      departure: dep,
      arrival: dep + ctx.durationS,
      score: t.covered ? scoreOf(t, isNight(dep, offset), countDark) : Infinity,
      darkS: t.darkS,
      hazardS,
      severeS: t.severeS,
      minTemp: t.minTemp,
      maxGust: t.maxGust,
      covered: t.covered,
    });
  }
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
