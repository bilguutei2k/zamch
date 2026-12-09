import { describe, expect, it } from 'vitest';
import type {
  AlongItem,
  DepartureOption,
  ForecastPoint,
  FuelStation,
  HazardSpan,
  Place,
  TimelineStop,
  TripPlan,
} from '../../../contracts';
import { END_STOP_ID, START_STOP_ID } from '../../../forecast';
import { FIXTURE_T0, ubMoron } from '../../../forecast/__fixtures__/route';
import { MY_POSITION } from '../copy';
import {
  belowLine,
  bestCaption,
  brandList,
  coverage,
  departureGrid,
  departureReason,
  departureWindows,
  describeOption,
  entryWindows,
  sharedArrival,
  distAtNominal,
  extremesLine,
  forecastWindow,
  fuelGroups,
  groundAt,
  groundLine,
  headline,
  passLabels,
  pointPlace,
  levelRule,
  mergeSpans,
  nearestSettlement,
  optionLevel,
  pavedComparison,
  ratingWord,
  profilePoints,
  rankSpans,
  seriesAt,
  shareText,
  stationsOnRoute,
  tempAlong,
  tempExtremes,
  tieReason,
  timelineRows,
  tripStops,
  windText,
  type Coverage,
  type TimelineRow,
  apportionKm,
  kmSpan,
  shownDarkS,
  surfaceShares,
} from './logic';
import { dayName, etaText, keepRanges, timeRangeText, whenText } from './when';

const plain = (s: string) => s.replace(/\u00a0/g, ' ').replace(/−/g, '-');

/** 2026-01-12 00:00 in Ulaanbaatar (UTC+8), a Monday. */
const DAY0 = Date.UTC(2026, 0, 11, 16) / 1000;
const H = 3600;
const KM = 1000;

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

const place = (over: Partial<Place>): Place => ({
  id: 'n1',
  name: 'X',
  kind: 'town',
  lat: 47,
  lon: 106,
  rank: 1,
  node: 0,
  snapM: 0,
  ...over,
});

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

/** A straight 1000 km route driven at 100 km/h, along a parallel. */
const ROUTE = {
  cumDistM: new Float64Array([0, 1000 * KM]),
  cumTimeS: new Float64Array([0, 10 * H]),
  coords: new Float64Array([100, 47, 113.2, 47]),
};

const full: Coverage = { state: 'full', fromM: 0, toM: 1000 * KM, totalM: 1000 * KM, before: false, after: false, until: DAY0 + 72 * H };

