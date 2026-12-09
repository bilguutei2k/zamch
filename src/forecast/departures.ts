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
import type { AlongItem, DepartureOption, Forecast, FuelStation, HazardKind, Place, Route } from '../contracts';
import { UB_OFFSET_S, localParts } from '../lib/time';
import { createTripContext, evaluateTrip, sunTableFor, type TripTotals } from './evaluate';
import { stopDrafts, stopReads, withStops } from './timeline';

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
  /**
   * What planTrip lays the stops out from, given exactly as to planTrip. The
   * stops' own forecast reads count in minTemp and maxGust as they do in
   * the plan, so a departure shows the numbers of the plan it opens. Left
   * out: no places or fuel, so only the route's two ends count.
   */
  places?: readonly AlongItem<Place>[];
  fuel?: readonly AlongItem<FuelStation>[];
  startLabel?: string;
  endLabel?: string;
}

/** Leaving from 23:00, or before 05:00 (23:00–04:59), on the given clock. */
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
 *
 * An option's numbers are the plan's for that departure: minTemp and maxGust
 * count the stops as planTrip does (given `places`, `fuel` and the labels),
 * and darkS is the darkness as the plan prints it (TripTotals.darkShownS);
 * the order and the level use the exact seconds.
 */
export function rankDepartures(input: RankDeparturesInput): DepartureOption[] {
  const stepS = input.stepS ?? 3600;
  if (!(stepS > 0)) throw new RangeError('stepS must be positive');
  if (!Number.isFinite(input.from) || !Number.isFinite(input.to)) throw new RangeError('from and to must be finite');
  if (!(input.to >= input.from)) return [];
  const offset = input.utcOffsetS ?? UB_OFFSET_S;
  const ctx = createTripContext(input.route, input.speedFactor, input.forecast);
  const sun = sunTableFor(ctx, input.from, input.to);
  const table = ctx.table!;
  const reads = stopReads(
    input.route,
    table,
    stopDrafts(input.route, {
      places: input.places ?? [],
      fuel: input.fuel ?? [],
      startLabel: input.startLabel ?? '',
      endLabel: input.endLabel ?? '',
    }),
  );
  const out: DepartureOption[] = [];
  const keys: ([number, number, number, number] | null)[] = [];
  for (let dep = input.from; dep <= input.to; dep += stepS) {
    const t = evaluateTrip(ctx, sun, dep);
    const ext = withStops(table, reads, dep, input.speedFactor, t.minTemp, t.maxGust);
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
      // As the plan of this departure prints it, so the line under the grid and the summary agree.
      darkS: t.darkShownS,
      hazardS,
      severeS: t.severeS,
      minTemp: ext.minTemp,
      maxGust: ext.maxGust,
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

/** Covered options best first, ties by the earlier departure. */
function byRank(options: readonly DepartureOption[]): DepartureOption[] {
  const ranked = options.filter((o) => o.covered && Number.isFinite(o.score));
  // Sorting a fresh array; toSorted() needs Chrome 110+.
  // oxlint-disable-next-line unicorn/no-array-sort
  return ranked.sort((a, b) => a.score - b.score || a.departure - b.departure);
}

/**
 * The departures the list names, best first: up to n entries, one per score
 * (one option, or several equal on every step of the order, which the list
 * shows as one entry: the hours they span, since none of them is better than
 * the others). An option within 3 hours of one already named is left out,
 * and a score left with none is skipped. An entry of several options ends
 * the list: the reader already has a choice of equal hours, and the worse
 * ones after it would only be longer lists of hours. Returned flat, entry by
 * entry, each entry in departure order: options of one entry share their
 * score, and no two entries do.
 */
export function bestDepartures(options: readonly DepartureOption[], n = 3): DepartureOption[] {
  const ranked = byRank(options);
  const picked: DepartureOption[] = [];
  let entries = 0;
  for (let i = 0; i < ranked.length && entries < n; ) {
    let j = i;
    while (j < ranked.length && ranked[j].score === ranked[i].score) j++;
    const free = ranked
      .slice(i, j)
      .filter((o) => picked.every((p) => Math.abs(p.departure - o.departure) >= BEST_DEPARTURES_MIN_GAP_S));
    if (free.length > 0) {
      picked.push(...free);
      entries++;
      if (free.length > 1) break;
    }
    i = j;
  }
  return picked;
}

/** bestDepartures' result as its entries: runs of equal score. */
export function departureEntries(best: readonly DepartureOption[]): DepartureOption[][] {
  const out: DepartureOption[][] = [];
  for (const o of best) {
    const last = out[out.length - 1];
    if (last && last[0].score === o.score) last.push(o);
    else out.push([o]);
  }
  return out;
}
