import { describe, expect, it } from 'vitest';
import { fromLocal } from '../../lib/time';
import { timeOptions } from './departure';
import { upcomingTimes } from './TripForm';
import { mayOutrunForecast } from './PlannerPage';

describe('departure times for today', () => {
  it('start at the next half hour, never at a time already gone', () => {
    const now = fromLocal(2026, 12, 7, 2, 55);
    const departure = fromLocal(2026, 12, 7, 3, 0);
    const labels = upcomingTimes(timeOptions(now, departure), now, departure).map((o) => o.label);
    expect(labels[0]).toBe('03:00');
    expect(labels).not.toContain('02:30');
  });

  it('keep a departure from a link that is a little past, so the list shows it', () => {
    const now = fromLocal(2026, 12, 7, 3, 45);
    const departure = fromLocal(2026, 12, 7, 3, 30);
    const labels = upcomingTimes(timeOptions(now, departure), now, departure).map((o) => o.label);
    expect(labels.slice(0, 2)).toEqual(['03:30', '04:00']);
    expect(labels).not.toContain('03:00');
  });

  it('leave another day whole', () => {
    const now = fromLocal(2026, 12, 7, 14, 10);
    const departure = fromLocal(2026, 12, 8, 7, 0);
    expect(upcomingTimes(timeOptions(now, departure), now, departure)).toHaveLength(48);
  });
});

describe('room for what the forecast does not cover', () => {
  // 7 December 2026, 14:10 Ulaanbaatar = 06:10 UTC; the forecast runs to 11 December 23:00 UTC.
  const now = fromLocal(2026, 12, 7, 14, 10);
  it('is not held for a trip that leaves today or tomorrow', () => {
    expect(mayOutrunForecast(fromLocal(2026, 12, 8, 7, 0), now)).toBe(false);
  });
  it('is held when the trip may run past the forecast, and not once it starts after it', () => {
    expect(mayOutrunForecast(fromLocal(2026, 12, 11, 7, 0), now)).toBe(true);
    expect(mayOutrunForecast(fromLocal(2026, 12, 13, 7, 0), now)).toBe(false);
  });
});
