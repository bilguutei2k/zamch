/**
 * The summary's share of the result helpers: forecast coverage, the
 * headline, conditions, surfaces, darkness and the paved comparison. Pure,
 * unit-tested through logic.ts, which re-exports all of it.
 *
 * Kept apart from logic.ts because the summary is in the first paint: a
 * module shared by the main bundle and the lazy results chunk is bundled
 * whole into the main one, so the results-only helpers live in logic.ts.
 */

import type {
  Conditions,
  Forecast,
  HazardKind,
  HazardSpan,
  Route,
  Surface,
  TripPlan,
} from '../../../contracts';
import { HAZARD_ORDER } from '../../../forecast';
import {
  NBSP,
  capitalize,
  formatDistance,
  formatDuration,
  formatInt,
  formatKmRange,
  formatSnow,
  formatTemp,
  formatVisibility,
  formatWind,
  hazardName,
  hazardNameLower,
  hazardPeak,
  shownSpan,
  weatherText,
  windFrom,
} from '../../../lib/format';
import { sortedCopy } from '../../../ui/sort';
import { lowerFirst, timeRangeText, whenInline } from './when';

/** A hazard kind's place in HAZARD_ORDER (unknown kinds last). */
export const hazardOrder = (k: HazardKind) => {
  const i = HAZARD_ORDER.indexOf(k);
  return i < 0 ? HAZARD_ORDER.length : i;
};

/* ------------------------------------------------------------------ */
/* Forecast coverage                                                   */
/* ------------------------------------------------------------------ */

/** First and last hour that every forecast point covers. */
export function forecastWindow(f: Pick<Forecast, 'points' | 'horizon'>): { t0: number; t1: number } {
  let t0 = -Infinity;
  let t1 = f.horizon;
  for (const p of f.points) {
    const tm = p.hourly.time;
    if (tm.length === 0) continue;
    t0 = Math.max(t0, tm[0]);
    t1 = Math.min(t1, tm[tm.length - 1]);
  }
  return { t0, t1 };
}

/** Distance reached after `nominalS` seconds of nominal driving (inverse of cumTimeS). */
export function distAtNominal(route: Pick<Route, 'cumDistM' | 'cumTimeS'>, nominalS: number): number {
  const { cumDistM: d, cumTimeS: t } = route;
  const n = t.length;
  if (n === 0) return 0;
  if (nominalS <= t[0]) return d[0];
  if (nominalS >= t[n - 1]) return d[n - 1];
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (t[mid] <= nominalS) lo = mid;
    else hi = mid;
  }
  const span = t[hi] - t[lo];
  const f = span > 0 ? (nominalS - t[lo]) / span : 0;
  return d[lo] + (d[hi] - d[lo]) * f;
}

export interface Coverage {
  /**
   * full: the whole trip lies inside the forecast; partial: part of it;
   * none: no part of it (departure long past, or after the last forecast
   * hour); unknown: no forecast loaded.
   */
  state: 'full' | 'partial' | 'none' | 'unknown';
  /** The covered stretch, metres along the route (meaningful for partial). */
  fromM: number;
  toM: number;
  totalM: number;
  /** Part of the trip lies before the first forecast hour (a past departure). */
  before: boolean;
  /** Part of the trip lies after the last forecast hour. */
  after: boolean;
  /** Last forecast hour, when there is a forecast. */
  until: number | null;
}

export function coverage(
  plan: Pick<TripPlan, 'departure' | 'arrival' | 'speedFactor' | 'coveredByForecast'>,
  route: Pick<Route, 'cumDistM' | 'cumTimeS'>,
  forecast: Pick<Forecast, 'points' | 'horizon'> | null,
): Coverage {
  const n = route.cumDistM.length;
  const totalM = n ? route.cumDistM[n - 1] : 0;
  if (!forecast || forecast.points.length === 0) {
    return { state: 'unknown', fromM: 0, toM: 0, totalM, before: false, after: false, until: null };
  }
  const { t0, t1 } = forecastWindow(forecast);
  if (plan.coveredByForecast) {
    return { state: 'full', fromM: 0, toM: totalM, totalM, before: false, after: false, until: t1 };
  }
  const before = plan.departure < t0;
  const after = plan.arrival > t1;
  if (plan.arrival < t0 || plan.departure > t1) {
    return { state: 'none', fromM: 0, toM: 0, totalM, before, after, until: t1 };
  }
  const nominal = (t: number) => (t - plan.departure) * plan.speedFactor;
  const fromM = before ? distAtNominal(route, nominal(t0)) : 0;
  const toM = after ? distAtNominal(route, nominal(t1)) : totalM;
  if (toM - fromM < 1000) return { state: 'none', fromM: 0, toM: 0, totalM, before, after, until: t1 };
  return { state: 'partial', fromM, toM, totalM, before, after, until: t1 };
}

