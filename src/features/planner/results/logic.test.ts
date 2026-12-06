import { describe, expect, it } from 'vitest';
import type { DepartureOption, ForecastPoint, HazardSpan, TimelineStop, TripPlan } from '../../../contracts';
import {
  brandList,
  departureGrid,
  departureReason,
  fuelClusters,
  headline,
  profilePoints,
  rankSpans,
  scoreLevels,
  seriesAt,
  shareText,
  timelineRows,
} from './logic';

const plain = (s: string) => s.replace(/ /g, ' ').replace(/−/g, '-');

/** 2026-01-12 00:00 in Ulaanbaatar (UTC+8). */
const DAY0 = Date.UTC(2026, 0, 11, 16) / 1000;
const H = 3600;

const span = (over: Partial<HazardSpan>): HazardSpan => ({
  kind: 'cold',
  severe: false,
  fromDistM: 0,
  toDistM: 1000,
  fromTime: DAY0 + 8 * H,
  toTime: DAY0 + 9 * H,
  ...over,
});

const stop = (over: Partial<TimelineStop>): TimelineStop => ({ kind: 'place', distM: 0, eta: DAY0, label: 'X', ...over });

const plan = (over: Partial<TripPlan> = {}): TripPlan => ({
  departure: DAY0 + 7 * H,
  arrival: DAY0 + 17 * H,
  durationS: 10 * H,
  speedFactor: 1,
  stops: [],
  spans: [],
  darkS: 0,
  minTemp: null,
  maxGust: null,
  coveredByForecast: true,
  fuelGap: null,
  ...over,
});

const option = (over: Partial<DepartureOption>): DepartureOption => ({
  departure: DAY0 + 8 * H,
  arrival: DAY0 + 18 * H,
  score: 0,
  darkS: 0,
  hazardS: {},
  severeS: 0,
  minTemp: null,
  maxGust: null,
  covered: true,
  ...over,
});

describe('rankSpans and headline', () => {
  it('puts severe first, then the more serious kind, and leaves darkness out', () => {
    const ranked = rankSpans([
      span({ kind: 'dark' }),
      span({ kind: 'cold' }),
      span({ kind: 'wind', severe: true, peak: 22 }),
      span({ kind: 'blizzard' }),
    ]);
    expect(ranked.map((s) => s.kind)).toEqual(['wind', 'blizzard', 'cold']);
  });

  it('says plainly when nothing in the forecast needs attention', () => {
    const h = headline(plan({ spans: [span({ kind: 'dark' })] }));
    expect(h.tone).toBe('none');
    expect(h.also).toBeNull();
  });

  it('names one span with its distance, time and peak', () => {
    const h = headline(plan({ spans: [span({ kind: 'cold', fromDistM: 75_000, toDistM: 105_000, peak: -31 })] }));
    expect(plain(h.text)).toBe('Хэт хүйтэн: 75–105 км, 08:00–09:00, -31° хүртэл.');
    expect(h.tone).toBe('cold');
    expect(h.also).toBeNull();
    // Wind ranks above cold; the cold is mentioned on the second line.
    const both = headline(plan({ spans: [span({ kind: 'cold', peak: -31 }), span({ kind: 'wind', peak: 16 })] }));
    expect(both.tone).toBe('caution');
    expect(both.text.startsWith('Хүчтэй салхи:')).toBe(true);
    expect(both.also).toBe('Мөн хэт хүйтэн.');
  });

  it('sums up several spans of the same kind in one sentence', () => {
    const h = headline(
      plan({
        spans: [
          span({ fromDistM: 15_000, toDistM: 45_000, fromTime: DAY0 + 6 * H, toTime: DAY0 + 7 * H, peak: -31 }),
          span({ fromDistM: 250_000, toDistM: 273_000, fromTime: DAY0 + 9 * H, toTime: DAY0 + 10 * H, peak: -33 }),
        ],
      }),
    );
    expect(plain(h.text)).toBe('Хэт хүйтэн: 15–273 км хооронд 2 хэсэгт, 06:00–10:00, -33° хүртэл.');
  });

  it('uses the severe tone for a severe span', () => {
    expect(headline(plan({ spans: [span({ kind: 'snow', severe: true, peak: 2 })] })).tone).toBe('severe');
  });
});

