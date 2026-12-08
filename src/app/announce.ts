/**
 * One polite live region for the whole app (route found, forecast loaded,
 * errors, link copied). The region element is rendered once by <App>.
 *
 * Messages that arrive close together (route found, then a forecast error a
 * few milliseconds later) are joined into one update, in order, so none of
 * them is lost by being replaced before the screen reader saw it.
 */

let region: HTMLElement | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
let pending: string[] = [];

/** Messages within this window are placed together. */
const BATCH_MS = 60;

export function attachLiveRegion(el: HTMLElement | null): void {
  region = el;
}

/** Announce a status message. Repeating the same message announces it again. */
export function announce(message: string): void {
  if (!region || !message) return;
  if (!pending.includes(message)) pending.push(message);
  if (timer !== undefined) return;
  timer = setTimeout(flush, BATCH_MS);
}

function flush(): void {
  timer = undefined;
  const el = region;
  const text = pending.join(' ');
  pending = [];
  if (!el || !text) return;
  if (el.textContent !== text) {
    el.textContent = text;
    return;
  }
  // The same words again: clear first so the change is noticed.
  el.textContent = '';
  setTimeout(() => {
    el.textContent = text;
  }, BATCH_MS);
}
