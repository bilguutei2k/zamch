/**
 * The hour grid's colours, read from tokens.css as shipped: each step a
 * cell is drawn in reaches 3:1 against the paper (WCAG 1.4.11, the cells
 * stand on paper with gaps between them), the two filled steps 3:1 against
 * each other, the rank number on each step 4.5:1, and «тохиромжтой» is a
 * green, never the neutral ink that means darkness elsewhere on the page.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('../../../styles/tokens.css', import.meta.url), 'utf8');

/** The token values of the first block that opens with `opener` (`:root {`, `:root[data-theme='dark'] {`). */
function block(opener: string): Record<string, string> {
  const at = css.indexOf(opener);
  expect(at).toBeGreaterThanOrEqual(0);
  const body = css.slice(at + opener.length, css.indexOf('}', at));
  const out: Record<string, string> = {};
  for (const m of body.matchAll(/(--[\w-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)) out[m[1]] = m[2].toLowerCase();
  return out;
}

const lum = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a: string, b: string) => {
  const [x, y] = [lum(a), lum(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};
/** Green clearly above red and blue: not a grey. */
const greenish = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return g - Math.max(r, b) >= 25;
};

const light = block(':root {');
const dark = block(":root[data-theme='dark'] {");
// results.css: the middle step's number is ink in light, white in dark.
const themes = [
  { name: 'light', t: light, onMid: light['--ink'] },
  { name: 'dark', t: dark, onMid: '#ffffff' },
];

describe('hour grid colours', () => {
  for (const { name, t, onMid } of themes) {
    it(`${name}: steps stand out from the paper and from each other`, () => {
      const good = t['--score-2'];
      const mid = t['--score-1'];
      expect(ratio(good, t['--paper'])).toBeGreaterThanOrEqual(3);
      expect(ratio(mid, t['--paper'])).toBeGreaterThanOrEqual(3);
      expect(ratio(good, mid)).toBeGreaterThanOrEqual(3);
      expect(ratio(t['--severe'], t['--paper'])).toBeGreaterThanOrEqual(3);
      // The rank numbers: paper on the good step, onMid on the middle one, severe on its tint.
      expect(ratio(t['--paper'], good)).toBeGreaterThanOrEqual(4.5);
      expect(ratio(onMid, mid)).toBeGreaterThanOrEqual(4.5);
      expect(ratio(t['--severe'], t['--severe-tint'])).toBeGreaterThanOrEqual(4.5);
      expect(greenish(good)).toBe(true);
    });
  }

  it('dark values are the same for the system preference and the explicit choice', () => {
    const sys = block(":root:not([data-theme='light']) {");
    for (const k of ['--score-1', '--score-2']) expect(sys[k]).toBe(dark[k]);
  });
});
