import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Place } from '../contracts';
import { PLACES } from './__fixtures__/places';
import { loadPlacesFile, placesFileIfLoading, placesFileNow } from './file';
import { fold, foldKey, numbersIn, withinOneEdit } from './fold';
import { loadPlaces, PlaceIndex, RoutingError } from './search';

const index = new PlaceIndex(PLACES);
const top = (q: string) => index.search(q)[0]?.name;
const names = (q: string, limit?: number) => index.search(q, limit).map((p) => p.name);

describe('fold', () => {
  it('folds the Cyrillic and Latin spellings of a name together', () => {
    const groups = [
      ['Мөрөн', 'Морон', 'Мурун', 'moron', 'murun', 'Mörön', 'MURUN'],
      ['Хөвсгөл', 'Ховсгол', 'khovsgol', 'hovsgol', 'huvsgul', 'Khövsgöl', 'Xovsgol'],
      ['Өлгий', 'Олгий', 'Улгий', 'ulgii', 'olgii', 'Ölgii', 'olgiy'],
      ['Арвайхээр', 'arvaikheer', 'arvaiheer', 'Арвайхэр'],
      ['Улаанбаатар', 'ulaanbaatar', 'Ulaan Baatar', 'ulanbaatar', 'Улаан-Баатар'],
      ['Улиастай', 'uliastai', 'Uliastay'],
      ['Цэцэрлэг', 'Цецерлег', 'tsetserleg', 'Tsetserleg'],
      ['Зуунмод', 'zuunmod', 'Zunmod', 'Dzuunmod'],
      ['Даланзадгад', 'dalanzadgad'],
      ['Чойбалсан', 'choibalsan', 'Choybalsan'],
      ['Сайншанд', 'sainshand', 'Saynshand'],
      ['Мандалговь', 'mandalgovi'],
      ['Батширээт', 'batshireet'],
      ['Цогтцэций', 'tsogttsetsii'],
      ['Баянхонгор', 'bayankhongor', 'Bayanhongor'],
      ['Сүхбаатар', 'Sükhbaatar', 'sukhbaatar', 'Сухбаатар'],
    ];
    for (const group of groups) {
      const key = foldKey(group[0]);
      for (const variant of group) expect([variant, foldKey(variant)]).toEqual([variant, key]);
    }
  });

  it('keeps о/ө apart from у/ү in the strict form only', () => {
    expect(foldKey('Морон', false)).toBe(foldKey('Мөрөн', false));
    expect(foldKey('Сухбаатар', false)).toBe(foldKey('Сүхбаатар', false));
    expect(foldKey('Мурун', false)).not.toBe(foldKey('Мөрөн', false));
    expect(foldKey('Хужирт', false).startsWith(foldKey('хо', false))).toBe(false);
    expect(foldKey('Хужирт').startsWith(foldKey('хо'))).toBe(true);
  });

  it('keeps distinct names apart', () => {
    expect(foldKey('Ховд')).not.toBe(foldKey('Хөвсгөл'));
    expect(foldKey('Дархан')).not.toBe(foldKey('Даланзадгад'));
    expect(foldKey('Цэцэрлэг')).not.toBe(foldKey('Чойбалсан').slice(0, 8));
  });

  it('ignores hyphens, spaces and punctuation but records word starts', () => {
    expect(foldKey('Баян-Өндөр')).toBe(foldKey('баян өндөр'));
    expect(foldKey('Баян-Өндөр')).toBe(foldKey('баянөндөр'));
    expect(fold('Чингис хот').starts).toEqual([0, foldKey('Чингис').length]);
    // A word whose first letter collapses into the previous word still has a start.
    const f = fold('Баян нуур');
    expect(f.key).toBe(foldKey('баяннуур'));
    expect(f.starts).toHaveLength(2);
    expect(f.key.startsWith(foldKey('нуур'), f.starts[1])).toBe(true);
  });

  it('measures single edits', () => {
    expect(withinOneEdit('dalanzadgat', 'dalanzadgad')).toBe(true);
    expect(withinOneEdit('dalanzadad', 'dalanzadgad')).toBe(true);
    expect(withinOneEdit('dalanzaadgad', 'dalanzadgad')).toBe(true);
    expect(withinOneEdit('dalanzadgad', 'dalanzadgad')).toBe(true);
    expect(withinOneEdit('dalnzadgat', 'dalanzadgad')).toBe(false);
    expect(withinOneEdit('abc', 'xxabcx', 2, 5)).toBe(true);
  });
});

