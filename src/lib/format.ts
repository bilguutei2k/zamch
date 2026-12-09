/**
 * Mongolian formatting for everything the UI prints: times, durations,
 * distances, weather values, dates, hazard names, place subtitles.
 * Rules come from docs/COPY.md. Pure functions, no DOM.
 *
 * A no-break space joins every number to its unit so «671 км» never wraps
 * between the two.
 */

import type { HazardKind, HazardSpan, Place, PlaceKind } from '../contracts';
import { DAY, HOVD_OFFSET_S, UB_OFFSET_S, localParts, offsetForAimag, startOfLocalDay } from './time';

export const NBSP = ' ';
export const MINUS = '−';
export const EN_DASH = '–';

/** Integer with a space as thousands separator from 10 000 up, none below. */
export function formatInt(n: number): string {
  const r = Math.round(n);
  const neg = r < 0;
  const s = String(Math.abs(r));
  if (Math.abs(r) < 10000) return (neg ? MINUS : '') + s;
  let out = '';
  for (let i = 0; i < s.length; i++) {
    if (i > 0 && (s.length - i) % 3 === 0) out += NBSP;
    out += s[i];
  }
  return (neg ? MINUS : '') + out;
}

/** One decimal with a point, trailing «.0» dropped: 0.5, 1.2, 3. */
function oneDecimal(n: number): string {
  const r = Math.round(n * 10) / 10;
  return Number.isInteger(r) ? String(r) : r.toFixed(1);
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/* ------------------------------------------------------------------ */
/* Time                                                                */
/* ------------------------------------------------------------------ */

/**
 * An instant as the clock shows it: rounded to the nearest minute (never cut
 * off), so 20:26:40 reads 20:27. Every printed time and day goes through it,
 * and a duration printed beside two times is the difference of the rounded
 * times (shownSpan), so the numbers on screen add up.
 */
export function toMinute(unixS: number): number {
  return Math.round(unixS / 60) * 60;
}

/** Seconds between two instants as their printed times differ: «18:05 – 08:30» is 14 h 25 min. */
export function shownSpan(fromS: number, toS: number): number {
  return toMinute(toS) - toMinute(fromS);
}

/** «07:40» at a fixed offset (Ulaanbaatar time unless told otherwise), rounded to the nearest minute. */
export function formatTime(unixS: number, offsetS: number = UB_OFFSET_S): string {
  const p = localParts(toMinute(unixS), offsetS);
  return `${pad2(p.hour)}:${pad2(p.minute)}`;
}

/** «9 цаг 40 мин», «45 мин», «3 цаг». Rounded to the minute. */
export function formatDuration(seconds: number): string {
  const totalMin = Math.max(0, Math.round(seconds / 60));
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h === 0) return `${m}${NBSP}мин`;
  if (m === 0) return `${h}${NBSP}цаг`;
  return `${h}${NBSP}цаг ${m}${NBSP}мин`;
}

export const WEEKDAYS = ['Ням', 'Даваа', 'Мягмар', 'Лхагва', 'Пүрэв', 'Баасан', 'Бямба'] as const;

/** «12-р сарын 7, Даваа». */
export function formatDate(unixS: number, offsetS: number = UB_OFFSET_S): string {
  const p = localParts(toMinute(unixS), offsetS);
  return `${p.month}-р сарын ${p.day}, ${WEEKDAYS[p.weekday]}`;
}

/** «12-р сарын 7» without the weekday. */
export function formatDateShort(unixS: number, offsetS: number = UB_OFFSET_S): string {
  const p = localParts(toMinute(unixS), offsetS);
  return `${p.month}-р сарын ${p.day}`;
}

/** «2026 оны 12-р сарын 7»: a date that may be in another year (data build dates). */
export function formatDateLong(unixS: number, offsetS: number = UB_OFFSET_S): string {
  const p = localParts(unixS, offsetS);
  return `${p.year} оны ${p.month}-р сарын ${p.day}`;
}

/**
 * An ISO 8601 timestamp (as in meta.json, in UTC) as the Ulaanbaatar date
 * «2026 оны 12-р сарын 7». Null when the string is not a date.
 */
export function formatIsoDate(iso: string, offsetS: number = UB_OFFSET_S): string | null {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  return formatDateLong(Math.floor(ms / 1000), offsetS);
}