/* ------------------------------------------------------------------ */
/* Hazards: ranking, merging, the headline                             */
/* ------------------------------------------------------------------ */

/** Weather spans (darkness excluded), most serious first: severe, then kind, then longest. */
export function rankSpans(spans: readonly HazardSpan[]): HazardSpan[] {
  return sortedCopy(
    spans.filter((s) => s.kind !== 'dark'),
    (a, b) =>
      Number(b.severe) - Number(a.severe) ||
      hazardOrder(a.kind) - hazardOrder(b.kind) ||
      b.toTime - b.fromTime - (a.toTime - a.fromTime),
  );
}

/** The most extreme peak of several spans of one kind (lowest for cold and visibility). */
function extremePeak(kind: HazardKind, spans: readonly HazardSpan[]): number | undefined {
  const peaks = spans.map((s) => s.peak).filter((p): p is number => typeof p === 'number' && Number.isFinite(p));
  if (peaks.length === 0) return undefined;
  return kind === 'cold' || kind === 'visibility' ? Math.min(...peaks) : Math.max(...peaks);
}

/** Several spans of one kind as one stretch; `pieces` says how many there were. */
export interface MergedSpan extends HazardSpan {
  pieces: number;
}

/**
 * Spans of the same kind joined when the gap between them is at most
 * `maxGapM` (Infinity: one stretch per kind). Sorted by distance.
 */
export function mergeSpans(spans: readonly HazardSpan[], maxGapM = Infinity): MergedSpan[] {
  const out: MergedSpan[] = [];
  const byKind = new Map<HazardKind, HazardSpan[]>();
  for (const s of sortedCopy(spans, (a, b) => a.fromDistM - b.fromDistM)) {
    const list = byKind.get(s.kind) ?? [];
    list.push(s);
    byKind.set(s.kind, list);
  }
  for (const [kind, list] of byKind) {
    let cur: MergedSpan | null = null;
    let members: HazardSpan[] = [];
    const close = () => {
      if (!cur) return;
      const peak = extremePeak(kind, members);
      if (peak === undefined) delete cur.peak;
      else cur.peak = peak;
      out.push(cur);
    };
    for (const s of list) {
      if (cur && s.fromDistM - cur.toDistM <= maxGapM) {
        cur.toDistM = Math.max(cur.toDistM, s.toDistM);
        cur.toTime = Math.max(cur.toTime, s.toTime);
        cur.severe ||= s.severe;
        cur.pieces++;
        members.push(s);
      } else {
        close();
        cur = { ...s, pieces: 1 };
        members = [s];
      }
    }
    close();
  }
  return sortedCopy(out, (a, b) => a.fromDistM - b.fromDistM || hazardOrder(a.kind) - hazardOrder(b.kind));
}

/**
 * «Их хүйтэн: 75–105 км, 08:00–09:00, −31° хүртэл.»
 * «Их хүйтэн: 15–273 км-ийн хооронд үе үе, 06:12–09:53, −31° хүртэл.»
 */
export function stretchSentence(s: MergedSpan, departure: number, now: number): string {
  const range = s.pieces > 1 ? `${formatKmRange(s.fromDistM, s.toDistM)}-ийн хооронд үе үе` : formatKmRange(s.fromDistM, s.toDistM);
  const parts = [range, timeRangeText(s.fromTime, s.toTime, departure, now)];
  const peak = hazardPeak(s.kind, s.peak);
  if (peak) parts.push(peak);
  return `${hazardName(s.kind, s.severe)}: ${parts.join(', ')}.`;
}

