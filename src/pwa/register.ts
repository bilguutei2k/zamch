import { SKIP_WAITING, SW_FILE, isLowData, keepUsedMessage, type ConnectionHint } from './config';

/**
 * Lazy files this page has used (the road graph once it has loaded), as
 * absolute URLs. Every KEEP_USED names them, so the worker keeps them even
 * when the download happened before it controlled the page and the browser's
 * HTTP cache did not keep a copy.
 */
export interface UsedFiles {
  add(url: string): void;
  list(): string[];
  /** Called after a new file is added; returns the function that stops it. */
  listen(fn: () => void): () => void;
}

export function createUsedFiles(): UsedFiles {
  const urls = new Set<string>();
  const listeners = new Set<() => void>();
  return {
    add(url) {
      if (urls.has(url)) return;
      urls.add(url);
      listeners.forEach((l) => l());
    },
    list: () => [...urls],
    listen(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}

const pageUsed = createUsedFiles();

/**
 * The page has used this file (a path relative to the document, or a URL):
 * the service worker is asked now, if it controls the page, and with every
 * later KEEP_USED, to keep it for offline use.
 */
export function markUsed(url: string): void {
  try {
    pageUsed.add(new URL(url, document.baseURI).href);
  } catch {
    /* not a URL: nothing to keep */
  }
}

/** How often a long-lived page checks for a new version when it becomes visible again. */
const UPDATE_CHECK_INTERVAL_MS = 60 * 60 * 1000;

/**
 * Registers the service worker in production builds, after the window has
 * loaded and the main thread is idle, so it never competes with first paint.
 * The worker's install downloads only the app shell, most of which the page
 * has just loaded; with data saver on or on 2G it downloads nothing at all.
 *
 * `onUpdateReady` is called when a new version has been installed and is
 * waiting. Calling the `apply` it receives activates that version; the page
 * then reloads once (as do other open tabs of the app, so no tab keeps
 * running code whose files are gone). The plan lives in the URL, so it
 * survives the reload.
 */
export function registerServiceWorker(onUpdateReady: (apply: () => void) => void): void {
  if (!import.meta.env.PROD) return;
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  const start = () => {
    setupServiceWorker(
      {
        container: navigator.serviceWorker,
        document,
        reload: () => location.reload(),
        lowData: () => isLowData((navigator as Navigator & { connection?: ConnectionHint }).connection),
        used: pageUsed,
      },
      onUpdateReady,
    ).catch((err: unknown) => console.warn('Service worker registration failed', err));
  };
  const whenIdle = () => {
    if (typeof requestIdleCallback === 'function') requestIdleCallback(start, { timeout: 3000 });
    else setTimeout(start, 0);
  };
  if (document.readyState === 'complete') whenIdle();
  else window.addEventListener('load', whenIdle, { once: true });
}

export interface SwEnvironment {
  container: ServiceWorkerContainer;
  document: Pick<Document, 'addEventListener' | 'visibilityState' | 'baseURI'>;
  reload: () => void;
  now?: () => number;
  /** True when background downloads should be skipped (data saver, 2G). */
  lowData?: () => boolean;
  /** Lazy files the page has used, named in every KEEP_USED. */
  used?: UsedFiles;
}

/** The registration logic, separated from globals for tests. */
export async function setupServiceWorker(
  env: SwEnvironment,
  onUpdateReady: (apply: () => void) => void,
): Promise<ServiceWorkerRegistration> {
  const { container } = env;
  const now = env.now ?? Date.now;

  let controller = container.controller;
  let reloading = false;
  // Files the page loaded before a worker controlled it (the road graph on
  // a first visit through a shared link) are kept: from the HTTP cache when
  // it has them, else, for the files the page names, from the network.
  const keepUsed = () =>
    // ServiceWorker.postMessage has no targetOrigin; the rule is for window.postMessage.
    // oxlint-disable-next-line unicorn/require-post-message-target-origin
    container.controller?.postMessage(keepUsedMessage(env.used?.list() ?? []));
  // A file used while a worker already controls the page went through it and
  // is cached already, unless the worker took over during the download.
  env.used?.listen(keepUsed);
  container.addEventListener('controllerchange', () => {
    const previous = controller;
    controller = container.controller;
    // The first install claiming an uncontrolled page is not an update.
    if (!previous) {
      keepUsed();
      return;
    }
    if (reloading) return;
    reloading = true;
    env.reload();
  });

  // Relative to the document: the site may live under a sub-path.
  const registration = await container.register(new URL(SW_FILE, env.document.baseURI).href, {
    scope: './',
  });

  const announced = new WeakSet<ServiceWorker>();
  const announce = (worker: ServiceWorker) => {
    // Only an update when an older version controls this page.
    if (!container.controller || announced.has(worker)) return;
    announced.add(worker);
    // ServiceWorker.postMessage has no targetOrigin; the rule is for window.postMessage.
    // oxlint-disable-next-line unicorn/require-post-message-target-origin
    onUpdateReady(() => worker.postMessage(SKIP_WAITING));
  };
  const watch = (worker: ServiceWorker) => {
    worker.addEventListener('statechange', () => {
      if (worker.state === 'installed') announce(worker);
    });
  };

  if (registration.waiting) announce(registration.waiting);
  if (registration.installing) watch(registration.installing);
  registration.addEventListener('updatefound', () => {
    if (registration.installing) watch(registration.installing);
  });

  // Phones keep tabs open for days: look for a new version when the page
  // comes back to the foreground, at most once an hour.
  let lastCheck = now();
  env.document.addEventListener('visibilitychange', () => {
    if (env.document.visibilityState === 'hidden') {
      keepUsed();
      return;
    }
    if (env.document.visibilityState !== 'visible' || now() - lastCheck < UPDATE_CHECK_INTERVAL_MS) return;
    // The browser still checks on navigations; no extra requests on data saver.
    if (env.lowData?.()) return;
    lastCheck = now();
    registration.update().catch(() => undefined);
  });

  return registration;
}
