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
import { ABOUT_HASH, PLANNER_HASH, currentLocation, lastPlannerHash, useLocation, type Screen } from './router';
import { ThemeMenu } from './ThemeMenu';
import { useTheme } from './theme';

const UPDATE_READY = 'Шинэ хувилбар бэлэн боллоо.';

const TITLES: Record<Exclude<Screen, 'planner'>, string> = {
  about: 'Замчийн тухай',
  notfound: 'Хуудас олдсонгүй · Замч',
};

/**
 * Where each plan was scrolled to, by its hash: coming back from the About
 * page (back button, the wordmark, the link at its end) reopens the plan
 * where it was left. Phones scroll the window; from 1024 px the column
 * (<main>) scrolls.
 */
interface ScrollSpot {
  win: number;
  main: number;
}
const planScroll = new Map<string, ScrollSpot>();

function plannerKey(): string {
  return location.hash || PLANNER_HASH;
}

/** After the plan has been laid out (next frame), and once more if it was still too short to reach the spot. */
function restoreScroll(spot: ScrollSpot, main: HTMLElement | null): void {
  const apply = () => {
    window.scrollTo(0, spot.win);
    if (main) main.scrollTop = spot.main;
  };
  const reached = () => Math.abs(window.scrollY - spot.win) < 2 && (!main || Math.abs(main.scrollTop - spot.main) < 2);
  requestAnimationFrame(() => {
    apply();
    if (reached()) return;
    const at = { win: window.scrollY, main: main?.scrollTop ?? 0 };
    setTimeout(() => {
      // Only if the reader has not scrolled in the meantime.
      if (window.scrollY === at.win && (main?.scrollTop ?? 0) === at.main) apply();
    }, 300);
  });
}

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

  // While a plan is on screen, remember how far it is scrolled.
  useEffect(() => {
    if (loc.screen !== 'planner') return;
    const m = main.current;
    const onScroll = () => {
      // The page being left clamps the scroll as it shrinks; that is not the plan's.
      if (currentLocation().screen !== 'planner') return;
      planScroll.set(plannerKey(), { win: window.scrollY, main: m?.scrollTop ?? 0 });
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    m?.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      m?.removeEventListener('scroll', onScroll);
    };
  }, [loc.screen]);

  // The tab's name for the screens other than the planner (which names its
  // trip itself), also when the page is opened on one of them (copy-12).
  useEffect(() => {
    if (loc.screen !== 'planner') document.title = TITLES[loc.screen];
  }, [loc.screen]);

  // Moving between screens: start at the top (or, back on a plan, where it
  // was left) and put focus on the new content.
  useEffect(() => {
    if (previous.current === loc.screen) return;
    previous.current = loc.screen;
    window.scrollTo(0, 0);
    if (main.current) main.current.scrollTop = 0;
    main.current?.focus({ preventScroll: true });
    const spot = loc.screen === 'planner' ? planScroll.get(plannerKey()) : undefined;
    if (spot && (spot.win > 0 || spot.main > 0)) restoreScroll(spot, main.current);
  }, [loc.screen]);

  return (
    <div class={`app app--${loc.screen}`}>
      <header class="header">
        <a class="wordmark" href={lastPlannerHash()} aria-label="Замч, аялал төлөвлөх хуудас">
          Замч
        </a>
        <nav class="header__nav" aria-label="Үндсэн цэс">
          <a href={ABOUT_HASH} aria-current={loc.screen === 'about' ? 'page' : undefined}>
            Замчийн тухай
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
  // Offline, the page is tried again as soon as the connection is back.
  useEffect(() => {
    if (!failed) return;
    const again = () => setAttempt((n) => n + 1);
    window.addEventListener('online', again);
    return () => window.removeEventListener('online', again);
  }, [failed]);
  if (failed) {
    const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
    return (
      <div class="page">
        <div class="notice notice--error">
          <p>
            {offline
              ? 'Интернэт холболтгүй тул энэ хуудсыг татаж чадсангүй. Холболт сэргэмэгц дахин татна.'
              : 'Энэ хуудсыг татаж чадсангүй.'}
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
