#!/usr/bin/env node
/**
 * Offline smoke test for the built app and its service worker.
 *
 *   npm run build && npx vite preview --port 5190 --strictPort &
 *   node scripts/check-offline.mjs [--url http://localhost:5190/] [--wait 60] [--headed]
 *
 * Builds nothing: it expects a server for dist/ at --url. Checks, in a real
 * Chromium:
 *   1. the service worker installs, precaches this build and controls the page;
 *   2. with the network off, a reload still shows the app shell, and the data
 *      files (places, fuel, meta, road graph) come from the cache;
 *   3. map tiles and the last Open-Meteo response are served from the cache
 *      offline (the latter marked with x-zamch-cached-at);
 *   4. an update waits until the page asks for it (SKIP_WAITING), then takes
 *      over and deletes the old precache.
 * Tile and forecast requests made by this script are answered by
 * context.route() so the check does not depend on third-party servers.
 * Exits 1 if any check fails.
 */
import { launchChromium } from './lib/browser.mjs';
import { parseArgs } from 'node:util';

const { values: args } = parseArgs({
  options: {
    url: { type: 'string', default: 'http://localhost:5190/' },
    headed: { type: 'boolean', default: false },
    /** Seconds to wait for the server to come up (CI starts it in the background). */
    wait: { type: 'string', default: '0' },
  },
});
const base = new URL(args.url).href.replace(/\/?$/, '/');

const TILE_URL = 'https://tiles.openfreemap.org/planet/check-offline/0/0/0.pbf';
const FORECAST_URL =
  'https://api.open-meteo.com/v1/forecast?latitude=47.9186&longitude=106.9176&hourly=temperature_2m&timeformat=unixtime&forecast_days=1';

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}
function note(message) {
  console.log(`NOTE  ${message}`);
}

async function readManifest() {
  let res;
  const deadline = Date.now() + Number(args.wait) * 1000;
  for (;;) {
    try {
      res = await fetch(new URL('sw.js', base));
      break;
    } catch (err) {
      if (Date.now() < deadline) {
        await sleep(500);
        continue;
      }
      console.error(`No server at ${base} (${err.cause?.code ?? err.message}).`);
      console.error('Start one first: npm run build && npx vite preview --port 5190 --strictPort');
      process.exit(2);
    }
  }
  if (!res.ok) {
    console.error(`${base}sw.js: HTTP ${res.status}. Is this a production build with the service worker plugin?`);
    process.exit(2);
  }
  const source = await res.text();
  const m = /^self\.__ZAMCH_SW__=(.*);\n/.exec(source);
  if (!m) {
    console.error('sw.js does not start with the precache manifest.');
    process.exit(2);
  }
  return { source, manifest: JSON.parse(m[1]) };
}

/** fetch() inside the page; returns status, a few header values and the first bytes. */
function pageFetch(page, url) {
  return page.evaluate(async (u) => {
    try {
      const r = await fetch(u);
      const buf = new Uint8Array(await r.arrayBuffer());
      return {
        ok: r.ok,
        status: r.status,
        bytes: buf.byteLength,
        head: Array.from(buf.slice(0, 4)),
        cachedAt: r.headers.get('x-zamch-cached-at'),
      };
    } catch (e) {
      return { ok: false, status: 0, error: String(e) };
    }
  }, url);
}

