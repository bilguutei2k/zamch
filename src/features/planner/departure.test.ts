import { describe, expect, it } from 'vitest';
import { fromLocal } from '../../lib/time';
import { DAY_COUNT, dayCovered, dayOptions, timeOptions, withDay } from './departure';

// Monday 7 December 2026, 14:10 in Ulaanbaatar.
const now = fromLocal(2026, 12, 7, 14, 10);
const fourDays = fromLocal(2026, 12, 11, 0, 0);

describe('departure days', () => {
  it('offers today and the next 13 days, today and tomorrow by name', () => {
    const days = dayOptions(now, fromLocal(2026, 12, 8, 7, 0), fourDays);
    expect(days).toHaveLength(DAY_COUNT);
    expect(days[0].label).toBe('Өнөөдөр, 12-р сарын 7, Даваа');
    expect(days[1].label).toBe('Маргааш, 12-р сарын 8, Мягмар');
    expect(days[2].label).toBe('12-р сарын 9, Лхагва');
    expect(days[13].label).toBe('12-р сарын 20, Ням');
  });

  it('marks the days the forecast reaches', () => {
    const days = dayOptions(now, now, fourDays);
    expect(days.map((d) => d.covered).slice(0, 6)).toEqual([true, true, true, true, false, false]);
    // A forecast that ends at 07:00 does not cover that day.
    expect(dayCovered(fromLocal(2026, 12, 11, 0, 0), fromLocal(2026, 12, 11, 7, 0))).toBe(false);
  });

  it('keeps a departure further out than two weeks among the choices', () => {
    const far = fromLocal(2027, 1, 15, 9, 0);
    const days = dayOptions(now, far, fourDays);
    expect(days).toHaveLength(DAY_COUNT + 1);
    expect(days.at(-1)!.label).toBe('1-р сарын 15, Баасан');
  });
});

describe('departure times', () => {
  it('lists every 30 minutes, 24-hour, on a later day', () => {
    const times = timeOptions(now, fromLocal(2026, 12, 8, 7, 0));
    expect(times).toHaveLength(48);
    expect(times[0].label).toBe('00:00');
    expect(times[15].label).toBe('07:30');
    expect(times.at(-1)!.label).toBe('23:30');
  });

  it('starts today at the first slot not more than 30 minutes past', () => {
    const times = timeOptions(now, fromLocal(2026, 12, 7, 15, 0));
    expect(times[0].label).toBe('14:00');
  });

  it('includes an exact departure that is not on a slot', () => {
    const t = fromLocal(2026, 12, 8, 7, 40);
    const labels = timeOptions(now, t).map((o) => o.label);
    expect(labels.slice(15, 18)).toEqual(['07:30', '07:40', '08:00']);
  });

  it('keeps the time of day when the day changes, unless that is past', () => {
    const dep = fromLocal(2026, 12, 9, 7, 0);
    expect(withDay(dep, fromLocal(2026, 12, 10), now)).toBe(fromLocal(2026, 12, 10, 7, 0));
    expect(withDay(dep, fromLocal(2026, 12, 7), now)).toBe(fromLocal(2026, 12, 7, 15, 0));
  });
});
