/**
 * Planner messages, in one place so the register stays consistent
 * (docs/COPY.md): say what happened, then what the person can do.
 */

import type { RouteFailure } from '../../contracts';
import {
  capitalize,
  dayDiff,
  formatDateLong,
  formatDateShort,
  formatDistance,
  formatDuration,
  formatMB,
  formatTime,
  NBSP,
} from '../../lib/format';
import { whenInline } from './results/when';

export type RoutingErrorKind = 'network' | 'corrupt' | 'unsupported';
/** Why a 'network' failure happened, when the router knows (see src/routing/errors.ts). */
export type RoutingErrorDetail = 'stalled' | 'timeout';

/**
 * Forecast failures as the person should hear them. 'offline' is used only
 * when the device itself reports no connection; a network failure while the
 * device is online is 'unreachable' (the service, not the phone, failed).
 */
export type ForecastErrorKind =
  | 'offline'
  | 'unreachable'
  | 'timeout'
  | 'rate-limited'
  | 'server'
  | 'bad-response';

export type GeoErrorKind = 'denied' | 'unavailable' | 'timeout' | 'unsupported' | 'outside';

export const ROUTE_FAILURE: Record<RouteFailure, string> = {
  'no-route':
    'Энэ хоёр газрыг холбох зам OpenStreetMap-ийн мэдээлэлд олдсонгүй. Ойролцоох өөр суурин сонгоод үзнэ үү.',
  'too-far-from-road': `Сонгосон цэг хамгийн ойрын замаас 25${NBSP}км-ээс илүү зайтай байна. Замд ойр газар сонгоно уу.`,
  'same-point': 'Хаанаас, хаашаа хоёрт ижил газар сонгосон байна. Өөр газар сонгоно уу.',
  'not-loaded': 'Замын сүлжээг татаж дуусаагүй байна. Дахин оролдоно уу.',
};

export const GRAPH_ERROR: Record<RoutingErrorKind, string> = {
  network: 'Замын сүлжээг татаж чадсангүй.',
  corrupt: 'Татсан замын сүлжээний файл гэмтэлтэй байна.',
  unsupported:
    'Энэ хөтөч дээр замын тооцоолол ажиллах боломжгүй байна. Хөтчөө шинэчлэх эсвэл өөр хөтөч ашиглана уу.',
};

export const GRAPH_ERROR_DETAIL: Record<RoutingErrorDetail, string> = {
  stalled: 'Замын сүлжээг татах явц зогслоо. Холболт сул байж магадгүй.',
  timeout: 'Замын сүлжээг татахад хэт удлаа. Холболт сул байж магадгүй.',
};

/**
 * The graph could not be downloaded because the device is offline: it is not
 * stored on this device (the service worker's copy would have answered).
 */
export function graphOffline(bytes: number | null): string {
  const size = bytes ? ` (${formatMB(bytes)})` : '';
  return `Интернэт холболтгүй байна. Замын сүлжээ${size} энэ төхөөрөмжид хадгалагдаагүй тул одоогоор зам тооцоолох боломжгүй. Холболт сэргэмэгц автоматаар татна.`;
}

/** The text for a graph error, by kind and detail, and whether the device is online. */
export function graphErrorText(
  e: { kind: RoutingErrorKind; detail?: RoutingErrorDetail },
  online: boolean,
  bytes: number | null,
): string {
  if (e.kind === 'network' && !online) return graphOffline(bytes);
  if (e.kind === 'network' && e.detail) return GRAPH_ERROR_DETAIL[e.detail];
  return GRAPH_ERROR[e.kind];
}

export const FORECAST_ERROR: Record<ForecastErrorKind, string> = {
  offline:
    'Интернэт холболтгүй тул цаг агаарын урьдчилсан мэдээг татаж чадсангүй. Холболт сэргэмэгц дахин татна.',
  unreachable: 'Урьдчилсан мэдээний үйлчилгээнд холбогдож чадсангүй.',
  timeout: 'Урьдчилсан мэдээний үйлчилгээнээс хариу ирсэнгүй. Холболт сул байж магадгүй.',
  'rate-limited':
    'Урьдчилсан мэдээний үйлчилгээнд хэт олон хүсэлт ирсэн тул түр хариу өгөхгүй байна. Хэдэн минут хүлээнэ үү.',
  server: 'Урьдчилсан мэдээний үйлчилгээ түр ажиллахгүй байна. Хэсэг хүлээнэ үү.',
  'bad-response': 'Урьдчилсан мэдээний үйлчилгээнээс ирсэн хариуг уншиж чадсангүй.',
};