describe('departures', () => {
  it('gives a reason from hazards and darkness', () => {
    expect(plain(departureReason(option({ hazardS: { cold: 38 * 60 }, darkS: 43 * 60 })))).toBe(
      'Хэт хүйтэнд 38 мин, харанхуйд 43 мин.',
    );
    expect(departureReason(option({}))).toBe('Анхаарах цаг агаар алга, бүтэн гэгээтэй үед.');
    expect(departureReason(option({ covered: false }))).toContain('урьдчилсан мэдээний хугацаанаас');
  });

  it('shades covered options in five steps, best = 0', () => {
    const levels = scoreLevels([
      option({ departure: 1, score: 0 }),
      option({ departure: 2, score: 50 }),
      option({ departure: 3, score: 100 }),
      option({ departure: 4, score: 5, covered: false }),
    ]);
    expect([levels.get(1), levels.get(2), levels.get(3), levels.get(4)]).toEqual([0, 2, 4, undefined]);
    expect(scoreLevels([option({ departure: 1, score: 7 }), option({ departure: 2, score: 7 })]).get(2)).toBe(0);
  });

  it('lays options out as Ulaanbaatar days by hour', () => {
    const days = departureGrid([
      option({ departure: DAY0 + 22 * H }),
      option({ departure: DAY0 + 23 * H }),
      option({ departure: DAY0 + 24 * H }),
      option({ departure: DAY0 + 26 * H }),
    ]);
    expect(days).toHaveLength(2);
    expect(days[0].dayStart).toBe(DAY0);
    expect(days[0].cells[22]?.departure).toBe(DAY0 + 22 * H);
    expect(days[0].cells[21]).toBeNull();
    expect(days[1].cells[0]?.departure).toBe(DAY0 + 24 * H);
    expect(days[1].cells[2]?.departure).toBe(DAY0 + 26 * H);
    expect(departureGrid([])).toEqual([]);
  });
});

describe('timelineRows', () => {
  const ub = stop({ kind: 'start', distM: 0, eta: DAY0 + 22 * H, label: 'Улаанбаатар' });
  const town = stop({ kind: 'place', distM: 100_000, eta: DAY0 + 23 * H, label: 'Баянчандмань' });
  const fuel = (distM: number, label: string, eta = DAY0 + 22 * H) => stop({ kind: 'fuel', distM, eta, label });

  it('folds fuel next to a settlement into its row and keeps lone stations as rows', () => {
    const rows = timelineRows(
      plan({
        departure: ub.eta,
        arrival: DAY0 + 26 * H,
        stops: [
          ub,
          fuel(1000, 'Петровис'),
          fuel(9000, 'Шунхлай'),
          fuel(50_000, 'ШТС', DAY0 + 22.5 * H),
          town,
          fuel(101_000, 'МТ', DAY0 + 23 * H),
          stop({ kind: 'end', distM: 200_000, eta: DAY0 + 25 * H, label: 'Мөрөн' }),
        ],
      }),
    );
    expect(rows.map((r) => r.type)).toEqual(['stop', 'fuel', 'stop', 'day', 'stop']);
    const first = rows[0];
    expect(first.type === 'stop' && first.fuel?.map((f) => f.label)).toEqual(['Петровис', 'Шунхлай']);
    const second = rows[2];
    expect(second.type === 'stop' && second.stop.label).toBe('Баянчандмань');
    expect(second.type === 'stop' && second.fuel?.map((f) => f.label)).toEqual(['МТ']);
  });

  it('adds dusk and dawn inside the trip and a day separator after midnight', () => {
    const rows = timelineRows(
      plan({
        departure: DAY0 + 16 * H,
        arrival: DAY0 + 33 * H,
        stops: [
          stop({ kind: 'start', distM: 0, eta: DAY0 + 16 * H, label: 'A' }),
          stop({ kind: 'end', distM: 900_000, eta: DAY0 + 33 * H, label: 'B' }),
        ],
        spans: [span({ kind: 'dark', fromDistM: 100_000, toDistM: 800_000, fromTime: DAY0 + 18 * H, toTime: DAY0 + 32 * H })],
      }),
    );
    expect(rows.map((r) => (r.type === 'event' ? r.kind : r.type))).toEqual(['stop', 'dusk', 'day', 'dawn', 'stop']);
  });
});