describe('PlaceIndex.search', () => {
  it('finds places from the Latin spellings people use', () => {
    const cases: Record<string, string> = {
      murun: 'Мөрөн',
      moron: 'Мөрөн',
      Mörön: 'Мөрөн',
      ulgii: 'Өлгий',
      olgii: 'Өлгий',
      arvaikheer: 'Арвайхээр',
      arvaiheer: 'Арвайхээр',
      ulaanbaatar: 'Улаанбаатар',
      ub: 'Улаанбаатар',
      'Ulan Bator': 'Улаанбаатар',
      uliastai: 'Улиастай',
      tsetserleg: 'Цэцэрлэг',
      zuunmod: 'Зуунмод',
      dalanzadgad: 'Даланзадгад',
      choibalsan: 'Чойбалсан',
      khovd: 'Ховд',
      hovd: 'Ховд',
      darkhan: 'Дархан',
      kharkhorin: 'Хархорин',
      harhorin: 'Хархорин',
    };
    for (const [q, expected] of Object.entries(cases)) expect([q, top(q)]).toEqual([q, expected]);
  });

  it('reads khovsgol, hovsgol, huvsgul as the aimag Хөвсгөл: its centre, its lake, then the soum of that name', () => {
    for (const q of ['khovsgol', 'hovsgol', 'huvsgul', 'Ховсгол', 'Хөвсгөл']) {
      expect(names(q, 3)).toEqual(['Мөрөн', 'Хөвсгөл нуур', 'Хөвсгөл']);
    }
  });

  it('treats о/ө, у/ү, е/э and й/и/ы as the same letter in Cyrillic', () => {
    expect(top('морон')).toBe('Мөрөн');
    expect(top('улгий')).toBe('Өлгий');
    expect(top('сухбаатар')).toBe('Сүхбаатар');
    expect(top('эрденет')).toBe('Эрдэнэт');
    expect(top('цогтцэцыи')).toBe('Цогтцэций');
  });

  it('matches without hyphens and spaces', () => {
    expect(top('баянөндөр')).toBe('Баян-Өндөр');
    expect(top('bayan ondor')).toBe('Баян-Өндөр');
    expect(top('чингисхот')).toBe('Чингис хот');
  });

  it('searches alternative names', () => {
    expect(top('Өндөрхаан')).toBe('Чингис хот');
    expect(top('undurkhaan')).toBe('Чингис хот');
    expect(top('УБ')).toBe('Улаанбаатар');
  });

  it('ranks exact > prefix > word prefix > in-word > typo, then by rank, then name', () => {
    // Exact matches: aimag centre (rank 80) before the soum of the same name (rank 40).
    expect(index.search('Ховд').map((p) => p.id)).toEqual(['n21', 'n22']);
    expect(index.search('tsetserleg').map((p) => p.id)).toEqual(['n8', 'n9']);
    // Prefix by rank then name; then word prefix (incl. the aimag of an aimag
    // centre); a у-for-о match (Хужирт) comes last.
    expect(names('хо')).toEqual(['Ховд', 'Ховд', 'Хөвсгөл', 'Хөвсгөл нуур', 'Мөрөн', 'Чингис хот', 'Хужирт']);
    // Word prefix after prefix.
    expect(names('хот')).toEqual(['Чингис хот']);
    expect(names('нуур')).toEqual(['Хөвсгөл нуур']);
    expect(names('улаан')).toEqual(['Улаанбаатар', 'Улаангом']);
    // In-word.
    expect(names('хорин')).toEqual(['Хархорин']);
    // Typos (queries of 5 letters or more).
    expect(top('dalanzadgat')).toBe('Даланзадгад');
    expect(top('mandalgob')).toBe('Мандалговь');
    expect(top('улан батор')).toBe('Улаанбаатар');
    expect(top('Мурэн')).toBe('Мөрөн');
  });

  it('does no in-word or typo matching on very short queries', () => {
    expect(names('рх')).toEqual([]);
    expect(names('ховх')).toEqual([]);
  });

  it('returns nothing for a held key or letters no name is close to', () => {
    for (const q of ['zzzz', 'zzzzz', 'аааа', 'хххххх', 'khkhkh', 'qwerty', 'xyzzy', 'abcde']) expect([q, names(q)]).toEqual([q, []]);
    // A real name with a letter held a moment too long still works.
    expect(top('Зууунмод')).toBe('Зуунмод');
    expect(top('ховдд')).toBe('Ховд');
  });

  it('finds Хархорин by the names guidebooks use', () => {
    for (const q of ['karakorum', 'Kharkhorum', 'Хархорум', 'Хар Хорум', 'Каракорум']) expect([q, top(q)]).toEqual([q, 'Хархорин']);
  });

  it('returns nothing for empty queries and respects the limit', () => {
    expect(index.search('')).toEqual([]);
    expect(index.search('   ')).toEqual([]);
    expect(index.search('-')).toEqual([]);
    expect(index.search('х', 3)).toHaveLength(3);
    expect(index.search('мөрөн', 0)).toEqual([]);
  });

  it('looks places up by id', () => {
    expect(index.byId('n2')?.name).toBe('Мөрөн');
    expect(index.byId('nope')).toBeUndefined();
    expect(index.all).toHaveLength(PLACES.length);
  });
});

