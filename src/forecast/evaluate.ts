/**
 * The shared core of the trip timeline and the departure ranking: the route
 * sampled at a fine step, and one allocation-free pass that classifies every
 * sample for a given departure. planTrip and rankDepartures both use it, so
 * the numbers on a departure button are exactly the numbers of the plan it
 * opens.
 *
 * Each sample stands for a window of the drive reaching halfway to its
 * neighbours (the first and last windows end at the trip's start and end),
 * so the windows add up to the whole trip.
 */
import type { Forecast, Route } from '../contracts';
import { shownSpan } from '../lib/format';
import {
  H_ANY_SEVERE,
  H_BLIZZARD,
  H_COLD,
  H_DARK,
  H_SNOW,
  H_VISIBILITY,
  H_WIND,
  HAZARD_THRESHOLDS,
  weatherMask,
} from './hazards';
import { routeLengthM } from './sample';
import { SunTable } from './sun';
import { forecastTable, lerpNullable, nearestPoint, type ForecastTable } from './table';

/** Samples are at most this far apart along the route… */
export const SAMPLE_STEP_M = 2000;
/** …and at most this many seconds of driving apart (after the speed factor). */
export const SAMPLE_MAX_DRIVE_S = 300;

const RAD = Math.PI / 180;
const SIN_DARK = Math.sin(HAZARD_THRESHOLDS.dark.sunAltitudeDeg * RAD);

export interface RouteSamples {
  n: number;
  dist: Float64Array;
  /** Nominal driving time from the start (speed factor 1). */
  nomT: Float64Array;
  lat: Float64Array;
  lon: Float64Array;
  sinLat: Float64Array;
  cosLat: Float64Array;
  /** Window boundaries (length n + 1): distance and nominal time. */
  bD: Float64Array;
  bT: Float64Array;
}

export function sampleRoute(route: Route, speedFactor: number): RouteSamples {
  const cum = route.cumDistM;
  const ct = route.cumTimeS;
  const c = route.coords;
  const nV = cum.length;
  if (nV === 0) throw new RangeError('Route has no vertices');
  const maxNom = SAMPLE_MAX_DRIVE_S * speedFactor;
  const dist: number[] = [cum[0]];
  const nomT: number[] = [ct[0]];
  const lat: number[] = [c[1]];
  const lon: number[] = [c[0]];
  let lastD = cum[0];
  let lastT = ct[0];
  for (let i = 0; i < nV - 1; i++) {
    const d0 = cum[i];
    const len = cum[i + 1] - d0;
    if (len <= 0) continue;
    const t0 = ct[i];
    const dur = ct[i + 1] - t0;
    for (;;) {
      let next = lastD + SAMPLE_STEP_M;
      if (dur > 0) next = Math.min(next, d0 + ((lastT + maxNom - t0) / dur) * len);
      if (next < d0) next = d0;
      // Leave the segment end to the next segment (or the final point).
      if (next >= d0 + len - 1e-6) break;
      const f = (next - d0) / len;
      dist.push(next);
      nomT.push(t0 + dur * f);
      lon.push(c[2 * i] + (c[2 * i + 2] - c[2 * i]) * f);
      lat.push(c[2 * i + 1] + (c[2 * i + 3] - c[2 * i + 1]) * f);
      lastD = next;
      lastT = t0 + dur * f;
    }
  }
  const total = routeLengthM(route);
  if (total > lastD) {
    dist.push(total);
    nomT.push(ct[nV - 1]);
    lon.push(c[2 * nV - 2]);
    lat.push(c[2 * nV - 1]);
  }
  const n = dist.length;
  const s: RouteSamples = {
    n,
    dist: Float64Array.from(dist),
    nomT: Float64Array.from(nomT),
    lat: Float64Array.from(lat),
    lon: Float64Array.from(lon),
    sinLat: Float64Array.from(lat, (x) => Math.sin(x * RAD)),
    cosLat: Float64Array.from(lat, (x) => Math.cos(x * RAD)),
    bD: new Float64Array(n + 1),
    bT: new Float64Array(n + 1),
  };
  s.bD[0] = dist[0];
  s.bT[0] = nomT[0];
  for (let k = 1; k < n; k++) {
    s.bD[k] = (dist[k - 1] + dist[k]) / 2;
    s.bT[k] = (nomT[k - 1] + nomT[k]) / 2;
  }
  s.bD[n] = dist[n - 1];
  s.bT[n] = nomT[n - 1];
  return s;
}

export interface TripContext {
  samples: RouteSamples;
  speedFactor: number;
  /** Driving time after the speed factor. */
  durationS: number;
  table: ForecastTable | null;
  /** Per sample: nearestPoint × nHours, the base index into the table. */
  pointBase: Int32Array | null;
}

export function createTripContext(route: Route, speedFactor: number, forecast: Forecast | null): TripContext {
  if (!(speedFactor > 0) || !Number.isFinite(speedFactor)) throw new RangeError('speedFactor must be a positive number');
  const samples = sampleRoute(route, speedFactor);
  const table = forecast ? forecastTable(forecast) : null;
  let pointBase: Int32Array | null = null;
  if (table) {
    pointBase = new Int32Array(samples.n);
    for (let k = 0; k < samples.n; k++) pointBase[k] = nearestPoint(table, samples.dist[k]) * table.nHours;
  }
  return {
    samples,
    speedFactor,
    durationS: samples.nomT[samples.n - 1] / speedFactor,
    table,
    pointBase,
  };
}

/** Per-sample output, filled when planTrip needs spans. */
export interface SampleDetail {
  mask: Uint16Array;
  temp: Float64Array;
  gust: Float64Array;
  snowfall: Float64Array;
  visibility: Float64Array;
}

