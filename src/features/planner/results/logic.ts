/**
 * Pure helpers that turn a TripPlan, ranking and forecast into what the
 * result sections print. No DOM, unit-tested.
 */

import type {
  AlongItem,
  DepartureOption,
  ForecastPoint,
  FuelStation,
  HazardKind,
  HazardSpan,
  HourlySeries,
  Route,
  TimelineStop,
  TripPlan,
} from '../../../contracts';
import { HAZARD_ORDER } from '../../../forecast';
import {
  EN_DASH,
  capitalize,
  describeSpan,
  formatDate,
  formatDistance,
  formatDuration,
  formatKmRange,
  formatTemp,
  formatTime,
  formatWind,
  hazardDuring,
  hazardName,
  hazardNameLower,
  hazardPeak,
} from '../../../lib/format';
import { DAY, localParts, startOfLocalDay } from '../../../lib/time';
import { timeAtDist } from '../../../map/geometry';
import { sortedCopy } from '../../../ui/sort';

const order = (k: HazardKind) => {
  const i = HAZARD_ORDER.indexOf(k);
  return i < 0 ? HAZARD_ORDER.length : i;
};

/** Weather spans (darkness excluded), most serious first: severe, then kind, then longest. */
export function rankSpans(spans: readonly HazardSpan[]): HazardSpan[] {
  return sortedCopy(
    spans.filter((s) => s.kind !== 'dark'),
    (a, b) =>
      Number(b.severe) - Number(a.severe) ||
      order(a.kind) - order(b.kind) ||
      b.toTime - b.fromTime - (a.toTime - a.fromTime),
  );
}

export function timeRange(from: number, to: number): string {
  return `${formatTime(from)}${EN_DASH}${formatTime(to)}`;
}

/** «Цасан шуурга: 312–405 км, 14:10–16:30, салхи ширүүсэхдээ 24 м/с.» */
export function spanSentence(s: HazardSpan): string {
  const peak = hazardPeak(s.kind, s.peak);
  const parts = [formatKmRange(s.fromDistM, s.toDistM), timeRange(s.fromTime, s.toTime)];
  if (peak) parts.push(peak);
  return `${hazardName(s.kind, s.severe)}: ${parts.join(', ')}.`;
}

export interface Headline {
  text: string;
  /** Other kinds of weather hazard on the trip, for a second line. */
  also: string | null;
  tone: 'severe' | 'caution' | 'cold' | 'none';
}

/** The most extreme peak of several spans of one kind (lowest for cold and visibility). */
function extremePeak(kind: HazardKind, spans: readonly HazardSpan[]): number | undefined {
  const peaks = spans.map((s) => s.peak).filter((p): p is number => typeof p === 'number' && Number.isFinite(p));
  if (peaks.length === 0) return undefined;
  return kind === 'cold' || kind === 'visibility' ? Math.min(...peaks) : Math.max(...peaks);
}

/**
 * The one line naming the most serious thing on the trip (forecast must be
 * loaded). Several stretches of the same kind are summed up in one sentence:
 * «Хэт хүйтэн: 37–283 км хооронд 4 хэсэгт, 05:30–09:01, −32° хүртэл.»
 */
export function headline(plan: TripPlan): Headline {
  const ranked = rankSpans(plan.spans);
  if (ranked.length === 0) {
    return { text: 'Урьдчилсан мэдээгээр замд онцгой анхаарах цаг агаар алга.', also: null, tone: 'none' };
  }
  const top = ranked[0];
  const same = ranked.filter((s) => s.kind === top.kind);
  let text: string;
  if (same.length === 1) {
    text = spanSentence(top);
  } else {
    const from = Math.min(...same.map((s) => s.fromDistM));
    const to = Math.max(...same.map((s) => s.toDistM));
    const t0 = Math.min(...same.map((s) => s.fromTime));
    const t1 = Math.max(...same.map((s) => s.toTime));
    const peak = hazardPeak(top.kind, extremePeak(top.kind, same));
    const parts = [`${formatKmRange(from, to)} хооронд ${same.length} хэсэгт`, timeRange(t0, t1)];
    if (peak) parts.push(peak);
    text = `${hazardName(top.kind, top.severe)}: ${parts.join(', ')}.`;
  }
  const otherKinds: string[] = [];
  for (const s of ranked.slice(1)) {
    const name = hazardNameLower(s.kind, s.severe);
    if (s.kind !== top.kind && !otherKinds.includes(name)) otherKinds.push(name);
  }
  return {
    text,
    also: otherKinds.length ? `Мөн ${otherKinds.join(', ')}.` : null,
    tone: top.severe ? 'severe' : top.kind === 'cold' ? 'cold' : 'caution',
  };
}