describe('PlaceIndex.nearest', () => {
  it('names the settlement a position is in, or the nearest one within range', () => {
    expect(index.nearest({ lat: 46.95, lon: 102.8 })?.name).toBe('Хужирт');
    // In Улаанбаатар, 760 m from the Баянзүрх quarter: the city, not the quarter.
    expect(index.nearest({ lat: 47.919, lon: 106.97 })?.name).toBe('Улаанбаатар');
    expect(index.nearest({ lat: 47.919, lon: 106.92 })?.name).toBe('Улаанбаатар');
  });

  it('ignores lakes, passes and anything out of range', () => {
    expect(index.nearest({ lat: 51.0, lon: 100.5 })).toBeUndefined();
    expect(index.nearest({ lat: 48.55, lon: 97.35 })).toBeUndefined();
    expect(index.nearest({ lat: 46.95, lon: 102.8 }, 1000)).toBeUndefined();
    expect(index.nearest({ lat: Number.NaN, lon: 102.8 })).toBeUndefined();
  });
});

function place(p: Partial<Place> & Pick<Place, 'id' | 'name' | 'kind' | 'lat' | 'lon'>): Place {
  return { rank: 40, node: 0, snapM: 0, ...p };
}

describe('PlaceIndex.locate', () => {
  const ub = place({ id: 'c', name: 'Улаанбаатар', kind: 'capital', lat: 47.91847, lon: 106.9177, aimag: 'Улаанбаатар', rank: 100 });
  const choibalsan = place({ id: 'a', name: 'Чойбалсан', kind: 'aimag', lat: 48.06882, lon: 114.52414, aimag: 'Дорнод', rank: 80 });
  const places = [
    ub,
    choibalsan,
    place({ id: 'd1', name: 'Бага Тойрог', kind: 'district', lat: 47.92267, lon: 106.9168, aimag: 'Улаанбаатар' }),
    place({ id: 'd2', name: 'Эмээлт', kind: 'district', lat: 47.89166, lon: 106.58236, aimag: 'Улаанбаатар' }),
    place({ id: 'd3', name: 'Малчин', kind: 'district', lat: 48.08708, lon: 114.59653, aimag: 'Дорнод' }),
    place({ id: 'v1', name: 'Хүрэл тогоот', kind: 'village', lat: 47.86535, lon: 107.05309, aimag: 'Улаанбаатар' }),
    place({ id: 't1', name: 'Хужирт', kind: 'town', lat: 46.9036, lon: 102.7736, aimag: 'Өвөрхангай' }),
  ];
  const idx = new PlaceIndex(places);

  it('puts a point in the city in the city, without «орчим», even next to a quarter', () => {
    const r = idx.locate({ lat: 47.92, lon: 106.92 });
    expect(r?.place.name).toBe('Улаанбаатар');
    expect(r?.inside).toBe(true);
    expect(r?.distM).toBeGreaterThan(100);
    expect(r?.distM).toBeLessThan(300);
  });

  it('prefers the village a point is in over the city around it', () => {
    const r = idx.locate({ lat: 47.866, lon: 107.052 });
    expect(r?.place.name).toBe('Хүрэл тогоот');
    expect(r?.inside).toBe(true);
  });

  it("names the city for a quarter beyond the city's own radius", () => {
    // Малчин lies 5.7 km from Чойбалсан's point, outside its 4 km radius.
    const r = idx.locate({ lat: 48.087, lon: 114.596 });
    expect(r?.place.name).toBe('Чойбалсан');
    expect(r?.inside).toBe(true);
  });

  it('keeps an outlying quarter that is too far from its city', () => {
    // Эмээлт is 25.1 km west of Улаанбаатар's point.
    const r = idx.locate({ lat: 47.892, lon: 106.583 });
    expect(r?.place.name).toBe('Эмээлт');
    expect(r?.inside).toBe(true);
  });

  it('says «near» outside any settlement, and nothing beyond maxM', () => {
    const r = idx.locate({ lat: 46.95, lon: 102.8 });
    expect(r?.place.name).toBe('Хужирт');
    expect(r?.inside).toBe(false);
    expect(r?.distM).toBeGreaterThan(5000);
    expect(idx.locate({ lat: 46.95, lon: 102.8 }, 5000)).toBeUndefined();
    expect(idx.locate({ lat: 44, lon: 100 })).toBeUndefined();
  });

  it('agrees with nearest()', () => {
    for (const p of [
      { lat: 47.92, lon: 106.92 },
      { lat: 48.087, lon: 114.596 },
      { lat: 46.95, lon: 102.8 },
    ]) {
      expect(idx.nearest(p)).toBe(idx.locate(p)?.place);
    }
  });
});