export interface Headline {
  text: string;
  /** Other kinds of weather hazard on the trip, for a second line. */
  also: string | null;
  /** What part of the trip the forecast does not cover; null when it covers all of it. */
  coverage: string | null;
  /** unknown: the forecast says nothing about this trip; the text says why. */
  tone: 'severe' | 'caution' | 'cold' | 'none' | 'unknown';
}

/** «Сүүлийн 364 км-ийг (412–776 км) урьдчилсан мэдээ хамрахгүй.» */
export function coverageSentence(c: Coverage, now: number): string | null {
  if (c.state !== 'partial') return null;
  const parts: string[] = [];
  if (c.before) {
    parts.push(`Эхний ${formatDistance(c.fromM)}-ийг (${formatKmRange(0, c.fromM)}) урьдчилсан мэдээ хамрахгүй: гарах цаг өнгөрсөн.`);
  }
  if (c.after) {
    const rest = c.totalM - c.toM;
    const until = c.until !== null ? ` Урьдчилсан мэдээ ${whenInline(c.until, now, true)} хүртэл хамардаг.` : '';
    parts.push(`Сүүлийн ${formatDistance(rest)}-ийг (${formatKmRange(c.toM, c.totalM)}) урьдчилсан мэдээ хамрахгүй.${until}`);
  }
  return parts.join(' ');
}

/** The covered stretch as a phrase: «эхний 412 км», «сүүлийн 300 км», «120–412 км». */
function coveredPart(c: Coverage): string {
  if (!c.before) return `эхний ${formatDistance(c.toM)}`;
  if (!c.after) return `сүүлийн ${formatDistance(c.totalM - c.fromM)}`;
  return formatKmRange(c.fromM, c.toM);
}

/** The summary's (and the shared text's) line when the forecast finds nothing on a trip it covers. */
export const ALL_CLEAR = 'Урьдчилсан мэдээгээр замд цаг агаарын хувьд анхаарах зүйл байхгүй.';

/**
 * The one line naming the most serious thing on the trip, honest about what
 * the forecast covers. Several stretches of the same kind are one range.
 */
export function headline(plan: TripPlan, cov: Coverage, now: number): Headline {
  if (cov.state === 'none') {
    const text = cov.before
      ? 'Гарах цаг өнгөрсөн тул энэ аяллыг урьдчилсан мэдээ хамрахгүй. Цаг агаарыг харуулах боломжгүй.'
      : `Урьдчилсан мэдээ ${whenInline(cov.until ?? plan.departure, now, true)} хүртэл л хамардаг тул энэ аяллын цаг агаарыг харуулах боломжгүй.`;
    return { text, also: null, coverage: null, tone: 'unknown' };
  }
  const covLine = coverageSentence(cov, now);
  const ranked = rankSpans(plan.spans);
  if (ranked.length === 0) {
    const text =
      cov.state === 'partial'
        ? `Урьдчилсан мэдээ хамрах ${coveredPart(cov)}-т цаг агаарын хувьд анхаарах зүйл байхгүй.`
        : ALL_CLEAR;
    return { text, also: null, coverage: covLine, tone: 'none' };
  }
  const merged = mergeSpans(ranked);
  const top = ranked[0];
  const topStretch = merged.find((m) => m.kind === top.kind)!;
  const otherKinds: string[] = [];
  for (const s of ranked) {
    if (s.kind === top.kind) continue;
    const name = hazardNameLower(s.kind, s.severe);
    if (!otherKinds.includes(name)) otherKinds.push(name);
  }
  return {
    text: stretchSentence(topStretch, plan.departure, now),
    also: otherKinds.length ? `Мөн замд ${otherKinds.join(', ')} тохиолдоно.` : null,
    coverage: covLine,
    tone: top.severe ? 'severe' : top.kind === 'cold' ? 'cold' : 'caution',
  };
}