/**
 * Whole local days from `nowS` to `unixS` (0 = same day, 1 = tomorrow, −1 =
 * yesterday), of the instants as printed: 23:59:40 is shown as 00:00, so it
 * is the next day.
 */
export function dayDiff(unixS: number, nowS: number, offsetS: number = UB_OFFSET_S): number {
  return Math.round((startOfLocalDay(toMinute(unixS), offsetS) - startOfLocalDay(toMinute(nowS), offsetS)) / DAY);
}

/**
 * A day as an option label in the departure picker: «Өнөөдөр, 12-р сарын 7,
 * Даваа», «Маргааш, 12-р сарын 8, Мягмар», then «12-р сарын 9, Лхагва».
 */
export function formatDayOption(unixS: number, nowS: number, offsetS: number = UB_OFFSET_S): string {
  const diff = dayDiff(unixS, nowS, offsetS);
  const date = formatDate(unixS, offsetS);
  if (diff === 0) return `Өнөөдөр, ${date}`;
  if (diff === 1) return `Маргааш, ${date}`;
  if (diff === -1) return `Өчигдөр, ${date}`;
  return date;
}

/**
 * For a place in the western time zone (Баян-Өлгий, Ховд, Увс): «Ховдын цагаар 16:40».
 * Null for everywhere else, where Ulaanbaatar time is local time.
 */
export function westernTimeNote(unixS: number, aimag: string | undefined): string | null {
  if (offsetForAimag(aimag) !== HOVD_OFFSET_S) return null;
  return `Ховдын цагаар ${formatTime(unixS, HOVD_OFFSET_S)}`;
}

/* ------------------------------------------------------------------ */
/* Distance and size                                                   */
/* ------------------------------------------------------------------ */

/** «850 м» below a kilometre (to 10 m), «671 км» above (whole km). */
export function formatDistance(metres: number): string {
  const m = Math.max(0, metres);
  const rounded10 = Math.round(m / 10) * 10;
  if (rounded10 < 1000) return `${rounded10}${NBSP}м`;
  return `${formatInt(m / 1000)}${NBSP}км`;
}

/** Whole kilometres, always in km: «0 км», «671 км». For ranges and axis labels. */
export function formatKm(metres: number): string {
  return `${formatInt(Math.max(0, metres) / 1000)}${NBSP}км`;
}

/**
 * «312–405 км». A stretch within one kilometre keeps a decimal, «34.2–34.4 км»,
 * so it never reads like a length («34 км»).
 */
export function formatKmRange(fromM: number, toM: number): string {
  let a = formatInt(Math.max(0, fromM) / 1000);
  let b = formatInt(Math.max(0, toM) / 1000);
  if (a === b) {
    a = oneDecimal(Math.max(0, fromM) / 1000);
    b = oneDecimal(Math.max(0, toM) / 1000);
  }
  return a === b ? `${a}${NBSP}км` : `${a}${EN_DASH}${b}${NBSP}км`;
}

/** «2.4 МБ» (megabytes, 10^6). Under 10 MB with one decimal. */
export function formatMB(bytes: number): string {
  const mb = Math.max(0, bytes) / 1e6;
  return `${mb < 10 ? oneDecimal(mb) : formatInt(mb)}${NBSP}МБ`;
}

/** «2450 м» elevation. */
export function formatElevation(metres: number): string {
  return `${formatInt(metres)}${NBSP}м`;
}

/* ------------------------------------------------------------------ */
/* Weather                                                             */
/* ------------------------------------------------------------------ */

/** «−28°», «0°», «4°». Real minus sign; never «−0°». */
export function formatTemp(celsius: number): string {
  const r = Math.round(celsius);
  if (r === 0) return '0°';
  return r < 0 ? `${MINUS}${-r}°` : `${r}°`;
}

/** «18 м/с». */
export function formatWind(metresPerSecond: number): string {
  return `${Math.round(Math.max(0, metresPerSecond))}${NBSP}м/с`;
}

/** «2 см», «0.5 см» below 1 cm, «0 см». */
export function formatSnow(cm: number): string {
  const v = Math.max(0, cm);
  if (v === 0) return `0${NBSP}см`;
  if (v < 1) return `${oneDecimal(Math.max(0.1, v))}${NBSP}см`;
  return `${Math.round(v)}${NBSP}см`;
}