/** A forecast error as kept in the planner state. */
export interface ForecastFailure {
  kind: ForecastErrorKind;
  /** When the planner will try again by itself (rate limit with a known wait), unix seconds. */
  retryAt?: number;
  /** rate-limited: the quota that ran out, when the service said. */
  limit?: 'minutely' | 'hourly' | 'daily';
}

const RATE_LIMITED = 'Урьдчилсан мэдээний үйлчилгээнд хэт олон хүсэлт ирсэн тул түр хариу өгөхгүй байна.';
const RATE_LIMITED_DAILY =
  'Урьдчилсан мэдээний үйлчилгээнд өнөөдөр хэт олон хүсэлт ирсэн тул маргааш хүртэл хариу өгөхгүй. Маргааш дахин оролдоно уу.';

/** What happened, in words, including when the planner tries again by itself. */
export function forecastErrorText(f: ForecastFailure): string {
  if (f.kind === 'rate-limited') {
    if (f.retryAt !== undefined) return `${RATE_LIMITED} ${formatTime(f.retryAt)} цагт автоматаар дахин татна.`;
    if (f.limit === 'daily') return RATE_LIMITED_DAILY;
    if (f.limit === 'hourly') return `${RATE_LIMITED} Хэсэг хүлээнэ үү.`;
  }
  return FORECAST_ERROR[f.kind];
}

/**
 * False when a retry button would be pointless: offline, a retry already
 * scheduled, or the service's daily limit used up (it answers again tomorrow).
 */
export function forecastRetryable(f: ForecastFailure): boolean {
  if (f.kind === 'rate-limited' && f.limit === 'daily') return false;
  return f.kind !== 'offline' && f.retryAt === undefined;
}

/* ------------------------------------------------------------------ */
/* Moments inside a sentence                                           */
/* ------------------------------------------------------------------ */

/** The genitive ending after a day of the month, as the number is read: 1, 4, 9 (нэг, дөрөв, ес) take «ний». */
export function dayGenitive(day: number): string {
  const last = day % 10;
  return last === 1 || last === 4 || last === 9 ? 'ний' : 'ны';
}

/** «2026 оны 12-р сарын 6» → «2026 оны 12-р сарын 6-ны»; «12-р сарын 21» → «12-р сарын 21-ний». */
export function dateGenitive(date: string): string {
  const m = /(\d+)$/.exec(date);
  return m ? `${date}-${dayGenitive(Number(m[1]))}` : date;
}

/**
 * A moment inside a sentence, its day before its time (the results' own day
 * words, src/features/planner/results/when.ts): «өнөөдөр 08:34», «маргааш
 * 07:00», «өчигдөр 22:10», «пүрэв гарагийн 07:00»; further away the date
 * without a weekday: «12-р сарын 7-ны 08:29», with its year when that is not
 * this year: «2020 оны 9-р сарын 13-ны 20:27». Followed by «цагт», «цаг» or a
 * bracket, never by a case ending of its own.
 */
export function momentInline(t: number, now: number): string {
  const d = dayDiff(t, now);
  if (d >= -1 && d <= 6) return whenInline(t, now, true);
  const long = formatDateLong(t);
  const date = long.slice(0, 4) === formatDateLong(now).slice(0, 4) ? formatDateShort(t) : long;
  return `${dateGenitive(date)} ${formatTime(t)}`;
}

/**
 * A forecast the service worker answered from its stored copy: online when
 * the service failed (rate limit, server trouble), or offline. Says when it
 * was fetched, and why it is not newer. Online it shares two phone lines with
 * «Дахин оролдох» (a stored copy is at most 6 h old, so the day is «өнөөдөр»
 * or «өчигдөр»), the room the summary holds for it; it sits under the
 * forecast's own finding, so «мэдээ» needs no «урьдчилсан».
 */
