/**
 * The departure picker's choices, in Ulaanbaatar time: a day (today and the
 * next 13 days) and a time of day in 30-minute steps, 24-hour. Pure, so the
 * rules are tested without a DOM.
 */

import { formatDayOption, formatTime } from '../../lib/format';
import { DAY, HOUR, MINUTE, nextWholeHour, startOfLocalDay } from '../../lib/time';
import { PAST_GRACE_S } from './controller';

/** Today plus the next 13 days. */
export const DAY_COUNT = 14;
export const SLOT_S = 30 * MINUTE;

export interface DayOption {
  /** Start of the day in Ulaanbaatar, unix seconds. */
  value: number;
  label: string;
  /** The forecast reaches (most of) this day. */
  covered: boolean;
}

export interface TimeOption {
  /** The departure itself, unix seconds. */
  value: number;
  label: string;
}

/**
 * A day counts as covered by the forecast when its middle lies before the
 * forecast's end, so a day the forecast reaches only for the small hours is
 * not offered as covered.
 */
export function dayCovered(dayStart: number, forecastEnd: number): boolean {
  return dayStart + 12 * HOUR <= forecastEnd;
}

/** The days to choose from; the departure's own day is always among them. */
export function dayOptions(now: number, departure: number, forecastEnd: number): DayOption[] {
  const today = startOfLocalDay(now);
  const days: number[] = [];
  for (let i = 0; i < DAY_COUNT; i++) days.push(today + i * DAY);
  const own = startOfLocalDay(departure);
  if (!days.includes(own)) {
    if (own < today) days.unshift(own);
    else days.push(own);
  }
  return days.map((d) => ({ value: d, label: formatDayOption(d, now), covered: dayCovered(d, forecastEnd) }));
}

/**
 * Times on the departure's day, every 30 minutes. Today starts at the first
 * slot not more than 30 minutes past. The departure's exact time is included
 * even when it is not on a slot (a link, a suggested departure).
 */
export function timeOptions(now: number, departure: number): TimeOption[] {
  const day = startOfLocalDay(departure);
  const earliest = now - PAST_GRACE_S;
  const values: number[] = [];
  for (let t = day; t < day + DAY; t += SLOT_S) {
    if (t >= earliest) values.push(t);
  }
  if (!values.includes(departure)) {
    const at = values.findIndex((v) => v > departure);
    values.splice(at < 0 ? values.length : at, 0, departure);
  }
  return values.map((v) => ({ value: v, label: formatTime(v) }));
}

/**
 * The same time of day on another day. If that is already past (today, at an
 * hour gone by), the next whole hour instead.
 */
export function withDay(departure: number, dayStart: number, now: number): number {
  const t = dayStart + (departure - startOfLocalDay(departure));
  return t < now - PAST_GRACE_S ? nextWholeHour(now) : t;
}
