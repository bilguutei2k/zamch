/**
 * App shell: header, the current screen, the dock (news that arrives on its
 * own: offline, a new version) and the one polite live region. Screens are
 * chosen by the hash router.
 */

import type { FunctionComponent } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { registerServiceWorker } from '../pwa/register';
import { PlannerPage } from '../features/planner/PlannerPage';
import { NotFound } from '../features/notfound/NotFound';
import { useDock, useDockMessage } from '../ui/dock';
import { announce, attachLiveRegion } from './announce';
import { ABOUT_HASH, lastPlannerHash, useLocation, type Screen } from './router';
import { ThemeMenu } from './ThemeMenu';
import { useTheme } from './theme';

const UPDATE_READY = 'Шинэ хувилбар бэлэн боллоо.';

const TITLES: Record<Exclude<Screen, 'planner'>, string> = {
  about: 'Замчийн тухай',
  notfound: 'Хуудас олдсонгүй · Замч',
};

export function App() {
  const loc = useLocation();
  const { pref, theme, setPref } = useTheme();
  const [applyUpdate, setApplyUpdate] = useState<(() => void) | null>(null);
  const main = useRef<HTMLElement>(null);
  const previous = useRef<Screen>(loc.screen);

  useEffect(() => {
    registerServiceWorker((apply) => {
      setApplyUpdate(() => apply);
      announce(UPDATE_READY);
    });
  }, []);

  useDockMessage(
    'update',
    applyUpdate ? { text: UPDATE_READY, action: { label: 'Шинэчлэх', onClick: () => applyUpdate() } } : null,
  );

  // Moving between screens: start at the top and put focus on the new content.
  useEffect(() => {
    if (previous.current === loc.screen) return;
    previous.current = loc.screen;
    window.scrollTo(0, 0);
    if (main.current) main.current.scrollTop = 0;
    main.current?.focus({ preventScroll: true });
    if (loc.screen !== 'planner') document.title = TITLES[loc.screen];
  }, [loc.screen]);

  return (
    <div class={`app app--${loc.screen}`}>
      <header class="header">
        <a class="wordmark" href={lastPlannerHash()} aria-label="Замч, зам төлөвлөх хуудас">
          Замч
        </a>
        <nav class="header__nav" aria-label="Үндсэн цэс">
          <a href={ABOUT_HASH} aria-current={loc.screen === 'about' ? 'page' : undefined}>
            Тухай
          </a>
        </nav>
        <ThemeMenu pref={pref} setPref={setPref} />
      </header>

      <main id="main" ref={main} tabIndex={-1} class="main">
        {loc.screen === 'planner' && <PlannerPage params={loc.params} theme={theme} />}
        {loc.screen === 'about' && <LazyAbout />}
        {loc.screen === 'notfound' && <NotFound />}
      </main>

      <Dock />

      <div class="vh" aria-live="polite" aria-atomic="true" ref={attachLiveRegion} />
    </div>
  );
}

/**
 * Fixed to the bottom edge. Its height is added to the end of the page
 * (--dock-h) so nothing is left hidden under it; nothing above moves.
 */
function Dock() {
  const items = useDock();
  const el = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const root = document.documentElement;
    const node = el.current;
    if (!node) {
      root.style.removeProperty('--dock-h');
      return;
    }
    const measure = () => root.style.setProperty('--dock-h', `${Math.ceil(node.getBoundingClientRect().height)}px`);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(node);
    return () => {
      ro.disconnect();
      root.style.removeProperty('--dock-h');
    };
  }, [items.length > 0]);

  if (items.length === 0) return null;
  return (
    <div class="dock" ref={el}>
      {items.map((m) => (
        <div key={m.text} class={`dock__item${m.tone === 'error' ? ' dock__item--error' : ''}`}>
          <p>{m.text}</p>
          {m.action && (
            <button type="button" class="btn btn--line btn--small" onClick={m.action.onClick}>
              {m.action.label}
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

/** The About page is its own chunk: it is text, read rarely, and not needed for first paint. */
function LazyAbout() {
  const [Page, setPage] = useState<FunctionComponent | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    setFailed(false);
    import('../features/about/AboutPage')
      .then((m) => live && setPage(() => m.AboutPage))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [attempt]);
  if (failed) {
    const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
    return (
      <div class="page">
        <div class="notice notice--error">
          <p>
            {offline
              ? 'Интернэт холболтгүй тул энэ хуудсыг татаж чадсангүй. Холболт сэргэсний дараа дахин оролдоно уу.'
              : 'Энэ хуудсыг татаж чадсангүй. Дахин оролдоно уу.'}
          </p>
          <div class="notice__actions">
            <button type="button" class="btn btn--line btn--small" onClick={() => setAttempt((n) => n + 1)}>
              Дахин оролдох
            </button>
          </div>
        </div>
      </div>
    );
  }
  return Page ? <Page /> : <div class="page" aria-busy="true" />;
}
