/**
 * Hash router. Three screens:
 *   #/          planner (query: a, b, t, p — see features/planner/url.ts)
 *   #/tuhai     about
 *   anything else → not found
 * The hash keeps the site fully static (GitHub Pages, any subpath).
 */

import { useEffect, useState } from 'preact/hooks';

export type Screen = 'planner' | 'about' | 'notfound';

export interface AppLocation {
  screen: Screen;
  /** Path part of the hash, e.g. "/" or "/tuhai". */
  path: string;
  params: URLSearchParams;
}

export const ABOUT_HASH = '#/tuhai';
export const PLANNER_HASH = '#/';

export function parseHash(hash: string): AppLocation {
  const raw = hash.startsWith('#') ? hash.slice(1) : hash;
  const q = raw.indexOf('?');
  let path = q >= 0 ? raw.slice(0, q) : raw;
  const params = new URLSearchParams(q >= 0 ? raw.slice(q + 1) : '');
  if (path === '') path = '/';
  if (path.length > 1 && path.endsWith('/')) path = path.slice(0, -1);
  let screen: Screen = 'notfound';
  if (path === '/') screen = 'planner';
  else if (path === '/tuhai') screen = 'about';
  return { screen, path, params };
}

export function plannerHash(params: URLSearchParams): string {
  const q = params.toString();
  return q ? `#/?${q}` : '#/';
}

/** Navigate to a hash. Push adds a history entry (back/forward work); replace does not. */
export function navigate(hash: string, mode: 'push' | 'replace' = 'push'): void {
  if (location.hash === hash) return;
  if (mode === 'replace') {
    const url = `${location.pathname}${location.search}${hash}`;
    history.replaceState(history.state, '', url);
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  } else {
    location.hash = hash;
  }
}

let lastPlanner = PLANNER_HASH;

/** The planner's last hash, so links back to it keep the plan. */
export function lastPlannerHash(): string {
  return lastPlanner;
}

export function currentLocation(): AppLocation {
  return parseHash(location.hash);
}

export function useLocation(): AppLocation {
  const [loc, setLoc] = useState<AppLocation>(() => {
    const first = currentLocation();
    if (first.screen === 'planner') lastPlanner = location.hash || PLANNER_HASH;
    return first;
  });
  useEffect(() => {
    const onChange = () => {
      const next = currentLocation();
      if (next.screen === 'planner') lastPlanner = location.hash || PLANNER_HASH;
      setLoc(next);
    };
    window.addEventListener('hashchange', onChange);
    window.addEventListener('popstate', onChange);
    return () => {
      window.removeEventListener('hashchange', onChange);
      window.removeEventListener('popstate', onChange);
    };
  }, []);
  return loc;
}
