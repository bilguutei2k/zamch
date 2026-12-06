/**
 * Planner messages, in one place so the register stays consistent
 * (docs/COPY.md): say what happened, then what the person can do.
 */

import type { RouteFailure } from '../../contracts';
import { formatDistance, formatDuration, formatMB, NBSP } from '../../lib/format';

export type RoutingErrorKind = 'network' | 'corrupt' | 'unsupported';
export type ForecastErrorKind = 'offline' | 'rate-limited' | 'server' | 'bad-response';
export type GeoErrorKind = 'denied' | 'unavailable' | 'timeout' | 'unsupported' | 'outside';

export const ROUTE_FAILURE: Record<RouteFailure, string> = {
  'no-route':
    'Эдгээр хоёр газрыг холбосон зам OpenStreetMap-ийн мэдээлэлд олдсонгүй. Ойролцоох өөр суурин сонгоод үзнэ үү.',
  'too-far-from-road': `Сонгосон цэг хамгийн ойрын замаас 25${NBSP}км-ээс илүү зайтай байна. Зам руу ойр газар сонгоно уу.`,
  'same-point': 'Хаанаас, хаашаа гэсэн хоёр газар ижил байна. Өөр газар сонгоно уу.',
  'not-loaded': 'Замын сүлжээ ачаалагдаагүй байна. Дахин оролдоно уу.',
};

export const GRAPH_ERROR: Record<RoutingErrorKind, string> = {
  network: 'Замын сүлжээг татаж чадсангүй. Интернэт холболтоо шалгаад дахин оролдоно уу.',
  corrupt: 'Татсан замын сүлжээний файл гэмтэлтэй байна. Дахин татаж үзнэ үү.',
  unsupported:
    'Энэ хөтөч дээр замын тооцоолол ажиллах боломжгүй байна. Хөтчөө шинэчлэх эсвэл өөр хөтөч ашиглана уу.',
};

export const FORECAST_ERROR: Record<ForecastErrorKind, string> = {
  offline:
    'Интернэт холболтгүй тул цаг агаарын урьдчилсан мэдээг татаж чадсангүй. Холболт сэргэмэгц дахин татна.',
  'rate-limited': 'Урьдчилсан мэдээний үйлчилгээ ачаалал ихтэй байна. Хэдэн минутын дараа дахин оролдоно уу.',
  server: 'Урьдчилсан мэдээний үйлчилгээ түр ажиллахгүй байна. Хэсэг хугацааны дараа дахин оролдоно уу.',
  'bad-response': 'Урьдчилсан мэдээний үйлчилгээнээс ирсэн хариуг уншиж чадсангүй. Дахин оролдоно уу.',
};

export const GEO_ERROR: Record<GeoErrorKind, string> = {
  denied:
    'Байршил тогтоох зөвшөөрөл олгоогүй байна. Хөтчийн тохиргооноос энэ хуудсанд байршил ашиглахыг зөвшөөрнө үү.',
  unavailable: 'Байршлыг тогтоож чадсангүй. Утасны байршил тогтоох тохиргоо асаалттай эсэхийг шалгана уу.',
  timeout: 'Байршил тогтооход хэт удлаа. Дахин оролдоно уу.',
  unsupported: 'Энэ хөтөч байршил тогтоох боломжгүй. Газраа жагсаалтаас сонгоно уу.',
  outside: 'Таны байршил Монгол Улсаас гадна байна. Газраа жагсаалтаас сонгоно уу.',
};

export const PLACES_ERROR = 'Газрын нэрсийн жагсаалтыг татаж чадсангүй. Интернэт холболтоо шалгаад дахин оролдоно уу.';
export const UNKNOWN_PLACE = 'Холбоос дахь газар олдсонгүй. Газраа дахин сонгоно уу.';
export const OFFLINE =
  'Интернэт холболтгүй байна. Өмнө татсан замын сүлжээгээр зам тооцоолж болно, харин урьдчилсан мэдээ шинэчлэгдэхгүй.';
export const ROUTING = 'Зам тооцоолж байна.';
export const FORECAST_LOADING = 'Цаг агаарын урьдчилсан мэдээг татаж байна.';
export const FORECAST_READY = 'Замын дагуух цаг агаарын урьдчилсан мэдээ ирлээ.';
export const GRAPH_ONCE = 'Нэг л удаа татна. Дараа нь интернэтгүй үед ч ажиллана.';
export const RETRY = 'Дахин оролдох';
export const LOCATING = 'Байршлыг тогтоож байна.';

export function graphProgress(loaded: number, total: number | null): string {
  return total
    ? `Замын сүлжээг татаж байна: ${formatMB(loaded).replace(`${NBSP}МБ`, '')} / ${formatMB(total)}.`
    : `Замын сүлжээг татаж байна: ${formatMB(loaded)}.`;
}

export function routeFound(distanceM: number, durationS: number): string {
  return `Зам олдлоо: ${formatDistance(distanceM)}, замд ${formatDuration(durationS)}.`;
}

export function noMatches(query: string): string {
  return `«${query}» нэртэй газар олдсонгүй. Өөрөөр бичиж эсвэл латин үсгээр хайж үзнэ үү.`;
}
