/**
 * How the results name days and moments. One rule everywhere in the results:
 * «Өнөөдөр», «Маргааш», then the weekday for the rest of the coming week
 * («Пүрэв»), «Өчигдөр» for yesterday, and the full date further away. A moment
 * during a trip carries its day whenever that day differs from the departure
 * day («маргааш 02:10»); on the departure day the time alone is enough.
 *
 * Inside a sentence the day word is written in lower case, and a weekday
 * takes «гараг» («даваа гараг 02:10», «даваа гарагийн 07:00 хүртэл») so it is
 * never read as «даваа», a mountain pass. A label on its own keeps the bare
 * capitalised weekday («Даваа»).
 */

import { EN_DASH, WEEKDAYS, dayDiff, formatDate, formatDateShort, formatTime } from '../../../lib/format';
import { localParts } from '../../../lib/time';

export function lowerFirst(s: string): string {
  return s.charAt(0).toLocaleLowerCase('mn') + s.slice(1);
}

/** Days ahead that are named by their weekday. */
const isWeekdayAhead = (d: number) => d >= 2 && d <= 6;

/** «Өнөөдөр», «Маргааш», «Пүрэв», «Өчигдөр», or «12-р сарын 20, Ням». A label on its own. */
export function dayName(t: number, now: number): string {
  const d = dayDiff(t, now);
  if (d === 0) return 'Өнөөдөр';
  if (d === 1) return 'Маргааш';
  if (d === -1) return 'Өчигдөр';
  if (isWeekdayAhead(d)) return WEEKDAYS[localParts(t).weekday];
  return formatDate(t);
}

/**
 * The day inside a sentence: «өнөөдөр», «маргааш», «пүрэв гараг» («пүрэв
 * гарагийн» before «хүртэл», with `until`), or the full date.
 */
export function dayInline(t: number, now: number, until = false): string {
  const d = dayDiff(t, now);
  if (isWeekdayAhead(d)) return `${lowerFirst(WEEKDAYS[localParts(t).weekday])} ${until ? 'гарагийн' : 'гараг'}`;
  return lowerFirst(dayName(t, now));
}

/**
 * The heading of a new day in a list: «Маргааш, 12-р сарын 10, Пүрэв»,
 * «Ням, 12-р сарын 13» (the weekday once), «12-р сарын 20, Ням».
 */
export function dayHeading(t: number, now: number): string {
  const d = dayDiff(t, now);
  const name = dayName(t, now);
  if (isWeekdayAhead(d)) return `${name}, ${formatDateShort(t)}`;
  if (d >= -1 && d <= 1) return `${name}, ${formatDate(t)}`;
  return name;
}

/** «Маргааш 07:40», «Пүрэв 07:40»: a label on its own. */
export function whenText(t: number, now: number): string {
  return `${dayName(t, now)} ${formatTime(t)}`;
}

/** «маргааш 07:40», «пүрэв гараг 07:40»; «пүрэв гарагийн 07:40» before «хүртэл» (`until`). */
export function whenInline(t: number, now: number, until = false): string {
  return `${dayInline(t, now, until)} ${formatTime(t)}`;
}

/** True when two moments fall on different Ulaanbaatar days. */
export function otherDay(t: number, ref: number): boolean {
  return dayDiff(t, ref) !== 0;
}

/**
 * A moment of the trip that left at `ref`: «16:38» on the departure day,
 * «маргааш 02:10», «пүрэв гараг 02:10» on another day; with `capital`, a
 * label on its own: «Маргааш 02:10», «Пүрэв 02:10».
 */
export function etaText(t: number, ref: number, now: number, capital = false): string {
  if (!otherDay(t, ref)) return formatTime(t);
  return capital ? whenText(t, now) : whenInline(t, now);
}

/**
 * A stretch of the trip in time: «06:12–09:53», «22:10 – маргааш 01:30»,
 * «маргааш 01:00–03:00», «22:10 – пүрэв гараг 01:30». Days are named
 * relative to the departure `ref`.
 */
export function timeRangeText(from: number, to: number, ref: number, now: number): string {
  const a = etaText(from, ref, now);
  if (!otherDay(to, from)) return `${a}${EN_DASH}${formatTime(to)}`;
  return `${a} ${EN_DASH} ${whenInline(to, now)}`;
}

/**
 * A sentence with its number ranges kept on one line: a word joiner after
 * each en dash between digits («03:10–⁠03:43», «39–⁠73 км»), so a line never
 * breaks inside a range. Invisible, and not read out.
 */
export function keepRanges(s: string): string {
  return s.replace(/(\d)–(?=\d)/g, '$1–\u2060');
}
