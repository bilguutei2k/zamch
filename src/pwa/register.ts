import { SKIP_WAITING, SW_FILE } from './config';

/** How often a long-lived page checks for a new version when it becomes visible again. */
const UPDATE_CHECK_INTERVAL_MS = 60 * 60 * 1000;

/**
 * Registers the service worker in production builds, after the window has
 * loaded so it never competes with first paint.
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
      { container: navigator.serviceWorker, document, reload: () => location.reload() },
      onUpdateReady,
    ).catch((err: unknown) => console.warn('Service worker registration failed', err));
  };
  if (document.readyState === 'complete') start();
  else window.addEventListener('load', start, { once: true });
}

export interface SwEnvironment {
  container: ServiceWorkerContainer;
  document: Pick<Document, 'addEventListener' | 'visibilityState' | 'baseURI'>;
  reload: () => void;
  now?: () => number;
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
  container.addEventListener('controllerchange', () => {
    const previous = controller;
    controller = container.controller;
    // The first install claiming an uncontrolled page is not an update.
    if (!previous || reloading) return;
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
    if (env.document.visibilityState !== 'visible' || now() - lastCheck < UPDATE_CHECK_INTERVAL_MS) return;
    lastCheck = now();
    registration.update().catch(() => undefined);
  });

  return registration;
}
