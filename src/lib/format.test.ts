import { describe, expect, it } from 'vitest';
import type { Place } from '../contracts';
import {
  describeSpan,
  formatCoord,
  formatDate,
  formatDateLong,
  formatDay,
  formatDayOption,
  formatDistance,
  formatDuration,
  formatElevation,
  formatInt,
  formatIsoDate,
  formatKm,
  formatKmRange,
  formatMB,
  formatSnow,
  formatTemp,
  formatTime,
  formatVisibility,
  formatWhen,
  formatWhenInline,
  formatWind,
  hazardName,
  hazardNameLower,
  hazardTone,
  placeSubtitle,
  relativeDay,
  weatherText,
  westernTimeNote,
  windFrom,
} from './format';
import { fromLocal } from './time';
import { snapNote } from './format';

/** Replace the no-break spaces so expectations read like the copy deck. */
const plain = (s: string) => s.replace(/ /g, ' ');

const place = (p: Partial<Place>): Place => ({
  id: 'n1',
  name: 'Хужирт',
  kind: 'town',
  lat: 46.9,
  lon: 102.77,
  rank: 1,
  node: 0,
  snapM: 0,
  ...p,
});

describe('numbers', () => {
  it('groups only from 10 000 up', () => {
    expect(formatInt(9999)).toBe('9999');
    expect(plain(formatInt(10000))).toBe('10 000');
    expect(plain(formatInt(1234567))).toBe('1 234 567');
    expect(formatInt(-5)).toBe('−5');
  });
});

describe('time', () => {
  // 2026-12-07 07:40 in Ulaanbaatar is a Monday.
  const t = fromLocal(2026, 12, 7, 7, 40);

  it('formats 24-hour Ulaanbaatar time', () => {
    expect(formatTime(t)).toBe('07:40');
    expect(formatTime(fromLocal(2026, 12, 7, 23, 5))).toBe('23:05');
    expect(formatTime(fromLocal(2026, 12, 7, 0, 0))).toBe('00:00');
  });

  it('formats durations', () => {
    expect(plain(formatDuration(9 * 3600 + 40 * 60))).toBe('9 цаг 40 мин');
    expect(plain(formatDuration(45 * 60))).toBe('45 мин');
    expect(plain(formatDuration(3 * 3600))).toBe('3 цаг');
    expect(plain(formatDuration(0))).toBe('0 мин');
    expect(plain(formatDuration(89))).toBe('1 мин');
    expect(plain(formatDuration(59 * 60 + 40))).toBe('1 цаг');
  });

  it('keeps the unit on the number with a no-break space', () => {
    expect(formatDuration(45 * 60)).toBe('45 мин');
  });

  it('formats dates with month ordinal and weekday', () => {
    expect(formatDate(t)).toBe('12-р сарын 7, Даваа');
    expect(formatDate(fromLocal(2027, 1, 3, 12))).toBe('1-р сарын 3, Ням');
  });

  it('uses Ulaanbaatar days, not UTC days', () => {
    // 01:30 local on the 8th is still the 7th in UTC.
    expect(formatDate(fromLocal(2026, 12, 8, 1, 30))).toBe('12-р сарын 8, Мягмар');
  });

  it('says today, tomorrow, the day after', () => {
    const now = fromLocal(2026, 12, 6, 22, 0);
    expect(relativeDay(fromLocal(2026, 12, 6, 23, 59), now)).toBe('Өнөөдөр');
    expect(relativeDay(fromLocal(2026, 12, 7, 0, 1), now)).toBe('Маргааш');
    expect(relativeDay(fromLocal(2026, 12, 8, 12), now)).toBe('Нөгөөдөр');
    expect(relativeDay(fromLocal(2026, 12, 5, 12), now)).toBe('Өчигдөр');
    expect(relativeDay(fromLocal(2026, 12, 9, 12), now)).toBeNull();
    expect(formatDay(fromLocal(2026, 12, 9, 12), now)).toBe('12-р сарын 9, Лхагва');
    expect(formatWhen(fromLocal(2026, 12, 7, 7, 40), now)).toBe('Маргааш 07:40');
  });

  it('labels departure days: today and tomorrow by name, then the date', () => {
    const now = fromLocal(2026, 12, 7, 14, 10);
    expect(formatDayOption(fromLocal(2026, 12, 7, 0, 0), now)).toBe('Өнөөдөр, 12-р сарын 7, Даваа');
    expect(formatDayOption(fromLocal(2026, 12, 8, 0, 0), now)).toBe('Маргааш, 12-р сарын 8, Мягмар');
    expect(formatDayOption(fromLocal(2026, 12, 9, 0, 0), now)).toBe('12-р сарын 9, Лхагва');
    expect(formatWhenInline(fromLocal(2026, 12, 7, 5, 48), now)).toBe('өнөөдөр 05:48');
    expect(formatWhenInline(fromLocal(2026, 12, 10, 5, 48), now)).toBe('12-р сарын 10, Пүрэв 05:48');
  });

  it('writes data dates with the year, in Ulaanbaatar time', () => {
    expect(formatDateLong(fromLocal(2026, 12, 5, 12))).toBe('2026 оны 12-р сарын 5');
    // 21:22 UTC on the 5th is 05:22 on the 6th in Ulaanbaatar.
    expect(formatIsoDate('2026-12-05T21:22:02Z')).toBe('2026 оны 12-р сарын 6');
    expect(formatIsoDate('not a date')).toBeNull();
  });

  it('notes the western time zone only for Баян-Өлгий, Ховд, Увс', () => {
    const arr = fromLocal(2026, 12, 7, 17, 40);
    expect(westernTimeNote(arr, 'Ховд')).toBe('Ховдын цагаар 16:40');
    expect(westernTimeNote(arr, 'Увс')).toBe('Ховдын цагаар 16:40');
    expect(westernTimeNote(arr, 'Хөвсгөл')).toBeNull();
    expect(westernTimeNote(arr, undefined)).toBeNull();
  });
});