describe('PlaceIndex.subtitle', () => {
  it('tells apart places that share a name and a subtitle', () => {
    const idx = new PlaceIndex([
      place({ id: 't', name: 'Эрдэнэ', kind: 'town', lat: 47.71756, lon: 107.80073, aimag: 'Төв', soum: 'Эрдэнэ', rank: 70 }),
      place({ id: 'v', name: 'Эрдэнэ', kind: 'village', lat: 47.79425, lon: 107.88242, aimag: 'Төв', soum: 'Эрдэнэ', rank: 45 }),
      place({ id: 'd', name: 'Эрдэнэ', kind: 'town', lat: 44.44568, lon: 111.08373, aimag: 'Дорноговь', soum: 'Эрдэнэ', rank: 70 }),
      place({ id: 'c', name: 'Дэлүүн', kind: 'town', lat: 47.87, lon: 90.73, aimag: 'Баян-Өлгий', soum: 'Дэлүүн' }),
      place({ id: 'p1', name: 'Төвшний даваа', kind: 'pass', lat: 47.584, lon: 90.738, aimag: 'Баян-Өлгий', soum: 'Дэлүүн' }),
      place({ id: 'p2', name: 'Төвшний даваа', kind: 'pass', lat: 47.87, lon: 90.5, aimag: 'Баян-Өлгий', soum: 'Дэлүүн' }),
    ]);
    const sub = (id: string) => idx.subtitle(idx.byId(id)!);
    expect(sub('t')).toBe('Эрдэнэ сумын төв, Төв аймаг');
    expect(sub('v')).toBe('Тосгон, Эрдэнэ сум, Төв аймаг');
    // No namesake with the same subtitle: the plain line.
    expect(sub('d')).toBe('Эрдэнэ сум, Дорноговь аймаг');
    expect(sub('p1')).toBe('Дэлүүн сумын төвөөс урагш 32\u00a0км, Баян-Өлгий аймаг');
    expect(sub('p2')).toBe('Дэлүүн сумын төвөөс баруун тийш 17\u00a0км, Баян-Өлгий аймаг');
    expect(index.subtitle(index.byId('n11')!)).toBe('Хужирт сум, Өвөрхангай аймаг');
  });
});

describe('PlaceIndex.pointNames', () => {
  const ub = place({ id: 'c', name: 'Улаанбаатар', kind: 'capital', lat: 47.91847, lon: 106.9177, aimag: 'Улаанбаатар', rank: 100 });
  const idx = new PlaceIndex([
    ub,
    place({ id: 'q1', name: '1-р хороолол', kind: 'district', lat: 47.9144, lon: 106.8425, aimag: 'Улаанбаатар', soum: 'Сонгинохайрхан' }),
    place({ id: 'q2', name: 'Баянгол', kind: 'district', lat: 47.9092, lon: 106.8443, aimag: 'Улаанбаатар', soum: 'Баянгол' }),
    place({ id: 'q3', name: 'Бага Тойрог', kind: 'district', lat: 47.92267, lon: 106.9168, aimag: 'Улаанбаатар', soum: 'Сүхбаатар' }),
    place({ id: 'q4', name: 'Зайсан', kind: 'district', lat: 47.883, lon: 106.9126, aimag: 'Улаанбаатар', soum: 'Хан-Уул' }),
    place({ id: 't1', name: 'Хужирт', kind: 'town', lat: 46.9036, lon: 102.7736, aimag: 'Өвөрхангай', soum: 'Хужирт' }),
    place({ id: 'l1', name: 'Хөвсгөл нуур', kind: 'lake', lat: 47.9145, lon: 106.8426 }),
  ]);
  const labels = (lat: number, lon: number) => idx.pointNames({ lat, lon }).map((n) => `${n.place.name}${n.inside ? '' : ' орчим'}`);

  it('names a point in the city after the city, then the quarters near it', () => {
    expect(labels(47.9144, 106.8425)).toEqual(['Улаанбаатар', '1-р хороолол', 'Баянгол', 'Бага Тойрог орчим']);
    // 240 m from the city's own point, 380 m from Бага Тойрог.
    expect(labels(47.92, 106.92).slice(0, 2)).toEqual(['Улаанбаатар', 'Бага Тойрог']);
  });

  it('falls back to the city, then to «орчим», then to nothing', () => {
    // 4 km from Зайсан, 13 km from the centre: in the city.
    expect(labels(47.85, 106.93)).toEqual(['Улаанбаатар', 'Зайсан орчим']);
    expect(labels(46.95, 102.8)).toEqual(['Хужирт орчим']);
    expect(labels(44, 100)).toEqual([]);
    expect(labels(Number.NaN, 100)).toEqual([]);
  });
});

