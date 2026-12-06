import { describe, expect, it } from 'vitest';
import { parsePlanParams, parseRef, planHash, planParams, pointRef, refToParam, sameInputs } from './url';
import { loadRecent, saveRecent, RECENT_KEY, type RecentPlan } from './recent';

describe('plan URL', () => {
  it('parses place ids and coordinates', () => {
    expect(parseRef('n123456')).toEqual({ kind: 'place', id: 'n123456' });
    expect(parseRef('47.9212,106.9185')).toEqual({ kind: 'point', lat: 47.9212, lon: 106.9185 });
    expect(parseRef('-12.5,-77')).toEqual({ kind: 'point', lat: -12.5, lon: -77 });
    expect(parseRef('95,10')).toBeNull();
    expect(parseRef('<script>')).toBeNull();
    expect(parseRef('')).toBeNull();
    expect(parseRef(null)).toBeNull();
  });

  it('round-trips inputs through the hash', () => {
    const inputs = {
      a: { kind: 'place' as const, id: 'n42' },
      b: pointRef(49.63421, 100.16259),
      t: 1_796_000_400,
      p: 'paved' as const,
    };
    const hash = planHash(inputs);
    expect(hash).toBe('#/?a=n42&b=49.6342,100.1626&t=1796000400&p=paved');
    const back = parsePlanParams(new URLSearchParams(hash.slice(3)));
    expect(sameInputs(back, inputs)).toBe(true);
  });

  it('drops invalid parameters and defaults the profile', () => {
    const p = parsePlanParams(new URLSearchParams('a=n1&t=abc&p=scenic'));
    expect(p).toEqual({ a: { kind: 'place', id: 'n1' }, b: null, t: null, p: 'fastest' });
    expect(planParams(p).toString()).toBe('a=n1');
    expect(parsePlanParams(new URLSearchParams('t=12')).t).toBeNull();
  });

  it('writes coordinates without trailing zeros', () => {
    expect(refToParam({ kind: 'point', lat: 47, lon: 106.9 })).toBe('47,106.9');
  });

  it('gives an empty hash for no inputs', () => {
    expect(planHash({ a: null, b: null, t: null, p: 'fastest' })).toBe('#/');
  });
});

class MemoryStorage {
  data = new Map<string, string>();
  failWrites = false;
  getItem(k: string) {
    return this.data.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    if (this.failWrites) throw new Error('QuotaExceededError');
    this.data.set(k, v);
  }
  removeItem(k: string) {
    this.data.delete(k);
  }
}

const entry = (a: string, b: string, at: number): RecentPlan => ({ a, b, p: 'fastest', aLabel: a, bLabel: b, at });

describe('recent plans', () => {
  it('keeps the newest five without duplicates', () => {
    const s = new MemoryStorage() as unknown as Storage;
    for (let i = 0; i < 7; i++) saveRecent(entry(`n${i}`, 'n99', i), s);
    saveRecent(entry('n4', 'n99', 10), s);
    const list = loadRecent(s);
    expect(list.map((r) => r.a)).toEqual(['n4', 'n6', 'n5', 'n3', 'n2']);
  });

  it('survives broken or blocked storage', () => {
    const s = new MemoryStorage();
    s.data.set(RECENT_KEY, '{not json');
    expect(loadRecent(s as unknown as Storage)).toEqual([]);
    s.data.set(RECENT_KEY, JSON.stringify([{ a: 1 }, entry('n1', 'n2', 1)]));
    expect(loadRecent(s as unknown as Storage)).toHaveLength(1);
    s.failWrites = true;
    expect(saveRecent(entry('n3', 'n4', 2), s as unknown as Storage)).toHaveLength(2);
    expect(loadRecent(null)).toEqual([]);
  });
});
