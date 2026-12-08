/**
 * Pure helpers that turn a TripPlan, ranking and forecast into what the
 * result sections print. No DOM, unit-tested.
 */

import type {
  AlongItem,
  Conditions,
  DepartureOption,
  Forecast,
  ForecastPoint,
  FuelStation,
  HazardKind,
  HazardSpan,
  HourlySeries,
  Place,
  PlaceKind,
  Route,
  TimelineStop,
  TripPlan,
} from '../../../contracts';
import { DEPARTURE_SCORE, HAZARD_ORDER, LONG_TRIP_S, STOP_MAX_OFFSET_M, isNightStart } from '../../../forecast';
import {
  EN_DASH,
  capitalize,
  formatDate,
  formatDistance,
  formatDuration,
  formatCoord,
  formatInt,
  formatKmRange,
  formatSnow,
  formatTemp,
  formatTime,
  formatVisibility,
  formatWind,
  hazardDuring,
  hazardName,
  hazardNameLower,
  hazardPeak,
  snapNote,
  weatherText,
  windFrom,
} from '../../../lib/format';
import { distanceM } from '../../../lib/geo';
import { localParts, startOfLocalDay } from '../../../lib/time';
import { timeAtDist } from '../../../map/geometry';
import { sortedCopy } from '../../../ui/sort';
import { MY_POSITION } from '../copy';
import { dayName, etaText, lowerFirst, timeRangeText, whenInline, whenText } from './when';

const pad = (n: number) => (n < 10 ? `0${n}` : String(n));

