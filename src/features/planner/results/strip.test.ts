import { describe, expect, it } from 'vitest';
import type { Surface } from '../../../contracts';
import { drawnSpan, surfaceRuns } from './TripStrip';

/** A route of consecutive pieces: [surface, length in metres]. */
function route(pieces: Array<[Surface, number]>) {
  const cumDistM = [0];
  const segments = pieces.map(([surface, m], i) => {
    cumDistM.push(cumDistM[i] + m);
    return { startIdx: i, endIdx: i + 1, surface };
  });
  return { cumDistM, segments } as unknown as Parameters<typeof surfaceRuns>[0];
}

const text = (runs: ReturnType<typeof surfaceRuns>) => runs.map((r) => `${r.surface} ${r.from}–${r.to}`);

describe('surfaceRuns', () => {
  it('does not let a short stretch at the start take over the short city streets after it', () => {
    // 120 m of dirt by a gate, then 30 paved streets of 300 m each.
    const r = route([['unpaved', 120], ...Array.from({ length: 30 }, (): [Surface, number] => ['paved', 300])]);
    expect(text(surfaceRuns(r, 1000))).toEqual(['paved 0–9120']);
  });

  it('folds a sliver into the longer neighbour and joins what is then one surface', () => {
    const r = route([
      ['paved', 5000],
      ['unknown', 400],
      ['paved', 3000],
      ['unpaved', 800],
      ['unpaved', 1500],
      ['paved', 200],
      ['unpaved', 4000],
    ]);
    expect(text(surfaceRuns(r, 1000))).toEqual(['paved 0–8400', 'unpaved 8400–14900']);
  });

  it('keeps every stretch when none is short', () => {
    const r = route([
      ['paved', 2000],
      ['unpaved', 1000],
      ['paved', 2000],
    ]);
    expect(text(surfaceRuns(r, 1000))).toEqual(['paved 0–2000', 'unpaved 2000–3000', 'paved 3000–5000']);
    expect(text(surfaceRuns(route([['unknown', 300]]), 1000))).toEqual(['unknown 0–300']);
  });
});

describe('drawnSpan', () => {
  it('draws a stretch under 2% of the bar at least 6 px long, around its middle, inside the bar', () => {
    expect(drawnSpan(100, 104, 0, 328)).toEqual([99, 105]);
    expect(drawnSpan(0, 2, 0, 328)).toEqual([0, 6]);
    expect(drawnSpan(326, 328, 0, 328)).toEqual([322, 328]);
    // Long enough already: drawn as it is.
    expect(drawnSpan(100, 112, 0, 328)).toEqual([100, 112]);
  });
});
