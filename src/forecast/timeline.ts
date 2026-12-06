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
import { conditionsAt } from './conditions';
import { createTripContext, evaluateTrip, sampleDetail, sunTableFor, type SampleDetail, type TripContext } from './evaluate';
import { HAZARD_BIT, HAZARD_ORDER } from './hazards';
import { nominalTimeAt, positionAt, routeLengthM } from './sample';
import { buildStops, longestFuelGap } from './stops';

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

export function planTrip(input: PlanTripInput): TripPlan {
  const { route, departure, speedFactor, forecast } = input;
  const ctx = createTripContext(route, speedFactor, forecast);
  const sun = sunTableFor(ctx, departure, departure);
  const detail = sampleDetail(ctx.samples.n);
  const totals = evaluateTrip(ctx, sun, departure, detail);
  const totalM = routeLengthM(route);

  const stops: TimelineStop[] = buildStops({
    totalM,
    startLabel: input.startLabel,
    endLabel: input.endLabel,
    places: input.places,
    fuel: input.fuel,
  }).map((s) => {
    const eta = departure + nominalTimeAt(route, s.distM) / speedFactor;
    const stop: TimelineStop = { ...s, eta };
    if (forecast) {
      const c = conditionsAt(forecast, s.distM, eta, positionAt(route, s.distM));
      if (c) stop.conditions = c;
    }
    return stop;
  });

  return {
    departure,
    arrival: departure + ctx.durationS,
    durationS: ctx.durationS,
    speedFactor,
    stops,
    spans: buildSpans(ctx, detail, departure),
    darkS: totals.darkS,
    minTemp: totals.minTemp,
    maxGust: totals.maxGust,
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