describe('loadPlaces', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('fetches places.json from the data directory', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ version: 1, places: PLACES })));
    vi.stubGlobal('fetch', fetchMock);
    const idx = await loadPlaces('https://example.test/data/');
    expect(fetchMock).toHaveBeenCalledWith('https://example.test/data/places.json', expect.anything());
    expect(idx.search('murun')[0].name).toBe('Мөрөн');
  });

  it('rejects with typed errors', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 404 })));
    await expect(loadPlaces('/data/')).rejects.toMatchObject({ kind: 'network' });
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>')));
    await expect(loadPlaces('/data/')).rejects.toMatchObject({ kind: 'corrupt' });
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"version":2,"places":[]}')));
    await expect(loadPlaces('/data/')).rejects.toBeInstanceOf(RoutingError);
    await expect(loadPlaces('/data/')).rejects.toMatchObject({ kind: 'unsupported' });
  });
});

describe('PlaceIndex.search: kind words, numbers, weak matches (qa-4, qa-5, design-phone-16)', () => {
  it('finds a name written with «хот», «сум», «аймаг» or «дүүрэг» after it', () => {
    for (const [q, want] of [
      ['Улаанбаатар хот', 'Улаанбаатар'],
      ['УБ хот', 'Улаанбаатар'],
      ['Эрдэнэт хот', 'Эрдэнэт'],
      ['Өлгий хот', 'Өлгий'],
      ['Мөрөн сум', 'Мөрөн'],
      ['Мөрөн сумын төв', 'Мөрөн'],
      ['Даланзадгад сум', 'Даланзадгад'],
      ['Баянзүрх дүүрэг', 'Баянзүрх'],
      ['Ulaanbaatar city', 'Улаанбаатар'],
      ['Улан-Батор город', 'Улаанбаатар'],
    ]) {
      expect([q, top(q)]).toEqual([q, want]);
    }
    // «Чингис хот» is the name itself, not «Чингис» and a kind word.
    expect(top('Чингис хот')).toBe('Чингис хот');
    // A kind word alone is a query like any other.
    expect(names('хот')).toEqual(['Чингис хот']);
  });

  it('puts the place of the kind the word names first', () => {
    // «Хөвсгөл аймаг» is the aimag: its centre Мөрөн, its lake, then the soum named Хөвсгөл.
    expect(names('Хөвсгөл аймаг')).toEqual(['Мөрөн', 'Хөвсгөл нуур', 'Хөвсгөл']);
    // A soum centre is a soum centre: «Хөвсгөл сум» is the one in Дорноговь.
    expect(top('Хөвсгөл сум')).toBe('Хөвсгөл');
    const idx = new PlaceIndex([
      place({ id: 'd', name: 'Сүхбаатар', kind: 'district', lat: 47.92, lon: 106.92, aimag: 'Улаанбаатар', soum: 'Сүхбаатар', rank: 30 }),
      place({ id: 'a', name: 'Сүхбаатар', kind: 'aimag', lat: 50.23, lon: 106.21, aimag: 'Сэлэнгэ', soum: 'Сүхбаатар', rank: 80 }),
    ]);
    expect(idx.search('Сүхбаатар').map((p) => p.id)).toEqual(['a', 'd']);
    expect(idx.search('Сүхбаатар дүүрэг').map((p) => p.id)).toEqual(['d', 'a']);
  });

  const quarters = new PlaceIndex([
    place({ id: 'q1', name: '1-р хороолол', kind: 'district', lat: 47.914, lon: 106.842, aimag: 'Улаанбаатар', soum: 'Сонгинохайрхан', rank: 30 }),
    place({ id: 'q3', name: '3, 4-р хороолол', kind: 'district', lat: 47.917, lon: 106.865, aimag: 'Улаанбаатар', alt: ['3-р хороолол', '4-р хороолол'], rank: 30 }),
    place({ id: 'q11', name: '11-р хороолол', kind: 'district', lat: 47.92, lon: 106.85, aimag: 'Улаанбаатар', rank: 30 }),
    place({ id: 'q13', name: '13-р хороолол', kind: 'district', lat: 47.93, lon: 106.95, aimag: 'Улаанбаатар', rank: 30 }),
    place({ id: 'a100', name: '100 айл', kind: 'district', lat: 47.93, lon: 106.92, aimag: 'Улаанбаатар', rank: 30 }),
  ]);
  const qnames = (q: string) => quarters.search(q).map((p) => p.name);

  it('never takes one number for another', () => {
    expect(qnames('13-р хороолол')).toEqual(['13-р хороолол']);
    expect(qnames('1-р хороолол')).toEqual(['1-р хороолол']);
    expect(qnames('11-р хороолол')).toEqual(['11-р хороолол']);
    expect(qnames('4-р хороолол')).toEqual(['3, 4-р хороолол']);
    expect(qnames('10 айл')).toEqual([]);
    expect(qnames('100 айл')).toEqual(['100 айл']);
    // A number still being typed starts the names that have it.
    expect(qnames('1')).toEqual(['1-р хороолол', '11-р хороолол', '13-р хороолол', '100 айл']);
    expect(qnames('13')).toEqual(['13-р хороолол']);
    // Without the quarter, «13-р хороолол» finds nothing rather than «1-р хороолол».
    expect(names('13-р хороолол')).toEqual([]);
  });

  it('leaves out one-letter-off matches once a name matches properly', () => {
    const idx = new PlaceIndex([
      place({ id: 'm', name: 'Мөрөн', kind: 'aimag', lat: 49.64, lon: 100.16, aimag: 'Хөвсгөл', rank: 80 }),
      place({ id: 'b', name: 'Борон', kind: 'village', lat: 47, lon: 104, aimag: 'Төв', rank: 10 }),
    ]);
    expect(idx.search('murun').map((p) => p.name)).toEqual(['Мөрөн']);
    expect(idx.search('borun').map((p) => p.name)).toEqual(['Борон']);
    // With no proper match, the near misses are all there is.
    expect(idx.search('durun').map((p) => p.name)).toEqual(['Мөрөн', 'Борон']);
    expect(top('dalanzadgat')).toBe('Даланзадгад');
  });

  it('finds letters inside one word, not across two', () => {
    const idx = new PlaceIndex([
      place({ id: 'air', name: 'Буянт-Ухаа олон улсын нисэх буудал', kind: 'airport', lat: 47.84, lon: 106.77, alt: ['ULN'] }),
      place({ id: 'lake', name: 'Хөвсгөл нуур', kind: 'lake', lat: 51, lon: 100.5, latin: 'Khövsgöl Nuur' }),
    ]);
    expect(idx.search('ULN').map((p) => p.id)).toEqual(['air']);
    expect(idx.search('гөлн')).toEqual([]);
    expect(names('хорин')).toEqual(['Хархорин']);
  });
});

