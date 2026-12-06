import { describe, expect, it } from 'vitest';
import type { Conditions, HazardKind } from '../contracts';
import { HAZARD_THRESHOLDS, hazardsFor } from './hazards';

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

  it('cold at −30 and severe at −38, inclusive', () => {
    expect(kinds({ temp: -29.99 })).toEqual({});
    expect(kinds({ temp: -30 })).toEqual({ cold: false });
    expect(kinds({ temp: -37.99 })).toEqual({ cold: false });
    expect(kinds({ temp: -38 })).toEqual({ cold: true });
  });

  it('wind at 15 m/s gusts and severe at 20, inclusive', () => {
    expect(kinds({ gust: 14.99 })).toEqual({});
    expect(kinds({ gust: 15 })).toEqual({ wind: false });
    expect(kinds({ gust: 20 })).toEqual({ wind: true });
  });

  it('snow at 0.3 cm/h and severe at 1 cm/h, in light wind', () => {
    expect(kinds({ snowfall: 0.29 })).toEqual({});
    expect(kinds({ snowfall: 0.3 })).toEqual({ snow: false });
    expect(kinds({ snowfall: 1 })).toEqual({ snow: true });
  });

  it('blizzard from falling snow and wind replaces snow', () => {
    expect(kinds({ snowfall: 0.1, gust: 11.99 })).toEqual({});
    expect(kinds({ snowfall: 0.1, gust: 12 })).toEqual({ blizzard: false });
    expect(kinds({ snowfall: 0.09, gust: 12 })).toEqual({});
    expect(kinds({ snowfall: 0.5, gust: 12 })).toEqual({ blizzard: false });
  });

  it('blizzard from lying snow needs 3 cm and 17 m/s gusts', () => {
    expect(kinds({ snowDepth: 0.03, gust: 16.99 })).toEqual({ wind: false });
    expect(kinds({ snowDepth: 0.03, gust: 17 })).toEqual({ blizzard: false, wind: false });
    expect(kinds({ snowDepth: 0.029, gust: 17 })).toEqual({ wind: false });
    expect(kinds({ snowDepth: null, gust: 17 })).toEqual({ wind: false });
  });

  it('blizzard is severe at 20 m/s gusts or at severe snowfall; wind is still reported on its own', () => {
    expect(kinds({ snowfall: 0.2, gust: 20 })).toEqual({ blizzard: true, wind: true });
    expect(kinds({ snowfall: 1.0, gust: 12 })).toEqual({ blizzard: true });
    expect(kinds({ snowDepth: 0.2, gust: 19.9 })).toEqual({ blizzard: false, wind: false });
  });

  it('visibility below 1000 m and severe below 200 m, only when known', () => {
    expect(kinds({ visibility: 1000 })).toEqual({});
    expect(kinds({ visibility: 999 })).toEqual({ visibility: false });
    expect(kinds({ visibility: 200 })).toEqual({ visibility: false });
    expect(kinds({ visibility: 199 })).toEqual({ visibility: true });
    expect(kinds({ visibility: null })).toEqual({});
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