export function sampleDetail(n: number): SampleDetail {
  return {
    mask: new Uint16Array(n),
    temp: new Float64Array(n),
    gust: new Float64Array(n),
    snowfall: new Float64Array(n),
    visibility: new Float64Array(n),
  };
}

export interface TripTotals {
  darkS: number;
  /**
   * The darkness as the plan of this departure prints it: each stretch in
   * the dark (planTrip's dark spans, the same sample windows) counted as the
   * difference of its printed start and end times (shownSpan), added up.
   */
  darkShownS: number;
  coldS: number;
  windS: number;
  snowS: number;
  blizzardS: number;
  visibilityS: number;
  severeS: number;
  minTemp: number | null;
  maxGust: number | null;
  /** Sample index of minTemp / maxGust (the first one on a tie), −1 when null. */
  minTempK: number;
  maxGustK: number;
  /** Every sample lies inside the forecast window. */
  covered: boolean;
}

/** A SunTable spanning the given departures plus the trip. */
export function sunTableFor(ctx: TripContext, firstDeparture: number, lastDeparture: number): SunTable {
  return new SunTable(firstDeparture, lastDeparture + ctx.durationS + 3600);
}

// Imported bindings copied into module locals for the hot loop: some module
// runners (vitest's among them) turn every imported-binding read into a
// getter call, which costs more than the arithmetic around it.
const DARK = H_DARK;
const COLD = H_COLD;
const WIND = H_WIND;
const SNOW = H_SNOW;
const BLIZZARD = H_BLIZZARD;
const VISIBILITY = H_VISIBILITY;
const ANY_SEVERE = H_ANY_SEVERE;
const maskOf = weatherMask;
const lerpN = lerpNullable;
const shown = shownSpan;

/** Classifies every sample of the trip leaving at `departure`. */
export function evaluateTrip(ctx: TripContext, sun: SunTable, departure: number, detail?: SampleDetail): TripTotals {
  const s = ctx.samples;
  const n = s.n;
  const nomT = s.nomT;
  const bT = s.bT;
  const sinLat = s.sinLat;
  const cosLat = s.cosLat;
  const lon = s.lon;
  const inv = 1 / ctx.speedFactor;
  const table = ctx.table;
  const pb = ctx.pointBase;
  let darkS = 0;
  let darkShownS = 0;
  /** First sample of the dark stretch under way, or −1. */
  let darkFrom = -1;
  let coldS = 0;
  let windS = 0;
  let snowS = 0;
  let blizzardS = 0;
  let visibilityS = 0;
  let severeS = 0;
  let minTemp = Infinity;
  let maxGust = -Infinity;
  let minTempK = -1;
  let maxGustK = -1;
  let covered = table !== null;
  const t0 = table ? table.t0 : 0;
  const horizon = table ? table.horizon : -Infinity;
  const last = table ? table.nHours - 1 : 0;
  const empty = new Float64Array(0);
  const tTemp = table ? table.temp : empty;
  const tGust = table ? table.gust : empty;
  const tSnowfall = table ? table.snowfall : empty;
  const tDepth = table ? table.snowDepth : empty;
  const tVis = table ? table.visibility : empty;

  for (let k = 0; k < n; k++) {
    const tk = departure + nomT[k] * inv;
    const w = (bT[k + 1] - bT[k]) * inv;
    let m = sun.sinAltitude(sinLat[k], cosLat[k], lon[k], tk) < SIN_DARK ? DARK : 0;
    if (pb !== null && tk >= t0 && tk <= horizon) {
      const x = (tk - t0) / 3600;
      let i = Math.floor(x);
      if (i >= last) i = last > 0 ? last - 1 : 0;
      const i1 = i < last ? i + 1 : i;
      const f = i1 === i ? 0 : Math.min(1, x - i);
      const base = pb[k];
      const a = base + i;
      const b = base + i1;
      const temp = tTemp[a] + (tTemp[b] - tTemp[a]) * f;
      const gust = tGust[a] + (tGust[b] - tGust[a]) * f;
      const snowfall = tSnowfall[base + Math.min(last, Math.ceil(x))];
      const depth = lerpN(tDepth[a], tDepth[b], f);
      const vis = lerpN(tVis[a], tVis[b], f);
      m |= maskOf(temp, gust, snowfall, depth, vis);
      if (temp < minTemp) {
        minTemp = temp;
        minTempK = k;
      }
      if (gust > maxGust) {
        maxGust = gust;
        maxGustK = k;
      }
      if (detail) {
        detail.temp[k] = temp;
        detail.gust[k] = gust;
        detail.snowfall[k] = snowfall;
        detail.visibility[k] = vis;
      }
    } else {
      covered = false;
    }
    if (m & DARK) {
      darkS += w;
      if (darkFrom < 0) darkFrom = k;
    } else if (darkFrom >= 0) {
      // The same arithmetic as the span times in planTrip.
      darkShownS += shown(departure + bT[darkFrom] * inv, departure + bT[k] * inv);
      darkFrom = -1;
    }
    if (m & COLD) coldS += w;
    if (m & WIND) windS += w;
    if (m & SNOW) snowS += w;
    if (m & BLIZZARD) blizzardS += w;
    if (m & VISIBILITY) visibilityS += w;
    if (m & ANY_SEVERE) severeS += w;
    if (detail) detail.mask[k] = m;
  }
  if (darkFrom >= 0) darkShownS += shown(departure + bT[darkFrom] * inv, departure + bT[n] * inv);
  return {
    darkS,
    darkShownS,
    coldS,
    windS,
    snowS,
    blizzardS,
    visibilityS,
    severeS,
    minTemp: minTemp === Infinity ? null : minTemp,
    maxGust: maxGust === -Infinity ? null : maxGust,
    minTempK,
    maxGustK,
    covered,
  };
}
