/**
 * How the results name days and moments. One rule everywhere in the results:
 * «Өнөөдөр», «Маргааш», then the weekday for the rest of the coming week
 * («Пүрэв»), «Өчигдөр» for yesterday, and the full date further away. A moment
 * during a trip carries its day whenever that day differs from the departure
 * day («маргааш 02:10»); on the departure day the time alone is enough.
 *
 * Inside a sentence the day word is written in lower case, at the start of a
 * line or label with a capital.
 */

import { EN_DASH, WEEKDAYS, dayDiff, formatDate, formatTime } from '../../../lib/format';
import { localParts } from '../../../lib/time';

export function lowerFirst(s: string): string {
  return s.charAt(0).toLocaleLowerCase('mn') + s.slice(1);
}

/** «Өнөөдөр», «Маргааш», «Пүрэв», «Өчигдөр», or «12-р сарын 20, Ням». */
export function dayName(t: number, now: number): string {
  const d = dayDiff(t, now);
  if (d === 0) return 'Өнөөдөр';
  if (d === 1) return 'Маргааш';
  if (d === -1) return 'Өчигдөр';
  if (d >= 2 && d <= 6) return WEEKDAYS[localParts(t).weekday];
  return formatDate(t);
}

/** «Маргааш 07:40». */
export function whenText(t: number, now: number): string {
  return `${dayName(t, now)} ${formatTime(t)}`;
}

/** True when two moments fall on different Ulaanbaatar days. */
export function otherDay(t: number, ref: number): boolean {
  return dayDiff(t, ref) !== 0;
}

/**
 * A moment of the trip that left at `ref`: «16:38» on the departure day,
 * «маргааш 02:10» (or «Маргааш 02:10» with `capital`) on another day.
 */
export function etaText(t: number, ref: number, now: number, capital = false): string {
  if (!otherDay(t, ref)) return formatTime(t);
  const day = dayName(t, now);
  return `${capital ? day : lowerFirst(day)} ${formatTime(t)}`;
}

/**
 * A stretch of the trip in time: «06:12–09:53», «22:10 – маргааш 01:30»,
 * «маргааш 01:00–03:00». Days are named relative to the departure `ref`.
 */
export function timeRangeText(from: number, to: number, ref: number, now: number): string {
  const a = etaText(from, ref, now);
  if (!otherDay(to, from)) return `${a}${EN_DASH}${formatTime(to)}`;
  return `${a} ${EN_DASH} ${lowerFirst(dayName(to, now))} ${formatTime(to)}`;
}

/**
 * A sentence with its number ranges kept on one line: a word joiner after
 * each en dash between digits («03:10–⁠03:43», «39–⁠73 км»), so a line never
 * breaks inside a range. Invisible, and not read out.
 */
export function keepRanges(s: string): string {
  return s.replace(/(\d)–(?=\d)/g, '$1–⁠');
}