export function forecastFromCache(fetchedAt: number, now: number, online: boolean): string {
  const at = momentInline(fetchedAt, now);
  return online
    ? `Шинэ мэдээ ирээгүй тул ${at} цагт татсан мэдээг харуулж байна.`
    : `Интернэт холболтгүй тул ${at} цагт татсан урьдчилсан мэдээг харуулж байна.`;
}

export const GEO_ERROR: Record<GeoErrorKind, string> = {
  denied:
    'Байршил тогтоох зөвшөөрөл олгоогүй байна. Хөтчийн тохиргооноос энэ хуудсанд байршил ашиглахыг зөвшөөрнө үү.',
  unavailable:
    'Байршлыг тогтоож чадсангүй. Төхөөрөмжийн байршил тогтоох тохиргоо асаалттай эсэхийг шалгана уу.',
  timeout: 'Байршил тогтооход хэт удлаа. Дахин оролдоно уу.',
  unsupported: 'Энэ хөтөч дээр байршил тогтоох боломжгүй. Газраа жагсаалтаас сонгоно уу.',
  outside: 'Таны байршил Монгол Улсаас гадна байна. Газраа жагсаалтаас сонгоно уу.',
};

export const PLACES_ERROR = 'Газрын нэрсийн жагсаалтыг татаж чадсангүй.';
export const PLACES_ERROR_OFFLINE =
  'Интернэт холболтгүй тул газрын нэрсийн жагсаалтыг татаж чадсангүй. Холболт сэргэмэгц дахин татна.';
export const PLACES_LOADING = 'Газрын нэрсийг татаж байна.';
/** Where a name would be, once the list of names has failed to load. */
export const PLACES_FAILED = 'Газрын нэрсийг татаж чадсангүй.';
export const UNKNOWN_PLACE = 'Холбоос дахь газар олдсонгүй. Газраа дахин сонгоно уу.';
export const OUTSIDE_POINT = 'Холбоос дахь цэг Монгол Улсаас гадна байна. Газраа жагсаалтаас сонгоно уу.';
export const MY_POSITION = 'Миний байршил';

/** Offline, with the road network already on the device. */
export const OFFLINE = 'Интернэт холболтгүй байна. Зам тооцоолно, харин урьдчилсан мэдээ шинэчлэгдэхгүй.';
/** Offline, before the road network was needed: it is not known yet whether it is stored. */
export const OFFLINE_GENERIC = 'Интернэт холболтгүй байна. Урьдчилсан мэдээ, газрын зураг шинэчлэгдэхгүй.';
export const BACK_ONLINE = 'Интернэт холболт сэргэлээ.';

export const ROUTING = 'Зам тооцоолж байна.';
export const FORECAST_LOADING = 'Цаг агаарын урьдчилсан мэдээг татаж байна.';
export const FORECAST_READY = 'Замын дагуух цаг агаарын урьдчилсан мэдээ ирлээ.';
export const GRAPH_ONCE =
  'Нэг удаа татсаны дараа интернэтгүй үед ч зам тооцоолно. Замын мэдээлэл долоо хоног бүр шинэчлэгддэг тул долоо хоногт нэг удаа шинийг нь татна.';
export const GRAPH_THEN_ROUTE = 'Татагдмагц замыг тооцоолно.';
export const RETRY = 'Дахин оролдох';
/** The results chunk (strip, departures, timeline …) did not arrive. */
export const RESULTS_FAILED = 'Аяллын дэлгэрэнгүй мэдээллийг татаж чадсангүй.';
export const LOCATING = 'Байршлыг тогтоож байна.';

/** Departure picker notes (Ulaanbaatar time; coverage; a past time from a link). */
export const UB_TIME = 'Улаанбаатарын цагаар.';
export const BEYOND_FORECAST = 'Урьдчилсан мэдээ энэ өдрийг хамрахгүй тул цаг агаарыг харуулахгүй. Замыг тооцоолж, харанхуйд явах хугацааг харуулна.';
/** A link's departure that had already passed, named: «Холбоос дахь гарах цаг (өнөөдөр 08:00) өнгөрсөн тул …». */
export function pastDeparture(linkT: number, now: number): string {
  return `Холбоос дахь гарах цаг (${momentInline(linkT, now)}) өнгөрсөн тул дараагийн бүтэн цагаар тооцоолсон.`;
}
export const DAYS_COVERED = 'Урьдчилсан мэдээ хамрах өдрүүд';
export const DAYS_NOT_COVERED = 'Урьдчилсан мэдээ хамрахгүй өдрүүд';