describe('PlaceIndex.bestMatch', () => {
  it('takes a name spelled out or begun, after folding and without a kind word', () => {
    expect(index.bestMatch('Мөрөн')?.id).toBe('n2');
    expect(index.bestMatch('murun')?.id).toBe('n2');
    expect(index.bestMatch('Мөр')?.id).toBe('n2');
    expect(index.bestMatch('УБ хот')?.id).toBe('n1');
    expect(index.bestMatch('Ховд')?.id).toBe('n21');
  });

  it('takes nothing on a near miss, an in-word match or no match', () => {
    expect(index.bestMatch('Мурэн')).toBeUndefined();
    expect(index.bestMatch('хорин')).toBeUndefined();
    expect(index.bestMatch('13-р хороолол')).toBeUndefined();
    expect(index.bestMatch('')).toBeUndefined();
  });
});

describe('PlaceIndex.subtitle for destinations', () => {
  const idx = new PlaceIndex([
    place({ id: 'air', name: 'Чингис хаан олон улсын нисэх буудал', kind: 'airport', lat: 47.65, lon: 106.82, aimag: 'Төв', soum: 'Сэргэлэн', alt: ['ULN', 'ZMCK'] }),
    place({ id: 'air2', name: 'Мөрөн', kind: 'airport', lat: 49.66, lon: 100.1, aimag: 'Хөвсгөл', soum: 'Мөрөн' }),
    place({ id: 'park', name: 'Хустай', kind: 'park', lat: 47.7, lon: 105.88, aimag: 'Төв', soum: 'Алтанбулаг', alt: ['Хустайн нуруу байгалийн цогцолборт газар'] }),
    place({ id: 'park2', name: 'Богдхан уул', kind: 'park', lat: 47.8, lon: 107, aimag: 'Төв', soum: 'Сэргэлэн' }),
    place({ id: 'park3', name: 'Ноён хангай дархан цаазат газар', kind: 'park', lat: 47.4, lon: 101.6, aimag: 'Архангай', soum: 'Эрдэнэмандал' }),
  ]);

  it('says what the place is, unless its name already does', () => {
    expect(idx.subtitle(idx.byId('air')!)).not.toMatch(/^Нисэх буудал/u);
    expect(idx.subtitle(idx.byId('air')!)).toContain('Сэргэлэн сум');
    expect(idx.subtitle(idx.byId('air2')!)).toMatch(/^Нисэх буудал, /u);
    expect(idx.subtitle(idx.byId('park')!)).toMatch(/^Байгалийн цогцолборт газар, .*Алтанбулаг сум/u);
    expect(idx.subtitle(idx.byId('park2')!)).toMatch(/^Тусгай хамгаалалттай газар, /u);
    expect(idx.subtitle(idx.byId('park3')!)).not.toMatch(/^Дархан цаазат газар/u);
  });

  it('finds an airport by its code and by «нисэх буудал»', () => {
    expect(idx.bestMatch('ULN')?.id).toBe('air');
    expect(idx.search('нисэх буудал').map((p) => p.id)).toContain('air');
    expect(idx.search('Хустай')[0].id).toBe('park');
  });
});

