import { describe, expect, it } from 'vitest';
import { LruIndex } from './lru';

describe('LruIndex', () => {
  it('evicts the least recently inserted or touched keys beyond max', () => {
    const lru = new LruIndex(3, ['a', 'b', 'c']);
    lru.touch('a');
    expect(lru.insert('d')).toEqual(['b']);
    expect(lru.keys()).toEqual(['c', 'a', 'd']);
    expect(lru.insert('e')).toEqual(['c']);
  });

  it('re-inserting a key moves it without evicting', () => {
    const lru = new LruIndex(2, ['a', 'b']);
    expect(lru.insert('a')).toEqual([]);
    expect(lru.keys()).toEqual(['b', 'a']);
  });

  it('asks for a persistent re-write only when the key is near the eviction end', () => {
    const keys = Array.from({ length: 100 }, (_, i) => `k${i}`);
    const lru = new LruIndex(100, keys);
    expect(lru.touch('k5')).toBe(true); // oldest quarter
    expect(lru.touch('k90')).toBe(false); // recent
    expect(lru.touch('unknown')).toBe(true);
  });

  it('frees the oldest keys on demand', () => {
    const lru = new LruIndex(10, ['a', 'b', 'c', 'd']);
    expect(lru.evictOldest(2)).toEqual(['a', 'b']);
    expect(lru.size).toBe(2);
  });

  it('rejects a non-positive bound', () => {
    expect(() => new LruIndex(0)).toThrow(RangeError);
  });
});
