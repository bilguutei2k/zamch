/**
 * planTrip: the trip laid out in time. ETA at vertex i is
 * departure + cumTimeS[i] / speedFactor.
 */
import type {
  AlongItem,
  Forecast,
  FuelStation,
  HazardKind,
  HazardSpan,
  Place,
  Route,
  TimelineStop,
  TripPlan,
} from '../contracts';
import { conditionsAt, readPoint, tempGustAt } from './conditions';
import { createTripContext, evaluateTrip, sampleDetail, sunTableFor, type SampleDetail, type TripContext } from './evaluate';
import { HAZARD_BIT, HAZARD_ORDER } from './hazards';
import { END_STOP_ID, START_STOP_ID, nominalTimeAt, positionAt, routeLengthM } from './sample';
import { buildStops, longestFuelGap, type StopDraft } from './stops';
import type { ForecastTable } from './table';

export interface PlanTripInput {
  route: Route;
  /** Unix seconds. */
  departure: number;
  /** Multiplies nominal speeds: 0.8 means 20% slower than nominal. */
  speedFactor: number;
  forecast: Forecast | null;
  /** From Router.placesAlong; settlements within 2 km and passes within 1.5 km become stops. */
  places: readonly AlongItem<Place>[];
  /** From Router.fuelAlong; stations within 1 km become stops and define the fuel gaps. */
  fuel: readonly AlongItem<FuelStation>[];
  /** Label of the start stop, as the person chose it (place name or «Миний байршил»). */
  startLabel: string;
  /** Label of the end stop. */
  endLabel: string;
}

/** Where and when an extreme value of the trip occurs. */
export interface TripExtreme {
  value: number;
  distM: number;
  /** Unix seconds. */
  time: number;
}

/**
 * The plan with the place and time of its extremes. coldest.value is
 * minTemp and windiest.value is maxGust: one source for «the coldest on the
 * trip» wherever it is shown (summary, profile, share text).
 */
export interface PlannedTrip extends TripPlan {
  coldest: TripExtreme | null;
  windiest: TripExtreme | null;
}

/**
 * Same-place, same-moment values from the samples and from a stop differ
 * only by floating-point noise; a stop counts as more extreme beyond this.
 */
const EPS = 1e-9;

/** What the stops are laid out from: the fields of PlanTripInput besides the route and the departure. */
export type StopsInput = Pick<PlanTripInput, 'places' | 'fuel' | 'startLabel' | 'endLabel'>;

/** The stops of a route, without times (planTrip adds them). */
export function stopDrafts(route: Route, input: StopsInput): StopDraft[] {
  return buildStops({
    totalM: routeLengthM(route),
    startLabel: input.startLabel,
    endLabel: input.endLabel,
    places: input.places,
    fuel: input.fuel,
  });
}

/** The point ids a stop's weather is read from, first match wins: its place, else the route end it is. */
function ownIds(s: StopDraft): (string | undefined)[] {
  return [s.place?.id, s.kind === 'start' ? START_STOP_ID : s.kind === 'end' ? END_STOP_ID : undefined];
}

/** Where a stop's weather comes from: the forecast point it reads and its nominal time from the start. */
export interface StopRead {
  point: number;
  nominalS: number;
}

/** The forecast read of every stop, in stop order; computed once per route and forecast. */
export function stopReads(route: Route, table: ForecastTable, stops: readonly StopDraft[]): StopRead[] {
  return stops.map((s) => ({ point: readPoint(table, s.distM, ownIds(s)), nominalS: nominalTimeAt(route, s.distM) }));
}

/**
 * A departure's coldest temperature and strongest gust with the stops
 * counted, as planTrip counts them: the samples' extremes, then each stop
 * in order that is colder (windier) by more than EPS. rankDepartures uses it,
 * so a departure in the list shows the numbers of the plan it opens.
 */
export function withStops(
  table: ForecastTable,
  reads: readonly StopRead[],
  departure: number,
  speedFactor: number,
  minTemp: number | null,
  maxGust: number | null,
): { minTemp: number | null; maxGust: number | null } {
  const v = { temp: 0, gust: 0 };
  for (const r of reads) {
    // The same expression as a stop's eta in planTrip.
    if (!tempGustAt(table, r.point, departure + r.nominalS / speedFactor, v)) continue;
    if (minTemp === null || v.temp < minTemp - EPS) minTemp = v.temp;
    if (maxGust === null || v.gust > maxGust + EPS) maxGust = v.gust;
  }
  return { minTemp, maxGust };
}

