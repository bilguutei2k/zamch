import { describe, expect, it } from 'vitest';
import { fromLocal } from '../lib/time';
import { SunTable, solarAltitude, sunEvents } from './sun';

const UB = { lat: 47.918, lon: 106.917 };

/**
 * Reference values: US Naval Observatory, Astronomical Applications API
 * ("Complete Sun and Moon Data for One Day"), fetched 2026-12-06:
 *   https://aa.usno.navy.mil/api/rstt/oneday?date=2026-12-21&coords=47.918,106.917&tz=8
 * USNO rounds to the minute, so we allow 60 s.
 */
const CASES: {
  name: string;
  lat: number;
  lon: number;
  offsetH: number;
  date: [number, number, number];
  dawn: string;
  sunrise: string;
  sunset: string;
  dusk: string;
}[] = [
  { name: 'Улаанбаатар, winter solstice', ...UB, offsetH: 8, date: [2026, 12, 21], dawn: '08:02', sunrise: '08:39', sunset: '17:02', dusk: '17:38' },
  { name: 'Улаанбаатар, summer solstice', ...UB, offsetH: 8, date: [2026, 6, 21], dawn: '04:12', sunrise: '04:53', sunset: '20:55', dusk: '21:36' },
  { name: 'Улаанбаатар, equinox', ...UB, offsetH: 8, date: [2026, 3, 20], dawn: '06:25', sunrise: '06:56', sunset: '19:04', dusk: '19:35' },
  // https://aa.usno.navy.mil/api/rstt/oneday?date=2026-12-21&coords=48.005,91.64&tz=7
  { name: 'Ховд (UTC+7), winter solstice', lat: 48.005, lon: 91.64, offsetH: 7, date: [2026, 12, 21], dawn: '08:04', sunrise: '08:40', sunset: '17:02', dusk: '17:39' },
];

function at(date: [number, number, number], hhmm: string, offsetH: number): number {
  const [h, m] = hhmm.split(':').map(Number);
  return fromLocal(date[0], date[1], date[2], h, m, offsetH * 3600);
}

describe('sunEvents', () => {
  for (const c of CASES) {
    it(`matches USNO within a minute: ${c.name}`, () => {
      const dayStart = fromLocal(c.date[0], c.date[1], c.date[2], 0, 0, c.offsetH * 3600);
      const ev = sunEvents(c.lat, c.lon, dayStart);
      for (const key of ['dawn', 'sunrise', 'sunset', 'dusk'] as const) {
        const got = ev[key];
        expect(got, key).not.toBeNull();
        expect(Math.abs(got! - at(c.date, c[key], c.offsetH)), key).toBeLessThanOrEqual(60);
      }
      expect(ev.dawn! < ev.sunrise! && ev.sunrise! < ev.sunset! && ev.sunset! < ev.dusk!).toBe(true);
    });
  }

  it('returns nulls in polar night and polar day', () => {
    const night = sunEvents(78.2, 15.6, Date.UTC(2026, 11, 21) / 1000);
    expect(night).toEqual({ sunrise: null, sunset: null, dawn: null, dusk: null });
    const day = sunEvents(78.2, 15.6, Date.UTC(2026, 5, 21) / 1000);
    expect(day).toEqual({ sunrise: null, sunset: null, dawn: null, dusk: null });
  });
});

describe('solarAltitude', () => {
  it('peaks at about 90 − latitude − 23.44° at the winter solstice transit', () => {
    // USNO upper transit 12:50 local; declination −23.44°.
    const noon = at([2026, 12, 21], '12:50', 8);
    expect(solarAltitude(UB.lat, UB.lon, noon)).toBeCloseTo(90 - UB.lat - 23.44, 1);
    expect(solarAltitude(UB.lat, UB.lon, noon)).toBeGreaterThan(solarAltitude(UB.lat, UB.lon, noon - 1800));
    expect(solarAltitude(UB.lat, UB.lon, noon)).toBeGreaterThan(solarAltitude(UB.lat, UB.lon, noon + 1800));
  });

  it('is −0.833° at sunrise and −6° at dawn', () => {
    const ev = sunEvents(UB.lat, UB.lon, fromLocal(2026, 12, 21));
    expect(solarAltitude(UB.lat, UB.lon, ev.sunrise!)).toBeCloseTo(-0.833, 1);
    expect(solarAltitude(UB.lat, UB.lon, ev.dawn!)).toBeCloseTo(-6, 1);
  });

  it('is deep below the horizon at local midnight in winter', () => {
    expect(solarAltitude(UB.lat, UB.lon, fromLocal(2026, 12, 21, 0, 30))).toBeLessThan(-50);
  });
});

describe('SunTable', () => {
  it('agrees with the direct computation', () => {
    const from = fromLocal(2026, 12, 6);
    const table = new SunTable(from, from + 4 * 86400);
    const rad = Math.PI / 180;
    let worst = 0;
    for (let t = from; t <= from + 4 * 86400; t += 997) {
      for (const [lat, lon] of [[47.9, 106.9], [49.6, 100.2], [43.6, 104.4], [48.0, 91.6]]) {
        const fast = Math.asin(table.sinAltitude(Math.sin(lat * rad), Math.cos(lat * rad), lon, t)) / rad;
        worst = Math.max(worst, Math.abs(fast - solarAltitude(lat, lon, t)));
      }
    }
    expect(worst).toBeLessThan(0.01);
  });

  it('falls back to the direct computation outside its window', () => {
    const from = fromLocal(2026, 12, 6);
    const table = new SunTable(from, from + 3600);
    const t = from + 30 * 86400;
    const rad = Math.PI / 180;
    const alt = Math.asin(table.sinAltitude(Math.sin(47.9 * rad), Math.cos(47.9 * rad), 106.9, t)) / rad;
    expect(alt).toBeCloseTo(solarAltitude(47.9, 106.9, t), 6);
  });
});
