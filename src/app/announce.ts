/**
 * One polite live region for the whole app (route found, forecast loaded,
 * errors, link copied). The region element is rendered once by <App>.
 */

let region: HTMLElement | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
let last = '';

export function attachLiveRegion(el: HTMLElement | null): void {
  region = el;
}

/** Announce a status message. Repeating the same message announces it again. */
export function announce(message: string): void {
  if (!region) return;
  const el = region;
  clearTimeout(timer);
  if (message === last) el.textContent = '';
  last = message;
  // A short delay lets screen readers notice the change after the clear.
  timer = setTimeout(() => {
    el.textContent = message;
  }, 60);
}
