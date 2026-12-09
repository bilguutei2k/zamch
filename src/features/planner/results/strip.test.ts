import { describe, expect, it } from 'vitest';
import type { Surface } from '../../../contracts';
import { drawnSpan, surfaceRest, surfaceRuns } from './TripStrip';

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

/** surfaceM from the pieces, as the router adds them up. */
function withTotals(pieces: Array<[Surface, number]>) {
  const r = route(pieces) as ReturnType<typeof route> & { surfaceM: Record<Surface, number> };
  r.surfaceM = { paved: 0, unpaved: 0, unknown: 0 };
  for (const [k, m] of pieces) r.surfaceM[k] += m;
  return r;
}

describe('surfaceRest', () => {
  it('prints no total when the listed stretch is all of the surface, even if its ends round apart', () => {
    // 28.6 km of unknown surface at 130.4–159.0 km prints «130–159 км»; the summary says 29 km.
    const r = withTotals([['paved', 130_400], ['unknown', 28_600], ['paved', 600_000]]);
    const runs = surfaceRuns(r, 1000).filter((x) => x.surface === 'unknown');
    expect(surfaceRest(r, 'unknown', runs, 29)).toBe(false);
    // Rounding the other way («130–158 км» for 28.4 km, 28 in the summary): nothing to add either.
    const r2 = withTotals([['paved', 130_400], ['unknown', 28_000], ['paved', 600_000]]);
    expect(surfaceRest(r2, 'unknown', surfaceRuns(r2, 1000).filter((x) => x.surface === 'unknown'), 28)).toBe(false);
  });

  it('says the figure includes short pieces elsewhere when they add up to a kilometre', () => {
    // One long unknown stretch, and 900 m of unknown in short pieces too short to list.
    const r = withTotals([
      ['paved', 10_000],
      ['unknown', 300],
      ['paved', 10_000],
      ['unknown', 600],
      ['paved', 100_000],
      ['unknown', 28_000],
      ['paved', 50_000],
    ]);
    const runs = surfaceRuns(r, 1000).filter((x) => x.surface === 'unknown');
    expect(runs).toHaveLength(1);
    expect(surfaceRest(r, 'unknown', runs, 29)).toBe(true);
    expect(surfaceRest(r, 'unknown', [], 29)).toBe(false);
    expect(surfaceRest(r, 'unknown', runs, null)).toBe(false);
  });
});
