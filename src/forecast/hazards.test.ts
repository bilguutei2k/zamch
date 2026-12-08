import { describe, expect, it } from 'vitest';
import type { Conditions, HazardKind } from '../contracts';
import {
  HAZARD_ROUNDING,
  HAZARD_THRESHOLDS,
  hazardsFor,
  shownGust,
  shownSnowfall,
  shownTemp,
  shownVisibility,
} from './hazards';

const calm: Omit<Conditions, 'hazards'> = {
  time: 0,
  temp: -10,
  feels: -14,
  wind: 3,
  gust: 5,
  windDir: 270,
  snowfall: 0,
  precip: 0,
  code: 0,
  visibility: 20000,
  snowDepth: 0,
  sunAltitude: 20,
};

function kinds(c: Partial<Omit<Conditions, 'hazards'>>): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const h of hazardsFor({ ...calm, ...c })) out[h.kind] = h.severe;
  return out;
}

describe('HAZARD_THRESHOLDS', () => {
  it('has exactly the agreed shape', () => {
    expect(Object.keys(HAZARD_THRESHOLDS)).toEqual(['cold', 'wind', 'snow', 'blizzard', 'visibility', 'dark']);
    expect(Object.keys(HAZARD_THRESHOLDS.cold)).toEqual(['tempC', 'severeTempC']);
    expect(Object.keys(HAZARD_THRESHOLDS.wind)).toEqual(['gustMs', 'severeGustMs']);
    expect(Object.keys(HAZARD_THRESHOLDS.snow)).toEqual(['cmPerHour', 'severeCmPerHour']);
    expect(Object.keys(HAZARD_THRESHOLDS.blizzard)).toEqual([
      'gustMs',
      'fallingSnowCmPerHour',
      'lyingSnowM',
      'lyingSnowGustMs',
      'severeGustMs',
    ]);
    expect(Object.keys(HAZARD_THRESHOLDS.visibility)).toEqual(['m', 'severeM']);
    expect(Object.keys(HAZARD_THRESHOLDS.dark)).toEqual(['sunAltitudeDeg']);
  });
});

describe('hazardsFor', () => {
  it('reports nothing in calm daylight', () => {
    expect(hazardsFor(calm)).toEqual([]);
  });

  it('cold at −30 and severe at −38, inclusive, as the temperature is shown (whole degrees)', () => {
    expect(kinds({ temp: -29 })).toEqual({});
    // −29.5 is shown as «−29°» (Math.round), −29.51 as «−30°».
    expect(kinds({ temp: -29.5 })).toEqual({});
    expect(kinds({ temp: -29.51 })).toEqual({ cold: false });
    expect(kinds({ temp: -30 })).toEqual({ cold: false });
    expect(kinds({ temp: -37.5 })).toEqual({ cold: false });
    expect(kinds({ temp: -37.51 })).toEqual({ cold: true });
    expect(kinds({ temp: -38 })).toEqual({ cold: true });
  });

  it('wind at 15 m/s gusts and severe at 20, inclusive, as shown (whole m/s)', () => {
    expect(kinds({ gust: 14.49 })).toEqual({});
    expect(kinds({ gust: 14.5 })).toEqual({ wind: false });
    expect(kinds({ gust: 15 })).toEqual({ wind: false });
    expect(kinds({ gust: 19.49 })).toEqual({ wind: false });
    expect(kinds({ gust: 19.5 })).toEqual({ wind: true });
  });

  it('snow at 0.3 cm/h and severe at 1 cm/h, in light wind, as shown (0.1 cm)', () => {
    expect(kinds({ snowfall: 0.24 })).toEqual({});
    expect(kinds({ snowfall: 0.25 })).toEqual({ snow: false });
    expect(kinds({ snowfall: 0.3 })).toEqual({ snow: false });
    expect(kinds({ snowfall: 0.94 })).toEqual({ snow: false });
    expect(kinds({ snowfall: 0.95 })).toEqual({ snow: true });
    expect(kinds({ snowfall: 1 })).toEqual({ snow: true });
  });

  it('blizzard from falling snow and wind replaces snow', () => {
    expect(kinds({ snowfall: 0.1, gust: 11.49 })).toEqual({});
    expect(kinds({ snowfall: 0.1, gust: 12 })).toEqual({ blizzard: false });
    expect(kinds({ snowfall: 0.04, gust: 12 })).toEqual({});
    expect(kinds({ snowfall: 0.05, gust: 12 })).toEqual({ blizzard: false });
    expect(kinds({ snowfall: 0.5, gust: 12 })).toEqual({ blizzard: false });
  });

  it('blizzard from lying snow needs 3 cm and 17 m/s gusts', () => {
    expect(kinds({ snowDepth: 0.03, gust: 16.49 })).toEqual({ wind: false });
    expect(kinds({ snowDepth: 0.03, gust: 17 })).toEqual({ blizzard: false, wind: false });
    expect(kinds({ snowDepth: 0.029, gust: 17 })).toEqual({ wind: false });
    expect(kinds({ snowDepth: null, gust: 17 })).toEqual({ wind: false });
  });

  it('blizzard is severe at 20 m/s gusts or at severe snowfall; wind is still reported on its own', () => {
    expect(kinds({ snowfall: 0.2, gust: 20 })).toEqual({ blizzard: true, wind: true });
    expect(kinds({ snowfall: 1.0, gust: 12 })).toEqual({ blizzard: true });
    expect(kinds({ snowDepth: 0.2, gust: 19.4 })).toEqual({ blizzard: false, wind: false });
  });

  it('visibility below 1000 m and severe below 200 m, as shown (50 m steps), only when known', () => {
    expect(kinds({ visibility: 1000 })).toEqual({});
    // 980 m is shown as «1000 м»: not below 1000.
    expect(kinds({ visibility: 980 })).toEqual({});
    expect(kinds({ visibility: 974 })).toEqual({ visibility: false });
    expect(kinds({ visibility: 200 })).toEqual({ visibility: false });
    expect(kinds({ visibility: 180 })).toEqual({ visibility: false });
    expect(kinds({ visibility: 174 })).toEqual({ visibility: true });
    expect(kinds({ visibility: null })).toEqual({});
  });

  it('agrees with the rounding helpers the UI can use', () => {
    for (const t of [-29.5, -29.51, -30.49, -37.5, -37.51]) {
      expect(kinds({ temp: t }).cold !== undefined).toBe(shownTemp(t) <= HAZARD_THRESHOLDS.cold.tempC);
    }
    for (const g of [14.49, 14.5, 19.5]) expect(kinds({ gust: g }).wind !== undefined).toBe(shownGust(g) >= 15);
    expect(shownSnowfall(0.25)).toBe(0.3);
    expect(shownVisibility(980)).toBe(1000);
    expect(HAZARD_ROUNDING).toEqual({ tempC: 1, gustMs: 1, snowCm: 0.1, visibilityM: 50 });
  });

  it('dark below −6°, never severe', () => {
    expect(kinds({ sunAltitude: -6 })).toEqual({});
    expect(kinds({ sunAltitude: -6.01 })).toEqual({ dark: false });
  });

  it('lists hazards most serious kind first', () => {
    const order = hazardsFor({ ...calm, temp: -40, gust: 22, snowfall: 2, visibility: 100, sunAltitude: -20 }).map(
      (h) => h.kind,
    );
    expect(order).toEqual<HazardKind[]>(['blizzard', 'visibility', 'wind', 'cold', 'dark']);
  });
});