describe('distance', () => {
  it('uses metres below a kilometre and whole kilometres above', () => {
    expect(plain(formatDistance(671_400))).toBe('671 км');
    expect(plain(formatDistance(850))).toBe('850 м');
    expect(plain(formatDistance(846))).toBe('850 м');
    expect(plain(formatDistance(996))).toBe('1 км');
    expect(plain(formatDistance(0))).toBe('0 м');
    expect(plain(formatDistance(1_640))).toBe('2 км');
  });

  it('formats km, ranges, sizes and elevation', () => {
    expect(plain(formatKm(300))).toBe('0 км');
    expect(plain(formatKmRange(312_300, 405_100))).toBe('312–405 км');
    expect(plain(formatKmRange(34_200, 34_400))).toBe('34.2–34.4 км');
    expect(plain(formatKmRange(600, 900))).toBe('0.6–0.9 км');
    expect(plain(formatKmRange(34_210, 34_240))).toBe('34.2 км');
    expect(plain(formatMB(2_430_000))).toBe('2.4 МБ');
    expect(plain(formatMB(3_000_000))).toBe('3 МБ');
    expect(plain(formatMB(12_600_000))).toBe('13 МБ');
    expect(plain(formatElevation(2450.4))).toBe('2450 м');
  });
});

describe('weather values', () => {
  it('uses the real minus sign and never shows −0°', () => {
    expect(formatTemp(-28.2)).toBe('−28°');
    expect(formatTemp(-28.2)).toContain('−');
    expect(formatTemp(-0.3)).toBe('0°');
    expect(formatTemp(4.6)).toBe('5°');
  });

  it('formats wind, snow, visibility', () => {
    expect(plain(formatWind(18.4))).toBe('18 м/с');
    expect(plain(formatSnow(2.2))).toBe('2 см');
    expect(plain(formatSnow(0.5))).toBe('0.5 см');
    expect(plain(formatSnow(0))).toBe('0 см');
    expect(plain(formatVisibility(320))).toBe('300 м');
    expect(plain(formatVisibility(2400))).toBe('2 км');
  });

  it('names wind directions', () => {
    expect(windFrom(0)).toBe('хойноос');
    expect(windFrom(359)).toBe('хойноос');
    expect(windFrom(270)).toBe('баруунаас');
    expect(windFrom(-90)).toBe('баруунаас');
    expect(windFrom(135)).toBe('зүүн өмнөөс');
  });

  it('describes WMO codes', () => {
    expect(weatherText(0)).toBe('Цэлмэг');
    expect(weatherText(75)).toBe('Их цас');
    expect(weatherText(1234)).toBe('Тодорхойгүй');
  });
});

