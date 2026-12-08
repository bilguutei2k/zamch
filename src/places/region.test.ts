import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OutlineFile, PlacesFile } from '../contracts';
import { BORDER_MARGIN_M, isInsideMongolia, loadOutline, setCountryOutline } from './region';

/**
 * A rough hand-made outline of Mongolia (about 20 vertices, a few tens of km
 * off in places): enough to tell Moscow, Beijing, Эрээн and Kyakhta apart
 * from Улаанбаатар, Өлгий and Замын-Үүд.
 */
const ROUGH_COUNTRY: number[][] = [
  [87.75, 49.17],
  [89.0, 49.6],
  [90.7, 50.5],
  [92.3, 50.8],
  [94.3, 50.55],
  [97.8, 52.0],
  [98.9, 52.1],
  [102.2, 51.35],
  [106.2, 50.35],
  [108.6, 49.33],
  [114.3, 50.25],
  [116.7, 49.85],
  [115.5, 48.15],
  [119.9, 46.7],
  [117.4, 46.55],
  [113.5, 44.75],
  [111.9, 43.67],
  [111.0, 42.6],
  [107.0, 42.3],
  [104.6, 41.65],
  [100.8, 42.65],
  [96.4, 42.75],
  [95.3, 44.25],
  [90.9, 45.3],
  [90.7, 46.95],
  [88.0, 48.55],
];

afterEach(() => {
  setCountryOutline(null);
  vi.unstubAllGlobals();
});

describe('isInsideMongolia', () => {
  it('answers with the bounding box until an outline is known', () => {
    expect(isInsideMongolia(47.92, 106.92)).toBe(true);
    expect(isInsideMongolia(55.75, 37.6)).toBe(false); // Moscow
    expect(isInsideMongolia(39.9, 116.4)).toBe(false); // Beijing
    expect(isInsideMongolia(Number.NaN, 106.92)).toBe(false);
    // Kyakhta (Russia) is inside the box.
    expect(isInsideMongolia(50.6, 106.0)).toBe(true);
  });

  it('uses the country polygon once set', () => {
    setCountryOutline({ country: [ROUGH_COUNTRY] });
    expect(isInsideMongolia(47.92, 106.92)).toBe(true); // Улаанбаатар
    expect(isInsideMongolia(48.97, 89.96)).toBe(true); // Өлгий
    expect(isInsideMongolia(55.75, 37.6)).toBe(false);
    // Inside the bounding box, outside the polygon: Irkutsk region, Inner Mongolia.
    expect(isInsideMongolia(51.8, 104.0)).toBe(false);
    expect(isInsideMongolia(42.0, 113.0)).toBe(false);
  });

  it('gives the simplified border a margin', () => {
    // A square 'country' to measure against: 46–48 N, 100–104 E.
    setCountryOutline({
      country: [
        [
          [100, 46],
          [104, 46],
          [104, 48],
          [100, 48],
          [100, 46],
        ],
      ],
    });
    const kmLat = 1 / 111.195;
    expect(isInsideMongolia(48 + 1.5 * kmLat, 102)).toBe(true);
    expect(isInsideMongolia(48 + 2.5 * kmLat, 102)).toBe(false);
    expect(isInsideMongolia(46 - 1.9 * kmLat, 101)).toBe(true);
    expect(isInsideMongolia(46 - 3 * kmLat, 101)).toBe(false);
    expect(BORDER_MARGIN_M).toBe(2000);
  });

  it('treats inner rings as holes', () => {
    setCountryOutline({
      country: [
        [
          [100, 46],
          [104, 46],
          [104, 48],
          [100, 48],
        ],
        [
          [101, 46.5],
          [103, 46.5],
          [103, 47.5],
          [101, 47.5],
        ],
      ],
    });
    expect(isInsideMongolia(46.2, 102)).toBe(true);
    expect(isInsideMongolia(47, 102)).toBe(false);
  });

  it('ignores an outline without a usable ring', () => {
    setCountryOutline({ country: [[[100, 46]], [[Number.NaN, 1], [2, 3], [4, 5]]] });
    expect(isInsideMongolia(51.8, 104.0)).toBe(true); // back on the bounding box
  });
});

describe('loadOutline', () => {
  const file: OutlineFile = { version: 1, country: [ROUGH_COUNTRY], aimags: [], lakes: [], roads: [] };

  it('loads outline.json once and starts using it', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(file)));
    vi.stubGlobal('fetch', fetchMock);
    const a = loadOutline('https://example.test/data');
    expect(loadOutline('https://example.test/data/')).toBe(a);
    expect((await a).country).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]).toEqual(['https://example.test/data/outline.json', expect.anything()]);
    expect(isInsideMongolia(51.8, 104.0)).toBe(false);
  });

  it('rejects with typed errors and can be retried', async () => {
    setCountryOutline(null);
    // Make the module forget the previous test's successful load.
    vi.resetModules();
    const fresh = await import('./region');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 404 })));
    await expect(fresh.loadOutline('/data/')).rejects.toMatchObject({ kind: 'network' });
    expect(fresh.isInsideMongolia(51.8, 104.0)).toBe(true);
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"version":2}')));
    await expect(fresh.loadOutline('/data/')).rejects.toMatchObject({ kind: 'unsupported' });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(file))));
    await fresh.loadOutline('/data/');
    expect(fresh.isInsideMongolia(51.8, 104.0)).toBe(false);
    fresh.setCountryOutline(null);
  });
});

const dataDir = fileURLToPath(new URL('../../public/data/', import.meta.url));

describe.skipIf(!existsSync(dataDir + 'outline.json'))('isInsideMongolia with the real outline', () => {
  it('keeps every place in places.json and border towns in, and neighbours out', () => {
    const outline = JSON.parse(readFileSync(dataDir + 'outline.json', 'utf8')) as OutlineFile;
    setCountryOutline(outline);
    const t0 = performance.now();
    const places = (JSON.parse(readFileSync(dataDir + 'places.json', 'utf8')) as PlacesFile).places;
    const outside = places.filter((p) => !isInsideMongolia(p.lat, p.lon)).map((p) => p.name);
    const ms = (performance.now() - t0) / places.length;
    expect(outside).toEqual([]);
    // Cheap enough to call on every link and GPS fix.
    expect(ms).toBeLessThan(1);
    for (const [name, lat, lon] of [
      ['Замын-Үүд', 43.718, 111.901],
      ['Алтанбулаг', 50.317, 106.49],
      ['Цагааннуур, Баян-Өлгий', 49.52, 89.77],
      ['Хөвсгөл нуур', 51.0, 100.5],
    ] as const) {
      expect(isInsideMongolia(lat, lon), name).toBe(true);
    }
    for (const [name, lat, lon] of [
      ['Эрээн', 43.653, 111.977],
      ['Хиагт', 50.355, 106.448],
      ['Улаан-Үд', 51.83, 107.6],
      ['Хөх хот', 40.84, 111.75],
      ['Москва', 55.75, 37.6],
      ['Кош-Агач', 50.0, 88.67],
    ] as const) {
      expect(isInsideMongolia(lat, lon), name).toBe(false);
    }
  });
});
