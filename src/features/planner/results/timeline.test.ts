import { describe, expect, it } from 'vitest';
import type { AlongItem, Conditions, FuelStation, Place, TimelineStop, TripPlan } from '../../../contracts';
import {
  brandNames,
  conditionsChanged,
  conditionsLine,
  fuelGroups,
  rowRange,
  shareEndLabel,
  shareText,
  stretchLength,
  timelineRows,
  tripStops,
  type Coverage,
  type TimelineRow,
} from './logic';
import { dayHeading, dayInline, etaText, timeRangeText, whenInline } from './when';

const plain = (s: string) => s.replace(/ /g, ' ').replace(/−/g, '-');

/** 2026-01-12 00:00 in Ulaanbaatar (UTC+8), a Monday. */
const DAY0 = Date.UTC(2026, 0, 11, 16) / 1000;
const H = 3600;
const KM = 1000;

/** A straight 1000 km route driven at 100 km/h, along a parallel. */
const ROUTE = {
  cumDistM: new Float64Array([0, 1000 * KM]),
  cumTimeS: new Float64Array([0, 10 * H]),
  coords: new Float64Array([100, 47, 113.2, 47]),
};
const full: Coverage = { state: 'full', fromM: 0, toM: 1000 * KM, totalM: 1000 * KM, before: false, after: false, until: DAY0 + 72 * H };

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

const place = (over: Partial<Place>): Place => ({ id: 'p', name: 'X', kind: 'town', lat: 47, lon: 106, rank: 1, node: 0, snapM: 0, ...over });

/** A stop `km` along ROUTE, at the time the plan would pass it. */
const at = (km: number, over: Partial<TimelineStop> = {}): TimelineStop => ({
  kind: 'place',
  distM: km * KM,
  eta: DAY0 + 7 * H + (km / 100) * H,
  label: 'X',
  ...over,
});

const station = (id: string, km: number, name?: string): AlongItem<FuelStation> => ({
  item: { id, lat: 47, lon: 100 + (km / 100) * 1.3155, name },
  distM: km * KM,
  offsetM: 100,
});

const wx = (over: Partial<Conditions> = {}): Conditions => ({
  time: DAY0,
  temp: -26,
  feels: -30,
  wind: 0.5,
  gust: 3,
  windDir: 0,
  snowfall: 0,
  precip: 0,
  code: 3,
  visibility: null,
  snowDepth: null,
  sunAltitude: 10,
  hazards: [],
  ...over,
});

const rowsFor = (stops: TimelineStop[], fuel: AlongItem<FuelStation>[] = [], places: Place[] = [], extra = {}) => {
  const p = plan({ stops });
  const t = tripStops(p);
  const groups = fuelGroups(fuel, t, ROUTE, places);
  return timelineRows({ plan: p, stops: t, groups, fuel, route: ROUTE, coverage: full, ...extra });
};

const times = (rows: TimelineRow[]) => rows.filter((r) => r.type !== 'day').map((r) => (r.type === 'stop' ? r.stop.eta : r.time));

describe('weekdays inside sentences', () => {
  const now = DAY0 + 6 * H; // Monday morning
  it('adds «гараг» to a weekday in running text and keeps the bare weekday as a label', () => {
    const thu = DAY0 + 3 * 24 * H + 7 * H;
    expect(dayInline(thu, now)).toBe('пүрэв гараг');
    expect(whenInline(thu, now, true)).toBe('пүрэв гарагийн 07:00');
    expect(whenInline(DAY0 + 30 * H, now)).toBe('маргааш 06:00');
    expect(etaText(thu, DAY0 + 7 * H, now)).toBe('пүрэв гараг 07:00');
    expect(etaText(thu, DAY0 + 7 * H, now, true)).toBe('Пүрэв 07:00');
    expect(plain(timeRangeText(thu - 9 * H, thu - 5 * H, DAY0 + 7 * H, now))).toBe('лхагва гараг 22:00 – пүрэв гараг 02:00');
  });

  it('names a new day once: the weekday is not repeated after the date', () => {
    expect(dayHeading(DAY0 + 30 * H, DAY0 + 6 * H)).toBe('Маргааш, 1-р сарын 13, Мягмар');
    expect(dayHeading(DAY0 + 6 * 24 * H + H, DAY0 + 6 * H)).toBe('Ням, 1-р сарын 18');
    expect(dayHeading(DAY0 + 9 * 24 * H + H, DAY0 + 6 * H)).toBe('1-р сарын 21, Лхагва');
  });
});