describe('PlaceIndex: aimag and district names, exact letters, a missed vowel (review 4: qa-4, qa-14, design-phone-16)', () => {
  const idx = new PlaceIndex([
    place({ id: 'ub', name: 'Улаанбаатар', kind: 'capital', lat: 47.92, lon: 106.92, aimag: 'Улаанбаатар', rank: 100 }),
    place({ id: 'muren', name: 'Мөрөн', kind: 'aimag', lat: 49.64, lon: 100.16, aimag: 'Хөвсгөл', soum: 'Мөрөн', rank: 90 }),
    place({ id: 'muren2', name: 'Мөрөн', kind: 'town', lat: 47.38, lon: 110.29, aimag: 'Хэнтий', soum: 'Мөрөн', rank: 70 }),
    place({ id: 'muren3', name: 'Мөрөн', kind: 'village', lat: 48.1, lon: 99.6, aimag: 'Архангай', soum: 'Тариат', rank: 45 }),
    place({ id: 'lake', name: 'Хөвсгөл нуур', kind: 'lake', lat: 50.43114, lon: 100.16054, aimag: 'Хөвсгөл', soum: 'Алаг-Эрдэнэ', rank: 50 }),
    place({ id: 'hatgal', name: 'Хатгал', kind: 'town', lat: 50.4414, lon: 100.1474, aimag: 'Хөвсгөл', soum: 'Алаг-Эрдэнэ', rank: 70 }),
    place({ id: 'hovsgol', name: 'Хөвсгөл', kind: 'town', lat: 43.6, lon: 109.65, aimag: 'Дорноговь', soum: 'Хөвсгөл', rank: 70 }),
    place({ id: 'uliastai', name: 'Улиастай', kind: 'aimag', lat: 47.74, lon: 96.84, aimag: 'Завхан', rank: 90 }),
    place({ id: 'zavhan', name: 'Завхан', kind: 'town', lat: 49.3, lon: 93.6, aimag: 'Увс', soum: 'Завхан', rank: 70 }),
    place({ id: 'sukh', name: 'Сүхбаатар', kind: 'aimag', lat: 50.23, lon: 106.21, aimag: 'Сэлэнгэ', soum: 'Сүхбаатар', rank: 90 }),
    place({ id: 'baruun', name: 'Баруун-Урт', kind: 'aimag', lat: 46.68, lon: 113.28, aimag: 'Сүхбаатар', rank: 90 }),
    place({ id: 'sukhd', name: 'Сүхбаатар', kind: 'district', lat: 47.92, lon: 106.92, aimag: 'Улаанбаатар', soum: 'Сүхбаатар', rank: 40 }),
    place({ id: 'bzd', name: 'Баянзүрх', kind: 'district', lat: 47.92, lon: 106.98, aimag: 'Улаанбаатар', soum: 'Баянзүрх', rank: 40 }),
    place({ id: 'bzs', name: 'Баянзүрх', kind: 'town', lat: 50.1, lon: 98.9, aimag: 'Хөвсгөл', soum: 'Баянзүрх', rank: 70 }),
    place({ id: 'e1', name: 'Эрдэнэ', kind: 'town', lat: 47.7, lon: 107.6, aimag: 'Төв', soum: 'Эрдэнэ', rank: 70 }),
    place({ id: 'e2', name: 'Эрдэнэ', kind: 'town', lat: 44.4, lon: 111.1, aimag: 'Дорноговь', soum: 'Эрдэнэ', rank: 70 }),
    place({ id: 'bukh', name: 'Бөхмөрөн', kind: 'town', lat: 49.68, lon: 90.15, aimag: 'Увс', soum: 'Бөхмөрөн', rank: 70 }),
    place({ id: 'morin', name: 'Морингийн даваа', kind: 'pass', lat: 47.85, lon: 106.75, aimag: 'Улаанбаатар', rank: 25 }),
    place({ id: 'mort', name: 'Чингис хааны морьт хөшөө', kind: 'sight', lat: 47.81, lon: 107.53, aimag: 'Улаанбаатар', rank: 35 }),
  ]);
  const ids = (q: string, limit?: number) => idx.search(q, limit).map((p) => p.id);

  it('leads an aimag name with its centre, its namesake lake and the settlement it is reached from, then the namesake soum', () => {
    expect(ids('хөвсгөл')).toEqual(['muren', 'lake', 'hatgal', 'hovsgol']);
    expect(ids('khovsgol')).toEqual(['muren', 'lake', 'hatgal', 'hovsgol']);
    // The order holds while the name is typed, once four letters name only one aimag.
    expect(ids('хөвс')).toEqual(['muren', 'lake', 'hatgal', 'hovsgol']);
    expect(ids('завхан')).toEqual(['uliastai', 'zavhan']);
  });

  it('puts a city of the very name first, then the aimag centre, the district, the soum', () => {
    expect(ids('сүхбаатар')).toEqual(['sukh', 'baruun', 'sukhd']);
    expect(ids('Сүхбаатар аймаг')[0]).toBe('baruun');
  });

  it('puts a district of the capital above the soums named like it', () => {
    expect(ids('баянзүрх')).toEqual(['bzd', 'bzs']);
    expect(ids('Баянзүрх сум')).toEqual(['bzs', 'bzd']);
  });

  it('ranks the letters as typed above ө read as о', () => {
    expect(ids('мөр')).toEqual(['muren', 'muren2', 'muren3', 'bukh', 'morin', 'mort']);
    // Plain о says nothing: rank decides.
    expect(ids('мор').slice(0, 3)).toEqual(['muren', 'muren2', 'muren3']);
    expect(ids('мор')).toContain('morin');
  });

  it('finds a well-known short name with one vowel missed', () => {
    expect(ids('мөрн')).toEqual(['muren', 'muren2']);
    expect(ids('морн')).toEqual(['muren', 'muren2']);
    expect(ids('хтгл')).toEqual([]);
  });

  it('chooses on Enter only a place the query names without doubt', () => {
    expect(idx.bestMatch('Мөрөн')?.id).toBe('muren');
    expect(idx.bestMatch('Баянзүрх')?.id).toBe('bzd');
    expect(idx.bestMatch('Баянзүрх сум')?.id).toBe('bzs');
    expect(idx.bestMatch('Хөвсгөл аймаг')?.id).toBe('muren');
    expect(idx.bestMatch('Хөвсгөл аймгийн төв')?.id).toBe('muren');
    expect(idx.bestMatch('Хатгал')?.id).toBe('hatgal');
    // An aimag's name, a name two soum centres share, a name only begun: the list.
    expect(idx.bestMatch('Хөвсгөл')).toBeUndefined();
    expect(idx.bestMatch('Сүхбаатар')).toBeUndefined();
    expect(idx.bestMatch('Завхан')).toBeUndefined();
    expect(idx.bestMatch('Эрдэнэ')).toBeUndefined();
    expect(idx.bestMatch('Мөр')).toBeUndefined();
    expect(idx.bestMatch('мөрн')).toBeUndefined();
  });

  it('names the settlement a lake is reached from', () => {
    expect(idx.subtitle(idx.byId('lake')!)).toBe('Нуур, Хатгал орчмоос, Хөвсгөл аймаг');
    expect(idx.lakeAccess(idx.byId('lake')!)?.id).toBe('hatgal');
    const far = new PlaceIndex([place({ id: 'l', name: 'Увс нуур', kind: 'lake', lat: 50.12, lon: 92.39, aimag: 'Увс', soum: 'Тариалан' }), place({ id: 't', name: 'Тариалан', kind: 'town', lat: 49.6, lon: 91.8, aimag: 'Увс', soum: 'Тариалан', rank: 70 })]);
    expect(far.subtitle(far.byId('l')!)).toBe('Нуур, Тариалан сум, Увс аймаг');
  });
});

