import { describe, expect, it } from 'vitest';
import { fromLocal } from '../../lib/time';
import {
  dateGenitive,
  departureChanged,
  forecastErrorText,
  forecastFromCache,
  forecastReady,
  forecastRetryable,
  graphOffline,
  graphProgress,
  momentInline,
  pastDeparture,
  routeFound,
} from './copy';

/** Tuesday 8 December 2026, 09:10 in Ulaanbaatar (7 December was a Monday). */
const now = fromLocal(2026, 12, 8, 9, 10);
const plain = (s: string) => s.replace(/ /g, ' ');

describe('moments inside a sentence', () => {
  it('name the day with the results’ own words, a weekday with «гарагийн»', () => {
    expect(momentInline(fromLocal(2026, 12, 8, 8, 34), now)).toBe('өнөөдөр 08:34');
    expect(momentInline(fromLocal(2026, 12, 7, 22, 10), now)).toBe('өчигдөр 22:10');
    expect(momentInline(fromLocal(2026, 12, 9, 7, 0), now)).toBe('маргааш 07:00');
    expect(momentInline(fromLocal(2026, 12, 10, 7, 0), now)).toBe('пүрэв гарагийн 07:00');
  });

  it('give a date without a weekday further away, never «Нөгөөдөр» or a capitalised weekday', () => {
    expect(momentInline(fromLocal(2026, 12, 6, 8, 29), now)).toBe('12-р сарын 6-ны 08:29');
    expect(momentInline(fromLocal(2026, 12, 21, 2, 10), now)).toBe('12-р сарын 21-ний 02:10');
    for (let d = 1; d <= 22; d++) {
      const s = momentInline(fromLocal(2026, 12, d, 12, 0), now);
      expect(s).not.toMatch(/Нөгөөдөр|Даваа|Мягмар|Лхагва|Пүрэв|Баасан|Бямба|Ням/);
    }
  });

  it('put the genitive ending a day of the month takes when read', () => {
    expect(dateGenitive('2026 оны 12-р сарын 6')).toBe('2026 оны 12-р сарын 6-ны');
    expect(dateGenitive('12-р сарын 1')).toBe('12-р сарын 1-ний');
    expect(dateGenitive('12-р сарын 4')).toBe('12-р сарын 4-ний');
    expect(dateGenitive('12-р сарын 9')).toBe('12-р сарын 9-ний');
    expect(dateGenitive('12-р сарын 10')).toBe('12-р сарын 10-ны');
    expect(dateGenitive('12-р сарын 30')).toBe('12-р сарын 30-ны');
  });
});

describe('announcements', () => {
  it('say the arrival with its day after a departure change', () => {
    const text = departureChanged(fromLocal(2026, 12, 8, 23, 0), fromLocal(2026, 12, 9, 10, 26), now, null);
    expect(text).toBe('Гарах цаг: өнөөдөр 23:00. Маргааш 10:26 цагт хүрнэ.');
    expect(departureChanged(fromLocal(2026, 12, 10, 7, 0), fromLocal(2026, 12, 10, 18, 40), now, 'Замд хүчтэй салхи.')).toBe(
      'Гарах цаг: пүрэв гарагийн 07:00. Пүрэв гарагийн 18:40 цагт хүрнэ. Замд хүчтэй салхи.',
    );
  });

  it('give the arrival with the route found, and the finding with the forecast', () => {
    const found = routeFound(776_000, 11 * 3600 + 27 * 60, fromLocal(2026, 12, 8, 20, 26), now);
    expect(plain(found)).toBe('Зам олдлоо: 776 км, замд 11 цаг 27 мин. Өнөөдөр 20:26 цагт хүрнэ.');
    expect(plain(routeFound(776_000, 3600, null, now))).toBe('Зам олдлоо: 776 км, замд 1 цаг.');
    expect(forecastReady('Урьдчилсан мэдээгээр замд цаг агаарын хувьд анхаарах зүйл байхгүй.')).toBe(
      'Замын дагуух цаг агаарын урьдчилсан мэдээ ирлээ. Урьдчилсан мэдээгээр замд цаг агаарын хувьд анхаарах зүйл байхгүй.',
    );
  });
});

describe('notices', () => {
  it('say when a stored forecast was fetched, «мэдээ» not three times over', () => {
    const at = fromLocal(2026, 12, 8, 8, 34);
    expect(forecastFromCache(at, now, true)).toBe(
      'Шинэ мэдээ ирээгүй тул өнөөдөр 08:34 цагт татсан мэдээг харуулж байна.',
    );
    expect(forecastFromCache(fromLocal(2026, 12, 7, 23, 50), now, false)).toBe(
      'Интернэт холболтгүй тул өчигдөр 23:50 цагт татсан урьдчилсан мэдээг харуулж байна.',
    );
  });

  it('name the departure a shared link had, once it has passed', () => {
    expect(pastDeparture(fromLocal(2026, 12, 8, 8, 0), now)).toBe(
      'Холбоос дахь гарах цаг (өнөөдөр 08:00) өнгөрсөн тул дараагийн бүтэн цагаар тооцоолсон.',
    );
    expect(pastDeparture(fromLocal(2026, 12, 1, 8, 0), now)).toContain('(12-р сарын 1-ний 08:00)');
    // Another year says which (qa-11).
    expect(pastDeparture(fromLocal(2020, 9, 13, 20, 27), now)).toBe(
      'Холбоос дахь гарах цаг (2020 оны 9-р сарын 13-ны 20:27) өнгөрсөн тул дараагийн бүтэн цагаар тооцоолсон.',
    );
  });

  it('never end on «Дахин оролдоно уу.» where a «Дахин оролдох» button follows (copy-2)', () => {
    for (const kind of ['unreachable', 'timeout', 'rate-limited', 'server', 'bad-response'] as const) {
      expect(forecastRetryable({ kind })).toBe(true);
      expect(forecastErrorText({ kind })).not.toMatch(/оролдоно уу/i);
    }
    expect(forecastErrorText({ kind: 'rate-limited', limit: 'hourly' })).not.toMatch(/оролдоно уу/i);
  });

  it('give what has arrived and the whole with the same precision (copy-13)', () => {
    expect(plain(graphProgress(1_000_000, 1_902_800))).toBe('Замын сүлжээг татаж байна: 1.0 / 1.9 МБ.');
    expect(plain(graphProgress(0, 1_902_800))).toBe('Замын сүлжээг татаж байна: 0.0 / 1.9 МБ.');
    expect(plain(graphProgress(640_000, null))).toBe('Замын сүлжээг татаж байна: 0.6 МБ.');
  });

  it('do not offer a retry the service will refuse until tomorrow', () => {
    const daily = { kind: 'rate-limited' as const, limit: 'daily' as const };
    expect(forecastRetryable(daily)).toBe(false);
    expect(forecastErrorText(daily)).toMatch(/Маргааш дахин оролдоно уу\.$/);
    expect(forecastRetryable({ kind: 'rate-limited' })).toBe(true);
    expect(forecastErrorText({ kind: 'rate-limited' })).not.toContain('хязгаар');
  });

  it('say offline only what is known about the road network', () => {
    expect(plain(graphOffline(1_902_800))).toContain('Замын сүлжээ (1.9 МБ) энэ төхөөрөмжид хадгалагдаагүй тул');
  });
});