describe('conditions wording', () => {
  it('is one line with the facts after the temperature', () => {
    expect(plain(conditionsLine(wx()))).toBe('-26° · үүлэрхэг · мэдрэгдэх нь -30° · салхигүй');
    expect(plain(conditionsLine(wx({ feels: -27, wind: 8, windDir: 270, gust: 14, snowfall: 2, visibility: 300, code: 73 })))).toBe(
      '-26° · цас · салхи баруунаас 8 м/с, ширүүсэхдээ 14 м/с · цагт 2 см цас · үзэгдэх орчин 300 м',
    );
  });

  it('counts a different sky, wind chill, real wind or a hazard as news, not the temperature alone', () => {
    const a = wx();
    expect(conditionsChanged(a, wx({ temp: -30, feels: -34 }))).toBe(false);
    expect(conditionsChanged(a, wx({ code: 2, wind: 2 }))).toBe(false);
    expect(conditionsChanged(a, wx({ code: 0 }))).toBe(true);
    expect(conditionsChanged(a, wx({ feels: -34 }))).toBe(true);
    expect(conditionsChanged(a, wx({ feels: -27 }))).toBe(true);
    expect(conditionsChanged(a, wx({ wind: 6 }))).toBe(true);
    expect(conditionsChanged(a, wx({ gust: 13 }))).toBe(true);
    expect(conditionsChanged(a, wx({ hazards: [{ kind: 'cold', severe: false }] }))).toBe(true);
    expect(conditionsChanged(a, wx({ hazards: [{ kind: 'dark', severe: false }] }))).toBe(false);
  });
});

describe('condensed timeline', () => {
  it('shows the whole weather line at the ends and where it changes, else the temperature', () => {
    const stops = [
      at(0, { kind: 'start', label: 'A', conditions: wx() }),
      at(100, { label: 'B', place: place({ name: 'B' }), conditions: wx({ temp: -28, feels: -32 }) }),
      at(200, { label: 'C', place: place({ name: 'C' }), conditions: wx({ code: 0 }) }),
      at(300, { label: 'D', place: place({ name: 'D' }) }),
      at(400, { label: 'E', place: place({ name: 'E' }), conditions: wx({ code: 0 }) }),
      at(500, { kind: 'end', label: 'F', conditions: wx({ code: 0 }) }),
    ];
    const shown = rowsFor(stops).flatMap((r) => (r.type === 'stop' ? [`${r.stop.label}:${r.wx}`] : []));
    expect(shown).toEqual(['A:full', 'B:temp', 'C:full', 'D:null', 'E:full', 'F:full']);
  });

  it('gives villages and open-road fuel their own lines and times when they are apart', () => {
    const v1 = place({ id: 'v1', name: 'Амгалан', kind: 'village', lon: 100 + 0.21 * 1.3155 });
    const v2 = place({ id: 'v2', name: 'Дэлгэрцогт', kind: 'village', lon: 100 + 2.31 * 1.3155 });
    const stops = [
      at(0, { kind: 'start', label: 'Улаанбаатар' }),
      at(21, { label: 'Амгалан', place: v1 }),
      at(231, { label: 'Дэлгэрцогт', place: v2 }),
      at(500, { kind: 'end', label: 'Даланзадгад' }),
    ];
    const fuel = [station('a', 23, 'Петровис'), station('b', 120), station('c', 122, 'Шунхлай'), station('d', 230)];
    const folds = rowsFor(stops, fuel).filter((r) => r.type === 'fold');
    expect(
      folds.map((r) => r.type === 'fold' && [r.villages.map((v) => v.label).join(','), r.fuel.reduce((n, g) => n + g.stations.length, 0), r.time]),
    ).toEqual([
      ['Амгалан', 1, DAY0 + 7 * H + 0.21 * H],
      ['', 2, DAY0 + 7 * H + 1.2 * H],
      ['Дэлгэрцогт', 1, DAY0 + 7 * H + 2.31 * H],
    ]);
    // Never one time beside a place reached later.
    for (const r of folds) if (r.type === 'fold') for (const v of r.villages) expect(v.eta - r.time).toBeLessThan(5 * 60);
  });

  it('never runs backwards at a stretch without fuel that starts just before a town', () => {
    const town = place({ id: 't', name: 'Шинэжинст', kind: 'town', lon: 100 + 0.49 * 1.3155 });
    const stops = [at(0, { kind: 'start', label: 'A' }), at(49, { label: 'Шинэжинст', place: town }), at(400, { kind: 'end', label: 'B' })];
    const rows = rowsFor(stops, [station('s', 48.6)], [town]);
    expect(rows.map((r) => r.type)).toEqual(['stop', 'stop', 'gap', 'stop']);
    const t = times(rows);
    for (let i = 1; i < t.length; i++) expect(t[i]).toBeGreaterThanOrEqual(t[i - 1]);
  });

  it('says on the end row when the road stops short of the chosen place', () => {
    const stops = [at(0, { kind: 'start', label: 'Улаанбаатар' }), at(948, { kind: 'end', label: 'Хөвсгөл нуур' })];
    const rows = rowsFor(stops, [], [], { snap: { fromM: 97, toM: 15_878 } });
    const notes = rows.flatMap((r) => (r.type === 'stop' ? [r.note && plain(r.note)] : []));
    expect(notes).toEqual([
      null,
      'Хөвсгөл нуур: хамгийн ойрын зам 16 км зайтай. Зам хүртэлх энэ 16 км-ийг зай, хугацаанд оруулаагүй.',
    ]);
  });

  it('tells the map which point or stretch each row stands for', () => {
    expect(rowRange({ type: 'day', time: 0 })).toBeNull();
    expect(rowRange({ type: 'gap', fromM: 49_000, toM: 291_000, time: 0 })).toEqual({ fromM: 49_000, toM: 291_000 });
    expect(rowRange({ type: 'event', kind: 'dusk', distM: 15_000, time: 0 })).toEqual({ fromM: 15_000 });
  });
});