const series = (t0: number, temps: number[]) => ({
  time: temps.map((_, i) => t0 + i * H),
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
const fpoint = (distM: number, t0: number, temps: number[]) =>
  ({ lat: 47, lon: 106, elevation: 1300, distM, hourly: series(t0, temps) }) as unknown as ForecastPoint;

describe('days and moments', () => {
  const now = DAY0 + 6 * H;
  it('names days relative to now, then by weekday, then by date', () => {
    expect(dayName(DAY0 + 10 * H, now)).toBe('Өнөөдөр');
    expect(dayName(DAY0 + 30 * H, now)).toBe('Маргааш');
    expect(dayName(DAY0 + 50 * H, now)).toBe('Лхагва');
    expect(dayName(DAY0 - 10 * H, now)).toBe('Өчигдөр');
    expect(dayName(DAY0 - 50 * H, now)).toBe('1-р сарын 9, Баасан');
    expect(dayName(DAY0 + 8 * 24 * H, now)).toBe('1-р сарын 20, Мягмар');
    expect(whenText(DAY0 + 30 * H, now)).toBe('Маргааш 06:00');
  });

  it('gives a trip moment its day only when it is not the departure day', () => {
    const dep = DAY0 + 14 * H;
    expect(etaText(DAY0 + 20 * H, dep, now)).toBe('20:00');
    expect(etaText(DAY0 + 24.5 * H, dep, now)).toBe('маргааш 00:30');
    expect(etaText(DAY0 + 24.5 * H, dep, now, true)).toBe('Маргааш 00:30');
    expect(plain(timeRangeText(DAY0 + 22 * H, DAY0 + 25 * H, dep, now))).toBe('22:00 – маргааш 01:00');
    expect(plain(timeRangeText(DAY0 + 25 * H, DAY0 + 26 * H, dep, now))).toBe('маргааш 01:00–02:00');
  });
});

const covPlan = (over: Partial<TripPlan>) =>
  plan({ departure: DAY0 + 10 * H, arrival: DAY0 + 20 * H, coveredByForecast: false, ...over });
const fc = (t0: number, hours: number) => ({
  points: [fpoint(0, t0, Array.from({ length: hours }, () => -10))],
  horizon: t0 + (hours - 1) * H,
});

describe('keepRanges', () => {
  it('joins the two ends of a number range so a line cannot break inside it', () => {
    expect(keepRanges('39–73 км, 03:10–03:43, Улаанбаатар – Мөрөн')).toBe('39–\u206073 км, 03:10–\u206003:43, Улаанбаатар – Мөрөн');
  });
});

describe('forecast coverage', () => {

  it('finds the covered stretch from the forecast window', () => {
    expect(distAtNominal(ROUTE, 5 * H)).toBe(500 * KM);
    const c = coverage(covPlan({}), ROUTE, fc(DAY0, 15));
    expect(c.state).toBe('partial');
    expect(c.after).toBe(true);
    expect(c.toM).toBeCloseTo(400 * KM);
    const past = coverage(covPlan({}), ROUTE, fc(DAY0 + 13 * H, 48));
    expect(past.before).toBe(true);
    expect(past.fromM).toBeCloseTo(300 * KM);
  });

  it('says none when the trip is wholly outside the forecast, and full when the plan says so', () => {
    expect(coverage(covPlan({}), ROUTE, fc(DAY0 + 30 * H, 24)).state).toBe('none');
    expect(coverage(covPlan({}), ROUTE, fc(DAY0 - 30 * H, 24)).state).toBe('none');
    expect(coverage(covPlan({ coveredByForecast: true }), ROUTE, fc(DAY0, 48)).state).toBe('full');
    expect(coverage(covPlan({}), ROUTE, null).state).toBe('unknown');
  });
});

describe('spans and headline', () => {
  const now = DAY0;
  it('ranks severe first, then the more serious kind, and leaves darkness out', () => {
    const ranked = rankSpans([span({ kind: 'dark' }), span({ kind: 'cold' }), span({ kind: 'wind', severe: true, peak: 22 }), span({ kind: 'blizzard' })]);
    expect(ranked.map((s) => s.kind)).toEqual(['wind', 'blizzard', 'cold']);
  });

  it('merges spans of a kind, within a gap or all of them', () => {
    const spans = [
      span({ fromDistM: 15 * KM, toDistM: 45 * KM, peak: -31 }),
      span({ fromDistM: 75 * KM, toDistM: 105 * KM, peak: -33 }),
      span({ fromDistM: 250 * KM, toDistM: 273 * KM, peak: -30 }),
    ];
    expect(mergeSpans(spans, 40 * KM).map((s) => [s.fromDistM / KM, s.toDistM / KM, s.pieces, s.peak])).toEqual([
      [15, 105, 2, -33],
      [250, 273, 1, -30],
    ]);
    expect(mergeSpans(spans).map((s) => [s.fromDistM / KM, s.toDistM / KM, s.pieces])).toEqual([[15, 273, 3]]);
  });

  it('only gives the all-clear when the forecast covers the whole trip', () => {
    const h = headline(plan({ spans: [span({ kind: 'dark' })] }), full, now);
    expect(h.tone).toBe('none');
    expect(h.text).toBe('Урьдчилсан мэдээгээр замд цаг агаарын хувьд анхаарах зүйл байхгүй.');
    expect(h.coverage).toBeNull();

    const partial: Coverage = { ...full, state: 'partial', toM: 412 * KM, after: true };
    const hp = headline(plan({ coveredByForecast: false }), partial, now);
    expect(plain(hp.text)).toBe('Урьдчилсан мэдээ хамрах эхний 412 км-т цаг агаарын хувьд анхаарах зүйл байхгүй.');
    expect(plain(hp.coverage!)).toContain('Сүүлийн 588 км-ийг (412–1000 км) урьдчилсан мэдээ хамрахгүй.');

    const past = headline(plan({ coveredByForecast: false }), { ...full, state: 'none', before: true }, now);
    expect(past.tone).toBe('unknown');
    expect(past.text).toContain('Гарах цаг өнгөрсөн');
    expect(past.text).not.toContain('байхгүй.');

    const later = headline(plan({ coveredByForecast: false }), { ...full, state: 'none', after: true }, now);
    expect(later.tone).toBe('unknown');
    expect(later.text).toContain('хүртэл л хамардаг');
  });

  it('names one stretch per kind, with its distance, time and peak', () => {
    const h = headline(plan({ spans: [span({ kind: 'cold', fromDistM: 75 * KM, toDistM: 105 * KM, peak: -31 })] }), full, now);
    expect(plain(h.text)).toBe('Их хүйтэн: 75–105 км, 08:00–09:00, -31° хүртэл.');
    expect(h.tone).toBe('cold');
    const many = headline(
      plan({
        spans: [
          span({ fromDistM: 15 * KM, toDistM: 45 * KM, fromTime: DAY0 + 6 * H, toTime: DAY0 + 7 * H, peak: -31 }),
          span({ fromDistM: 250 * KM, toDistM: 273 * KM, fromTime: DAY0 + 9 * H, toTime: DAY0 + 10 * H, peak: -33 }),
        ],
      }),
      full,
      now,
    );
    expect(plain(many.text)).toBe('Их хүйтэн: 15–273 км-ийн хооронд үе үе, 06:00–10:00, -33° хүртэл.');
    const both = headline(plan({ spans: [span({ kind: 'cold', peak: -31 }), span({ kind: 'wind', peak: 16 })] }), full, now);
    expect(both.tone).toBe('caution');
    expect(both.text.startsWith('Хүчтэй салхи:')).toBe(true);
    expect(both.also).toBe('Мөн замд их хүйтэн тохиолдоно.');
    expect(headline(plan({ spans: [span({ kind: 'snow', severe: true, peak: 2 })] }), full, now).tone).toBe('severe');
  });

  it('mentions gusts in the summary only from 10 m/s', () => {
    expect(plain(extremesLine({ minTemp: -31, maxGust: 7 }, full)!)).toBe('Хамгийн хүйтэн -31°.');
    expect(plain(extremesLine({ minTemp: null, maxGust: 11 }, full)!)).toBe('Салхи ширүүсэхдээ 11 м/с.');
    expect(plain(extremesLine({ minTemp: -24, maxGust: 13 }, full)!)).toBe('Хамгийн хүйтэн -24°, салхи ширүүсэхдээ 13 м/с.');
    expect(plain(extremesLine({ minTemp: -24, maxGust: 3 }, { ...full, state: 'partial' })!)).toBe(
      'Урьдчилсан мэдээ хамрах хэсэгт хамгийн хүйтэн -24°.',
    );
    expect(extremesLine({ minTemp: -31, maxGust: 3 }, { ...full, state: 'none' })).toBeNull();
  });
});

describe('wind wording', () => {
  it('says calm under 1 m/s, a direction from 3 m/s, gusts only from 12 m/s', () => {
    expect(windText(0.4, 2, 270)).toBe('салхигүй');
    expect(plain(windText(2, 5, 225))).toBe('салхи 2 м/с');
    expect(plain(windText(6, 9, 270))).toBe('салхи баруунаас 6 м/с');
    expect(plain(windText(8, 15, 270))).toBe('салхи баруунаас 8 м/с, ширүүсэхдээ 15 м/с');
    expect(plain(windText(0.2, 13, 0))).toBe('салхи ширүүсэхдээ 13 м/с');
  });
});

/** A departure h hours after DAY0 on a trip of 11 h 27 min. */
const leaving = (h: number) => option({ departure: DAY0 + h * H, arrival: DAY0 + h * H + 11.45 * H });

describe('departures', () => {
  const now = DAY0 + 6 * H;
  it('gives a reason from hazards, darkness and the coldest', () => {
    expect(plain(departureReason(option({ hazardS: { cold: 38 * 60 }, darkS: 43 * 60, minTemp: -31 })))).toBe(
      'Их хүйтэнд 38 мин, харанхуйд 43 мин, хамгийн хүйтэн -31°.',
    );
    expect(departureReason(option({}))).toBe('Цаг агаарын хувьд анхаарах зүйлгүй, харанхуйд явахгүй.');
    expect(departureReason(option({ covered: false }))).toBe('Аяллын сүүлийн хэсгийг урьдчилсан мэдээ хамрахгүй.');
  });

  it('names a severe condition and a night start, so the reason explains the rating', () => {
    expect(plain(departureReason(option({ severeS: 40 * 60, hazardS: { cold: 2 * H }, darkS: H, minTemp: -39 })))).toBe(
      'Аюултай үзэгдэлтэй үед 40 мин, их хүйтэнд 2 цаг, харанхуйд 1 цаг, хамгийн хүйтэн -39°.',
    );
    // 04:00 is a night start; a condition under a minute still shows as a minute, never «0 мин».
    expect(plain(departureReason(option({ departure: DAY0 + 4 * H, hazardS: { wind: 20 }, darkS: 2 * H })))).toBe(
      'Хүчтэй салхинд 1 мин, шөнө гарна, харанхуйд 2 цаг.',
    );
  });

  it('rates with the absolute level, and falls back to the same rule', () => {
    expect(optionLevel(option({ level: 2 }))).toBe(2);
    expect(optionLevel(option({ level: 0, covered: false }))).toBeNull();
    expect(optionLevel(option({ severeS: 60 }))).toBe(2);
    expect(optionLevel(option({ hazardS: { cold: 120 } }))).toBe(1);
    expect(optionLevel(option({ departure: DAY0 + 23 * H, arrival: DAY0 + 33 * H }))).toBe(1);
    // More than half of a 10-hour trip in the dark; a long trip leaves darkness out.
    expect(optionLevel(option({ darkS: 6 * H }))).toBe(1);
    expect(optionLevel(option({ darkS: 12 * H, arrival: DAY0 + 30 * H }))).toBe(0);
    expect(optionLevel(option({ darkS: H }))).toBe(0);
    expect(ratingWord(option({ level: 1 }))).toBe('дунд зэрэг');
    expect(ratingWord(option({ covered: false }))).toBe('урьдчилсан мэдээ хамрахгүй');
  });

  it('says so when no hour is suitable', () => {
    expect(plain(bestCaption([option({ level: 0 }), option({ level: 1 }), option({ level: 1 })]))).toBe(
      'Ойрын өдрүүдэд гарахад хамгийн тохиромжтой 3 хувилбар:',
    );
    expect(bestCaption([option({ level: 0 })])).toBe('Ойрын өдрүүдэд гарахад хамгийн тохиромжтой хувилбар:');
    expect(plain(bestCaption([option({ level: 1 }), option({ level: 2 })]))).toBe(
      'Ойрын өдрүүдэд тохиромжтой цаг байхгүй. Хамгийн боломжийн 2 хувилбар:',
    );
    expect(bestCaption([option({ level: 1 })])).toBe('Ойрын өдрүүдэд тохиромжтой цаг байхгүй. Хамгийн боломжийн нь:');
  });

  it('names equally good hours as the stretches they span, each day once', () => {
    const at = (h: number, over: Partial<DepartureOption> = {}) => option({ departure: DAY0 + h * H, minTemp: -20 - h, ...over });
    // Today 09–13, 15:00; tomorrow 08–10; the day after 08:00 (a label: the bare weekday, never «гараг»).
    const tie = [9, 10, 11, 12, 13, 15, 32, 33, 34, 56].map((h) => at(h));
    const wed = dayName(DAY0 + 56 * H, now);
    expect(wed).toBe('Лхагва');
    expect(departureWindows(tie, now)).toEqual(['Өнөөдөр 09:00–13:00', '15:00', 'Маргааш 08:00–10:00', `${wed} 08:00`]);
    // The order of the input does not matter; midnight ends a stretch.
    expect(departureWindows([at(24), at(23)], now)).toEqual(['Өнөөдөр 23:00', 'Маргааш 00:00']);
    // Days with the same hours read as one, each day a label.
    expect(departureWindows([at(31), at(55), at(79)], now)).toEqual(['Маргааш, Лхагва, Пүрэв 07:00']);
    expect(departureWindows([at(55), at(79)], now)).toEqual(['Лхагва, Пүрэв 07:00']);
    // What they share, without the coldest (it differs between them).
    expect(tieReason(tie)).toBe('Эдгээрийн алинд нь гарсан ч адилхан: цаг агаарын хувьд анхаарах зүйлгүй, харанхуйд явахгүй.');
    // A long trip ties whatever the darkness: only what they share is said.
    expect(tieReason([at(9, { darkS: 9 * H }), at(10, { darkS: 9.5 * H })])).toBe(
      'Эдгээрийн алинд нь гарсан ч адилхан: цаг агаарын хувьд анхаарах зүйлгүй.',
    );
    // Equal on the ranking but nothing shared in words (a night start against more darkness): only the rating.
    const mixed = [at(4, { darkS: 600, level: 1, hazardS: { cold: 60 } }), at(5, { darkS: 600 + 3600, level: 1, hazardS: { wind: 60 } })];
    expect(tieReason(mixed)).toBe('Эдгээрийн алинд нь гарсан ч адилхан дунд зэрэг.');
  });

  it('sums up an entry that would be a schedule, and names its shared arrival', () => {
    const at = leaving;
    // Up to three pieces over two days: every stretch.
    const short = [12, 13, 14, 15, 31, 32, 33, 34, 43, 44, 45, 46];
    expect(plain(entryWindows(short.map((h) => at(h)), now))).toBe('Өнөөдөр 12:00–15:00, Маргааш 07:00–10:00, 19:00–22:00');
    // More pieces, or a third day in several pieces: the first stretch and how many more (Wed 18–22, Thu 05:00, 08–11).
    const long = [...short, 66, 67, 68, 69, 70, 77, 80, 81, 82, 83].map((h) => at(h));
    expect(plain(entryWindows(long, now))).toBe('Өнөөдөр 12:00–15:00 болон өөр 5 хугацаа');
    expect(plain(entryWindows([at(12), at(31), at(55)], now))).toBe('Өнөөдөр 12:00 болон өөр 2 хугацаа');
    // One hour on several days is one short piece, whatever the number of days.
    expect(entryWindows([at(31), at(55), at(79)], now)).toBe('Маргааш, Лхагва, Пүрэв 07:00');
    // The same arrival for every departure of the entry is said; different ones are not.
    expect(sharedArrival([at(55), at(79)], now)).toBe('хүрэх 18:27');
    expect(sharedArrival([at(9), at(10)], now)).toBeNull();
    expect(sharedArrival([at(9)], now)).toBe('хүрэх 20:27');
  });

  it('states the rule, without darkness for a long trip', () => {
    expect(levelRule(10 * H)).toBe(
      'Замд цаг агаарын аюултай үзэгдэл тохиолдвол тохиромжгүй. Анхаарах үзэгдэл тохиолдох, шөнө 23:00 цагаас хойш, 05:00 цагаас өмнө гарах, эсвэл замын талаас илүүг харанхуйд явах бол дунд зэрэг. Бусад үед тохиромжтой.',
    );
    expect(levelRule(20 * H)).toBe(
      'Замд цаг агаарын аюултай үзэгдэл тохиолдвол тохиромжгүй. Анхаарах үзэгдэл тохиолдох, эсвэл шөнө 23:00 цагаас хойш, 05:00 цагаас өмнө гарах бол дунд зэрэг. Бусад үед тохиромжтой.',
    );
    // The words agree with the code: 04:00 is a night start, 05:00 is not.
    expect(optionLevel(option({ departure: DAY0 + 4 * H }))).toBe(1);
    expect(optionLevel(option({ departure: DAY0 + 5 * H, arrival: DAY0 + 15 * H }))).toBe(0);
  });

  it('describes a cell with the rating and the arrival day', () => {
    const o = option({ departure: DAY0 + 38 * H, arrival: DAY0 + 48.5 * H, darkS: 43 * 60 });
    expect(plain(describeOption(o, now))).toBe(
      'Маргааш 14:00. Тохиромжтой. Лхагва гарагийн 00:30 цагт хүрнэ. Цаг агаарын хувьд анхаарах зүйлгүй, харанхуйд 43 мин.',
    );
    expect(plain(describeOption({ ...o, level: 1 }, now, 2))).toContain('Дунд зэрэг. Дээрх жагсаалтын 2-р хувилбар. Лхагва');
  });

  it('lays options out as days by hour and drops days with nothing covered', () => {
    const days = departureGrid([
      option({ departure: DAY0 + 22 * H }),
      option({ departure: DAY0 + 23 * H }),
      option({ departure: DAY0 + 24 * H }),
      option({ departure: DAY0 + 26 * H }),
      option({ departure: DAY0 + 49 * H, covered: false }),
    ]);
    expect(days).toHaveLength(2);
    expect(days[0].dayStart).toBe(DAY0);
    expect(days[0].cells[22]?.departure).toBe(DAY0 + 22 * H);
    expect(days[0].cells[21]).toBeNull();
    expect(days[1].cells[2]?.departure).toBe(DAY0 + 26 * H);
    expect(departureGrid([])).toEqual([]);
  });
});

/* A trip from UB with a town, a village, an aimag centre and fuel along it. */
const UB = place({ id: 'ub', name: 'Улаанбаатар', kind: 'capital', lat: 47, lon: 100 });
const TOWN = place({ id: 'town', name: 'Баянчандмань', kind: 'town', lat: 47, lon: 101.3155, aimag: 'Төв' });
const VILLAGE = place({ id: 'vil', name: 'Хонгор', kind: 'village', lat: 47, lon: 102.6311, aimag: 'Дархан-Уул' });
const AIMAG = place({ id: 'aim', name: 'Эрдэнэт', kind: 'aimag', lat: 47, lon: 105.2621, aimag: 'Орхон' });
const SUBURB = place({ id: 'sub', name: 'Маш залуу', kind: 'district', lat: 47, lon: 105.17, aimag: 'Орхон' });

/** A station `km` along ROUTE (100 km ≈ 1.3155° of longitude at 47°). */
const station = (id: string, km: number, name?: string): AlongItem<FuelStation> => ({
  item: { id, lat: 47, lon: 100 + (km / 100) * 1.3155, name },
  distM: km * KM,
  offsetM: 100,
});

const stops: TimelineStop[] = [
  stop({ kind: 'start', distM: 0, eta: DAY0 + 7 * H, label: 'Улаанбаатар орчим' }),
  stop({ kind: 'place', distM: 1 * KM, eta: DAY0 + 7 * H, label: 'Улаанбаатар', place: UB }),
  stop({ kind: 'place', distM: 100 * KM, eta: DAY0 + 8 * H, label: 'Баянчандмань', place: TOWN }),
  stop({ kind: 'fuel', distM: 101 * KM, eta: DAY0 + 8 * H, label: 'ШТС' }),
  stop({ kind: 'place', distM: 200 * KM, eta: DAY0 + 9 * H, label: 'Хонгор', place: VILLAGE }),
  stop({ kind: 'place', distM: 400 * KM, eta: DAY0 + 11 * H, label: 'Эрдэнэт', place: AIMAG }),
  stop({ kind: 'end', distM: 1000 * KM, eta: DAY0 + 17 * H, label: 'Мөрөн' }),
];
const fuel = [
  station('a', 2, 'Петровис ШТС'),
  station('b', 12, 'Petrovis Inc'),
  station('c', 18, 'Шунхлай'),
  station('d', 101, 'ШТС'),
  station('e', 199, 'МТ'),
  station('f', 290),
  station('g', 293),
  station('h', 398, 'Сод Монгол'),
  station('i', 390),
  { ...station('far', 500), offsetM: 5000 },
];

describe('trip stops and fuel groups', () => {
  it('folds a settlement at the start into the start row and drops fuel stops', () => {
    const t = tripStops(plan({ stops }));
    expect(t.map((s) => s.label)).toEqual(['Улаанбаатар орчим', 'Баянчандмань', 'Хонгор', 'Эрдэнэт', 'Мөрөн']);
    expect(t[0].place?.kind).toBe('capital');
  });

  it('folds the settlement the trip starts or ends in, named like that end, within its own size', () => {
    const inCity = [
      stop({ kind: 'start', distM: 0, label: 'Улаанбаатар' }),
      stop({ kind: 'place', distM: 9 * KM, label: 'Улаанбаатар', place: UB }),
      stop({ kind: 'place', distM: 100 * KM, label: 'Баянчандмань', place: TOWN }),
      stop({ kind: 'place', distM: 393 * KM, label: 'Эрдэнэт', place: AIMAG }),
      stop({ kind: 'end', distM: 400 * KM, label: 'Эрдэнэт' }),
    ];
    const t = tripStops(plan({ stops: inCity }));
    expect(t.map((s) => s.label)).toEqual(['Улаанбаатар', 'Баянчандмань', 'Эрдэнэт']);
    expect(t[0].place?.id).toBe('ub');
    expect(t[2].place?.id).toBe('aim');
    // Another place of the same name far beyond the settlement's size stays a row of its own.
    const far = [inCity[0], stop({ kind: 'place', distM: 60 * KM, label: 'Улаанбаатар', place: UB }), inCity[4]];
    expect(tripStops(plan({ stops: far })).map((s) => s.distM)).toEqual([0, 60 * KM, 400 * KM]);
  });

  it('groups every station on the route once, under route settlements, never under a district', () => {
    const t = tripStops(plan({ stops }));
    const groups = fuelGroups(fuel, t, ROUTE, [UB, TOWN, VILLAGE, AIMAG, SUBURB]);
    const counted = groups.reduce((n, g) => n + g.stations.length, 0);
    expect(counted).toBe(stationsOnRoute(fuel).length);
    expect(counted).toBe(9);
    expect(groups.map((g) => [g.label, g.stations.length])).toEqual([
      ['Улаанбаатар орчим', 3],
      ['Баянчандмань', 1],
      ['Хонгор', 1],
      [null, 2],
      ['Эрдэнэт', 2],
    ]);
    expect(nearestSettlement([SUBURB, AIMAG], 47, 105.17, 10_000)?.name).toBe('Эрдэнэт');
  });

  it('makes one group of consecutive groups with the same name', () => {
    // The trip starts at a point in the city: its own stations, then the rest of the city's.
    const start = stop({ kind: 'start', distM: 0, eta: DAY0, label: 'Улаанбаатар' });
    const end = stop({ kind: 'end', distM: 1000 * KM, eta: DAY0 + 10 * H, label: 'B' });
    const city = [station('s1', 1), station('s2', 2), station('s3', 6), station('s4', 9), station('s5', 30)];
    const groups = fuelGroups(city, [start, end], ROUTE, [place({ id: 'ub', name: 'Улаанбаатар', kind: 'capital', lat: 47, lon: 100.1 })]);
    expect(groups.map((g) => [g.label, g.stations.length, g.fromM / KM, g.toM / KM])).toEqual([
      ['Улаанбаатар', 4, 1, 9],
      [null, 1, 30, 30],
    ]);
    expect(groups[0].host).toBe(start);
    // In the timeline, the start row carries all four.
    const rows = timelineRows({ plan: plan({ departure: DAY0, arrival: DAY0 + 10 * H }), stops: [start, end], groups, fuel: city, route: ROUTE, coverage: full });
    expect(kinds(rows).slice(0, 2)).toEqual(['stop:Улаанбаатар+4', 'fold:+1']);
  });

  it('names a station by its brand once, without suffixes or generic words', () => {
    expect(brandList(['Петровис ШТС', 'ШТС', 'петровис', 'Шунхлай', 'Шатахуун түгээх станц', '"Шунхлай" ХХК'])).toBe('Петровис, Шунхлай');
    expect(brandList(['A', 'B', 'C', 'D', 'E'])).toBe('A, B, C, D гэх мэт');
    expect(brandList(['ШТС'])).toBe('');
  });
});

const kinds = (rows: TimelineRow[]) =>
  rows.map((r) =>
    r.type === 'stop'
      ? `stop:${r.stop.label}${r.fuel ? `+${r.fuel.stations.length}` : ''}`
      : r.type === 'fold'
        ? `fold:${r.villages.map((v) => v.label).join(',')}+${r.fuel.reduce((n, g) => n + g.stations.length, 0)}`
        : r.type === 'hazard'
          ? `${r.span.kind}-${r.edge}`
          : r.type === 'event'
            ? r.kind
            : r.type,
  );


describe('timelineRows', () => {
  it('keeps towns and aimag centres as rows, folds villages and open-road fuel, adds changes', () => {
    const p = plan({
      stops,
      spans: [
        span({ kind: 'dark', fromDistM: 0, toDistM: 50 * KM, fromTime: DAY0 + 7 * H, toTime: DAY0 + 7.5 * H }),
        span({ kind: 'cold', fromDistM: 150 * KM, toDistM: 180 * KM, fromTime: DAY0 + 8.5 * H, toTime: DAY0 + 8.8 * H, peak: -31 }),
        span({ kind: 'cold', fromDistM: 210 * KM, toDistM: 250 * KM, fromTime: DAY0 + 9.1 * H, toTime: DAY0 + 9.5 * H, peak: -33 }),
      ],
    });
    const t = tripStops(p);
    const groups = fuelGroups(fuel, t, ROUTE, [UB, TOWN, VILLAGE, AIMAG]);
    const rows = timelineRows({ plan: p, stops: t, groups, fuel, route: ROUTE, coverage: full });
    expect(kinds(rows)).toEqual([
      'stop:Улаанбаатар орчим+3',
      'dawn',
      'stop:Баянчандмань+1',
      'cold-start',
      'fold:Хонгор+1',
      'cold-end',
      'fold:+2',
      'stop:Эрдэнэт+2',
      'gap',
      'stop:Мөрөн',
    ]);
    const first = rows[0];
    expect(first.type === 'stop' && first.active.map((a) => a.kind)).toEqual(['dark']);
    const coldStart = rows[3];
    expect(coldStart.type === 'hazard' && coldStart.span.pieces).toBe(2);
    const gap = rows.find((r) => r.type === 'gap');
    expect(gap && gap.type === 'gap' && [gap.fromM / KM, gap.toM / KM]).toEqual([398, 1000]);
  });

  it('adds a separator when the day changes and marks where the forecast ends', () => {
    const p = plan({
      departure: DAY0 + 20 * H,
      arrival: DAY0 + 30 * H,
      stops: [stop({ kind: 'start', distM: 0, eta: DAY0 + 20 * H, label: 'A' }), stop({ kind: 'end', distM: 1000 * KM, eta: DAY0 + 30 * H, label: 'B' })],
    });
    const cov: Coverage = { ...full, state: 'partial', after: true, toM: 600 * KM };
    const rows = timelineRows({ plan: p, stops: p.stops, groups: [], fuel: [], route: ROUTE, coverage: cov });
    expect(kinds(rows)).toEqual(['stop:A', 'gap', 'day', 'coverage', 'stop:B']);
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
    const route = { cumDistM: new Float64Array([0, 100_000]), cumTimeS: new Float64Array([0, 2 * H]) };
    const pts = profilePoints([fpoint(100_000, DAY0, [0, -10, -20]), fpoint(0, DAY0, [-5, -5, -5])], route, DAY0, 1);
    expect(pts.map((p) => [p.distM, p.eta - DAY0, p.temp])).toEqual([
      [0, 0, -5],
      [100_000, 2 * H, -20],
    ]);
    expect(profilePoints([fpoint(100_000, DAY0, [0, -10, -20])], route, DAY0, 0.5)[0].temp).toBeNull();
    // Outside the forecast window: no temperature. The stop a point stands for is kept.
    const own = { ...fpoint(100_000, DAY0, [0, -10, -20]), stopId: 'n5' } as ForecastPoint;
    const w = profilePoints([own, fpoint(0, DAY0, [-5, -5, -5])], route, DAY0, 1, { t0: DAY0, t1: DAY0 + H });
    expect(w.map((p) => [p.temp, p.stopId])).toEqual([
      [-5, undefined],
      [null, 'n5'],
    ]);
  });

  const route100 = { cumDistM: new Float64Array([0, 100_000]), cumTimeS: new Float64Array([0, 2 * H]) };

  it('draws the temperature as straight lines between the forecast points, through each of them', () => {
    // Each point read at the moment you are there (the far one cools by 10° an hour), then the line between.
    const t = tempAlong([fpoint(0, DAY0, [-5, -5, -5]), fpoint(100_000, DAY0, [0, -10, -20])], route100, DAY0, 1, null, 25_000);
    expect(t.map((s) => [s.distM / KM, s.temp])).toEqual([
      [0, -5],
      [25, -5],
      [50, -7.5],
      [75, -12.5],
      [100, -20],
    ]);
    // A point between two steps is a sample of its own, so the line turns at it, never between.
    const three = [fpoint(0, DAY0, [-5, -5, -5]), fpoint(60_000, DAY0, [-20, -20, -20]), fpoint(100_000, DAY0, [-10, -10, -10])];
    const u = tempAlong(three, route100, DAY0, 1, null, 25_000);
    expect(u.map((s) => [s.distM / KM, s.temp])).toEqual([
      [0, -5],
      [25, -11.25],
      [50, -17.5],
      [60, -20],
      [75, -16.25],
      [100, -10],
    ]);
    // Beyond the forecast window (the 60 km point is passed at 01:12): no line.
    const cut = tempAlong(three, route100, DAY0, 1, { t0: DAY0, t1: DAY0 + H }, 25_000);
    expect(cut.map((s) => s.temp === null)).toEqual([false, false, false, true, true, true]);
  });

  it('cuts the cold stretch of the line where it crosses the threshold', () => {
    const pairs: [number, number | null][] = [[0, -25], [10, -35], [20, -35], [30, -25], [40, null], [50, -40], [60, -31]];
    const runs = belowLine(pairs.map(([km, temp]) => ({ distM: km * KM, eta: DAY0, temp })), -30);
    expect(runs.map((r) => r.map((p) => [p.distM / KM, p.temp]))).toEqual([
      [
        [5, -30],
        [10, -35],
        [20, -35],
        [25, -30],
      ],
      [
        [50, -40],
        [60, -31],
      ],
    ]);
    expect(belowLine([{ distM: 0, eta: DAY0, temp: -10 }, { distM: 10 * KM, eta: DAY0, temp: -20 }], -30)).toEqual([]);
  });

  describe('coldest and warmest', () => {
    const onRoad = [
      stop({ kind: 'start', distM: 0, label: 'Улаанбаатар' }),
      stop({ kind: 'place', distM: 314 * KM, label: 'Баруунбүрэн', place: place({ id: 'n5', name: 'Баруунбүрэн' }) }),
      stop({ kind: 'place', distM: 352 * KM, label: 'Жаргалант', place: place({ id: 'n6', name: 'Жаргалант' }) }),
      stop({ kind: 'fuel', distM: 200 * KM, label: 'ШТС' }),
      stop({ kind: 'end', distM: 600 * KM, label: 'Мөрөн' }),
    ];
    const pt = (km: number, temp: number | null, stopId?: string) => ({
      distM: km * KM,
      elevation: 1300,
      eta: DAY0 + km * 60,
      temp,
      ...(stopId ? { stopId } : {}),
    });

    it('names each by the stop it stands for, else the stop nearest along the road', () => {
      const e = tempExtremes([pt(0, -20, START_STOP_ID), pt(200, -22), pt(314, -26.6, 'n5'), pt(345, -18.8), pt(600, -21, END_STOP_ID)], onRoad)!;
      expect(e.coldest).toEqual({ distM: 314 * KM, eta: DAY0 + 314 * 60, temp: -26.6, place: 'Баруунбүрэн' });
      expect(e.warmest).toEqual({ distM: 345 * KM, eta: DAY0 + 345 * 60, temp: -18.8, place: 'Жаргалант' });
      // A fuel station names nothing; a point far from every stop has no name.
      expect(pointPlace(pt(201, -22), onRoad)).toBeNull();
      expect(pointPlace(pt(0, -20, START_STOP_ID), onRoad)).toBe('Улаанбаатар');
      expect(pointPlace(pt(600, -20, END_STOP_ID), onRoad)).toBe('Мөрөн');
      // «Миний байршил» is named after its settlement, or not at all.
      const mine = stop({ kind: 'end', distM: 600 * KM, label: MY_POSITION, place: place({ id: 'n9', name: 'Мөрөн' }) });
      expect(pointPlace(pt(600, -20, END_STOP_ID), [mine])).toBe('Мөрөн');
      expect(pointPlace(pt(600, -20, END_STOP_ID), [{ ...mine, place: undefined }])).toBeNull();
    });

    it('leaves the warmest out when it is barely warmer or next to the coldest', () => {
      // 2.6° apart, rounded 3°: said. 2.4°, rounded 2°: not.
      expect(tempExtremes([pt(0, -20.4), pt(100, -23)], onRoad)!.warmest?.temp).toBe(-20.4);
      expect(tempExtremes([pt(0, -20.6), pt(100, -23)], onRoad)!.warmest).toBeNull();
      // 9° warmer but 19 km on: not said.
      expect(tempExtremes([pt(314, -27), pt(333, -18)], onRoad)!.warmest).toBeNull();
      expect(tempExtremes([pt(0, null)], onRoad)).toBeNull();
    });
  });

  it('turns at every forecast point and never jumps, on the recorded УБ → Мөрөн forecast', () => {
    const { route, forecast } = ubMoron();
    const departure = FIXTURE_T0 + 30 * H;
    const window = forecastWindow(forecast);
    const line = tempAlong(forecast.points, route, departure, 1, window);
    const pts = profilePoints(forecast.points, route, departure, 1, window);
    expect(pts.every((p) => p.temp !== null)).toBe(true);
    for (const p of pts) expect(line.find((s) => Math.abs(s.distM - p.distM) < 1)!.temp).toBeCloseTo(p.temp!, 6);
    // 2 km apart, the line moves by well under a degree (the nearest point's value jumped by several).
    let jump = 0;
    for (let i = 1; i < line.length; i++) jump = Math.max(jump, Math.abs(line[i].temp! - line[i - 1].temp!));
    expect(jump).toBeLessThan(1);
    // The extremes are forecast points, the warmest far enough from the coldest to be worth naming.
    const e = tempExtremes(pts, [])!;
    expect(pts.some((p) => p.distM === e.coldest.distM && p.temp === e.coldest.temp)).toBe(true);
    if (e.warmest) expect(Math.abs(e.warmest.distM - e.coldest.distM)).toBeGreaterThanOrEqual(20 * KM);
  });
});

describe('elevation chart', () => {
  it('merges each pass into the ground line so the line goes through its marker', () => {
    const line = groundLine({
      distM: [0, 4000, 8000],
      elevation: [1300, 1500, 1400],
      passes: [
        { distM: 6000, elevation: 1900 },
        { distM: 8000, elevation: 1450 },
      ],
    });
    expect(line.map((p) => [p.distM, p.elevation])).toEqual([
      [0, 1300],
      [4000, 1500],
      [6000, 1900],
      [8000, 1450],
    ]);
    expect(groundAt(line, 5000)).toBe(1700);
    expect(groundAt(line, -1)).toBe(1300);
    expect(groundAt(line, 9000)).toBe(1450);
    expect(groundAt([], 0)).toBeNull();
  });

  it('labels every pass by its number in the list, and passes too close to tell apart by their range', () => {
    // Five passes in 40 px near the start, one alone, two 10 px apart at the end.
    const xs = [50, 60, 70, 80, 90, 200, 330, 340];
    const labels = passLabels(xs, 7, 40, 340);
    expect(labels.map((l) => l.text)).toEqual(['1–5', '6', '7–8']);
    expect(labels.map((l) => [l.first, l.last])).toEqual([
      [0, 4],
      [5, 5],
      [6, 7],
    ]);
    // Centred on its group, kept inside the chart.
    expect(labels[0].x).toBe(70);
    expect(labels[2].x + (3 * 7) / 2).toBeLessThanOrEqual(340);
    // Far enough apart: one label each. Labels that would touch are joined.
    expect(passLabels([100, 120, 300], 7, 40, 340).map((l) => l.text)).toEqual(['1', '2', '3']);
    expect(passLabels([100, 115, 129], 12, 40, 340).map((l) => l.text)).toEqual(['1–3']);
    expect(passLabels([], 7, 40, 340)).toEqual([]);
  });
});

describe('shareText', () => {
  it('writes absolute dates, nonstop time and the main hazards', () => {
    const text = shareText({
      fromLabel: 'Улаанбаатар',
      toLabel: 'Мөрөн',
      plan: plan({ spans: [span({ kind: 'cold', peak: -31 })], minTemp: -31, maxGust: 7, darkS: 2 * H }),
      distanceM: 776_000,
      forecastLoaded: true,
      coverage: full,
      url: 'https://example.org/#/?a=1&b=2',
    });
    const lines = plain(text).split('\n');
    expect(lines[0]).toBe('Улаанбаатар — Мөрөн');
    expect(lines[1]).toBe('Гарах: 1-р сарын 12, Даваа, 07:00.');
    expect(lines[3]).toBe('776 км, замд зогсолтгүй 10 цаг.');
    expect(lines).toContain('Их хүйтэн, -31° хүртэл (0–1 км).');
    // The hazard line already gives −31°; the coldest is not said twice.
    expect(text).not.toContain('Хамгийн хүйтэн');
    expect(text).not.toContain('Салхи ширүүсэхдээ');
    expect(lines).toContain('Харанхуйд 2 цаг.');
    expect(lines.at(-1)).toBe('https://example.org/#/?a=1&b=2');
    // Every line between the title and the link is a sentence.
    for (const l of lines.slice(1, -1)) expect(l.endsWith('.')).toBe(true);
    expect(text).not.toContain('Хатуу хучилттай замаар');
  });

  it('gives the coldest and the strongest gust when no hazard line has them', () => {
    const text = shareText({
      fromLabel: 'A',
      toLabel: 'B',
      plan: plan({ spans: [span({ kind: 'cold', peak: -31 })], minTemp: -33, maxGust: 16 }),
      distanceM: 776_000,
      forecastLoaded: true,
      coverage: full,
      url: '',
    });
    const lines = plain(text).split('\n');
    expect(lines).toContain('Хамгийн хүйтэн -33°.');
    expect(lines).toContain('Салхи ширүүсэхдээ 16 м/с.');
  });

  it('says the route is the paved-only choice', () => {
    const lines = plain(
      shareText({ fromLabel: 'A', toLabel: 'B', plan: plan(), distanceM: 757_000, forecastLoaded: false, paved: true, url: '' }),
    ).split('\n');
    expect(lines[3]).toBe('757 км, замд зогсолтгүй 10 цаг.');
    expect(lines[4]).toBe('Хатуу хучилттай замаар.');
  });

  it('never gives the all-clear for a trip the forecast does not cover', () => {
    const text = shareText({
      fromLabel: 'A',
      toLabel: 'B',
      plan: plan({ coveredByForecast: false }),
      distanceM: 5000,
      forecastLoaded: true,
      coverage: { ...full, state: 'none' },
      url: '',
    });
    expect(text).not.toContain('байхгүй');
    expect(text).toContain('Энэ аяллыг урьдчилсан мэдээ хамрахгүй.');
    const none = shareText({ fromLabel: 'A', toLabel: 'B', plan: plan(), distanceM: 5000, forecastLoaded: false, url: '' });
    expect(none).not.toContain('Урьдчилсан');
    expect(none.split('\n').at(-1)).toBe('Бүх цаг Улаанбаатарын цагаар.');
  });
});

const surfaceM = (paved: number, unpaved = 0) => ({ paved, unpaved, unknown: 0 });

describe('pavedComparison', () => {
  it('says when the paved route is the fastest one', () => {
    expect(
      pavedComparison({ distanceM: 776_200, durationS: 38_300, surfaceM: surfaceM(600_000) }, { distanceM: 776_000, durationS: 38_280, surfaceM: surfaceM(600_000) }, 1),
    ).toBe('Энэ чиглэлд хамгийн хурдан зам, хатуу хучилттай зам хоёр давхцаж байна.');
  });
  it('gives the extra distance, time and paved road of the paved route', () => {
    expect(
      plain(
        pavedComparison(
          { distanceM: 814_000, durationS: 39_800, surfaceM: surfaceM(720_000) },
          { distanceM: 776_000, durationS: 38_300, surfaceM: surfaceM(600_000) },
          1,
        ),
      ),
    ).toBe('Хамгийн хурдан замаас 38 км урт, 25 мин удаан. Хатуу хучилттай хэсэг нь 120 км илүү.');
  });
  it('otherwise says how much dirt road the paved route avoids', () => {
    expect(
      plain(
        pavedComparison(
          { distanceM: 916_000, durationS: 57_780, surfaceM: surfaceM(500_000, 100_000) },
          { distanceM: 892_000, durationS: 55_140, surfaceM: surfaceM(500_000, 160_000) },
          1,
        ),
      ),
    ).toBe('Хамгийн хурдан замаас 24 км урт, 44 мин удаан. Шороон зам нь 60 км бага.');
  });
});

describe('numbers that add up', () => {
  it('rounds the surfaces so they add up to the printed distance', () => {
    // 747.4 + 28.6 + 0.4 (too short to list) = 776.4 km: 747 + 29 = 776, never 747 + 30 = 777.
    expect(apportionKm([747_400, 28_600], 776_400)).toEqual([747, 29]);
    // The largest fractions take what is left.
    expect(apportionKm([1670_600, 900, 10_400], 1681_900)).toEqual([1671, 1, 10]);
    // A part of at least half a kilometre never prints as 0.
    expect(apportionKm([8_400, 600], 9_000)).toEqual([8, 1]);
    const shares = surfaceShares(
      { distanceM: 776_400, surfaceM: { paved: 747_400, unpaved: 400, unknown: 28_600 } },
      ['paved', 'unknown'],
    );
    expect(shares.map((x) => [x.surface, plain(x.text), x.km])).toEqual([
      ['paved', '747 км', 747],
      ['unknown', '29 км', 29],
    ]);
    expect(plain(surfaceShares({ distanceM: 800, surfaceM: { paved: 800, unpaved: 0, unknown: 0 } }, ['paved'])[0].text)).toBe(
      '800 м',
    );
  });

  it('adds up darkness from the printed times of its stretches', () => {
    // 18:04:40 to 08:29:50 the next day prints as 18:05 – 08:30: 14 h 25 min.
    const from = DAY0 + 18 * H + 4 * 60 + 40;
    const to = DAY0 + 32 * H + 29 * 60 + 50;
    const p = plan({ darkS: to - from, spans: [span({ kind: 'dark', fromTime: from, toTime: to })] });
    expect(shownDarkS(p)).toBe(14 * H + 25 * 60);
    expect(shownDarkS(plan({ darkS: 30 }))).toBe(30);
  });

  it('prints a group of stations at one kilometre, or the range its ends round to', () => {
    expect(plain(kmSpan(6_200, 6_400).text)).toBe('6 км');
    expect(plain(kmSpan(6_200, 6_600).text)).toBe('6–7 км');
    expect(kmSpan(6_200, 6_600).wide).toBe(true);
  });
});
