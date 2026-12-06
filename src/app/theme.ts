/**
 * Theme preference: system (default), light, dark. Stored in localStorage
 * and applied to <html data-theme> by the inline script in index.html before
 * first paint; this module keeps it in sync afterwards.
 */

import { useEffect, useState } from 'preact/hooks';

export type ThemePref = 'system' | 'light' | 'dark';
export type Theme = 'light' | 'dark';

export const THEME_KEY = 'zamch.theme';

/** Paper colours, for <meta name="theme-color">. Keep in step with tokens.css. */
export const THEME_COLOR: Record<Theme, string> = { light: '#F5F4F0', dark: '#111316' };

export function readThemePref(): ThemePref {
  try {
    const v = localStorage.getItem(THEME_KEY);
    return v === 'light' || v === 'dark' ? v : 'system';
  } catch {
    return 'system';
  }
}

function systemTheme(): Theme {
  try {
    return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

export function effectiveTheme(pref: ThemePref = readThemePref()): Theme {
  return pref === 'system' ? systemTheme() : pref;
}

function syncThemeColorMeta(pref: ThemePref): void {
  const metas = document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]');
  metas.forEach((m) => {
    const media = m.dataset.media ?? m.media;
    if (!m.dataset.media) m.dataset.media = media;
    if (pref === 'system') {
      m.media = media;
      m.content = media.includes('dark') ? THEME_COLOR.dark : THEME_COLOR.light;
    } else {
      m.removeAttribute('media');
      m.content = THEME_COLOR[pref];
    }
  });
}

const listeners = new Set<() => void>();

export function setThemePref(pref: ThemePref): void {
  try {
    if (pref === 'system') localStorage.removeItem(THEME_KEY);
    else localStorage.setItem(THEME_KEY, pref);
  } catch {
    /* storage unavailable: the choice lasts for this page only */
  }
  const root = document.documentElement;
  if (pref === 'system') root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', pref);
  syncThemeColorMeta(pref);
  listeners.forEach((l) => l());
}

let current: ThemePref = 'system';

/** The stored preference and the theme actually in effect, updated live. */
export function useTheme(): { pref: ThemePref; theme: Theme; setPref: (p: ThemePref) => void } {
  const [pref, setPrefState] = useState<ThemePref>(() => (current = readThemePref()));
  const [theme, setTheme] = useState<Theme>(() => effectiveTheme(pref));

  useEffect(() => {
    const update = () => {
      const p = current;
      setPrefState(p);
      setTheme(effectiveTheme(p));
    };
    listeners.add(update);
    let mq: MediaQueryList | null = null;
    try {
      mq = matchMedia('(prefers-color-scheme: dark)');
      mq.addEventListener('change', update);
    } catch {
      mq = null;
    }
    return () => {
      listeners.delete(update);
      mq?.removeEventListener('change', update);
    };
  }, []);

  return {
    pref,
    theme,
    setPref: (p: ThemePref) => {
      current = p;
      setThemePref(p);
    },
  };
}