describe('numbers that add up', () => {
  it('gives a stretch the difference of its printed ends', () => {
    expect(plain(stretchLength(572_400, 666_300))).toBe('94 км');
    expect(plain(stretchLength(100_000, 151_000))).toBe('51 км');
    expect(plain(stretchLength(1000, 1400))).toBe('400 м');
  });

  it('lists brands once, at most a few', () => {
    expect(brandNames(['Петровис ШТС', 'ШТС', 'Шунхлай', 'МТ'], 2)).toEqual({ names: ['Петровис', 'Шунхлай'], more: true });
    expect(brandNames(['ШТС'], 2)).toEqual({ names: [], more: false });
  });
});

describe('shared text', () => {
  it('names a position from this device by its place', () => {
    expect(shareEndLabel({ label: 'Миний байршил', plainLabel: 'Улаанбаатар', lat: 47.92, lon: 106.92 })).toBe('Улаанбаатар (миний байршил)');
    expect(shareEndLabel({ label: 'Миний байршил', plainLabel: 'Миний байршил', lat: 44.2, lon: 99.5 })).toBe('44.2000, 99.5000 (миний байршил)');
    expect(shareEndLabel({ label: 'Дархан', plainLabel: 'Дархан', lat: 49.5, lon: 105.9 })).toBe('Дархан');
    // As the controller names it: not said twice.
    expect(
      shareEndLabel({ label: 'Миний байршил', plainLabel: '1-р хороолол (миний байршил)', lat: 47.92, lon: 106.85 }),
    ).toBe('1-р хороолол (миний байршил)');
  });

  it('says when the road ends short of a chosen place', () => {
    const text = shareText({
      fromLabel: 'Улаанбаатар',
      toLabel: 'Хөвсгөл нуур',
      plan: plan(),
      distanceM: 948_000,
      forecastLoaded: false,
      snap: { fromM: 97, toM: 15_878 },
      url: '',
    });
    expect(plain(text).split('\n')).toContain(
      'Хөвсгөл нуур: хамгийн ойрын зам 16 км зайтай. Зам хүртэлх энэ 16 км-ийг зай, хугацаанд оруулаагүй.',
    );
    expect(text).not.toContain('Улаанбаатар:');
  });
});