describe('hazards', () => {
  it('uses the glossary words', () => {
    expect(hazardName('blizzard')).toBe('Цасан шуурга');
    expect(hazardName('wind')).toBe('Хүчтэй салхи');
    expect(hazardName('snow')).toBe('Цас');
    expect(hazardName('cold')).toBe('Их хүйтэн');
    expect(hazardName('dark')).toBe('Харанхуй');
    expect(hazardName('visibility')).toBe('Үзэгдэх орчин муу');
    expect(hazardNameLower('cold')).toBe('их хүйтэн');
  });

  it('describes spans with their peak', () => {
    expect(describeSpan({ kind: 'cold', severe: false, peak: -34.4 })).toBe('Их хүйтэн, −34° хүртэл');
    expect(plain(describeSpan({ kind: 'wind', severe: true, peak: 26 }))).toBe('Маш хүчтэй салхи, ширүүсэхдээ 26 м/с');
    expect(describeSpan({ kind: 'dark', severe: false })).toBe('Харанхуй');
    expect(plain(describeSpan({ kind: 'visibility', severe: false, peak: 480 }))).toBe(
      'Үзэгдэх орчин муу, 500 м хүртэл',
    );
  });

  it('maps hazards to colour tones', () => {
    expect(hazardTone('dark', false)).toBe('dark');
    expect(hazardTone('cold', false)).toBe('cold');
    expect(hazardTone('cold', true)).toBe('severe');
    expect(hazardTone('wind', false)).toBe('caution');
    expect(hazardTone('blizzard', true)).toBe('severe');
  });
});

describe('place subtitles', () => {
  it('formats a soum in an aimag', () => {
    expect(placeSubtitle(place({ soum: 'Хужирт', aimag: 'Өвөрхангай' }))).toBe('Хужирт сум, Өвөрхангай аймаг');
  });

  it('formats a district inside the capital', () => {
    expect(placeSubtitle(place({ name: 'Яармаг', kind: 'district', soum: 'Хан-Уул', aimag: 'Улаанбаатар' }))).toBe(
      'Хан-Уул дүүрэг, Улаанбаатар',
    );
    expect(placeSubtitle(place({ name: 'Баянзүрх', kind: 'district', soum: 'Баянзүрх', aimag: 'Улаанбаатар' }))).toBe(
      'Улаанбаатар',
    );
    expect(placeSubtitle(place({ name: 'Гачуурт', kind: 'village', soum: 'Баянзүрх', aimag: 'Улаанбаатар' }))).toBe(
      'Баянзүрх дүүрэг, Улаанбаатар',
    );
  });

  it('formats aimag centres, the capital and named features', () => {
    expect(placeSubtitle(place({ name: 'Арвайхээр', kind: 'aimag', aimag: 'Өвөрхангай' }))).toBe(
      'Өвөрхангай аймгийн төв',
    );
    expect(placeSubtitle(place({ name: 'Улаанбаатар', kind: 'capital', aimag: 'Улаанбаатар' }))).toBe('Нийслэл');
    expect(placeSubtitle(place({ name: 'Хөвсгөл', kind: 'lake', aimag: 'Хөвсгөл' }))).toBe('Нуур, Хөвсгөл аймаг');
    expect(placeSubtitle(place({ name: 'Тахилтын даваа', kind: 'pass', soum: 'Борнуур', aimag: 'Төв' }))).toBe(
      'Борнуур сум, Төв аймаг',
    );
    expect(placeSubtitle(place({ name: 'Солонгот', kind: 'pass', soum: 'Тариат', aimag: 'Архангай' }))).toBe(
      'Уулын даваа, Тариат сум, Архангай аймаг',
    );
    expect(placeSubtitle(place({ name: 'Х', kind: 'town' }))).toBe('');
  });

  it('formats coordinates', () => {
    expect(formatCoord(47.92123, 106.91849)).toBe('47.9212, 106.9185');
  });
});

describe('snap note', () => {
  it('says how far the road ends from the place, only beyond 2 km', () => {
    expect(snapNote('Хөвсгөл нуур', 15_878)).toBe('Хөвсгөл нуур: хамгийн ойрын зам 16\u00a0км зайтай, энэ хэсгийг тооцоогүй.');
    expect(snapNote('Дархан', 1_900)).toBeNull();
    expect(snapNote('Дархан', NaN)).toBeNull();
  });
});
