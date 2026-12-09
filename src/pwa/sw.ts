/**
 * Service worker entry. Bundled on its own into dist/sw.js by the build
 * plugin (src/pwa/plugin.ts), which prepends the precache manifest as
 * `self.__ZAMCH_SW__`. Not part of the app bundle.
 */
import {
  MANIFEST_GLOBAL,
  isKeepUsedMessage,
  isLowData,
  isSkipWaitingMessage,
  usedFiles,
  type ConnectionHint,
  type SwManifest,
} from './config';
import { createWorker } from './sw-runtime';

declare const self: ServiceWorkerGlobalScope & { [MANIFEST_GLOBAL]?: SwManifest };

const manifest = self[MANIFEST_GLOBAL];

if (manifest) {
  const worker = createWorker({
    manifest,
    scope: self.registration.scope,
    caches: self.caches,
    fetch: (input) => self.fetch(input),
    subtle: self.crypto.subtle,
    lowData: () => isLowData((self.navigator as (WorkerNavigator & { connection?: ConnectionHint }) | undefined)?.connection),
  });

  // No skipWaiting here: a new version waits until the page asks for it.
  self.addEventListener('install', (event) => {
    event.waitUntil(worker.install());
  });

  self.addEventListener('activate', (event) => {
    event.waitUntil(
      (async () => {
        await worker.activate();
        try {
          await self.registration.navigationPreload?.enable();
        } catch {
          // Not supported; navigations fall back to a fetch from the worker.
        }
        // First install: take control of the page that registered us, so the
        // data it loads from now on goes through the cache. On an update the
        // page asked for this and reloads on controllerchange.
        await self.clients.claim();
      })(),
    );
  });

  self.addEventListener('fetch', (event) => {
    const response = worker.handleFetch(event.request, {
      waitUntil: (p) => event.waitUntil(p),
      preloadResponse: event.preloadResponse,
    });
    if (response) event.respondWith(response);
  });

  self.addEventListener('message', (event) => {
    if (isSkipWaitingMessage(event.data)) void self.skipWaiting();
    else if (isKeepUsedMessage(event.data)) event.waitUntil(worker.keepUsed(usedFiles(event.data)).catch(() => 0));
  });
}