async function main() {
  const { source, manifest } = await readManifest();
  const precache = `zamch-precache-${manifest.version}`;
  note(
    `build ${manifest.version}: ${manifest.shell.length} shell files, data: ${
      manifest.data.map((e) => e.url).join(', ') || 'none'
    }`,
  );

  const browser = await launchChromium({ headless: !args.headed });
  const context = await browser.newContext();
  try {
    await context.route(TILE_URL, (route) =>
      route.fulfill({
        status: 200,
        headers: { 'access-control-allow-origin': '*', 'content-type': 'application/x-protobuf' },
        body: Buffer.from([0x1a, 0x00]),
      }),
    );
    await context.route(FORECAST_URL, (route) =>
      route.fulfill({
        status: 200,
        headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' },
        body: JSON.stringify({ hourly: { time: [] } }),
      }),
    );

    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(base, { waitUntil: 'load' });

    // The app registers the worker after the load event; if it has not
    // within a few seconds (shell not wired yet), register it here.
    const registeredByApp = await page.evaluate(async () => {
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        if (await navigator.serviceWorker.getRegistration()) return true;
        await new Promise((r) => setTimeout(r, 250));
      }
      return false;
    });
    if (!registeredByApp) {
      note('the app did not register the service worker; registering it from the check');
      await page.evaluate(() => navigator.serviceWorker.register('sw.js', { scope: './' }));
    }

    // 1. Installed, activated, controlling.
    const controlled = await page
      .waitForFunction(() => navigator.serviceWorker?.controller?.state === 'activated', null, { timeout: 60_000 })
      .then(() => true)
      .catch(() => false);
    check('service worker controls the page after the first load', controlled);
    if (!controlled) return;

    const cacheState = await page.evaluate(async (name) => {
      const names = await caches.keys();
      const keys = names.includes(name) ? (await (await caches.open(name)).keys()).map((r) => r.url) : [];
      return { names, keys };
    }, precache);
    const required = [...manifest.shell, ...manifest.data].filter((e) => !e.optional);
    const has = (e) => cacheState.keys.some((k) => k.includes(`/${e.url}?__zrev=${e.revision}`));
    const missing = required.filter((e) => !has(e)).map((e) => e.url);
    check(
      `precache ${precache} holds every required file`,
      missing.length === 0,
      missing.length ? `missing: ${missing.join(', ')}` : `${cacheState.keys.length} entries`,
    );
    for (const e of manifest.data.filter((x) => x.optional)) {
      note(`${e.url} ${has(e) ? 'precached on install' : 'not precached yet (cached on first use)'}`);
    }

    // Prime the runtime caches while online.
    const tileOnline = await pageFetch(page, TILE_URL);
    const forecastOnline = await pageFetch(page, FORECAST_URL);
    check('tile and forecast requests work online', tileOnline.ok && forecastOnline.ok);
    const graph = manifest.data.find((e) => e.url === 'data/graph.bin.gz');
    if (graph && !has(graph)) {
      const g = await pageFetch(page, new URL(graph.url, base).href);
      note(`fetched ${graph.url} once online (${g.bytes} bytes) so it is cached for offline use`);
      await page.waitForTimeout(1500);
    }

    // 2. Offline reload. Drop the routes first: they would answer even offline.
    await context.unroute(TILE_URL);
    await context.unroute(FORECAST_URL);
    await context.setOffline(true);
    const failed = [];
    const onFailed = (r) => failed.push(`${r.url()} (${r.failure()?.errorText})`);
    page.on('requestfailed', onFailed);
    let reloaded = true;
    try {
      await page.reload({ waitUntil: 'load', timeout: 30_000 });
    } catch (e) {
      reloaded = false;
      note(String(e));
    }
    const shell = reloaded
      ? await page.evaluate(() => ({
          title: document.title,
          scripts: document.scripts.length,
          app: document.getElementById('app')?.childElementCount ?? -1,
        }))
      : null;
    check(
      'offline reload shows the app shell',
      Boolean(shell && shell.title && shell.app > 0),
      shell ? `title «${shell.title}», #app children: ${shell.app}` : 'reload failed',
    );
    // Files the build does not contain (e.g. data/* in a build without data)
    // fail online too; only the build's own files must load offline.
    const built = new Set([...manifest.shell, ...manifest.data].map((e) => new URL(e.url, base).pathname));
    built.add(new URL(base).pathname);
    const sameOriginFailures = failed.filter((f) => {
      const u = new URL(f.split(' ')[0]);
      return u.origin === new URL(base).origin && built.has(u.pathname);
    });
    check(
      'offline reload loads every file of the build it asks for',
      sameOriginFailures.length === 0,
      sameOriginFailures.join('; '),
    );
    page.off('requestfailed', onFailed);

    for (const e of manifest.data) {
      const r = await pageFetch(page, new URL(e.url, base).href);
      const detail = r.ok ? `${r.bytes} bytes` : r.error ?? `HTTP ${r.status}`;
      check(`offline: ${e.url} served from the cache`, r.ok && r.bytes > 0, detail);
      if (e.url.endsWith('.gz') && r.ok) {
        const gz = r.head[0] === 0x1f && r.head[1] === 0x8b;
        check(`offline: ${e.url} is the stored gzip bytes`, gz, `first bytes ${r.head.join(' ')}`);
      }
    }
    if (manifest.data.length === 0) note('no data files in this build; data checks skipped');

    // 3. Runtime caches offline.
    const tileOffline = await pageFetch(page, TILE_URL);
    check('offline: map tile served from the tile cache', tileOffline.ok, tileOffline.error ?? '');
    const forecastOffline = await pageFetch(page, FORECAST_URL);
    check(
      'offline: last forecast served from the cache with x-zamch-cached-at',
      forecastOffline.ok && /^\d+$/.test(forecastOffline.cachedAt ?? ''),
      forecastOffline.error ?? `x-zamch-cached-at: ${forecastOffline.cachedAt}`,
    );
    await context.setOffline(false);

    // 4. Update flow: register, for the same scope, a script that differs
    // only in its version (as a new deploy would).
    const nextVersion = `${manifest.version}n`;
    const nextScript = 'sw.js?check-offline-update=1';
    await context.route(new URL(nextScript, base).href, (route) =>
      route.fulfill({
        status: 200,
        headers: { 'content-type': 'text/javascript', 'cache-control': 'no-cache' },
        body: source.replace(`"version":"${manifest.version}"`, `"version":"${nextVersion}"`),
      }),
    );
    const waiting = await page.evaluate(async (script) => {
      const reg = await navigator.serviceWorker.register(script, { scope: './' });
      const deadline = Date.now() + 30_000;
      while (!reg.waiting && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
      return {
        waiting: Boolean(reg.waiting),
        controllerIsOld: navigator.serviceWorker.controller !== null && reg.active?.state === 'activated',
      };
    }, nextScript);
    check('a new version installs and waits instead of taking over', waiting.waiting && waiting.controllerIsOld);

    const navigated = page.waitForEvent('framenavigated', { timeout: 15_000 }).then(
      () => true,
      () => false,
    );
    const swapped = await page
      .evaluate(
        () =>
          new Promise((resolve) => {
            navigator.serviceWorker.addEventListener('controllerchange', () => resolve(true), { once: true });
            navigator.serviceWorker.getRegistration().then((reg) => reg?.waiting?.postMessage('SKIP_WAITING'));
            setTimeout(() => resolve(false), 15_000);
          }),
      )
      .catch(() => 'reloaded');
    const pageReloaded = swapped === 'reloaded' || (await Promise.race([navigated, sleep(3000).then(() => false)]));
    check('SKIP_WAITING activates the waiting version', swapped === true || swapped === 'reloaded');
    note(
      pageReloaded
        ? 'the page reloaded after the new version took over (registerServiceWorker is wired)'
        : 'the page did not reload itself (registerServiceWorker not wired in this build?)',
    );
    await page.waitForLoadState('load');
    const after = await page.evaluate(() => caches.keys());
    check(
      'the old precache is deleted on activate',
      after.includes(`zamch-precache-${nextVersion}`) && !after.includes(precache),
      after.join(', '),
    );
    if (errors.length) note(`page errors: ${errors.join(' | ')}`);
  } finally {
    await context.close();
    await browser.close();
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

await main();
const failures = results.filter((r) => !r.ok);
console.log(`\n${results.length - failures.length}/${results.length} checks passed`);
process.exit(failures.length ? 1 : 0);