export function planTrip(input: PlanTripInput): PlannedTrip {
  const { route, departure, speedFactor, forecast } = input;
  const ctx = createTripContext(route, speedFactor, forecast);
  const sun = sunTableFor(ctx, departure, departure);
  const detail = sampleDetail(ctx.samples.n);
  const totals = evaluateTrip(ctx, sun, departure, detail);
  const totalM = routeLengthM(route);

  const stops: TimelineStop[] = stopDrafts(route, input).map((s) => {
    const eta = departure + nominalTimeAt(route, s.distM) / speedFactor;
    const stop: TimelineStop = { ...s, eta };
    if (forecast) {
      // A named stop reads its own point (its place, else the route end it is), others the nearest.
      const c = conditionsAt(forecast, s.distM, eta, positionAt(route, s.distM), ownIds(s));
      if (c) stop.conditions = c;
    }
    return stop;
  });

  const inv = 1 / speedFactor;
  const at = (k: number, value: number): TripExtreme => ({
    value,
    distM: ctx.samples.dist[k],
    time: departure + ctx.samples.nomT[k] * inv,
  });
  let coldest = totals.minTemp === null ? null : at(totals.minTempK, totals.minTemp);
  let windiest = totals.maxGust === null ? null : at(totals.maxGustK, totals.maxGust);
  const spans = buildSpans(ctx, detail, departure);

  // The samples are a few minutes apart; a stop between two of them can fall
  // on an hour of the forecast and be a fraction of a degree colder (or
  // windier) than both, and a named stop reads its own point. Count the
  // stops too, so the plan's extremes and the span peaks are never milder
  // than a value the timeline shows. withStops repeats this fold for the
  // departure ranking; keep the two the same.
  for (const s of stops) {
    const c = s.conditions;
    if (!c) continue;
    if (coldest === null || c.temp < coldest.value - EPS) coldest = { value: c.temp, distM: s.distM, time: s.eta };
    if (windiest === null || c.gust > windiest.value + EPS) windiest = { value: c.gust, distM: s.distM, time: s.eta };
    for (const sp of spans) {
      if (sp.peak === undefined || s.distM < sp.fromDistM || s.distM > sp.toDistM) continue;
      if (!c.hazards.some((h) => h.kind === sp.kind)) continue;
      if (sp.kind === 'cold' && c.temp < sp.peak) sp.peak = c.temp;
      else if ((sp.kind === 'wind' || sp.kind === 'blizzard') && c.gust > sp.peak) sp.peak = c.gust;
    }
  }

  return {
    departure,
    arrival: departure + ctx.durationS,
    durationS: ctx.durationS,
    speedFactor,
    stops,
    spans,
    darkS: totals.darkS,
    minTemp: coldest ? coldest.value : null,
    maxGust: windiest ? windiest.value : null,
    coldest,
    windiest,
    coveredByForecast: forecast !== null && totals.covered,
    fuelGap: longestFuelGap(input.fuel, totalM),
  };
}

/** The value a span's peak tracks, and whether lower is worse. */
function peakOf(kind: HazardKind, d: SampleDetail, k: number): { v: number; lowerIsWorse: boolean } | null {
  switch (kind) {
    case 'cold':
      return { v: d.temp[k], lowerIsWorse: true };
    case 'wind':
    case 'blizzard':
      return { v: d.gust[k], lowerIsWorse: false };
    case 'snow':
      return { v: d.snowfall[k], lowerIsWorse: false };
    case 'visibility':
      return { v: d.visibility[k], lowerIsWorse: true };
    case 'dark':
      return null;
  }
}

function kindRank(k: HazardKind): number {
  return HAZARD_ORDER.indexOf(k);
}

/** Merges consecutive samples with the same hazard kind into spans. */
function buildSpans(ctx: TripContext, d: SampleDetail, departure: number): HazardSpan[] {
  const s = ctx.samples;
  const inv = 1 / ctx.speedFactor;
  const spans: HazardSpan[] = [];
  for (const kind of HAZARD_ORDER) {
    const bit = HAZARD_BIT[kind];
    const severeBit = kind === 'dark' ? 0 : bit << 1;
    let start = -1;
    let severe = false;
    let peak = NaN;
    const close = (endK: number) => {
      const span: HazardSpan = {
        kind,
        severe,
        fromDistM: s.bD[start],
        toDistM: s.bD[endK + 1],
        fromTime: departure + s.bT[start] * inv,
        toTime: departure + s.bT[endK + 1] * inv,
      };
      if (peak === peak) span.peak = peak;
      spans.push(span);
      start = -1;
    };
    for (let k = 0; k < s.n; k++) {
      const m = d.mask[k];
      if (m & bit) {
        if (start < 0) {
          start = k;
          severe = false;
          peak = NaN;
        }
        if (m & severeBit) severe = true;
        const p = peakOf(kind, d, k);
        if (p && p.v === p.v && (peak !== peak || (p.lowerIsWorse ? p.v < peak : p.v > peak))) peak = p.v;
      } else if (start >= 0) {
        close(k - 1);
      }
    }
    if (start >= 0) close(s.n - 1);
  }
  // Sorting a local array; toSorted() needs Chrome 110+, older phones matter here.
  // oxlint-disable-next-line unicorn/no-array-sort
  return spans.sort((a, b) => a.fromDistM - b.fromDistM || kindRank(a.kind) - kindRank(b.kind));
}