/** Gusts are worth naming in the summary from this speed. */
export const SUMMARY_GUST_MS = 10;
/** «ширүүсэхдээ N м/с» is used only for gusts this strong (as weather forecasts do). */
export const GUST_WORDING_MS = 12;
/** Below this the wind is written as «салхигүй». */
export const CALM_MS = 1;
/** The wind direction is worth naming from this speed. */
export const WIND_DIRECTION_MS = 3;

/** «салхигүй», «салхи 2 м/с», «салхи баруунаас 8 м/с, ширүүсэхдээ 15 м/с». */
export function windText(wind: number, gust: number, dir: number): string {
  const strongGust = gust >= GUST_WORDING_MS;
  if (wind < CALM_MS) return strongGust ? `салхи ширүүсэхдээ ${formatWind(gust)}` : 'салхигүй';
  const base = wind >= WIND_DIRECTION_MS ? `салхи ${windFrom(dir)} ${formatWind(wind)}` : `салхи ${formatWind(wind)}`;
  return strongGust ? `${base}, ширүүсэхдээ ${formatWind(gust)}` : base;
}

/** Feels-like is worth a word only when it differs this much from the air temperature. */
export const FEELS_DIFF = 3;
/** Visibility is named below this. */
export const VISIBILITY_NOTE_M = 5000;

const feelsShown = (c: Conditions) => Math.abs(Math.round(c.feels) - Math.round(c.temp)) >= FEELS_DIFF;
const snowShown = (c: Conditions) => c.snowfall >= 0.1;
const visibilityShown = (c: Conditions) => c.visibility !== null && c.visibility < VISIBILITY_NOTE_M;

/**
 * The weather at a place and moment after its temperature, one fact each:
 * «үүлэрхэг», «мэдрэгдэх нь −32°», «салхигүй», «цагт 2 см цас», «үзэгдэх орчин 300 м».
 */
export function conditionsFacts(c: Conditions): string[] {
  const parts = [lowerFirst(weatherText(c.code))];
  if (feelsShown(c)) parts.push(`мэдрэгдэх нь ${formatTemp(c.feels)}`);
  parts.push(windText(c.wind, c.gust, c.windDir));
  if (snowShown(c)) parts.push(`цагт ${formatSnow(c.snowfall)} цас`);
  if (visibilityShown(c)) parts.push(`үзэгдэх орчин ${formatVisibility(c.visibility!)}`);
  return parts;
}

/**
 * The whole weather line as plain text, worded as in the timeline:
 * «−26° · үүлэрхэг · мэдрэгдэх нь −30° · салхигүй». For the map's stop popover.
 */
export function conditionsLine(c: Conditions): string {
  return [formatTemp(c.temp), ...conditionsFacts(c)].join(' · ');
}

/** A wind chill (feels-like below the air) this much stronger or weaker than the last line shown is news, °C. */
export const WX_CHILL_STEP = 3;
/** So is a wind this much stronger or weaker, m/s, once either is at least WX_WIND_NEWS_MS. */
export const WX_WIND_STEP = 3;
export const WX_WIND_NEWS_MS = 5;

/** Clear and mostly clear read the same on the road; so do partly cloudy and overcast. */
function skyClass(code: number): string {
  if (code <= 1) return 'clear';
  if (code <= 3) return 'cloud';
  return weatherText(code);
}

const weatherHazards = (c: Conditions) =>
  c.hazards
    .filter((h) => h.kind !== 'dark')
    .map((h) => `${h.kind}${h.severe ? '!' : ''}`)
    .join(',');

const chill = (c: Conditions) => Math.round(c.feels) - Math.round(c.temp);

/**
 * Whether the weather at `next` is worth a whole line after the line last
 * shown (`shown`). Every full row prints its temperature, so a warmer or
 * colder place is seen without it; the line returns for a different sky, a
 * wind chill that starts, ends or changes by WX_CHILL_STEP, a wind that
 * picks up or drops (light winds left out), strong gusts, snow, poor
 * visibility, or a weather hazard that starts or ends. Darkness has rows of
 * its own.
 */
