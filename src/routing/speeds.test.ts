import { describe, expect, it } from 'vitest';
import { ROAD_CLASS, type RoadClassId } from '../contracts';
import { rng } from './__fixtures__/random';
import { NodeHeap } from './heap';
import { MAX_SPEED_KMH, PAVED_PROFILE_PENALTY, ROAD_CLASS_NAMES, SPEED_TABLE, speedKmh } from './speeds';

describe('speed table', () => {
  it('covers every road class with plausible speeds', () => {
    for (const [name, id] of Object.entries(ROAD_CLASS)) {
      expect(ROAD_CLASS_NAMES[id]).toBe(name);
      const s = SPEED_TABLE[name as keyof typeof ROAD_CLASS];
      for (const v of [s.paved, s.unpaved, s.unknown]) {
        expect(v).toBeGreaterThanOrEqual(5);
        expect(v).toBeLessThanOrEqual(110);
      }
      // Unpaved is never faster than paved; unknown lies between.
      expect(s.unpaved).toBeLessThanOrEqual(s.paved);
      expect(s.unknown).toBeLessThanOrEqual(s.paved);
      expect(s.unknown).toBeGreaterThanOrEqual(s.unpaved);
    }
  });

  it('looks speeds up by class id and surface', () => {
    expect(speedKmh(ROAD_CLASS.trunk, 'paved')).toBe(SPEED_TABLE.trunk.paved);
    expect(speedKmh(ROAD_CLASS.track, 'unpaved')).toBe(SPEED_TABLE.track.unpaved);
    expect(speedKmh(99 as RoadClassId, 'unknown')).toBe(SPEED_TABLE.road.unknown);
    expect(MAX_SPEED_KMH).toBe(SPEED_TABLE.motorway.paved);
  });

  it('only ever penalises in the paved profile (keeps A* admissible)', () => {
    expect(PAVED_PROFILE_PENALTY.unpaved).toBeGreaterThanOrEqual(1);
    expect(PAVED_PROFILE_PENALTY.unknown).toBeGreaterThanOrEqual(1);
    expect(PAVED_PROFILE_PENALTY.unpaved).toBeGreaterThanOrEqual(PAVED_PROFILE_PENALTY.unknown);
  });
});

describe('NodeHeap', () => {
  it('pops in key order with decrease-key and re-insertion', () => {
    const r = rng(7);
    const n = 500;
    const heap = new NodeHeap(n);
    const key = new Map<number, number>();
    for (let i = 0; i < 2000; i++) {
      const v = Math.floor(r() * n);
      const k = r() * 1000;
      heap.push(v, k);
      if (!key.has(v) || k < key.get(v)!) key.set(v, k);
    }
    expect(heap.size).toBe(key.size);
    let last = -Infinity;
    const seen = new Set<number>();
    while (heap.size > 0) {
      const top = heap.peekKey();
      const v = heap.pop();
      expect(top).toBe(key.get(v));
      expect(top).toBeGreaterThanOrEqual(last);
      expect(seen.has(v)).toBe(false);
      seen.add(v);
      last = top;
    }
    expect(heap.peekKey()).toBe(Infinity);
    heap.push(3, 5);
    heap.clear();
    expect(heap.size).toBe(0);
    heap.push(3, 1);
    expect(heap.pop()).toBe(3);
  });
});