/** One line under a suggested departure: what that trip would meet. */
export function departureReason(o: DepartureOption): string {
  if (!o.covered) return 'Аяллын зарим хэсэг урьдчилсан мэдээний хугацаанаас хэтэрнэ.';
  const parts: string[] = [];
  const kinds = sortedCopy(
    (Object.keys(o.hazardS) as HazardKind[]).filter((k) => k !== 'dark' && (o.hazardS[k] ?? 0) >= 60),
    (a, b) => order(a) - order(b),
  );
  for (const k of kinds.slice(0, 2)) parts.push(`${hazardDuring(k)} ${formatDuration(o.hazardS[k]!)}`);
  if (kinds.length === 0) parts.push('анхаарах цаг агаар алга');
  parts.push(o.darkS >= 60 ? `харанхуйд ${formatDuration(o.darkS)}` : 'бүтэн гэгээтэй үед');
  return `${capitalize(parts.join(', '))}.`;
}

/** Five shading steps for the hour grid: 0 = best. Linear between best and worst score. */
export function scoreLevels(options: readonly DepartureOption[]): Map<number, number> {
  const covered = options.filter((o) => o.covered && Number.isFinite(o.score));
  const out = new Map<number, number>();
  if (covered.length === 0) return out;
  let min = Infinity;
  let max = -Infinity;
  for (const o of covered) {
    min = Math.min(min, o.score);
    max = Math.max(max, o.score);
  }
  for (const o of covered) {
    const level = max > min ? Math.min(4, Math.floor(((o.score - min) / (max - min)) * 5)) : 0;
    out.set(o.departure, level);
  }
  return out;
}

export interface GridDay {
  dayStart: number;
  cells: (DepartureOption | null)[];
}

/** Options laid out as Ulaanbaatar days (rows) × hours 0–23 (columns). */
export function departureGrid(options: readonly DepartureOption[]): GridDay[] {
  if (options.length === 0) return [];
  const first = startOfLocalDay(options[0].departure);
  const last = startOfLocalDay(options[options.length - 1].departure);
  const days: GridDay[] = [];
  for (let d = first; d <= last; d += DAY) days.push({ dayStart: d, cells: Array.from({ length: 24 }, (): DepartureOption | null => null) });
  for (const o of options) {
    const di = Math.round((startOfLocalDay(o.departure) - first) / DAY);
    const hour = localParts(o.departure).hour;
    if (days[di] && hour >= 0 && hour < 24) days[di].cells[hour] = o;
  }
  return days;
}

/* ------------------------------------------------------------------ */
/* Timeline rows                                                       */
/* ------------------------------------------------------------------ */

export type TimelineRow =
  | { type: 'day'; time: number }
  /** `fuel`: stations in or right next to this settlement, folded into its row. */
  | { type: 'stop'; stop: TimelineStop; fuel?: TimelineStop[] }
  | { type: 'fuel'; stops: TimelineStop[] }
  | { type: 'event'; kind: 'dusk' | 'dawn'; distM: number; time: number };

/** Fuel stations closer together than this (with nothing in between) are one row. */
const FUEL_GROUP_M = 15_000;
/** A fuel group this close to a settlement (or an end) is shown in that settlement's row. */
const FUEL_ATTACH_M = 3_000;