export function conditionsChanged(shown: Conditions, next: Conditions): boolean {
  if (skyClass(next.code) !== skyClass(shown.code)) return true;
  if (feelsShown(next) !== feelsShown(shown)) return true;
  if (feelsShown(next) && Math.abs(chill(next) - chill(shown)) >= WX_CHILL_STEP) return true;
  const windier = Math.max(next.wind, shown.wind) >= WX_WIND_NEWS_MS;
  if (windier && Math.abs(next.wind - shown.wind) >= WX_WIND_STEP) return true;
  if ((next.gust >= GUST_WORDING_MS) !== (shown.gust >= GUST_WORDING_MS)) return true;
  if (snowShown(next) !== snowShown(shown) || visibilityShown(next) !== visibilityShown(shown)) return true;
  return weatherHazards(next) !== weatherHazards(shown);
}

/**
 * The length of a stretch as the difference of its ends as printed, so
 * «572–666 км» is «94 км» and never «95 км»; under a kilometre in metres.
 */
export function stretchLength(fromM: number, toM: number): string {
  const km = Math.round(Math.max(0, toM) / 1000) - Math.round(Math.max(0, fromM) / 1000);
  if (km >= 1) return `${formatInt(km)} км`;
  return formatDistance(Math.max(0, toM - fromM));
}

/**
 * Whole kilometres that add up to a printed total (largest remainder): each
 * part gets its whole kilometres, and what is left of the total goes, one
 * kilometre each, to the parts with the largest fractions. A part of at least
 * half a kilometre never prints as 0. So «хатуу хучилт 746 км», «хучилт
 * тодорхойгүй 30 км» under «776 км», never 747 + 30.
 */
export function apportionKm(partsM: readonly number[], totalM: number): number[] {
  const total = Math.round(Math.max(0, totalM) / 1000);
  const exact = partsM.map((m) => Math.max(0, m) / 1000);
  const out = exact.map((x) => Math.floor(x));
  let left = total - out.reduce((a, b) => a + b, 0);
  const byFraction = sortedCopy(
    exact.map((_, i) => i),
    (i, j) => exact[j] - out[j] - (exact[i] - out[i]) || exact[j] - exact[i],
  );
  for (let k = 0; left > 0 && byFraction.length > 0; k++, left--) out[byFraction[k % byFraction.length]]++;
  for (let i = 0; i < out.length; i++) {
    if (out[i] > 0 || exact[i] < 0.5) continue;
    const donor = out.indexOf(Math.max(...out));
    if (out[donor] <= 1) break;
    out[donor]--;
    out[i] = 1;
  }
  return out;
}

/** A surface the summary lists, with its length as printed. */
export interface SurfaceShare {
  surface: Surface;
  /** «747 км», or «600 м» on a trip under a kilometre. */
  text: string;
  /** Whole kilometres as printed; null on a trip under a kilometre. */
  km: number | null;
}

/** The surfaces worth listing (SURFACE_MIN_M), their printed lengths adding up to the printed distance. */
export function surfaceShares(route: Pick<Route, 'surfaceM' | 'distanceM'>, present: readonly Surface[]): SurfaceShare[] {
  if (route.distanceM < 1000) {
    return present.map((surface) => ({ surface, text: formatDistance(route.surfaceM[surface]), km: null }));
  }
  const km = apportionKm(
    present.map((k) => route.surfaceM[k]),
    route.distanceM,
  );
  return present.map((surface, i) => ({ surface, text: `${formatInt(km[i])}${NBSP}км`, km: km[i] }));
}

/**
 * Driving in the dark as the page prints it: the stretches of darkness added
 * up as the differences of their printed times, so «Харанхуйд 14 цаг 25 мин»
 * matches «18:05 – маргааш 08:30» in the strip and the timeline.
 */
export function shownDarkS(plan: Pick<TripPlan, 'spans' | 'darkS'>): number {
  const dark = plan.spans.filter((s) => s.kind === 'dark');
  if (dark.length === 0) return plan.darkS;
  return dark.reduce((sum, s) => sum + shownSpan(s.fromTime, s.toTime), 0);
}

