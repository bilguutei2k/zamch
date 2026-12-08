/**
 * Planner messages, in one place so the register stays consistent
 * (docs/COPY.md): say what happened, then what the person can do.
 */

import type { RouteFailure } from '../../contracts';
import { formatDistance, formatDuration, formatMB, formatTime, formatWhenInline, NBSP } from '../../lib/format';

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
  network: 'Замын сүлжээг татаж чадсангүй. Дахин оролдоно уу.',
  corrupt: 'Татсан замын сүлжээний файл гэмтэлтэй байна. Дахин татаж үзнэ үү.',
  unsupported:
    'Энэ хөтөч дээр замын тооцоолол ажиллах боломжгүй байна. Хөтчөө шинэчлэх эсвэл өөр хөтөч ашиглана уу.',
};

export const GRAPH_ERROR_DETAIL: Record<RoutingErrorDetail, string> = {
  stalled: 'Замын сүлжээг татах явц зогслоо. Холболт сул байж магадгүй. Дахин оролдоно уу.',
  timeout: 'Замын сүлжээг татахад хэт удаж байна. Холболт сул байж магадгүй. Дахин оролдоно уу.',
};

/** The graph could not be downloaded because the device is offline (so it was never stored). */
export function graphOffline(bytes: number | null): string {
  const size = bytes ? ` (${formatMB(bytes)})` : '';
  return `Интернэт холболтгүй байна. Замын сүлжээг${size} өмнө нь татаагүй тул одоогоор зам тооцоолох боломжгүй. Холболт сэргэмэгц автоматаар татна.`;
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
  unreachable: 'Урьдчилсан мэдээний үйлчилгээнд холбогдож чадсангүй. Дахин оролдоно уу.',
  timeout:
    'Урьдчилсан мэдээний үйлчилгээнээс хариу ирсэнгүй. Холболт сул байж магадгүй. Дахин оролдоно уу.',
  'rate-limited':
    'Урьдчилсан мэдээний үйлчилгээ хүсэлтийн хязгаарт хүрсэн байна. Хэдэн минутын дараа дахин оролдоно уу.',
  server: 'Урьдчилсан мэдээний үйлчилгээ түр ажиллахгүй байна. Хэсэг хугацааны дараа дахин оролдоно уу.',
  'bad-response': 'Урьдчилсан мэдээний үйлчилгээнээс ирсэн хариуг уншиж чадсангүй. Дахин оролдоно уу.',
};

/** A forecast error as kept in the planner state. */
export interface ForecastFailure {
  kind: ForecastErrorKind;
  /** When the planner will try again by itself (rate limit with a known wait), unix seconds. */
  retryAt?: number;
  /** rate-limited: the quota that ran out, when the service said. */
  limit?: 'minutely' | 'hourly' | 'daily';
}

const RATE_LIMITED = 'Урьдчилсан мэдээний үйлчилгээ хүсэлтийн хязгаарт хүрсэн байна.';

/** What happened, in words, including when the planner tries again by itself. */
export function forecastErrorText(f: ForecastFailure): string {
  if (f.kind === 'rate-limited') {
    if (f.retryAt !== undefined) return `${RATE_LIMITED} ${formatTime(f.retryAt)} цагт автоматаар дахин татна.`;
    if (f.limit === 'daily') return `${RATE_LIMITED} Өнөөдрийн хязгаар дууссан тул маргааш дахин оролдоно уу.`;
    if (f.limit === 'hourly') return `${RATE_LIMITED} Хэсэг хугацааны дараа дахин оролдоно уу.`;
  }
  return FORECAST_ERROR[f.kind];
}

/** False when a retry button would be pointless: offline, or a retry is already scheduled. */
export function forecastRetryable(f: ForecastFailure): boolean {
  return f.kind !== 'offline' && f.retryAt === undefined;
}

/**
 * A forecast the service worker answered from its cache because the network
 * failed: say when it was fetched, and why it is not newer.
 */