function attachable(row: TimelineRow | undefined): row is Extract<TimelineRow, { type: 'stop' }> {
  return !!row && row.type === 'stop' && row.stop.kind !== 'pass' && row.stop.kind !== 'fuel';
}

function gapTo(row: Extract<TimelineRow, { type: 'stop' }>, stops: readonly TimelineStop[]): number {
  let best = Infinity;
  for (const f of stops) best = Math.min(best, Math.abs(f.distM - row.stop.distM));
  return best;
}

/**
 * Stops in order, with darkness starting / ending as events, runs of fuel
 * stations folded into one row, and a separator when the Ulaanbaatar day changes.
 */
export function timelineRows(plan: TripPlan): TimelineRow[] {
  const total = plan.stops.length ? plan.stops[plan.stops.length - 1].distM : 0;
  type Item = { distM: number; time: number; rank: number; row: TimelineRow };
  const items: Item[] = [];
  plan.stops.forEach((stop, i) => {
    const rank = stop.kind === 'start' ? -1 : stop.kind === 'end' ? 3 : 1;
    items.push({ distM: stop.distM, time: stop.eta, rank: rank + i * 1e-6, row: { type: 'stop', stop } });
  });
  for (const s of plan.spans) {
    if (s.kind !== 'dark') continue;
    if (s.fromDistM > 1 && s.fromTime > plan.departure)
      items.push({ distM: s.fromDistM, time: s.fromTime, rank: 0, row: { type: 'event', kind: 'dusk', distM: s.fromDistM, time: s.fromTime } });
    if (s.toDistM < total - 1 && s.toTime < plan.arrival)
      items.push({ distM: s.toDistM, time: s.toTime, rank: 0, row: { type: 'event', kind: 'dawn', distM: s.toDistM, time: s.toTime } });
  }
  const rows: TimelineRow[] = [];
  let lastDay = startOfLocalDay(plan.departure);
  for (const it of sortedCopy(items, (a, b) => a.distM - b.distM || a.rank - b.rank)) {
    const day = startOfLocalDay(it.time);
    if (day !== lastDay) {
      rows.push({ type: 'day', time: it.time });
      lastDay = day;
    }
    const row = it.row;
    if (row.type === 'stop' && row.stop.kind === 'fuel') {
      const prev = rows[rows.length - 1];
      if (prev && prev.type === 'fuel' && row.stop.distM - prev.stops[0].distM <= FUEL_GROUP_M) {
        prev.stops.push(row.stop);
        continue;
      }
      rows.push({ type: 'fuel', stops: [row.stop] });
      continue;
    }
    rows.push(row);
  }
  // Fold each fuel group into the settlement it sits in, when there is one
  // right next to it in the list (day separators are not crossed).
  const out: TimelineRow[] = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (row.type !== 'fuel') {
      out.push(row);
      continue;
    }
    const prev = out[out.length - 1];
    const next = rows[i + 1];
    const candidates = [prev, next].filter(attachable).filter((r) => gapTo(r, row.stops) <= FUEL_ATTACH_M);
    if (candidates.length === 0) {
      out.push(row);
      continue;
    }
    const host = candidates.length === 2 && gapTo(candidates[1], row.stops) < gapTo(candidates[0], row.stops) ? candidates[1] : candidates[0];
    const merged: Extract<TimelineRow, { type: 'stop' }> = { ...host, fuel: [...(host.fuel ?? []), ...row.stops] };
    if (host === prev) out[out.length - 1] = merged;
    else rows[i + 1] = merged;
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Profile                                                             */
/* ------------------------------------------------------------------ */

/** Linear interpolation of an hourly series at time t; null outside it. */
export function seriesAt(time: readonly number[], values: readonly number[], t: number): number | null {
  const n = time.length;
  if (n === 0 || t < time[0] || t > time[n - 1]) return null;
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (time[mid] <= t) lo = mid;
    else hi = mid;
  }
  if (hi === lo) return values[lo];
  const f = (t - time[lo]) / (time[hi] - time[lo]);
  return values[lo] + (values[hi] - values[lo]) * f;
}