describe('profile', () => {
  it('interpolates hourly series and returns null outside them', () => {
    expect(seriesAt([0, 3600], [-10, -20], 1800)).toBe(-15);
    expect(seriesAt([0, 3600], [-10, -20], 3600)).toBe(-20);
    expect(seriesAt([0, 3600], [-10, -20], 4000)).toBeNull();
    expect(seriesAt([], [], 0)).toBeNull();
  });

  it('gives each sample point the temperature at the moment the car passes it', () => {
    const series = (temps: number[]) => ({
      time: temps.map((_, i) => DAY0 + i * H),
      temp: temps,
      feels: temps,
      wind: temps.map(() => 0),
      gust: temps.map(() => 0),
      windDir: temps.map(() => 0),
      snowfall: temps.map(() => 0),
      precip: temps.map(() => 0),
      code: temps.map(() => 0),
      visibility: temps.map(() => null),
      snowDepth: temps.map(() => null),
    });
    const point = (distM: number, temps: number[]) =>
      ({ lat: 47, lon: 106, elevation: 1300, distM, hourly: series(temps) }) as unknown as ForecastPoint;
    const route = { cumDistM: new Float64Array([0, 100_000]), cumTimeS: new Float64Array([0, 2 * H]) };
    const pts = profilePoints([point(100_000, [0, -10, -20]), point(0, [-5, -5, -5])], route, DAY0, 1);
    expect(pts.map((p) => [p.distM, p.eta - DAY0, p.temp])).toEqual([
      [0, 0, -5],
      [100_000, 2 * H, -20],
    ]);
    // Driving slower (speedFactor 2 doubles the time) moves the moment past the series.
    expect(profilePoints([point(100_000, [0, -10, -20])], route, DAY0, 0.5)[0].temp).toBeNull();
  });
});

const at = (distM: number) => ({ item: { id: String(distM), lat: 0, lon: 0 }, distM, offsetM: 0 });

describe('fuel', () => {
  it('lists distinct, meaningful names and cuts long lists', () => {
    expect(brandList(['Петровис', 'ШТС', 'петровис', 'Шунхлай', 'Шатахуун түгээх станц'])).toBe('Петровис, Шунхлай');
    expect(brandList(['A', 'B', 'C', 'D', 'E'])).toBe('A, B, C, D гэх мэт');
    expect(brandList(['ШТС'])).toBe('');
  });

  it('groups stations that sit together', () => {
    const groups = fuelClusters([at(30_000), at(1000), at(5000), at(200_000)]);
    expect(groups.map((g) => g.map((f) => f.distM))).toEqual([[1000, 5000], [30_000], [200_000]]);
  });
});

describe('shareText', () => {
  it('writes absolute dates and the main hazards', () => {
    const text = shareText({
      fromLabel: 'Улаанбаатар',
      toLabel: 'Мөрөн',
      plan: plan({ spans: [span({ kind: 'cold', peak: -31 })], minTemp: -31, maxGust: 7, darkS: 2 * H }),
      distanceM: 776_000,
      forecastLoaded: true,
      url: 'https://example.org/#/?a=1&b=2',
    });
    const lines = plain(text).split('\n');
    expect(lines[0]).toBe('Улаанбаатар — Мөрөн');
    expect(lines[1]).toBe('Гарах: 1-р сарын 12, Даваа, 07:00');
    expect(lines[3]).toBe('776 км, замд 10 цаг');
    expect(lines).toContain('Хамгийн хүйтэн -31°');
    expect(text).not.toContain('Салхи ширүүсэхдээ');
    expect(lines).toContain('Харанхуйд 2 цаг');
    expect(lines.at(-1)).toBe('https://example.org/#/?a=1&b=2');
  });

  it('leaves out weather lines without a forecast and the link when there is none', () => {
    const text = shareText({ fromLabel: 'A', toLabel: 'B', plan: plan(), distanceM: 5000, forecastLoaded: false, url: '' });
    expect(text).not.toContain('Урьдчилсан');
    expect(text.split('\n').at(-1)).toBe('Цагийг Улаанбаатарын цагаар бичсэн.');
  });
});
