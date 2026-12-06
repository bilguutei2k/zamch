import { describe, expect, it } from 'vitest';
import { FIXTURE_HORIZON, FIXTURE_T0, syntheticForecast, ubMoron } from './__fixtures__/route';
import fixture from './__fixtures__/open-meteo-ub-moron.json';
import { conditionsAt } from './conditions';
import { solarAltitude } from './sun';
import { lerpAngle } from './table';

const { forecast, points } = ubMoron();
const T0 = FIXTURE_T0;

describe('conditionsAt with the recorded forecast', () => {
  it('returns the raw values at a whole hour at a sample point', () => {
    const h = 30;
    const c = conditionsAt(forecast, points[3].distM, T0 + h * 3600)!;
    const raw = fixture[3].hourly;
    expect(c.temp).toBe(raw.temperature_2m[h]);
    expect(c.feels).toBe(raw.apparent_temperature[h]);
    expect(c.wind).toBe(raw.wind_speed_10m[h]);
    expect(c.gust).toBe(raw.wind_gusts_10m[h]);
    expect(c.windDir).toBeCloseTo(raw.wind_direction_10m[h] % 360, 9);
    expect(c.snowfall).toBe(raw.snowfall[h]);
    expect(c.code).toBe(raw.weather_code[h]);
    expect(c.visibility).toBe(raw.visibility[h]);
    expect(c.snowDepth).toBe(raw.snow_depth[h]);
    expect(c.sunAltitude).toBeCloseTo(solarAltitude(points[3].lat, points[3].lon, T0 + h * 3600), 9);
  });

  it('uses the nearest sample point by distance', () => {
    const mid = (points[3].distM + points[4].distM) / 2;
    const t = T0 + 10 * 3600;
    expect(conditionsAt(forecast, mid - 1000, t)!.temp).toBe(fixture[3].hourly.temperature_2m[10]);
    expect(conditionsAt(forecast, mid + 1000, t)!.temp).toBe(fixture[4].hourly.temperature_2m[10]);
    expect(conditionsAt(forecast, -50, t)!.temp).toBe(fixture[0].hourly.temperature_2m[10]);
    expect(conditionsAt(forecast, 1e9, t)!.temp).toBe(fixture[11].hourly.temperature_2m[10]);
  });

  it('is defined exactly on [first hour, horizon]', () => {
    expect(conditionsAt(forecast, 0, T0 - 1)).toBeUndefined();
    expect(conditionsAt(forecast, 0, T0)).toBeDefined();
    expect(conditionsAt(forecast, 0, FIXTURE_HORIZON)).toBeDefined();
    expect(conditionsAt(forecast, 0, FIXTURE_HORIZON + 1)).toBeUndefined();
    expect(conditionsAt(forecast, 0, FIXTURE_HORIZON)!.temp).toBe(fixture[0].hourly.temperature_2m[95]);
  });

  it('flags the fog the model shows around Лүн', () => {
    const raw = fixture[3].hourly.visibility;
    const h = raw.findIndex((v) => v < 1000);
    expect(h).toBeGreaterThan(-1);
    const c = conditionsAt(forecast, points[3].distM, T0 + h * 3600)!;
    expect(c.hazards.some((x) => x.kind === 'visibility')).toBe(true);
  });
});

describe('conditionsAt interpolation', () => {
  const pts = [
    { lat: 47.9, lon: 106.9, distM: 0 },
    { lat: 47.9, lon: 106.5, distM: 30000 },
  ];
  const f = syntheticForecast(pts, T0, 3, (p, h) => ({
    temp: p === 0 ? [-20, -30, -25][h] : 0,
    gust: [10, 20, 14][h],
    snowfall: [0, 0.6, 0.2][h],
    visibility: [5000, null, 300][h],
    snowDepth: [0.1, 0.2, null][h],
  }));
  // Wind direction crossing north.
  f.points[0].hourly.windDir = [350, 10, 90];

  it('is linear in time for instantaneous fields', () => {
    const c = conditionsAt(f, 0, T0 + 1800)!;
    expect(c.temp).toBeCloseTo(-25, 9);
    expect(c.gust).toBeCloseTo(15, 9);
    expect(c.snowDepth).toBeCloseTo(0.15, 9);
    expect(conditionsAt(f, 0, T0 + 5400)!.temp).toBeCloseTo(-27.5, 9);
  });

  it('takes hourly sums from the hour that contains the moment', () => {
    // Open-Meteo snowfall at T0+1h is the sum for (T0, T0+1h].
    expect(conditionsAt(f, 0, T0)!.snowfall).toBe(0);
    expect(conditionsAt(f, 0, T0 + 1)!.snowfall).toBe(0.6);
    expect(conditionsAt(f, 0, T0 + 3600)!.snowfall).toBe(0.6);
    expect(conditionsAt(f, 0, T0 + 3601)!.snowfall).toBe(0.2);
  });

  it('interpolates wind direction the short way round', () => {
    expect(conditionsAt(f, 0, T0 + 1800)!.windDir).toBeCloseTo(0, 9);
    expect(conditionsAt(f, 0, T0 + 900)!.windDir).toBeCloseTo(355, 9);
    expect(lerpAngle(10, 350, 0.25)).toBeCloseTo(5, 9);
    expect(lerpAngle(90, 260, 0.5)).toBeCloseTo(175, 9);
    expect(lerpAngle(260, 90, 0.5)).toBeCloseTo(175, 9);
  });

  it('uses the nearer hour when a neighbour is null', () => {
    expect(conditionsAt(f, 0, T0 + 1700)!.visibility).toBe(5000);
    expect(conditionsAt(f, 0, T0 + 1800)!.visibility).toBeNull();
    expect(conditionsAt(f, 0, T0 + 3600)!.visibility).toBeNull();
    expect(conditionsAt(f, 0, T0 + 5400)!.visibility).toBe(300);
    expect(conditionsAt(f, 0, T0 + 7200)!.snowDepth).toBeNull();
    expect(conditionsAt(f, 0, T0 + 5000)!.snowDepth).toBe(0.2);
    const allNull = syntheticForecast(pts, T0, 2, () => ({ visibility: null, snowDepth: null }));
    const c = conditionsAt(allNull, 0, T0 + 1800)!;
    expect(c.visibility).toBeNull();
    expect(c.snowDepth).toBeNull();
    expect(c.hazards.some((h) => h.kind === 'visibility')).toBe(false);
  });

  it('computes the sun at the given position, or between sample points', () => {
    const t = T0 + 2 * 3600;
    const at = { lat: 49, lon: 100 };
    expect(conditionsAt(f, 15000, t, at)!.sunAltitude).toBeCloseTo(solarAltitude(49, 100, t), 9);
    expect(conditionsAt(f, 15000, t)!.sunAltitude).toBeCloseTo(solarAltitude(47.9, 106.7, t), 9);
  });

  it('includes hazards', () => {
    const c = conditionsAt(f, 0, T0 + 3600)!; // −30 °C, gust 20, 0.6 cm snow
    expect(c.hazards).toEqual([
      { kind: 'blizzard', severe: true },
      { kind: 'wind', severe: true },
      { kind: 'cold', severe: false },
    ]);
  });
});