export interface ProfilePoint {
  distM: number;
  elevation: number;
  /** When the car passes this point. */
  eta: number;
  /** Air temperature at that place and moment; null beyond the forecast. */
  temp: number | null;
}

/** Forecast sample points along the route with the temperature you will meet there. */
export function profilePoints(
  points: readonly ForecastPoint[],
  route: Pick<Route, 'cumDistM' | 'cumTimeS'>,
  departure: number,
  speedFactor: number,
): ProfilePoint[] {
  return sortedCopy(
    points.map((p) => {
      const eta = departure + timeAtDist(route, p.distM) / speedFactor;
      return { distM: p.distM, elevation: p.elevation, eta, temp: seriesAt(p.hourly.time, p.hourly.temp, eta) };
    }),
    (a, b) => a.distM - b.distM,
  );
}

export type { HourlySeries };

/* ------------------------------------------------------------------ */
/* Fuel and sharing                                                    */
/* ------------------------------------------------------------------ */

export function stationName(f: FuelStation): string {
  return f.name?.trim() || f.brand?.trim() || 'Нэргүй станц';
}

/** Names that say nothing beyond "a fuel station". */
const GENERIC_FUEL = /^(штс|шатахуун түгээх станц|шатахуун|нэргүй станц)\s*\d*$/i;

/**
 * The distinct station names of a group, generic ones left out, at most
 * `max` of them: «Петровис, Шунхлай, МТ гэх мэт».
 */
export function brandList(labels: readonly string[], max = 4): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of labels) {
    const l = raw.trim();
    const key = l.toLowerCase();
    if (!l || GENERIC_FUEL.test(l) || seen.has(key)) continue;
    seen.add(key);
    out.push(l);
  }
  if (out.length <= max) return out.join(', ');
  return `${out.slice(0, max).join(', ')} гэх мэт`;
}

/** Stations on the route grouped where they cluster (a town has several). */
export function fuelClusters(fuel: readonly AlongItem<FuelStation>[]): AlongItem<FuelStation>[][] {
  const sorted = sortedCopy(fuel, (a, b) => a.distM - b.distM);
  const out: AlongItem<FuelStation>[][] = [];
  for (const f of sorted) {
    const last = out[out.length - 1];
    if (last && f.distM - last[0].distM <= FUEL_GROUP_M) last.push(f);
    else out.push([f]);
  }
  return out;
}

export interface ShareInput {
  fromLabel: string;
  toLabel: string;
  plan: TripPlan;
  distanceM: number;
  forecastLoaded: boolean;
  url: string;
}

/** Plain-text summary for the share sheet. Absolute dates: it may be read on another day. */
export function shareText(s: ShareInput): string {
  const { plan } = s;
  const lines = [
    `${s.fromLabel} — ${s.toLabel}`,
    `Гарах: ${formatDate(plan.departure)}, ${formatTime(plan.departure)}`,
    `Хүрэх: ${formatDate(plan.arrival)}, ${formatTime(plan.arrival)}`,
    `${formatDistance(s.distanceM)}, замд ${formatDuration(plan.durationS)}`,
  ];
  if (s.forecastLoaded) {
    const ranked = rankSpans(plan.spans);
    if (ranked.length === 0) lines.push('Урьдчилсан мэдээгээр онцгой анхаарах цаг агаар алга.');
    for (const sp of ranked.slice(0, 3)) lines.push(`${describeSpan(sp)} (${formatKmRange(sp.fromDistM, sp.toDistM)})`);
    if (plan.minTemp !== null) lines.push(`Хамгийн хүйтэн ${formatTemp(plan.minTemp)}`);
    if (plan.maxGust !== null && plan.maxGust >= 10) lines.push(`Салхи ширүүсэхдээ ${formatWind(plan.maxGust)}`);
  }
  if (plan.darkS >= 60) lines.push(`Харанхуйд ${formatDuration(plan.darkS)}`);
  lines.push('Цагийг Улаанбаатарын цагаар бичсэн.');
  if (s.url) lines.push(s.url);
  return lines.join('\n');
}