/** «300 м», «2 км», «10 км» (visibility). */
export function formatVisibility(metres: number): string {
  if (metres < 1000) return `${Math.round(metres / 50) * 50}${NBSP}м`;
  return `${formatInt(metres / 1000)}${NBSP}км`;
}

/** Wind direction (the direction it blows from) as a Mongolian compass word. */
export function windFrom(deg: number): string {
  const names = ['хойноос', 'зүүн хойноос', 'зүүнээс', 'зүүн өмнөөс', 'өмнөөс', 'баруун өмнөөс', 'баруунаас', 'баруун хойноос'];
  const i = Math.round((((deg % 360) + 360) % 360) / 45) % 8;
  return names[i];
}

/** Short Mongolian description of a WMO weather code: always a state (noun or adjective), never a verb. */
export function weatherText(code: number): string {
  if (code === 0) return 'Цэлмэг';
  if (code === 1) return 'Багавтар үүлтэй';
  if (code === 2) return 'Үүлтэй';
  if (code === 3) return 'Үүлэрхэг';
  if (code === 45) return 'Манан';
  if (code === 48) return 'Цантай манан';
  if (code >= 51 && code <= 55) return 'Шиврээ бороо';
  if (code === 56 || code === 57) return 'Хөлдөх шиврээ';
  if (code === 61) return 'Бага зэргийн бороо';
  if (code === 63) return 'Бороо';
  if (code === 65) return 'Их бороо';
  if (code === 66 || code === 67) return 'Хөлдөх бороо';
  if (code === 71) return 'Бага зэргийн цас';
  if (code === 73) return 'Цас';
  if (code === 75) return 'Их цас';
  if (code === 77) return 'Цасан мөхлөг';
  if (code === 80) return 'Түр зуурын бороо';
  if (code === 81) return 'Аадар бороо';
  if (code === 82) return 'Хүчтэй аадар бороо';
  if (code === 85) return 'Үе үе цас';
  if (code === 86) return 'Үе үе их цас';
  if (code === 95) return 'Аянга цахилгаантай бороо';
  if (code === 96 || code === 99) return 'Аянга цахилгаантай бороо, мөндөр';
  return 'Тодорхойгүй';
}

/* ------------------------------------------------------------------ */
/* Hazards                                                             */
/* ------------------------------------------------------------------ */

const HAZARD_NAMES: Record<HazardKind, [string, string]> = {
  blizzard: ['Цасан шуурга', 'Хүчтэй цасан шуурга'],
  wind: ['Хүчтэй салхи', 'Маш хүчтэй салхи'],
  snow: ['Цас', 'Их цас'],
  cold: ['Их хүйтэн', 'Хэт хүйтэн'],
  dark: ['Харанхуй', 'Харанхуй'],
  visibility: ['Үзэгдэх орчин муу', 'Үзэгдэх орчин маш муу'],
};

/** Display name of a hazard, with the stronger wording at the severe threshold. */
export function hazardName(kind: HazardKind, severe = false): string {
  return HAZARD_NAMES[kind][severe ? 1 : 0];
}

const DURING: Record<HazardKind, string> = {
  blizzard: 'цасан шуурганд',
  wind: 'хүчтэй салхинд',
  snow: 'цас орох үед',
  cold: 'их хүйтэнд',
  dark: 'харанхуйд',
  visibility: 'үзэгдэх орчин муу үед',
};

/**
 * Where a stretch of a condition starts and ends, as forecasters say it: an
 * adjective name («Үзэгдэх орчин муу») cannot take «эхэлнэ», so each kind has
 * its own verb. The stronger wording at the severe threshold.
 */
const EDGES: Record<HazardKind, { start: [string, string]; end: [string, string] }> = {
  blizzard: {
    start: ['Цасан шуурга эхэлнэ', 'Хүчтэй цасан шуурга эхэлнэ'],
    end: ['Цасан шуурга намдана', 'Хүчтэй цасан шуурга намдана'],
  },
  wind: { start: ['Салхи ширүүснэ', 'Салхи эрс ширүүснэ'], end: ['Салхи намдана', 'Салхи намдана'] },
  snow: { start: ['Цас орж эхэлнэ', 'Их цас орж эхэлнэ'], end: ['Цас орохоо болино', 'Цас орохоо болино'] },
  cold: { start: ['Их хүйтэн эхэлнэ', 'Хэт хүйтэн эхэлнэ'], end: ['Хүйтэн суларна', 'Хүйтэн суларна'] },
  dark: { start: ['Харанхуй болно', 'Харанхуй болно'], end: ['Үүр цайна', 'Үүр цайна'] },
  visibility: {
    start: ['Үзэгдэх орчин муудна', 'Үзэгдэх орчин эрс муудна'],
    end: ['Үзэгдэх орчин сайжирна', 'Үзэгдэх орчин сайжирна'],
  },
};

