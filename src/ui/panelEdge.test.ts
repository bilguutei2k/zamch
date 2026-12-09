import { describe, expect, it } from 'vitest';
import { cleanEdge } from './panelEdge';

/* The phone form under «Хаанаас»: «Хаашаа» 200–290, «Гарах өдөр» 306–386, «Гарах цаг» 398–478. */
const fields = [
  { top: 200, bottom: 290 },
  { top: 306, bottom: 386 },
  { top: 398, bottom: 478 },
];

describe('a popup over the form', () => {
  it('is left alone when its edge falls in a gap between fields', () => {
    expect(cleanEdge({ top: 136, bottom: 298 }, fields, false)).toBeNull();
    expect(cleanEdge({ top: 136, bottom: 392 }, fields, false)).toBeNull();
  });

  it('grows past a field it would cut in two, into the gap after it', () => {
    // Ends on «Гарах өдөр»'s label: covers that field and stops before «Гарах цаг».
    expect(cleanEdge({ top: 136, bottom: 320 }, fields, false)).toBe(392);
  });

  it('grows past a covered input whose bottom border would show under its own', () => {
    expect(cleanEdge({ top: 136, bottom: 286 }, fields, false)).toBe(298);
    expect(cleanEdge({ top: 136, bottom: 293 }, fields, false)).toBe(298);
  });

  it('cuts a scrolling list short before the field instead, when rows remain', () => {
    expect(cleanEdge({ top: 136, bottom: 420 }, fields, true)).toBe(392);
    // Too little would be left: it grows instead.
    expect(cleanEdge({ top: 136, bottom: 220 }, fields, true)).toBe(298);
  });

  it('ignores fields above it', () => {
    expect(cleanEdge({ top: 300, bottom: 320 }, [{ top: 100, bottom: 330 }, ...fields.slice(1)], false)).toBe(392);
  });
});