/** Nothing has arrived for a few seconds; the router gives up after a while longer. */
export const GRAPH_STALLED = 'Сүүлийн хэдэн секундэд өгөгдөл ирсэнгүй. Холболт сул байж магадгүй.';
/** Downloaded; the worker is decoding it. */
export const GRAPH_BUILDING = 'Замын сүлжээг боловсруулж байна.';

/**
 * «1.0 / 1.9 МБ»: what has arrived and the whole, with the same precision
 * (formatMB would print «1 / 1.9», which reads like a fraction).
 */
export function graphAmount(loaded: number, total: number | null): string {
  if (!total) return formatMB(loaded);
  const digits = total / 1e6 < 10 ? 1 : 0;
  const mb = (b: number) => (Math.max(0, b) / 1e6).toFixed(digits);
  return `${mb(Math.min(loaded, total))} / ${mb(total)}${NBSP}МБ`;
}

export function graphProgress(loaded: number, total: number | null): string {
  return `Замын сүлжээг татаж байна: ${graphAmount(loaded, total)}.`;
}

/** Said once when a trip has to wait for the road network. */
export function graphWait(bytes: number | null): string {
  const size = bytes ? ` (${formatMB(bytes)})` : '';
  return `Замын сүлжээг${size} татаж байна. ${GRAPH_THEN_ROUTE}`;
}

/** «Маргааш 10:26 цагт хүрнэ.», «Пүрэв гарагийн 02:10 цагт хүрнэ.»: the arrival with its day. */
export function arrivalSentence(arrival: number, now: number): string {
  return `${capitalize(momentInline(arrival, now))} цагт хүрнэ.`;
}

/** «Зам олдлоо: 776 км, замд 11 цаг 27 мин. Өнөөдөр 20:26 цагт хүрнэ.» (the arrival once the plan is laid out). */
export function routeFound(distanceM: number, durationS: number, arrival: number | null, now: number): string {
  const found = `Зам олдлоо: ${formatDistance(distanceM)}, замд ${formatDuration(durationS)}.`;
  return arrival === null ? found : `${found} ${arrivalSentence(arrival, now)}`;
}

/** The forecast arrived, and what it says for the trip (the summary's headline). */
export function forecastReady(finding: string | null): string {
  return finding ? `${FORECAST_READY} ${finding}` : FORECAST_READY;
}

/**
 * Said after the departure changes: the new departure, the arrival with its
 * day, and the main finding. «Гарах цаг: өнөөдөр 23:00. Маргааш 10:26 цагт хүрнэ. …»
 */
export function departureChanged(departure: number, arrival: number, now: number, finding: string | null): string {
  const base = `Гарах цаг: ${momentInline(departure, now)}. ${arrivalSentence(arrival, now)}`;
  return finding ? `${base} ${finding}` : base;
}

/**
 * Said when the clock passes the departure and it moves to the next whole
 * hour: «Гарах цаг өнгөрсөн тул дараагийн бүтэн цагаар тооцоолсон: өнөөдөр
 * 13:00. Өнөөдөр 23:27 цагт хүрнэ. …»
 */
export function departurePassed(departure: number, arrival: number, now: number, finding: string | null): string {
  const base = `Гарах цаг өнгөрсөн тул дараагийн бүтэн цагаар тооцоолсон: ${momentInline(departure, now)}. ${arrivalSentence(arrival, now)}`;
  return finding ? `${base} ${finding}` : base;
}

/** «8 газар олдлоо.» */
export function matchesFound(n: number): string {
  return `${n} газар олдлоо.`;
}

const LATIN = /[a-z]/i;

/** The first line of the no-match row, and the announcement. */
export function noMatches(query: string): string {
  return `«${query}» нэртэй газар олдсонгүй.`;
}

/** The hint under it: suggest the other alphabet from the one typed. */
export function noMatchHint(query: string): string {
  return LATIN.test(query)
    ? 'Өөр бичлэгээр эсвэл кирилл үсгээр хайж үзнэ үү.'
    : 'Өөр бичлэгээр эсвэл латин үсгээр хайж үзнэ үү.';
}