/** «Салхи ширүүснэ», «Цас орохоо болино», «Хэт хүйтэн эхэлнэ». */
export function hazardEdge(kind: HazardKind, severe: boolean, edge: 'start' | 'end'): string {
  return EDGES[kind][edge][severe ? 1 : 0];
}

/** «их хүйтэнд», «харанхуйд»: for «их хүйтэнд 2 цаг 10 мин». */
export function hazardDuring(kind: HazardKind): string {
  return DURING[kind];
}

/** First letter upper case (Mongolian-aware). */
export function capitalize(s: string): string {
  return s.charAt(0).toLocaleUpperCase('mn') + s.slice(1);
}

/** The same name in lower case for use inside a sentence. */
export function hazardNameLower(kind: HazardKind, severe = false): string {
  const n = hazardName(kind, severe);
  return n.charAt(0).toLocaleLowerCase('mn') + n.slice(1);
}

/**
 * The peak after a row where a condition starts, whose verb already says the
 * wind rises: «Салхи ширүүснэ, 24 м/с хүртэл», «Цасан шуурга эхэлнэ, салхи
 * 24 м/с хүртэл»; the other kinds as hazardPeak.
 */
export function edgePeak(kind: HazardKind, peak: number | undefined): string {
  if (peak === undefined || !Number.isFinite(peak)) return '';
  if (kind === 'wind') return `${formatWind(peak)} хүртэл`;
  if (kind === 'blizzard') return `салхи ${formatWind(peak)} хүртэл`;
  return hazardPeak(kind, peak);
}

/**
 * What the peak of a span means, as the phrase that follows the hazard name:
 * «−34° хүртэл», «ширүүсэхдээ 24 м/с», «цагт 3 см хүртэл», «300 м хүртэл».
 * Empty for darkness and for spans without a peak.
 */
export function hazardPeak(kind: HazardKind, peak: number | undefined): string {
  if (peak === undefined || !Number.isFinite(peak)) return '';
  switch (kind) {
    case 'cold':
      return `${formatTemp(peak)} хүртэл`;
    case 'wind':
      return `ширүүсэхдээ ${formatWind(peak)}`;
    case 'blizzard':
      return `салхи ширүүсэхдээ ${formatWind(peak)}`;
    case 'snow':
      return `цагт ${formatSnow(peak)} хүртэл`;
    case 'visibility':
      return `${formatVisibility(peak)} хүртэл`;
    case 'dark':
      return '';
  }
}

/** «Их хүйтэн, −34° хүртэл». */
export function describeSpan(span: Pick<HazardSpan, 'kind' | 'severe' | 'peak'>): string {
  const peak = hazardPeak(span.kind, span.peak);
  const name = hazardName(span.kind, span.severe);
  return peak ? `${name}, ${peak}` : name;
}

/** Visual class for a hazard: darkness, cold, everything else is caution; severe overrides. */
export function hazardTone(kind: HazardKind, severe: boolean): 'dark' | 'cold' | 'caution' | 'severe' {
  if (kind === 'dark') return 'dark';
  if (severe) return 'severe';
  if (kind === 'cold') return 'cold';
  return 'caution';
}

/* ------------------------------------------------------------------ */
/* Places                                                              */
/* ------------------------------------------------------------------ */

const KIND_NOUN: Partial<Record<PlaceKind, string>> = {
  lake: 'Нуур',
  /* Not a bare «Даваа», which also reads as Monday in the date lines. */
  pass: 'Уулын даваа',
  border: 'Хилийн боомт',
  camp: 'Жуулчны бааз',
};

/** A pass whose name already says what it is («Тахилтын даваа») needs no kind noun. */
const PASS_WORD = /(даваа|хөтөл|давхар)$/iu;