export function forecastFromCache(fetchedAt: number, now: number, online: boolean): string {
  const why = online
    ? 'Урьдчилсан мэдээний үйлчилгээнээс шинэ мэдээ ирээгүй тул'
    : 'Интернэт холболтгүй тул';
  return `${why} ${formatWhenInline(fetchedAt, now)} цагт татсан урьдчилсан мэдээг харуулж байна.`;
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

export const PLACES_ERROR = 'Газрын нэрсийн жагсаалтыг татаж чадсангүй. Дахин оролдоно уу.';
export const PLACES_ERROR_OFFLINE =
  'Интернэт холболтгүй тул газрын нэрсийн жагсаалтыг татаж чадсангүй. Холболт сэргэмэгц дахин татна.';
export const PLACES_LOADING = 'Газрын нэрсийг татаж байна.';
/** Where a name would be, once the list of names has failed to load. */
export const PLACES_FAILED = 'Газрын нэрсийг татаж чадсангүй.';
export const UNKNOWN_PLACE = 'Холбоос дахь газар олдсонгүй. Газраа дахин сонгоно уу.';
export const OUTSIDE_POINT = 'Холбоос дахь цэг Монгол Улсаас гадна байна. Газраа жагсаалтаас сонгоно уу.';
export const MY_POSITION = 'Миний байршил';

/** Offline, with the road network already on the device. */
export const OFFLINE =
  'Интернэт холболтгүй байна. Өмнө татсан замын сүлжээгээр зам тооцоолно, харин урьдчилсан мэдээ шинэчлэгдэхгүй.';
/** Offline, before the road network was needed: it is not known yet whether it is stored. */
export const OFFLINE_GENERIC = 'Интернэт холболтгүй байна. Урьдчилсан мэдээ, газрын зураг шинэчлэгдэхгүй.';
export const BACK_ONLINE = 'Интернэт холболт сэргэлээ.';

export const ROUTING = 'Зам тооцоолж байна.';
export const FORECAST_LOADING = 'Цаг агаарын урьдчилсан мэдээг татаж байна.';
export const FORECAST_READY = 'Замын дагуух цаг агаарын урьдчилсан мэдээ ирлээ.';
export const GRAPH_ONCE =
  'Татсаны дараа интернэтгүй үед ч зам тооцоолно. Замын мэдээллийг долоо хоног бүр шинэчилдэг тул долоо хоногт нэг удаа дахин татна.';
export const GRAPH_THEN_ROUTE = 'Татагдмагц замыг тооцоолно.';
export const RETRY = 'Дахин оролдох';
/** The results chunk (strip, departures, timeline …) did not arrive. */
export const RESULTS_FAILED = 'Аяллын дэлгэрэнгүйг татаж чадсангүй. Дахин оролдоно уу.';
export const LOCATING = 'Байршлыг тогтоож байна.';

/** Departure picker notes (Ulaanbaatar time; coverage; a past time from a link). */
export const UB_TIME = 'Улаанбаатарын цагаар.';
export const BEYOND_FORECAST = 'Урьдчилсан мэдээ энэ өдрийг хамрахгүй тул цаг агаарыг харуулахгүй. Зам болон харанхуйд явах хугацааг тооцоолно.';
export const PAST_DEPARTURE = 'Холбоос дахь гарах цаг өнгөрсөн тул ойрын бүтэн цагаар тооцоолсон.';
export const DAYS_COVERED = 'Урьдчилсан мэдээ хамрах өдрүүд';
export const DAYS_NOT_COVERED = 'Урьдчилсан мэдээ хамрахгүй өдрүүд';

/** Nothing has arrived for a few seconds; the router gives up after a while longer. */
export const GRAPH_STALLED = 'Сүүлийн хэдэн секундэд өгөгдөл ирсэнгүй. Холболт сул байж магадгүй.';
/** Downloaded; the worker is decoding it. */
export const GRAPH_BUILDING = 'Замын сүлжээг боловсруулж байна.';

export function graphProgress(loaded: number, total: number | null): string {
  return total
    ? `Замын сүлжээг татаж байна: ${formatMB(loaded).replace(`${NBSP}МБ`, '')} / ${formatMB(total)}.`
    : `Замын сүлжээг татаж байна: ${formatMB(loaded)}.`;
}

/** Said once when a trip has to wait for the road network. */
export function graphWait(bytes: number | null): string {
  const size = bytes ? ` (${formatMB(bytes)})` : '';
  return `Замын сүлжээг${size} татаж байна. ${GRAPH_THEN_ROUTE}`;
}

export function routeFound(distanceM: number, durationS: number): string {
  return `Зам олдлоо: ${formatDistance(distanceM)}, замд ${formatDuration(durationS)}.`;
}

/** Said after the departure changes: the new departure, the arrival, and the main finding. */
export function departureChanged(departureText: string, arrival: number, finding: string | null): string {
  const base = `Гарах цаг: ${departureText}. Хүрэх: ${formatTime(arrival)}.`;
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
