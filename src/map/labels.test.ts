import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { OutlineFile, Place } from '../contracts';
import { distToBox, overlaps, placeLabels, polylineHitsBox, segmentHitsBox, type Box, type LabelItem } from './labels';
import { countryBBox } from './outline';
import { centreSize } from './data';
import { fitView, project } from './projection';

const read = (f: string) => JSON.parse(readFileSync(new URL(`../../public/data/${f}`, import.meta.url), 'utf8'));
const outline = read('outline.json') as OutlineFile;
const centres = (read('places.json').places as Place[]).filter((p) => p.kind === 'aimag' || p.kind === 'capital');

/** The home overview's marks at a given size, much as layout.ts builds them (text width estimated). */
function homeMarks(W: number, H: number, size: number): LabelItem[] {
  const pad = Math.max(8, Math.round(Math.min(W, H) * 0.04));
  const v = fitView(countryBBox(outline), W, H, { top: pad, right: pad, bottom: pad, left: pad });
  return centres.map((p) => {
    const [x, y] = project(v, p.lon, p.lat);
    const s = p.kind === 'capital' ? size + 1 : size;
    const w = p.name.length * s * 0.55 + 2;
    return { id: p.name, x, y, r: 3, w, h: Math.ceil(s * 1.25), priority: p.kind === 'capital' ? 900 : 100 + centreSize(p), must: p.kind === 'capital', dropMark: p.kind !== 'capital' };
  });
}

/** The rules every placed label keeps. */
function expectClean(items: readonly LabelItem[], area: Box, obstacles: Box[] = []) {
  const { labels, hidden } = placeLabels(items, area, obstacles);
  const byId = new Map(items.map((i) => [i.id, i]));
  const drawn = items.filter((i) => !hidden.has(i.id));
  for (const l of labels) {
    const own = byId.get(l.id)!;
    expect(hidden.has(l.id)).toBe(false);
    // Touches its own mark: no leader lines.
    expect(distToBox(own.x, own.y, l.box) - own.r).toBeLessThanOrEqual(2.5);
    expect(l.box.x0 >= area.x0 && l.box.y0 >= area.y0 && l.box.x1 <= area.x1 && l.box.y1 <= area.y1).toBe(true);
    for (const o of obstacles) expect(overlaps(l.box, o)).toBe(false);
    for (const m of drawn) {
      if (m === own) continue;
      // Never over another mark; a place label clearly nearer its own mark than any other
      // (the capital's may sit near a lesser dot when nothing else fits).
      const d = distToBox(m.x, m.y, l.box) - m.r;
      expect(d).toBeGreaterThanOrEqual(1.5);
      if (!own.must) expect(d).toBeGreaterThanOrEqual(distToBox(own.x, own.y, l.box) - own.r + 3);
    }
    for (const b of labels) if (b !== l) expect(overlaps(l.box, b.box)).toBe(false);
  }
  return { labels, hidden };
}