const CAPITAL = 'Улаанбаатар';

/** Official categories of protected areas, as an official name ends («… байгалийн цогцолборт газар»). */
const PARK_CATEGORY = /(байгалийн цогцолбор(?:т)? газар|дархан цаазат газ(?:ар|рын)|дурсгалт газар|байгалийн нөөц газар)$/iu;

/**
 * What a protected area is: the category its official name ends with
 * («Байгалийн цогцолборт газар» for Хустай), else «Тусгай хамгаалалттай газар».
 */
export function parkNoun(place: Place): string {
  for (const n of [place.name, ...(place.alt ?? [])]) {
    const m = PARK_CATEGORY.exec(n.trim());
    if (!m) continue;
    const words = m[1].toLowerCase().replace('цогцолбор газар', 'цогцолборт газар').replace('газрын', 'газар');
    return words[0].toUpperCase() + words.slice(1);
  }
  return 'Тусгай хамгаалалттай газар';
}

/**
 * The words that say what a place is, before its location, for kinds whose
 * name may not say it: «Нисэх буудал» (unless the name ends so), a protected
 * area's category. Nothing when the name already says it.
 */
export function kindNoun(place: Place): string | null {
  if (place.kind === 'airport') return place.name.trim().toLowerCase().endsWith('нисэх буудал') ? null : 'Нисэх буудал';
  if (place.kind === 'park') return /газа?р(ын)?$|нутаг$/iu.test(place.name.trim()) ? null : parkNoun(place);
  return null;
}

/**
 * The line under a place name in suggestions and the timeline:
 * «Хужирт сум, Өвөрхангай аймаг», «Баянзүрх дүүрэг, Улаанбаатар»,
 * «Өвөрхангай аймгийн төв», «Борнуур сум, Төв аймаг» (for «Тахилтын даваа»),
 * «Уулын даваа, Тариат сум, Архангай аймаг», «Нийслэл»; an airport or a
 * protected area whose name does not say what it is gets its kind first
 * («Байгалийн цогцолборт газар, Алтанбулаг сум, Төв аймаг»).
 */
export function placeSubtitle(place: Place): string {
  if (place.kind === 'capital') return 'Нийслэл';
  if (place.kind === 'aimag' && place.aimag) return `${place.aimag} аймгийн төв`;

  const parts: string[] = [];
  const noun = KIND_NOUN[place.kind] ?? kindNoun(place);
  if (noun && !(place.kind === 'pass' && PASS_WORD.test(place.name.trim()))) parts.push(noun);

  if (place.aimag === CAPITAL) {
    if (place.soum && !(place.kind === 'district' && place.soum === place.name)) {
      parts.push(`${place.soum} дүүрэг`);
    }
    parts.push(CAPITAL);
  } else {
    if (place.soum) parts.push(`${place.soum} сум`);
    if (place.aimag) parts.push(`${place.aimag} аймаг`);
  }
  return parts.join(', ');
}

/** «Хужирт орчим»: label for a GPS position next to a known settlement. */
export function nearLabel(placeName: string): string {
  return `${placeName} орчим`;
}

/** «47.9212, 106.9185». */
export function formatCoord(lat: number, lon: number): string {
  return `${lat.toFixed(4)}, ${lon.toFixed(4)}`;
}

/**
 * Beyond this the road network ends visibly short of a chosen place (a lake,
 * a pass off the road, a point on the steppe), and the app says so.
 */
export const SNAP_NOTE_M = 2000;

/**
 * «Хөвсгөл нуур: хамгийн ойрын зам 16 км зайтай. Зам хүртэлх энэ 16 км-ийг
 * зай, хугацаанд оруулаагүй.» The same sentences for either end; the name
 * stays in the nominative so no case ending has to be guessed, and the
 * distance (over SNAP_NOTE_M, so always in «км», read «километр») takes
 * «-ийг». Null when the place is on (or next to) a road.
 */
export function snapNote(placeName: string, snapM: number): string | null {
  if (!(snapM > SNAP_NOTE_M)) return null;
  const d = formatDistance(snapM);
  return `${placeName}: хамгийн ойрын зам ${d} зайтай. Зам хүртэлх энэ ${d}-ийг зай, хугацаанд оруулаагүй.`;
}