describe('fold: numbers', () => {
  it('keeps doubled digits, which a doubled letter is not', () => {
    expect(foldKey('11-р хороолол')).not.toBe(foldKey('1-р хороолол'));
    expect(foldKey('100 айл')).not.toBe(foldKey('10 айл'));
    expect(foldKey('Зууунмод')).toBe(foldKey('Зуунмод'));
    expect(numbersIn('3, 4-р хороолол')).toEqual(['3', '4']);
    expect(numbersIn('Сансар')).toEqual([]);
  });
});

describe('loadPlacesFile', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('downloads places.json once for everyone who asks, and forgets a failure', async () => {
    const base = 'https://example.test/once/';
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 503 })));
    await expect(loadPlacesFile(base)).rejects.toMatchObject({ kind: 'network' });
    expect(placesFileIfLoading(base)).toBeUndefined();

    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ version: 1, places: PLACES })));
    vi.stubGlobal('fetch', fetchMock);
    const first = loadPlacesFile(base);
    expect(placesFileIfLoading(base)).toBe(first);
    expect(placesFileNow(base)).toBeUndefined();
    expect(loadPlacesFile(base)).toBe(first);
    const [a, b] = await Promise.all([first, loadPlaces(base)]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(placesFileNow(base)).toBe(a);
    expect(b.all).toBe(a);
  });
});
