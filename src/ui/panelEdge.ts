/**
 * A popup panel laid over a form (the place suggestions) ends where it would
 * cut a field below it in two: half a label, or the bottom border of a
 * covered input showing under the panel's own (design-phone-10,
 * design-desktop-7). Its bottom edge is moved into the gap after that field;
 * a list that scrolls is cut short before the field instead, when that still
 * leaves room for a few rows.
 */

import { useLayoutEffect } from 'preact/hooks';

/** The panel's edge this close under a field's bottom edge still reads as a double line. */
const NEAR_PX = 6;
/** Most of the gap after a covered field the panel takes. */
const GAP_PX = 12;
/** A scrolling list is not cut shorter than this; it grows instead. */
const MIN_SCROLL_PX = 160;

interface Box {
  top: number;
  bottom: number;
}

/**
 * Where the panel's bottom edge should be, given where it is and the fields
 * below it (page coordinates, in order or not), or null to leave it.
 * `scrolls`: the panel's content is taller than the panel.
 */
export function cleanEdge(panel: Box, blocks: readonly Box[], scrolls: boolean): number | null {
  const below = blocks.filter((b) => b.top >= panel.top && b.bottom > b.top);
  // oxlint-disable-next-line unicorn/no-array-sort -- a fresh array from filter
  below.sort((a, b) => a.top - b.top);
  const cut = below.find((b) => panel.bottom > b.top && panel.bottom < b.bottom + NEAR_PX);
  if (!cut) return null;
  const nextTop = below.find((b) => b.top >= cut.bottom)?.top ?? Infinity;
  const prevBottom = Math.max(panel.top, ...below.filter((b) => b.bottom <= cut.top).map((b) => b.bottom));
  if (scrolls) {
    const shortEdge = cut.top - Math.min(GAP_PX, (cut.top - prevBottom) / 2);
    if (shortEdge - panel.top >= MIN_SCROLL_PX) return Math.floor(shortEdge);
  }
  return Math.ceil(cut.bottom + Math.min(GAP_PX, Math.max(NEAR_PX, (nextTop - cut.bottom) / 2)));
}

/**
 * Keeps `panel`'s bottom edge off the fields of its form (`blocks`, a
 * selector within the closest <form>, plus `extra` anywhere on the page)
 * while `open`. Measured before paint, so the panel never shows the cut.
 */
export function usePanelEdge(
  panel: { current: HTMLElement | null },
  open: boolean,
  blocks: string,
  deps: readonly unknown[],
): void {
  useLayoutEffect(() => {
    const el = panel.current;
    if (!el) return;
    const fit = () => {
      el.style.minHeight = '';
      el.style.maxHeight = '';
      if (!open || el.hidden) return;
      const r = el.getBoundingClientRect();
      if (r.height === 0) return;
      const scope = el.closest('form') ?? document.body;
      const boxes: Box[] = [];
      for (const b of scope.querySelectorAll<HTMLElement>(blocks)) {
        if (b.contains(el)) continue;
        const br = b.getBoundingClientRect();
        if (br.height > 0) boxes.push({ top: br.top, bottom: br.bottom });
      }
      const scrolls = el.scrollHeight > el.clientHeight + 1;
      const edge = cleanEdge({ top: r.top, bottom: r.bottom }, boxes, scrolls);
      if (edge === null) return;
      const h = edge - r.top;
      if (h < r.height) el.style.maxHeight = `${h}px`;
      else el.style.minHeight = `${h}px`;
    };
    fit();
    if (!open) return;
    addEventListener('resize', fit);
    return () => removeEventListener('resize', fit);
  }, [open, ...deps]);
}
