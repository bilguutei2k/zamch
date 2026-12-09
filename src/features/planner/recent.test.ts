import { describe, expect, it } from 'vitest';
import { RECENT_KEY, loadRecent } from './recent';

function storage(items: unknown): Storage {
  const data = new Map([[RECENT_KEY, JSON.stringify(items)]]);
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
  } as Storage;
}

describe('recent trips', () => {
  it('list an end kept as «Миний байршил» by its place, where the person was then (qa-15)', () => {
    const list = loadRecent(
      storage([
        { a: '47.92,106.92', b: 'n2', p: 'fastest', aLabel: 'Улаанбаатар (миний байршил)', bLabel: 'Зуунмод', at: 1 },
        { a: '45.5,101.5', b: 'n2', p: 'paved', aLabel: 'Миний байршил', bLabel: 'Зуунмод', at: 2 },
        { a: 'n1', b: 'n2', p: 'fastest', aLabel: 'Улаанбаатар', bLabel: 'Зуунмод', at: 3 },
      ]),
    );
    // Kept without a place name: the coordinates, as the trip names a point far from any settlement.
    expect(list.map((r) => r.aLabel)).toEqual(['Улаанбаатар', '45.5000, 101.5000', 'Улаанбаатар']);
    expect(list.map((r) => r.bLabel)).toEqual(['Зуунмод', 'Зуунмод', 'Зуунмод']);
  });
});