/**
 * «Хамгийн хүйтэн −31°, салхи ширүүсэхдээ 12 м/с.» under the headline, which
 * already says it is the road («замд»), so the line fits one phone line;
 * «Урьдчилсан мэдээ хамрах хэсэгт хамгийн хүйтэн …» when the forecast covers
 * part of the trip. Null when there is nothing to say.
 */
export function extremesLine(plan: Pick<TripPlan, 'minTemp' | 'maxGust'>, cov: Coverage): string | null {
  const parts: string[] = [];
  if (plan.minTemp !== null) parts.push(`хамгийн хүйтэн ${formatTemp(plan.minTemp)}`);
  if (plan.maxGust !== null && plan.maxGust >= SUMMARY_GUST_MS) parts.push(`салхи ширүүсэхдээ ${formatWind(plan.maxGust)}`);
  if (parts.length === 0 || cov.state === 'none' || cov.state === 'unknown') return null;
  const text = parts.join(', ');
  return cov.state === 'partial' ? `Урьдчилсан мэдээ хамрах хэсэгт ${text}.` : `${capitalize(text)}.`;
}

/** From this nonstop driving time the timeline says the times leave out rest stops (the summary says it from LONG_TRIP_S). */
export const REST_NOTE_S = 12 * 3600;

/* ------------------------------------------------------------------ */
/* Paved profile                                                       */
/* ------------------------------------------------------------------ */

/** Whole kilometres, as the summary prints a distance. */
const wholeKm = (m: number) => Math.round(m / 1000);

/** Closer than this, the paved route and the fastest one are the same road. */
const SAME_ROUTE_M = 500;
const SAME_ROUTE_S = 60;

/** The fastest route, as far as the paved comparison needs it. */
export interface FastestRoute {
  distanceM: number;
  durationS: number;
  surfaceM: Route['surfaceM'];
}

/**
 * «Хамгийн хурдан замаас 38 км урт, 25 мин удаан. Хатуу хучилттай хэсэг нь 120 км илүү.»,
 * or that the two coincide, so the paved choice never looks like a control that did nothing.
 * The second sentence says what the detour buys: more paved road, or else less dirt road.
 */
export function pavedComparison(
  route: Pick<Route, 'distanceM' | 'durationS' | 'surfaceM'>,
  fastest: FastestRoute,
  speedFactor: number,
): string {
  // Differences of the numbers as the summary prints them (whole km, whole minutes),
  // so «944 км» against «942 км» never reads as 3 km.
  const min = (s: number) => Math.round(s / speedFactor / 60);
  const dM = Math.abs(route.distanceM - fastest.distanceM) < SAME_ROUTE_M ? 0 : (wholeKm(route.distanceM) - wholeKm(fastest.distanceM)) * 1000;
  const dS = (min(route.durationS) - min(fastest.durationS)) * 60;
  const parts: string[] = [];
  if (dM !== 0) parts.push(`${formatDistance(Math.abs(dM))} ${dM > 0 ? 'урт' : 'богино'}`);
  // The fastest route is never slower; a negative difference is rounding, not news.
  if (dS >= SAME_ROUTE_S) parts.push(`${formatDuration(dS)} удаан`);
  if (parts.length === 0) return 'Энэ чиглэлд хамгийн хурдан зам, хатуу хучилттай зам хоёр давхцаж байна.';
  const morePaved = route.surfaceM.paved - fastest.surfaceM.paved;
  const lessDirt = fastest.surfaceM.unpaved - route.surfaceM.unpaved;
  const gain =
    morePaved >= 1000
      ? ` Хатуу хучилттай хэсэг нь ${formatDistance(morePaved)} илүү.`
      : lessDirt >= 1000
        ? ` Шороон зам нь ${formatDistance(lessDirt)} бага.`
        : '';
  return `Хамгийн хурдан замаас ${parts.join(', ')}.${gain}`;
}

/** `needle` appears in `text` as a whole number (not as the tail of a longer one: «−3°» in «−31°»). */
export function namesNumber(text: string, needle: string): boolean {
  let i = text.indexOf(needle);
  while (i >= 0) {
    if (i === 0 || !/\d/.test(text.charAt(i - 1))) return true;
    i = text.indexOf(needle, i + 1);
  }
  return false;
}
