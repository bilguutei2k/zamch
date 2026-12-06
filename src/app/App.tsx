/**
 * App shell: header, the current screen, the update notice and the one
 * polite live region. Screens are chosen by the hash router.
 */

import type { FunctionComponent } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { registerServiceWorker } from '../pwa/register';
import { PlannerPage } from '../features/planner/PlannerPage';
import { NotFound } from '../features/notfound/NotFound';
import { attachLiveRegion } from './announce';
import { ABOUT_HASH, lastPlannerHash, useLocation, type Screen } from './router';
import { ThemeMenu } from './ThemeMenu';
import { useTheme } from './theme';

export function App() {
  const loc = useLocation();
  const { pref, theme, setPref } = useTheme();
  const [applyUpdate, setApplyUpdate] = useState<(() => void) | null>(null);
  const main = useRef<HTMLElement>(null);
  const previous = useRef<Screen>(loc.screen);

  useEffect(() => {
    registerServiceWorker((apply) => setApplyUpdate(() => apply));
  }, []);

  // Moving between screens: start at the top and put focus on the new content.
  useEffect(() => {
    if (previous.current === loc.screen) return;
    previous.current = loc.screen;
    window.scrollTo(0, 0);
    main.current?.focus({ preventScroll: true });
    if (loc.screen !== 'planner') document.title = loc.screen === 'about' ? 'Тухай · Замч' : 'Хуудас олдсонгүй · Замч';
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

      {applyUpdate && (
        <div class="update" role="status">
          <p>Шинэ хувилбар бэлэн боллоо.</p>
          <button type="button" class="btn btn--small" onClick={() => applyUpdate()}>
            Шинэчлэх
          </button>
        </div>
      )}

      <main id="main" ref={main} tabIndex={-1} class="main">
        {loc.screen === 'planner' && <PlannerPage params={loc.params} theme={theme} />}
        {loc.screen === 'about' && <LazyAbout />}
        {loc.screen === 'notfound' && <NotFound />}
      </main>

      <div class="vh" aria-live="polite" aria-atomic="true" ref={attachLiveRegion} />
    </div>
  );
}

/** The About page is its own chunk: it is text, read rarely, and not needed for first paint. */
function LazyAbout() {
  const [Page, setPage] = useState<FunctionComponent | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    import('../features/about/AboutPage')
      .then((m) => live && setPage(() => m.AboutPage))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, []);
  if (failed) {
    return (
      <div class="page">
        <p class="notice notice--error">Хуудсыг ачаалж чадсангүй. Интернэт холболтоо шалгаад дахин оролдоно уу.</p>
      </div>
    );
  }
  return Page ? <Page /> : <div class="page" aria-busy="true" />;
}