const order = (k: HazardKind) => {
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
      order(a.kind) - order(b.kind) ||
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
  return sortedCopy(out, (a, b) => a.fromDistM - b.fromDistM || order(a.kind) - order(b.kind));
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
        ? `Урьдчилсан мэдээ хамрах ${coveredPart(cov)}-т онцгой анхаарах цаг агаар байхгүй.`
        : 'Урьдчилсан мэдээгээр замд онцгой анхаарах цаг агаар байхгүй.';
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
    also: otherKinds.length ? `Мөн ${otherKinds.join(', ')}.` : null,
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
 * «үүлэрхэг», «мэдрэгдэх −32°», «салхигүй», «цагт 2 см цас», «үзэгдэх орчин 300 м».
 */
export function conditionsFacts(c: Conditions): string[] {
  const parts = [lowerFirst(weatherText(c.code))];
  if (feelsShown(c)) parts.push(`мэдрэгдэх ${formatTemp(c.feels)}`);
  parts.push(windText(c.wind, c.gust, c.windDir));
  if (snowShown(c)) parts.push(`цагт ${formatSnow(c.snowfall)} цас`);
  if (visibilityShown(c)) parts.push(`үзэгдэх орчин ${formatVisibility(c.visibility!)}`);
  return parts;
}

/**
 * The whole weather line as plain text, worded as in the timeline:
 * «−26° · үүлэрхэг · мэдрэгдэх −30° · салхигүй». For the map's stop popover.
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

/** «Замд хамгийн хүйтэн −31°, салхи ширүүсэхдээ 12 м/с.» or null. */
export function extremesLine(plan: Pick<TripPlan, 'minTemp' | 'maxGust'>, cov: Coverage): string | null {
  const parts: string[] = [];
  if (plan.minTemp !== null) parts.push(`хамгийн хүйтэн ${formatTemp(plan.minTemp)}`);
  if (plan.maxGust !== null && plan.maxGust >= SUMMARY_GUST_MS) parts.push(`салхи ширүүсэхдээ ${formatWind(plan.maxGust)}`);
  if (parts.length === 0 || cov.state === 'none' || cov.state === 'unknown') return null;
  const where = cov.state === 'partial' ? 'Урьдчилсан мэдээ хамрах хэсэгт' : 'Замд';
  return `${where} ${parts.join(', ')}.`;
}

/** From this nonstop driving time the summary says the times leave out rest stops. */
export const REST_NOTE_S = 12 * 3600;

/* ------------------------------------------------------------------ */
/* Departures                                                          */
/* ------------------------------------------------------------------ */

/** At least a minute, so a condition that rates a departure is never shown as «0 мин». */
const atLeastMinute = (s: number) => formatDuration(Math.max(60, s));

/**
 * One line under a departure: what that trip would meet. It names everything
 * that sets the departure's level (a severe condition, the other conditions,
 * a night start, the darkness), so the rating and its reason never disagree.
 */
export function departureReason(o: DepartureOption): string {
  if (!o.covered) return 'Аяллын сүүлийн хэсгийг урьдчилсан мэдээ хамрахгүй.';
  const parts: string[] = [];
  if (o.severeS > 0) parts.push(`аюултай нөхцөлд ${atLeastMinute(o.severeS)}`);
  const kinds = sortedCopy(
    (Object.keys(o.hazardS) as HazardKind[]).filter((k) => k !== 'dark' && (o.hazardS[k] ?? 0) > 0),
    (a, b) => order(a) - order(b),
  );
  for (const k of kinds.slice(0, 2)) parts.push(`${hazardDuring(k)} ${atLeastMinute(o.hazardS[k]!)}`);
  if (kinds.length === 0 && o.severeS <= 0) parts.push('анхаарах цаг агаар байхгүй');
  if (isNightStart(o.departure)) parts.push('шөнө гарна');
  parts.push(o.darkS >= 60 ? `харанхуйд ${formatDuration(o.darkS)}` : 'харанхуйд явахгүй');
  if (o.minTemp !== null) parts.push(`хамгийн хүйтэн ${formatTemp(o.minTemp)}`);
  return `${capitalize(parts.join(', '))}.`;
}

export type Level = 0 | 1 | 2;

/** Rating words for the three steps, best first. */
export const LEVEL_WORDS: Record<Level, string> = { 0: 'тохиромжтой', 1: 'дунд зэрэг', 2: 'тохиромжгүй' };
export const UNCOVERED_WORD = 'урьдчилсан мэдээ хамрахгүй';

/**
 * The absolute rating of a departure (DepartureOption.level, set by the
 * ranking); null when the forecast does not cover the trip. Options built
 * without a level get the same rule from their own numbers: a severe
 * condition → 2; any other condition, a night start, or (trips up to
 * LONG_TRIP_S) more than half of the driving in the dark → 1; else 0.
 */
export function optionLevel(o: DepartureOption): Level | null {
  if (!o.covered) return null;
  if (o.level !== undefined) return o.level;
  if (o.severeS > 0) return 2;
  const durationS = o.arrival - o.departure;
  const other = (Object.keys(o.hazardS) as HazardKind[]).some((k) => k !== 'dark' && (o.hazardS[k] ?? 0) > 0);
  if (other || isNightStart(o.departure)) return 1;
  if (durationS <= LONG_TRIP_S && o.darkS > durationS / 2) return 1;
  return 0;
}

/** The rating of one option in words: «тохиромжтой», «дунд зэрэг», «тохиромжгүй», or not covered. */
export function ratingWord(o: DepartureOption): string {
  const l = optionLevel(o);
  return l === null ? UNCOVERED_WORD : LEVEL_WORDS[l];
}

/** The line above the numbered list: honest about the rating when no hour is «тохиромжтой». */
export function bestCaption(best: readonly DepartureOption[]): string {
  const n = best.length;
  if (optionLevel(best[0]) === 0) {
    return n === 1 ? 'Ойрын өдрүүдэд гарахад хамгийн тохиромжтой цаг:' : `Ойрын өдрүүдэд гарахад хамгийн тохиромжтой ${n} хувилбар:`;
  }
  return n === 1
    ? 'Ойрын өдрүүдэд тохиромжтой цаг алга. Харьцангуй дээр нь:'
    : `Ойрын өдрүүдэд тохиромжтой цаг алга. Харьцангуй дээр ${n} хувилбар:`;
}

/** The rule behind the three steps, in words, under the grid. Darkness counts only up to LONG_TRIP_S. */
export function levelRule(durationS: number): string {
  const night = `шөнийн ${pad(DEPARTURE_SCORE.nightFromHour)}:00${EN_DASH}${pad(DEPARTURE_SCORE.nightToHour)}:00 цагийн хооронд гарах`;
  const middle =
    durationS > LONG_TRIP_S
      ? `Анхаарах нөхцөл таарах, эсвэл ${night} бол дунд зэрэг.`
      : `Анхаарах нөхцөл таарах, ${night}, эсвэл замын талаас илүүг харанхуйд явах бол дунд зэрэг.`;
  return `Замд аюултай нөхцөл таарвал тохиромжгүй. ${middle} Бусад үед тохиромжтой.`;
}

/**
 * The accessible name of a grid cell (and the departure's full description):
 * «Маргааш 08:00. Тохиромжтой. Маргааш 18:38 цагт хүрнэ. Анхаарах цаг агаар байхгүй, харанхуйд 43 мин.»,
 * «Пүрэв 08:00. … Пүрэв гарагийн 02:10 цагт хүрнэ. …»
 * A departure from the numbered list says its place in it.
 */
export function describeOption(o: DepartureOption, now: number, rank?: number): string {
  const listed = rank ? ` Дээрх жагсаалтын ${rank}-р хувилбар.` : '';
  // Inside the sentence a weekday takes «гарагийн», so «Даваа» is never read as a pass.
  return `${whenText(o.departure, now)}. ${capitalize(ratingWord(o))}.${listed} ${capitalize(whenInline(o.arrival, now, true))} цагт хүрнэ. ${departureReason(o)}`;
}

/** «хүрэх 18:38», «хүрэх маргааш 02:10» («Хүрэх …» with `capital`). */
export function arrivalShort(o: DepartureOption, now: number, capital = false): string {
  return `${capital ? 'Хүрэх' : 'хүрэх'} ${etaText(o.arrival, o.departure, now)}`;
}

export interface GridDay {
  dayStart: number;
  cells: (DepartureOption | null)[];
}

/** Options laid out as Ulaanbaatar days (rows) × hours 0–23; days with no covered option are left out. */
export function departureGrid(options: readonly DepartureOption[]): GridDay[] {
  if (options.length === 0) return [];
  const byDay = new Map<number, GridDay>();
  for (const o of options) {
    const d = startOfLocalDay(o.departure);
    let day = byDay.get(d);
    if (!day) {
      day = { dayStart: d, cells: Array.from({ length: 24 }, (): DepartureOption | null => null) };
      byDay.set(d, day);
    }
    const hour = localParts(o.departure).hour;
    if (hour >= 0 && hour < 24) day.cells[hour] = o;
  }
  return sortedCopy([...byDay.values()], (a, b) => a.dayStart - b.dayStart).filter((d) =>
    d.cells.some((c) => c !== null && c.covered),
  );
}

/** Row label of the grid: «Өнөөдөр», «Маргааш», then the weekday. */
export function gridDayLabel(dayStart: number, now: number): string {
  return dayName(dayStart + 12 * 3600, now);
}

/* ------------------------------------------------------------------ */
/* Trip stops as the results show them                                 */
/* ------------------------------------------------------------------ */

type SettlementKind = Extract<PlaceKind, 'capital' | 'aimag' | 'town' | 'village'>;
const SETTLEMENT: ReadonlySet<PlaceKind> = new Set<PlaceKind>(['capital', 'aimag', 'town', 'village']);

const isSettlement = (p: Place | undefined): p is Place & { kind: SettlementKind } => !!p && SETTLEMENT.has(p.kind);

/** A settlement this close to the start (end) is the start (end) itself, not another row. */
export const ENDPOINT_FOLD_M = 2000;

/**
 * True when `s` is the settlement the trip end `e` lies in: within
 * ENDPOINT_FOLD_M of it, or named exactly like it (the end's label is the
 * settlement's name when the point is inside it) and within that
 * settlement's own size along the road (FUEL_HOST_M).
 */
function isEndpointSettlement(s: TimelineStop, e: TimelineStop): boolean {
  if (s.kind !== 'place') return false;
  const along = Math.abs(s.distM - e.distM);
  if (along <= ENDPOINT_FOLD_M) return true;
  if (!isSettlement(s.place)) return false;
  const same = (e.place && e.place.id === s.place.id) || e.label.trim() === s.place.name.trim();
  return same && along <= FUEL_HOST_M[s.place.kind];
}

/**
 * The plan's stops without fuel stations (fuel is grouped separately, see
 * fuelGroups) and with the settlement the trip starts or ends in folded into
 * that end, so the trip never starts or ends twice.
 */
export function tripStops(plan: Pick<TripPlan, 'stops'>): TimelineStop[] {
  const stops = plan.stops.filter((s) => s.kind !== 'fuel');
  if (stops.length < 2) return stops;
  const start = { ...stops[0] };
  const end = { ...stops[stops.length - 1] };
  const middle: TimelineStop[] = [];
  for (const s of stops.slice(1, -1)) {
    if (isEndpointSettlement(s, start)) {
      if (!isSettlement(start.place)) start.place = s.place;
      continue;
    }
    if (isEndpointSettlement(s, end)) {
      if (!isSettlement(end.place)) end.place = s.place;
      continue;
    }
    middle.push(s);
  }
  return [start, ...middle, end];
}

/* ------------------------------------------------------------------ */
/* Fuel: one grouping for the timeline and the Шатахуун section          */
/* ------------------------------------------------------------------ */

/**
 * How far (straight line) a station may be from a settlement on the route to
 * count as that settlement's. The capital is large; a soum centre is small.
 */
export const FUEL_HOST_M: Record<SettlementKind | 'endpoint', number> = {
  capital: 25_000,
  aimag: 10_000,
  town: 5_000,
  village: 3_000,
  endpoint: 3_000,
};
/** Stations on the open road closer together than this form one group. */
export const FUEL_CHAIN_M = 5000;
/** A group away from any route settlement is named after a settlement this close: «Их-Уул орчим». */
export const FUEL_NEAR_M = 10_000;

export interface FuelGroup {
  key: string;
  stations: AlongItem<FuelStation>[];
  fromM: number;
  toM: number;
  /** The route settlement (or trip end) the stations belong to. */
  host: TimelineStop | null;
  /** «Эрдэнэт», «Их-Уул орчим», or null on the open road far from any settlement. */
  label: string | null;
}

/** Stations the plan counts as on the route (the same set as its fuel gaps). */
export function stationsOnRoute(fuel: readonly AlongItem<FuelStation>[]): AlongItem<FuelStation>[] {
  return sortedCopy(
    fuel.filter((f) => f.offsetM <= STOP_MAX_OFFSET_M.fuel),
    (a, b) => a.distM - b.distM,
  );
}

interface HostPoint {
  stop: TimelineStop;
  lat: number;
  lon: number;
  radius: number;
}

function hostPoints(stops: readonly TimelineStop[], route: Pick<Route, 'coords'> | null): HostPoint[] {
  const out: HostPoint[] = [];
  stops.forEach((s, i) => {
    const endpoint = i === 0 || i === stops.length - 1;
    if (isSettlement(s.place)) {
      out.push({ stop: s, lat: s.place.lat, lon: s.place.lon, radius: FUEL_HOST_M[s.place.kind] });
    } else if (endpoint && route && route.coords.length >= 2) {
      const j = i === 0 ? 0 : route.coords.length - 2;
      out.push({ stop: s, lon: route.coords[j], lat: route.coords[j + 1], radius: FUEL_HOST_M.endpoint });
    }
  });
  return out;
}

/** «Петровис», not «Петровис ШТС» or «Petrovis Inc»: the row already says what it is. */
export function cleanBrand(raw: string): string {
  return raw
    .replace(/["“”«»]/g, '')
    .replace(/\s+(шатахуун түгээх (станц|газар)|ШТС|ХХК|Inc\.?|LLC)$/iu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Names that say nothing beyond "a fuel station". */
const GENERIC_FUEL = /^(штс|шатахуун түгээх станц|шатахуун түгээх газар|шатахуун|нэргүй станц)\s*\d*$/iu;

/**
 * The distinct station names of a group, generic ones left out, at most
 * `max` of them: «Петровис, Шунхлай, МТ гэх мэт».
 */
export function brandList(labels: readonly string[], max = 4): string {
  const { names, more } = brandNames(labels, max);
  return more ? `${names.join(', ')} гэх мэт` : names.join(', ');
}

/** The same as brandList, as a list: at most `max` names, and whether there are more. */
export function brandNames(labels: readonly string[], max = 4): { names: string[]; more: boolean } {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of labels) {
    const l = cleanBrand(raw);
    const key = l.toLocaleLowerCase('mn');
    if (!l || GENERIC_FUEL.test(l) || seen.has(key)) continue;
    seen.add(key);
    out.push(l);
  }
  return { names: out.slice(0, max), more: out.length > max };
}

export function stationName(f: FuelStation): string {
  return f.name?.trim() || f.brand?.trim() || '';
}

/** The nearest settlement (capital, aimag centre, town, village) within maxM, straight line. */
export function nearestSettlement(places: readonly Place[], lat: number, lon: number, maxM: number): Place | null {
  let best: Place | null = null;
  let bestD = maxM;
  for (const p of places) {
    if (!SETTLEMENT.has(p.kind)) continue;
    if (Math.abs(p.lat - lat) > 0.2 || Math.abs(p.lon - lon) > 0.3) continue;
    const d = distanceM({ lat, lon }, p);
    if (d <= bestD) {
      bestD = d;
      best = p;
    }
  }
  return best;
}

/**
 * Stations on the route grouped by one rule, used by both the timeline and
 * the Шатахуун section: a station belongs to the nearest settlement stop of
 * the trip (or a trip end) within FUEL_HOST_M of it, straight line; the rest
 * are grouped where they sit within FUEL_CHAIN_M of each other and named
 * after the nearest settlement within FUEL_NEAR_M, if any.
 */
export function fuelGroups(
  fuel: readonly AlongItem<FuelStation>[],
  stops: readonly TimelineStop[],
  route: Pick<Route, 'coords'> | null,
  places: readonly Place[] | null,
): FuelGroup[] {
  const hosts = hostPoints(stops, route);
  const hosted = new Map<TimelineStop, AlongItem<FuelStation>[]>();
  const loose: AlongItem<FuelStation>[] = [];
  for (const f of stationsOnRoute(fuel)) {
    let best: HostPoint | null = null;
    let bestD = Infinity;
    for (const h of hosts) {
      // Same stretch of road too: a route that comes back near a town later does not refuel there.
      if (Math.abs(f.distM - h.stop.distM) > h.radius + 5000) continue;
      const d = distanceM(f.item, h);
      if (d <= h.radius && d < bestD) {
        bestD = d;
        best = h;
      }
    }
    if (best) {
      const list = hosted.get(best.stop) ?? [];
      list.push(f);
      hosted.set(best.stop, list);
    } else {
      loose.push(f);
    }
  }
  const groups: FuelGroup[] = [];
  for (const [stop, stations] of hosted) {
    groups.push({
      key: `h${stop.distM}:${stations[0].item.id}`,
      stations,
      fromM: stations[0].distM,
      toM: stations[stations.length - 1].distM,
      host: stop,
      label: stop.label,
    });
  }
  let chain: AlongItem<FuelStation>[] = [];
  const flush = () => {
    if (chain.length === 0) return;
    const mid = chain[Math.floor(chain.length / 2)].item;
    const near = places ? nearestSettlement(places, mid.lat, mid.lon, FUEL_NEAR_M) : null;
    groups.push({
      key: `l${chain[0].item.id}`,
      stations: chain,
      fromM: chain[0].distM,
      toM: chain[chain.length - 1].distM,
      host: null,
      label: near ? `${near.name} орчим` : null,
    });
    chain = [];
  };
  for (const f of loose) {
    if (chain.length && f.distM - chain[chain.length - 1].distM > FUEL_CHAIN_M) flush();
    chain.push(f);
  }
  flush();
  return sortedCopy(groups, (a, b) => a.fromM - b.fromM);
}

/** «5 ШТС», «1 ШТС». */
export function fuelCount(n: number): string {
  return `${n} ШТС`;
}

/** Stretches of the route without a station, longest first, from the same station set. */
export interface FuelStretch {
  fromM: number;
  toM: number;
}

export function fuelStretches(fuel: readonly AlongItem<FuelStation>[], totalM: number, minM: number): FuelStretch[] {
  const d = stationsOnRoute(fuel).map((f) => Math.min(Math.max(f.distM, 0), totalM));
  const marks = [0, ...d, totalM];
  const out: FuelStretch[] = [];
  for (let i = 1; i < marks.length; i++) {
    if (marks[i] - marks[i - 1] >= minM) out.push({ fromM: marks[i - 1], toM: marks[i] });
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Timeline rows                                                       */
/* ------------------------------------------------------------------ */

/** Weather stretches closer than this are one stretch in the timeline («үе үе»). */
export const TIMELINE_SPAN_GAP_M = 40_000;
/** From this length a stretch without fuel gets its own row. */
export const TIMELINE_FUEL_GAP_M = 100_000;
/**
 * Villages and fuel on the open road this close to the first of them share
 * one short line and its time; anything further on gets a line, and a time,
 * of its own. A line that still spans more (one long group of stations)
 * shows a time range.
 */
export const FOLD_CLUSTER_M = 5000;

/** How a full row shows the weather: the whole line, the temperature alone, or nothing (no forecast there). */
export type RowWeather = 'full' | 'temp' | null;

export type TimelineRow =
  | { type: 'day'; time: number }
  /** A full row: trip end, capital, aimag centre, town, pass. */
  | {
      type: 'stop';
      stop: TimelineStop;
      fuel: FuelGroup | null;
      /** Conditions already under way at the start (start row only). */
      active: { kind: HazardKind; severe: boolean }[];
      /** The whole weather line where it changes (and at both ends), else the temperature alone. */
      wx: RowWeather;
      /** Start and end rows: the road ends this far from the chosen place (snapNote). */
      note: string | null;
    }
  /**
   * Villages and fuel on the open road close together, in one short line:
   * the time at the first of them, and `endTime` when they spread over more
   * than FOLD_CLUSTER_M.
   */
  | {
      type: 'fold';
      villages: TimelineStop[];
      fuel: FuelGroup[];
      fromM: number;
      toM: number;
      time: number;
      endTime: number | null;
    }
  | { type: 'event'; kind: 'dusk' | 'dawn'; distM: number; time: number }
  | { type: 'hazard'; edge: 'start' | 'end'; span: MergedSpan; distM: number; time: number }
  | { type: 'coverage'; edge: 'start' | 'end'; distM: number; time: number }
  | { type: 'gap'; fromM: number; toM: number; time: number };

/** The stretch of the route a row stands for, for the link with the map. */
export function rowRange(row: TimelineRow): { fromM: number; toM?: number } | null {
  switch (row.type) {
    case 'day':
      return null;
    case 'stop':
      return { fromM: row.stop.distM };
    case 'fold':
    case 'gap':
      return row.toM - row.fromM >= 500 ? { fromM: row.fromM, toM: row.toM } : { fromM: row.fromM };
    case 'hazard':
      return { fromM: row.span.fromDistM, toM: row.span.toDistM };
    case 'event':
    case 'coverage':
      return { fromM: row.distM };
  }
}

interface Item {
  distM: number;
  time: number;
  /** Order among items at the same distance. */
  rank: number;
  /** A row of its own; absent for what folds into a compact line. */
  row?: TimelineRow;
  village?: TimelineStop;
  group?: FuelGroup;
}

export interface TimelineInput {
  plan: Pick<TripPlan, 'departure' | 'arrival' | 'spans' | 'speedFactor'>;
  stops: readonly TimelineStop[];
  groups: readonly FuelGroup[];
  fuel: readonly AlongItem<FuelStation>[];
  route: Pick<Route, 'cumDistM' | 'cumTimeS'>;
  coverage: Coverage;
  /** Route.snap: how far the road starts and ends from the chosen places. */
  snap?: { fromM: number; toM: number };
}

/** Villages fold into compact lines; the trip ends, towns, aimag centres, the capital and passes are full rows. */
export function isFullRow(stop: TimelineStop, i: number, count: number): boolean {
  if (i === 0 || i === count - 1) return true;
  return !(stop.kind === 'place' && stop.place?.kind === 'village');
}

/**
 * The timeline, condensed: the trip ends, aimag centres, towns and passes as
 * full rows, each with the whole weather line only where the weather changes
 * (else its temperature); darkness, weather stretches, the edge of the
 * forecast and long stretches without fuel as short rows where they change;
 * villages and fuel on the open road as short lines with their own times; a
 * separator when the Ulaanbaatar day changes. Times never run backwards.
 */
export function timelineRows(input: TimelineInput): TimelineRow[] {
  const { plan, stops, groups, route, coverage: cov } = input;
  const total = stops.length ? stops[stops.length - 1].distM : 0;
  const at = (d: number) => plan.departure + timeAtDist(route, d) / plan.speedFactor;
  const items: Item[] = [];
  const full = new Set<TimelineStop>(stops.filter((s, i) => isFullRow(s, i, stops.length)));
  const inRow = new Map<TimelineStop, FuelGroup>();
  for (const g of groups) if (g.host && full.has(g.host)) inRow.set(g.host, g);

  stops.forEach((stop, i) => {
    const first = i === 0;
    const last = i === stops.length - 1;
    const rank = (first ? -10 : last ? 10 : 0) + i * 1e-6;
    if (!full.has(stop)) {
      items.push({ distM: stop.distM, time: stop.eta, rank, village: stop });
      return;
    }
    const active = first
      ? mergeSpans(plan.spans)
          .filter((s) => s.fromDistM <= 1)
          .map((s) => ({ kind: s.kind, severe: s.severe }))
      : [];
    const snapM = first ? input.snap?.fromM : last ? input.snap?.toM : undefined;
    const note = snapM === undefined ? null : snapNote(stop.label, snapM);
    items.push({
      distM: stop.distM,
      time: stop.eta,
      rank,
      row: { type: 'stop', stop, fuel: inRow.get(stop) ?? null, active, wx: null, note },
    });
  });
  for (const g of groups) {
    if (g.host && full.has(g.host)) continue;
    const d = g.host ? g.host.distM : g.fromM;
    items.push({ distM: d, time: at(d), rank: 1, group: g });
  }

  const add = (distM: number, time: number, rank: number, row: TimelineRow) => items.push({ distM, time, rank, row });
  for (const s of plan.spans) {
    if (s.kind !== 'dark') continue;
    if (s.fromDistM > 1 && s.fromTime > plan.departure)
      add(s.fromDistM, s.fromTime, -1, { type: 'event', kind: 'dusk', distM: s.fromDistM, time: s.fromTime });
    if (s.toDistM < total - 1 && s.toTime < plan.arrival)
      add(s.toDistM, s.toTime, -1, { type: 'event', kind: 'dawn', distM: s.toDistM, time: s.toTime });
  }
  for (const s of mergeSpans(plan.spans.filter((x) => x.kind !== 'dark'), TIMELINE_SPAN_GAP_M)) {
    if (s.fromDistM > 1) add(s.fromDistM, s.fromTime, -1, { type: 'hazard', edge: 'start', span: s, distM: s.fromDistM, time: s.fromTime });
    if (s.toDistM < total - 1) add(s.toDistM, s.toTime, -1, { type: 'hazard', edge: 'end', span: s, distM: s.toDistM, time: s.toTime });
  }
  if (cov.state === 'partial') {
    if (cov.before) add(cov.fromM, at(cov.fromM), -2, { type: 'coverage', edge: 'start', distM: cov.fromM, time: at(cov.fromM) });
    if (cov.after) add(cov.toM, at(cov.toM), -2, { type: 'coverage', edge: 'end', distM: cov.toM, time: at(cov.toM) });
  }
  for (const g of fuelStretches(input.fuel, total, TIMELINE_FUEL_GAP_M)) {
    if (total - g.fromM < 1000) continue;
    // Said after the row that shows the last station before the stretch, and
    // at that row's moment: the station may lie before the town's centre.
    const owner = groups.find((x) => g.fromM >= x.fromM - 1 && g.fromM <= x.toM + 1);
    const anchor = Math.max(g.fromM, owner?.host?.distM ?? g.fromM);
    const time = at(anchor);
    add(anchor, time, 2, { type: 'gap', fromM: g.fromM, toM: g.toM, time });
  }

  const rows: TimelineRow[] = [];
  let lastDay = startOfLocalDay(plan.departure);
  const dayCheck = (t: number) => {
    const day = startOfLocalDay(t);
    if (day !== lastDay) {
      rows.push({ type: 'day', time: t });
      lastDay = day;
    }
  };
  let fold: Extract<TimelineRow, { type: 'fold' }> | null = null;
  for (const it of sortedCopy(items, (a, b) => a.distM - b.distM || a.rank - b.rank)) {
    if (!it.row) {
      const fromM = it.group ? Math.min(it.group.fromM, it.distM) : it.distM;
      if (!fold || it.distM - fold.fromM > FOLD_CLUSTER_M) {
        dayCheck(it.time);
        // Items come in order of distance, so the first one's time is the line's earliest.
        fold = { type: 'fold', villages: [], fuel: [], fromM, toM: fromM, time: it.time, endTime: null };
        rows.push(fold);
      }
      if (it.village) fold.villages.push(it.village);
      if (it.group) fold.fuel.push(it.group);
      fold.fromM = Math.min(fold.fromM, fromM);
      fold.toM = Math.max(fold.toM, it.group ? it.group.toM : it.distM);
      continue;
    }
    fold = null;
    dayCheck(it.time);
    rows.push(it.row);
  }

  let shown: Conditions | null = null;
  for (const r of rows) {
    if (r.type === 'fold' && r.toM - r.fromM > FOLD_CLUSTER_M) r.endTime = Math.max(r.time, at(r.toM));
    if (r.type !== 'stop') continue;
    const c = r.stop.conditions;
    if (!c) {
      shown = null;
      continue;
    }
    const end = r.stop.kind === 'start' || r.stop.kind === 'end';
    if (end || !shown || conditionsChanged(shown, c)) {
      r.wx = 'full';
      shown = c;
    } else r.wx = 'temp';
  }
  return rows;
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

export interface TempSample {
  distM: number;
  eta: number;
  temp: number | null;
}

/**
 * The temperature you meet every `stepM` along the route, the way the plan
 * computes it (nearest forecast point by distance, linear in time), so the
 * chart's coldest point is the summary's coldest point.
 */
export function tempAlong(
  points: readonly ForecastPoint[],
  route: Pick<Route, 'cumDistM' | 'cumTimeS'>,
  departure: number,
  speedFactor: number,
  window: { t0: number; t1: number } | null,
  stepM = 2000,
): TempSample[] {
  const n = route.cumDistM.length;
  if (n === 0 || points.length === 0) return [];
  const total = route.cumDistM[n - 1];
  const pts = sortedCopy(points, (a, b) => a.distM - b.distM);
  const out: TempSample[] = [];
  let j = 0;
  const steps = Math.max(1, Math.ceil(total / stepM));
  for (let k = 0; k <= steps; k++) {
    const d = Math.min(total, k * stepM);
    while (j + 1 < pts.length && Math.abs(pts[j + 1].distM - d) <= Math.abs(pts[j].distM - d)) j++;
    const eta = departure + timeAtDist(route, d) / speedFactor;
    const inside = !window || (eta >= window.t0 && eta <= window.t1);
    out.push({ distM: d, eta, temp: inside ? seriesAt(pts[j].hourly.time, pts[j].hourly.temp, eta) : null });
  }
  return out;
}

/** Average spacing of the forecast points along the route, rounded to 5 km. */
export function sampleSpacingKm(points: readonly ForecastPoint[]): number | null {
  if (points.length < 2) return null;
  const d = points.map((p) => p.distM);
  const span = Math.max(...d) - Math.min(...d);
  const km = span / (points.length - 1) / 1000;
  return Math.max(5, Math.round(km / 5) * 5);
}

export interface GroundSample {
  distM: number;
  elevation: number;
}

/**
 * The ground line of the elevation chart from the dense profile
 * (fetchElevationProfile): its samples with each pass's own sample merged in
 * by distance, so the line goes through every pass marker. A pass sample
 * replaces a route sample at the same distance.
 */
export function groundLine(profile: {
  distM: readonly number[];
  elevation: readonly number[];
  passes: readonly { distM: number; elevation: number }[];
}): GroundSample[] {
  const n = Math.min(profile.distM.length, profile.elevation.length);
  const byDist = new Map<number, number>();
  for (let i = 0; i < n; i++) {
    const e = profile.elevation[i];
    if (Number.isFinite(e) && Number.isFinite(profile.distM[i])) byDist.set(profile.distM[i], e);
  }
  for (const p of profile.passes) if (Number.isFinite(p.elevation) && Number.isFinite(p.distM)) byDist.set(p.distM, p.elevation);
  return sortedCopy(
    [...byDist].map(([distM, elevation]) => ({ distM, elevation })),
    (a, b) => a.distM - b.distM,
  );
}

/** Height of the ground line at a distance, linear between samples. */
export function groundAt(line: readonly GroundSample[], d: number): number | null {
  if (line.length === 0) return null;
  if (d <= line[0].distM) return line[0].elevation;
  for (let i = 1; i < line.length; i++) {
    if (line[i].distM >= d) {
      const a = line[i - 1];
      const b = line[i];
      const f = b.distM > a.distM ? (d - a.distM) / (b.distM - a.distM) : 0;
      return a.elevation + (b.elevation - a.elevation) * f;
    }
  }
  return line[line.length - 1].elevation;
}

/** Spacing of the dense samples in whole km (at least 1), for the note under the chart. */
export function denseSpacingKm(spacingM: number): number {
  return Math.max(1, Math.round(spacingM / 1000));
}

export interface PassMarkInput {
  /** Marker position in chart pixels. */
  x: number;
  y: number;
  /** Width of the pass's name label. */
  labelW: number;
  /** Width of its number. */
  numW: number;
  /** Higher passes get a name first. */
  prio: number;
}

export interface PassMarkLayout {
  /** Centre of the name label in the row above the plot; null when the pass is shown by its number. */
  labelX: number | null;
  /** Centre and baseline of the number beside the marker; null when the pass has a name label. */
  num: { x: number; y: number } | null;
}

/**
 * Where the passes' names and numbers go on the elevation chart. Names sit in
 * one row above the plot, the highest pass first, each with a leader line
 * down to its marker; a name that would touch another stays off, and that
 * pass shows its number (the same number as in the list under the chart)
 * next to its marker instead: above it, else below, beside, or a row
 * higher, wherever no other number, marker or leader line is in the way.
 * No leader without a name.
 */
export function layoutPassMarks(
  marks: readonly PassMarkInput[],
  box: {
    left: number;
    right: number;
    /** Bottom of the name row. */
    bandBottom: number;
    /** Bottom of the plot. */
    plotBottom: number;
    font: number;
    lineH: number;
  },
): PassMarkLayout[] {
  const out: PassMarkLayout[] = marks.map(() => ({ labelX: null, num: null }));
  const labels: [number, number][] = [];
  const byPrio = sortedCopy(
    marks.map((m, i) => ({ m, i })),
    (a, b) => b.m.prio - a.m.prio || a.i - b.i,
  );
  for (const { m, i } of byPrio) {
    const lx = Math.min(Math.max(m.x - m.labelW / 2, box.left), box.right - m.labelW);
    if (lx < box.left - 0.5) continue;
    if (labels.some(([l, r]) => lx < r + 8 && lx + m.labelW > l - 8)) continue;
    labels.push([lx, lx + m.labelW]);
    out[i].labelX = lx + m.labelW / 2;
  }
  // Things a number must not touch: a leader line (from the name row down to its marker), every marker, other numbers.
  type Box = { l: number; r: number; t: number; b: number };
  const hit = (p: Box, l: number, r: number, t: number, b: number) => l < p.r + 2 && r > p.l - 2 && t < p.b && b > p.t;
  const blocked: Box[] = [];
  marks.forEach((m, i) => {
    blocked.push({ l: m.x - 5, r: m.x + 5, t: m.y - 5, b: m.y + 5 });
    if (out[i].labelX !== null) blocked.push({ l: m.x - 0.5, r: m.x + 0.5, t: 0, b: m.y - 5 });
  });
  const clear = (l: number, r: number, t: number, b: number) =>
    l >= box.left - 2 &&
    r <= box.right + 2 &&
    t >= 0 &&
    b <= box.plotBottom &&
    !(t < box.bandBottom && labels.some(([ll, rr]) => l < rr + 2 && r > ll - 2)) &&
    !blocked.some((p) => hit(p, l, r, t, b));
  marks.forEach((m, i) => {
    if (out[i].labelX !== null) return;
    const w = m.numW;
    const f = box.font;
    // Baselines: above the marker, below it, beside it (left, right), then a row higher.
    const tries: [number, number][] = [
      [m.x, m.y - 6],
      [m.x, m.y + 6 + f],
      [m.x - 6 - w / 2, m.y + f * 0.35],
      [m.x + 6 + w / 2, m.y + f * 0.35],
      [m.x, m.y - 6 - box.lineH],
    ];
    const [cx, by] = tries.find(([cx2, by2]) => clear(cx2 - w / 2, cx2 + w / 2, by2 - f, by2 + 1)) ?? tries[0];
    blocked.push({ l: cx - w / 2, r: cx + w / 2, t: by - f, b: by + 1 });
    out[i].num = { x: cx, y: by };
  });
  return out;
}

export type { HourlySeries };

/* ------------------------------------------------------------------ */
/* Sharing                                                             */
/* ------------------------------------------------------------------ */

export interface ShareInput {
  fromLabel: string;
  toLabel: string;
  plan: TripPlan;
  distanceM: number;
  forecastLoaded: boolean;
  coverage?: Coverage;
  /** Route.snap: how far the road starts and ends from the chosen places. */
  snap?: { fromM: number; toM: number };
  url: string;
}

/**
 * A trip end as shared text names it. The recipient cannot know where
 * «Миний байршил» is, so a position from the sender's device is named by its
 * settlement, or by its coordinates far from any: «Улаанбаатар (миний байршил)»,
 * «Хужирт орчим (миний байршил)».
 */
export function shareEndLabel(e: { label: string; plainLabel: string; lat: number; lon: number }): string {
  if (e.label !== MY_POSITION) return e.label;
  const suffix = ` (${lowerFirst(MY_POSITION)})`;
  // The controller already names it «1-р хороолол (миний байршил)».
  if (e.plainLabel.endsWith(suffix)) return e.plainLabel;
  const where = e.plainLabel && e.plainLabel !== MY_POSITION ? e.plainLabel : formatCoord(e.lat, e.lon);
  return `${where}${suffix}`;
}

/** Plain-text summary for the share sheet. Absolute dates: it may be read on another day. */
export function shareText(s: ShareInput): string {
  const { plan } = s;
  const lines = [
    `${s.fromLabel} — ${s.toLabel}`,
    `Гарах: ${formatDate(plan.departure)}, ${formatTime(plan.departure)}`,
    `Хүрэх: ${formatDate(plan.arrival)}, ${formatTime(plan.arrival)}`,
    `${formatDistance(s.distanceM)}, замд зогсолтгүй ${formatDuration(plan.durationS)}`,
  ];
  if (s.snap) {
    for (const note of [snapNote(s.fromLabel, s.snap.fromM), snapNote(s.toLabel, s.snap.toM)]) if (note) lines.push(note);
  }
  const cov = s.coverage;
  if (s.forecastLoaded && cov?.state !== 'none') {
    const merged = mergeSpans(rankSpans(plan.spans));
    const ranked = sortedCopy(merged, (a, b) => Number(b.severe) - Number(a.severe) || order(a.kind) - order(b.kind));
    if (ranked.length === 0 && (!cov || cov.state === 'full')) lines.push('Урьдчилсан мэдээгээр онцгой анхаарах цаг агаар байхгүй.');
    for (const sp of ranked.slice(0, 3)) {
      const peak = hazardPeak(sp.kind, sp.peak);
      const name = hazardName(sp.kind, sp.severe);
      lines.push(`${peak ? `${name}, ${peak}` : name} (${formatKmRange(sp.fromDistM, sp.toDistM)})`);
    }
    if (plan.minTemp !== null) lines.push(`Хамгийн хүйтэн ${formatTemp(plan.minTemp)}`);
    if (plan.maxGust !== null && plan.maxGust >= SUMMARY_GUST_MS) lines.push(`Салхи ширүүсэхдээ ${formatWind(plan.maxGust)}`);
  }
  if (s.forecastLoaded && cov && cov.state !== 'full' && cov.state !== 'unknown') {
    lines.push(cov.state === 'none' ? 'Энэ аяллыг урьдчилсан мэдээ хамрахгүй.' : 'Аяллын зарим хэсгийг урьдчилсан мэдээ хамрахгүй.');
  }
  if (plan.darkS >= 60) lines.push(`Харанхуйд ${formatDuration(plan.darkS)}`);
  lines.push('Бүх цаг Улаанбаатарын цагаар.');
  if (s.url) lines.push(s.url);
  return lines.join('\n');
}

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
  if (parts.length === 0) return 'Энэ чиглэлд хамгийн хурдан зам, хатуу хучилттай зам хоёр ижил байна.';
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