describe('overview labels', () => {
  it('on a 360 px phone: every label beside its own dot, every drawn dot named, the capital among them', () => {
    const W = 360;
    const H = 180;
    const items = homeMarks(W, H, 11);
    const { labels, hidden } = expectClean(items, { x0: 2, y0: 2, x1: W - 2, y1: H - 2 });
    const named = new Set(labels.map((l) => l.id));
    expect(named.has('Улаанбаатар')).toBe(true);
    // Зуунмод is 3 px from Улаанбаатар here: its dot is not drawn over the capital's.
    expect(hidden.has('Зуунмод')).toBe(true);
    // A dot without its name is not drawn.
    for (const p of items) expect(named.has(p.id) || hidden.has(p.id), p.id).toBe(true);
    expect(named.size).toBeGreaterThanOrEqual(9);
  });

  it('on a wide screen: every centre named', () => {
    const W = 1000;
    const H = 860;
    const items = homeMarks(W, H, 13);
    const { labels, hidden } = expectClean(items, { x0: 2, y0: 2, x1: W - 2, y1: H - 2 });
    expect(labels.length + hidden.size).toBeGreaterThanOrEqual(centres.length - 1);
  });

  it('keeps labels off the overlays', () => {
    const W = 360;
    const H = 312;
    const legend = { x0: 0, y0: 0, x1: 250, y1: 40 };
    expectClean(homeMarks(W, H, 11), { x0: 2, y0: 2, x1: W - 2, y1: H - 2 }, [legend]);
  });

  it('drops the least important label when two cannot both fit, and keeps its mark', () => {
    const items: LabelItem[] = [
      { id: 'a', x: 50, y: 10, r: 2, w: 90, h: 12, priority: 1 },
      { id: 'b', x: 58, y: 10, r: 2, w: 90, h: 12, priority: 2 },
    ];
    const { labels, hidden } = placeLabels(items, { x0: 0, y0: 0, x1: 200, y1: 20 });
    expect(labels.map((l) => l.id)).toEqual(['b']);
    expect(hidden.size).toBe(0);
  });

  it('does not draw a mark on top of a more important one', () => {
    const items: LabelItem[] = [
      { id: 'zuunmod', x: 101, y: 103, r: 3, w: 40, h: 12, priority: 110 },
      { id: 'ub', x: 100, y: 100, r: 3, w: 60, h: 14, priority: 500 },
    ];
    const { labels, hidden } = placeLabels(items, { x0: 0, y0: 0, x1: 300, y1: 200 });
    expect([...hidden]).toEqual(['zuunmod']);
    expect(labels.map((l) => l.id)).toEqual(['ub']);
  });

  it('always names a trip end, moving lesser dots out of the way', () => {
    // An end boxed in by dots on every side: the dots give way, not the end's name.
    const end: LabelItem = { id: 'end', x: 100, y: 50, r: 7, w: 60, h: 16, priority: 1000, must: true };
    const dots: LabelItem[] = [
      [114, 50],
      [86, 50],
      [100, 36],
      [100, 64],
      [112, 38],
      [88, 38],
      [112, 62],
      [88, 62],
    ].map(([x, y], i) => ({ id: `d${i}`, x, y, r: 3, w: 30, h: 12, priority: 100 }));
    const { labels, hidden } = placeLabels([end, ...dots], { x0: 0, y0: 0, x1: 300, y1: 100 });
    const l = labels.find((p) => p.id === 'end');
    expect(l).toBeDefined();
    // No drawn dot under it.
    for (const d of dots) if (!hidden.has(d.id)) expect(distToBox(d.x, d.y, l!.box) - d.r).toBeGreaterThan(0);
  });

  it('detects segments crossing a box', () => {
    const b = { x0: 0, y0: 0, x1: 10, y1: 10 };
    expect(segmentHitsBox(-5, 5, 15, 5, b)).toBe(true);
    expect(segmentHitsBox(-5, -5, -1, 20, b)).toBe(false);
    expect(polylineHitsBox([-20, -20, -5, 5, 15, 5], b)).toBe(true);
    expect(polylineHitsBox([-20, -20, -5, -5, 30, -5], b)).toBe(false);
  });

  it('keeps a label off the route', () => {
    // A route running east through the mark: the label goes above or below, not along it.
    const item: LabelItem = { id: 'a', x: 100, y: 50, r: 3, w: 60, h: 14, priority: 1 };
    const area = { x0: 0, y0: 0, x1: 200, y1: 100 };
    const free = placeLabels([item], area).labels[0];
    expect(free.box.y0 < 50 && free.box.y1 > 50).toBe(true);
    const kept = placeLabels([item], area, [], [[0, 50, 200, 50]]).labels[0];
    expect(polylineHitsBox([0, 50, 200, 50], kept.box)).toBe(false);
  });

  it('drops a label that has nowhere to go but across the route, unless it is a trip end', () => {
    // A strip of map only as tall as one label, a route along it: there is no room off the route.
    const area = { x0: 0, y0: 42, x1: 200, y1: 58 };
    const item: LabelItem = { id: 'a', x: 100, y: 50, r: 3, w: 60, h: 14, priority: 1 };
    const route = [0, 50, 200, 50];
    expect(placeLabels([item], area, [], [route]).labels).toHaveLength(0);
    expect(placeLabels([{ ...item, must: true }], area, [], [route]).labels).toHaveLength(1);
  });

  it("lets a trip label sit near a place dot, never over it, and keeps place labels clear of rings", () => {
    const area = { x0: 0, y0: 0, x1: 300, y1: 100 };
    // A stop ring with a place dot 3 px beyond the end of where its label would go east.
    const stop: LabelItem = { id: 'stop', x: 100, y: 50, r: 4.5, w: 60, h: 14, priority: 700, trip: true };
    const dot: LabelItem = { id: 'dot', x: 100 + 4.5 + 2 + 60 + 3 + 3, y: 50, r: 3, w: 0, h: 0, priority: 100 };
    const east = placeLabels([stop, dot], area).labels[0];
    expect(east.anchor).toBe('start');
    expect(east.box.y0 < 50 && east.box.y1 > 50).toBe(true);
    // The same as a place label: the dot is too near to leave no doubt, so it goes elsewhere.
    const place = placeLabels([{ ...stop, trip: false }, dot], area).labels[0];
    expect(place.box.y0 < 50 && place.box.y1 > 50 && place.anchor === 'start').toBe(false);
  });

  it('places the labels of the whole country in well under a millisecond each', () => {
    const items = homeMarks(360, 312, 11);
    const area = { x0: 2, y0: 2, x1: 358, y1: 310 };
    // The fastest of a few batches: a busy machine (parallel test files) only slows some of them.
    let best = Infinity;
    for (let b = 0; b < 5; b++) {
      const t0 = performance.now();
      for (let k = 0; k < 20; k++) placeLabels(items, area);
      best = Math.min(best, (performance.now() - t0) / 20);
    }
    expect(best).toBeLessThan(5);
  });
});

describe('a trip end’s label', () => {
  it('grows towards the middle of the route, so it never needs room past the end', () => {
    const area = { x0: 8, y0: 4, x1: 352, y1: 258 };
    // An end 30 px from the right edge with a label far wider than that, and a route arriving from the west.
    const end: LabelItem = { id: 'end', x: 330, y: 120, r: 7, w: 150, h: 17, priority: 1000, must: true, trip: true, toward: { x: -1, y: 1 } };
    const route = [100, 120, 330, 120];
    const { labels } = placeLabels([end], area, [], [route]);
    expect(labels).toHaveLength(1);
    const box = labels[0].box;
    expect(box.x1).toBeLessThanOrEqual(end.x + end.r);
    // Not across the route: below it, the text running west from the ring's east edge.
    expect(box.y0).toBeGreaterThan(end.y);
    expect(labels[0].anchor).toBe('end');
  });
});
