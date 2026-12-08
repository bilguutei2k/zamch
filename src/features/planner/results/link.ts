/**
 * The results side of the link with the map (desktop, ≥ 1024 px; see
 * src/app/focus.ts). An element that stands for a part of the route carries
 * it as `data-from` (and `data-to` for a stretch), in metres from the start.
 * Pointing at it or focusing it marks that part on the map; leaving it
 * clears the mark (or returns it to whatever still has keyboard focus).
 *
 * Each group (the timeline, the strip's text, the fuel list) is one tab
 * stop: arrow keys, Home and End move within it, so the column does not
 * gain dozens of tab stops. On narrower screens nothing here is focusable
 * and nothing is linked.
 */

import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { LINKED_QUERY, setRouteFocus, useRevealStop, type RouteFocus } from '../../../app/focus';

const ITEM = '[data-from]';

/** data-from / data-to for an element that stands for a point or a stretch of the route. */
export function linkAttrs(r: RouteFocus | null): { 'data-from'?: number; 'data-to'?: number } {
  if (!r) return {};
  return r.toM !== undefined ? { 'data-from': Math.round(r.fromM), 'data-to': Math.round(r.toM) } : { 'data-from': Math.round(r.fromM) };
}

function rangeOf(target: EventTarget | null): RouteFocus | null {
  const el = target instanceof Element ? target.closest<HTMLElement | SVGElement>(ITEM) : null;
  if (!el) return null;
  const fromM = Number(el.dataset.from);
  if (!Number.isFinite(fromM)) return null;
  const to = el.dataset.to === undefined ? NaN : Number(el.dataset.to);
  return Number.isFinite(to) ? { fromM, toM: to } : { fromM };
}

const linkedNow = () => typeof matchMedia === 'function' && matchMedia(LINKED_QUERY).matches;

/** True while the results and the map are side by side. */
export function useLinked(): boolean {
  const [linked, setLinked] = useState(linkedNow);
  useEffect(() => {
    if (typeof matchMedia !== 'function') return;
    const mq = matchMedia(LINKED_QUERY);
    const on = () => {
      setLinked(mq.matches);
      if (!mq.matches) setRouteFocus(null);
    };
    on();
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return linked;
}

/** Items of a group in document order, the group's own focusable rows only. */
function itemsOf(root: Element): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(ITEM)].filter((el) => el instanceof HTMLElement);
}

/** Make `el` the group's tab stop. */
function makeCurrent(root: Element, el: HTMLElement): void {
  for (const it of itemsOf(root)) it.tabIndex = it === el ? 0 : -1;
}

export interface LinkGroup<T extends HTMLElement> {
  ref: { current: T | null };
  /** Spread on the group's container. Empty when not linked. */
  props: Record<string, unknown>;
}

/**
 * Event handlers for a container of linked items (delegated, one set per
 * group) and the roving tab stop. `focusable` items are the HTML elements
 * with data-from inside the container; SVG marks are linked by pointer only,
 * and their text equivalent carries the keyboard.
 */
export function useLinkGroup<T extends HTMLElement>(linked: boolean): LinkGroup<T> {
  const ref = useRef<T>(null);

  // Keep exactly one tab stop while linked; none otherwise. Runs after every
  // render, since the rows change with the plan.
  useEffect(() => {
    const root = ref.current;
    if (!root) return;
    const items = itemsOf(root);
    if (!linked) {
      for (const it of items) it.removeAttribute('tabindex');
      return;
    }
    if (items.length && !items.some((it) => it.tabIndex === 0)) makeCurrent(root, items[0]);
    for (const it of items) if (it.tabIndex !== 0) it.tabIndex = -1;
  });

  // Leaving the page (or the layout narrowing) must not leave a mark behind.
  useEffect(() => () => setRouteFocus(null), []);

  if (!linked) return { ref, props: {} };

  const props = {
    onPointerOver: (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      setRouteFocus(rangeOf(e.target) ?? rangeOf(document.activeElement));
    },
    onPointerLeave: (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      setRouteFocus(rangeOf(document.activeElement));
    },
    onFocusIn: (e: FocusEvent) => {
      const root = ref.current;
      const el = e.target instanceof HTMLElement ? e.target.closest<HTMLElement>(ITEM) : null;
      if (root && el && root.contains(el)) makeCurrent(root, el);
      setRouteFocus(rangeOf(e.target));
    },
    onFocusOut: (e: FocusEvent) => {
      // Moving to another linked item: its own focusin sets the mark.
      if (rangeOf(e.relatedTarget)) return;
      setRouteFocus(null);
    },
    onKeyDown: (e: KeyboardEvent) => {
      const root = ref.current;
      if (!root || e.altKey || e.ctrlKey || e.metaKey) return;
      const items = itemsOf(root);
      const cur = e.target instanceof HTMLElement ? items.indexOf(e.target) : -1;
      if (cur < 0) return;
      let next = cur;
      if (e.key === 'ArrowDown' || e.key === 'ArrowRight') next = Math.min(items.length - 1, cur + 1);
      else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') next = Math.max(0, cur - 1);
      else if (e.key === 'Home') next = 0;
      else if (e.key === 'End') next = items.length - 1;
      else return;
      e.preventDefault();
      if (next === cur) return;
      makeCurrent(root, items[next]);
      items[next].focus();
    },
  };
  return { ref, props };
}

/** How long a row revealed from the map stays marked, ms. */
const REVEAL_MS = 1000;

/**
 * When the reader activates a stop on the map: scroll the item of this group
 * nearest to it into view (instantly; the mark explains the jump) and mark it
 * for a second. Items that are stops (data-stop) win a near tie.
 */
export function useRevealNearest(root: { current: HTMLElement | null }, linked: boolean): void {
  const timer = useRef<number | undefined>(undefined);
  const reveal = useCallback(
    (distM: number) => {
      const el = root.current;
      if (!el || !linkedNow()) return;
      let best: HTMLElement | null = null;
      let bestD = Infinity;
      for (const it of itemsOf(el)) {
        const r = rangeOf(it);
        if (!r) continue;
        const to = r.toM ?? r.fromM;
        const d = distM < r.fromM ? r.fromM - distM : distM > to ? distM - to : 0;
        const score = d - (it.dataset.stop !== undefined ? 1000 : 0);
        if (score < bestD) {
          bestD = score;
          best = it;
        }
      }
      if (!best) return;
      for (const old of el.querySelectorAll('.is-revealed')) old.classList.remove('is-revealed');
      makeCurrent(el, best);
      best.scrollIntoView({ block: 'center', inline: 'nearest' });
      best.classList.add('is-revealed');
      const shown = best;
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => shown.classList.remove('is-revealed'), REVEAL_MS);
    },
    [root],
  );
  useEffect(() => () => window.clearTimeout(timer.current), []);
  useRevealStop(linked ? reveal : noop);
}

function noop(): void {}
