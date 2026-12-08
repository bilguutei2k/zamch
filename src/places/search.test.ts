import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Place } from '../contracts';
import { PLACES } from './__fixtures__/places';
import { fold, foldKey, withinOneEdit } from './fold';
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

  it('finds Хөвсгөл for khovsgol, hovsgol and huvsgul, and its aimag centre after it', () => {
    for (const q of ['khovsgol', 'hovsgol', 'huvsgul', 'Ховсгол', 'Хөвсгөл']) {
      expect(names(q, 3)).toEqual(['Хөвсгөл', 'Хөвсгөл нуур', 'Мөрөн']);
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
