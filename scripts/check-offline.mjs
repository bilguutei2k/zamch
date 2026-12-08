#!/usr/bin/env node
/**
 * Offline smoke test for the built app and its service worker.
 *
 *   npm run build && npx vite preview --port 5190 --strictPort &
 *   node scripts/check-offline.mjs [--url http://localhost:5190/] [--wait 60] [--headed]
 *
 * Builds nothing: it expects a server for dist/ at --url. Checks, in a real
 * Chromium:
 *   1. the service worker installs, precaches the app shell and controls the
 *      page, and downloads none of the lazy files (road graph, map chunk,
 *      map worker, glyphs) while doing so;
 *   2. the road graph is cached the first time the app loads it;
 *   3. with the network off, a reload still shows the app shell, and the data
 *      files (places, fuel, meta, outline, and the road graph once used)
 *      come from the cache;
 *   4. map tiles and the last Open-Meteo response are served from the cache
 *      offline, the latter marked with x-zamch-cached-at and
 *      x-zamch-fallback; an HTTP 429 is answered from the cache as well; a
 *      cached forecast older than 6 hours is never served;
 *   5. an update waits until the page asks for it (SKIP_WAITING), then takes
 *      over and deletes the old precache;
 *   6. that update also carries a new road graph (as a weekly data rebuild
 *      does): installing it downloads no graph; offline, the old graph is
 *      still served, marked x-zamch-stale; online, the new graph replaces it
 *      the next time it is loaded.
 * Tile and forecast requests made by this script are answered by
 * context.route() so the check does not depend on third-party servers. The
 * browser talks to the app through a small proxy started by this script, so
 * a deploy can be simulated the way it happens: the same sw.js URL starts
 * returning new bytes (and data/graph2.bin.gz a new graph), whichever way the
 * browser fetches it. Exits 1 if any check fails.
 */
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { parseArgs } from 'node:util';
import { gzipSync } from 'node:zlib';
import { launchChromium } from './lib/browser.mjs';

const { values: args } = parseArgs({
  options: {
    url: { type: 'string', default: 'http://localhost:5190/' },
    headed: { type: 'boolean', default: false },
    /** Seconds to wait for the server to come up (CI starts it in the background). */
    wait: { type: 'string', default: '0' },
  },
});
const upstream = new URL(args.url).href.replace(/\/?$/, '/');
/** The proxy's URL for the app; set in main(). */
let base = upstream;

const TILE_URL = 'https://tiles.openfreemap.org/planet/check-offline/0/0/0.pbf';
const FORECAST_URL =
  'https://api.open-meteo.com/v1/forecast?latitude=47.9186&longitude=106.9176&hourly=temperature_2m&timeformat=unixtime&forecast_days=1';
const FORECAST_CACHE = 'zamch-forecast-v1';
const GRAPH = 'data/graph2.bin.gz';

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}
function note(message) {
  console.log(`NOTE  ${message}`);
}
const revisionOf = (bytes) => createHash('sha256').update(bytes).digest('hex').slice(0, 16);
const kb = (b) => `${(b / 1024).toFixed(1)} KB`;
const sizeOf = (list) => list.reduce((s, e) => s + e.size, 0);
/** How the service worker keys one revision of a file: path + ?__zrev=. */
const keyOf = (e) => `/${e.url}?__zrev=${e.revision}`;
const hasKey = (keys, e) => keys.some((k) => k.endsWith(keyOf(e)));
const forecastOk = (route) =>
  route.fulfill({
    status: 200,
    headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' },
    body: JSON.stringify({ hourly: { time: [] } }),
  });

async function readManifest() {
  let res;
  const deadline = Date.now() + Number(args.wait) * 1000;
  for (;;) {
    try {
      res = await fetch(new URL('sw.js', upstream));
      break;
    } catch (err) {
      if (Date.now() < deadline) {
        await sleep(500);
        continue;
      }
      console.error(`No server at ${upstream} (${err.cause?.code ?? err.message}).`);
      console.error('Start one first: npm run build && npx vite preview --port 5190 --strictPort');
      process.exit(2);
    }
  }
  if (!res.ok) {
    console.error(`${upstream}sw.js: HTTP ${res.status}. Is this a production build with the service worker plugin?`);
    process.exit(2);
  }
  const source = await res.text();
  const m = /^self\.__ZAMCH_SW__=(.*);\n/.exec(source);
  if (!m) {
    console.error('sw.js does not start with the precache manifest.');
    process.exit(2);
  }
  return { code: source.slice(m[0].length), manifest: JSON.parse(m[1]) };
}

/**
 * Forwards every request to the app's server, except paths in `overrides`
 * (pathname -> { body, type }), which it answers itself. Returns its base URL.
 */
async function startProxy(overrides) {
  const target = new URL(upstream);
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, target.origin);
    const own = overrides.get(url.pathname);
    if (own) {
      res.writeHead(200, { 'content-type': own.type, 'cache-control': 'no-cache', 'content-length': own.body.length });
      res.end(own.body);
      return;
    }
    try {
      const r = await fetch(url, { headers: { accept: req.headers.accept ?? '*/*' }, redirect: 'manual' });
      const body = Buffer.from(await r.arrayBuffer());
      const headers = {};
      for (const [k, v] of r.headers) {
        if (!['content-encoding', 'content-length', 'transfer-encoding', 'connection', 'keep-alive'].includes(k)) {
          headers[k] = v;
        }
      }
      headers['content-length'] = body.length;
      res.writeHead(r.status, headers);
      res.end(body);
    } catch (err) {
      res.writeHead(502, { 'content-type': 'text/plain' });
      res.end(String(err));
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    url: new URL(target.pathname, `http://127.0.0.1:${port}`).href,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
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
        text: buf.byteLength < 200 ? new TextDecoder().decode(buf) : '',
        cachedAt: r.headers.get('x-zamch-cached-at'),
        fallback: r.headers.get('x-zamch-fallback'),
        stale: r.headers.get('x-zamch-stale'),
      };
    } catch (e) {
      return { ok: false, status: 0, error: String(e) };
    }
  }, url);
}

/** Keys of one cache, as URLs. */
function cacheKeys(page, name) {
  return page.evaluate(async (n) => {
    if (!(await caches.has(n))) return [];
    return (await (await caches.open(n)).keys()).map((r) => r.url);
  }, name);
}

/** Polls until `test(keys of cache)` is true or the time is up. */
async function waitForCache(page, name, test, ms = 15_000) {
  const deadline = Date.now() + ms;
  let keys = [];
  while (Date.now() < deadline) {
    keys = await cacheKeys(page, name).catch(() => []);
    if (test(keys)) return { ok: true, keys };
    await sleep(250);
  }
  return { ok: false, keys };
}

/** Polls the list of cache names until `test` is true or the time is up. */
async function waitForCaches(page, test, ms = 10_000) {
  const deadline = Date.now() + ms;
  let names = [];
  while (Date.now() < deadline) {
    names = await page.evaluate(() => caches.keys()).catch(() => []);
    if (test(names)) return { ok: true, names };
    await sleep(250);
  }
  return { ok: false, names };
}

async function main() {
  const { code, manifest } = await readManifest();
  const overrides = new Map();
  const proxy = await startProxy(overrides);
  base = proxy.url;
  const precache = `zamch-precache-${manifest.version}`;
  const all = [...manifest.shell, ...manifest.data];
  const eager = all.filter((e) => !e.lazy);
  const lazy = all.filter((e) => e.lazy);
  note(`build ${manifest.version}: ${eager.length} files precached on install (${kb(sizeOf(eager))})`);
  note(`cached on first use: ${lazy.map((e) => e.url).join(', ') || 'none'} (${kb(sizeOf(lazy))})`);
  const lazyPaths = new Set(lazy.map((e) => new URL(e.url, base).pathname));
  const graph = manifest.data.find((e) => e.url === GRAPH);

  const browser = await launchChromium({ headless: !args.headed });
  const context = await browser.newContext();

  // Every request the service worker itself makes, with the bytes it
  // received, and the paths the page (or its workers) asked for: a lazy file
  // the page asked for is a first use, not a download on install.
  const swRequests = [];
  const pageRequests = [];
  context.on('request', (r) => {
    if (!r.serviceWorker()) pageRequests.push({ path: new URL(r.url()).pathname, seq: swRequests.length });
  });
  context.on('requestfinished', async (r) => {
    if (!r.serviceWorker()) return;
    const sizes = await r.sizes().catch(() => null);
    swRequests.push({ url: r.url(), bytes: sizes ? sizes.responseBodySize : 0 });
  });
  /** Lazy files the service worker downloaded since swRequests[from] that the page did not ask for since then. */
  const lazyDownloads = (from = 0) => {
    const asked = new Set(pageRequests.filter((p) => p.seq >= from).map((p) => p.path));
    return swRequests
      .slice(from)
      .map((r) => ({ ...r, path: new URL(r.url).pathname }))
      .filter((r) => lazyPaths.has(r.path) && !asked.has(r.path) && r.bytes > 0)
      .map((r) => `${r.path} (${kb(r.bytes)})`);
  };

  try {
    await context.route(TILE_URL, (route) =>
      route.fulfill({
        status: 200,
        headers: { 'access-control-allow-origin': '*', 'content-type': 'application/x-protobuf' },
        body: Buffer.from([0x1a, 0x00]),
      }),
    );
    await context.route(FORECAST_URL, forecastOk);

    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(base, { waitUntil: 'load' });

    // The app registers the worker after the load event, when idle; if it
    // has not within a few seconds (shell not wired yet), register it here.
    const registeredByApp = await page.evaluate(async () => {
      const deadline = Date.now() + 8000;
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

    // 1. Installed, activated, controlling; nothing lazy downloaded.
    const controlled = await page
      .waitForFunction(() => navigator.serviceWorker?.controller?.state === 'activated', null, { timeout: 60_000 })
      .then(() => true)
      .catch(() => false);
    check('service worker controls the page after the first load', controlled);
    if (!controlled) return;

    let keys = await cacheKeys(page, precache);
    const missing = eager.filter((e) => !hasKey(keys, e)).map((e) => e.url);
    check(
      `precache ${precache} holds every shell file`,
      missing.length === 0,
      missing.length ? `missing: ${missing.join(', ')}` : `${keys.length} entries`,
    );
    const installDownloads = lazyDownloads();
    check(
      'install downloads none of the files cached on first use',
      installDownloads.length === 0,
      installDownloads.join(', '),
    );
    const usedEarly = lazy.filter((e) => hasKey(keys, e)).map((e) => e.url);
    if (usedEarly.length) note(`already cached because the page used them: ${usedEarly.join(', ')}`);

    // 2. First use of the road graph caches it.
    if (graph) {
      const g = await pageFetch(page, new URL(GRAPH, base).href);
      const cached = await waitForCache(page, precache, (k) => hasKey(k, graph));
      check(`${GRAPH} is cached the first time it is loaded`, g.ok && cached.ok, `${g.bytes ?? 0} bytes`);
    } else {
      note(`${GRAPH} is not in this build; graph checks skipped`);
    }

    // Prime the runtime caches while online.
    const tileOnline = await pageFetch(page, TILE_URL);
    const forecastOnline = await pageFetch(page, FORECAST_URL);
    check('tile and forecast requests work online', tileOnline.ok && forecastOnline.ok);
    await waitForCache(page, FORECAST_CACHE, (k) => k.length > 0, 5000);
    keys = await cacheKeys(page, precache);
    const availableOffline = new Set(all.filter((e) => hasKey(keys, e)).map((e) => new URL(e.url, base).pathname));
    availableOffline.add(new URL(base).pathname);

    // 3. Offline reload. Drop the routes first: they would answer even offline.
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
          app: document.getElementById('app')?.childElementCount ?? -1,
        }))
      : null;
    check(
      'offline reload shows the app shell',
      Boolean(shell && shell.title && shell.app > 0),
      shell ? `title «${shell.title}», #app children: ${shell.app}` : 'reload failed',
    );
    await sleep(1500);
    // Files of the build the page asked for. A lazy file the app never used
    // online is not expected offline; it is listed as a note instead.
    const ours = failed.map((f) => ({ f, u: new URL(f.split(' ')[0]) })).filter(({ u }) => u.origin === new URL(base).origin);
    const shouldHave = ours.filter(({ u }) => availableOffline.has(u.pathname) || (!lazyPaths.has(u.pathname) && all.some((e) => new URL(e.url, base).pathname === u.pathname)));
    check('offline reload loads every cached file of the build it asks for', shouldHave.length === 0, shouldHave.map((x) => x.f).join('; '));
    const neverUsed = ours.filter(({ u }) => lazyPaths.has(u.pathname) && !availableOffline.has(u.pathname));
    if (neverUsed.length) note(`offline, not yet used online: ${neverUsed.map((x) => x.u.pathname).join(', ')}`);
    page.off('requestfailed', onFailed);

    for (const e of manifest.data) {
      if (e.lazy && !availableOffline.has(new URL(e.url, base).pathname)) {
        note(`offline: ${e.url} not used yet, so not expected offline`);
        continue;
      }
      const r = await pageFetch(page, new URL(e.url, base).href);
      const detail = r.ok ? `${r.bytes} bytes` : (r.error ?? `HTTP ${r.status}`);
      check(`offline: ${e.url} served from the cache`, r.ok && r.bytes > 0, detail);
      if (e.url.endsWith('.gz') && r.ok) {
        const gz = r.head[0] === 0x1f && r.head[1] === 0x8b;
        check(`offline: ${e.url} is the stored gzip bytes`, gz, `first bytes ${r.head.join(' ')}`);
      }
    }
    if (manifest.data.length === 0) note('no data files in this build; data checks skipped');

    // 4. Runtime caches offline.
    const tileOffline = await pageFetch(page, TILE_URL);
    check('offline: map tile served from the tile cache', tileOffline.ok, tileOffline.error ?? '');
    const forecastOffline = await pageFetch(page, FORECAST_URL);
    check(
      'offline: last forecast served from the cache, with x-zamch-cached-at and x-zamch-fallback',
      forecastOffline.ok && /^\d+$/.test(forecastOffline.cachedAt ?? '') && forecastOffline.fallback === 'offline',
      forecastOffline.error ?? `x-zamch-cached-at: ${forecastOffline.cachedAt}, x-zamch-fallback: ${forecastOffline.fallback}`,
    );
    await context.setOffline(false);

    await context.route(FORECAST_URL, (route) =>
      route.fulfill({
        status: 429,
        headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' },
        body: JSON.stringify({ error: true, reason: 'Hourly API request limit exceeded' }),
      }),
    );
    const limited = await pageFetch(page, FORECAST_URL);
    check(
      'HTTP 429: the last forecast is served from the cache instead',
      limited.ok && limited.fallback === 'rate-limited' && /^\d+$/.test(limited.cachedAt ?? ''),
      `status ${limited.status}, x-zamch-fallback: ${limited.fallback}`,
    );
    await context.unroute(FORECAST_URL);

    // Age the stored forecast to 7 hours, then ask for it offline.
    await page.evaluate(async (name) => {
      const c = await caches.open(name);
      for (const req of await c.keys()) {
        const res = await c.match(req);
        const headers = new Headers(res.headers);
        headers.set('x-zamch-cached-at', String(Math.floor(Date.now() / 1000) - 7 * 3600));
        await c.put(req, new Response(await res.arrayBuffer(), { status: res.status, headers }));
      }
    }, FORECAST_CACHE);
    await context.setOffline(true);
    const old = await pageFetch(page, FORECAST_URL);
    check('offline: a forecast cached 7 hours ago is not served', !old.ok, old.error ?? `HTTP ${old.status}`);
    await context.setOffline(false);

    // 5 and 6. A new deploy: new version, new road graph.
    const nextVersion = `${manifest.version}n`;
    const nextGraph = gzipSync(Buffer.from(`ZMCH check-offline graph ${Date.now()}`));
    const nextManifest = structuredClone(manifest);
    nextManifest.version = nextVersion;
    const nextGraphEntry = nextManifest.data.find((e) => e.url === GRAPH);
    if (nextGraphEntry) {
      nextGraphEntry.revision = revisionOf(nextGraph);
      nextGraphEntry.size = nextGraph.byteLength;
      delete nextGraphEntry.alt;
    }
    // The deploy: sw.js now returns the new version.
    overrides.set(new URL('sw.js', base).pathname, {
      type: 'text/javascript',
      body: Buffer.from(`self.__ZAMCH_SW__=${JSON.stringify(nextManifest)};\n${code}`),
    });
    const beforeUpdate = swRequests.length;
    const waiting = await page.evaluate(async () => {
      const reg = await navigator.serviceWorker.getRegistration();
      await reg.update();
      const deadline = Date.now() + 30_000;
      while (!reg.waiting && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
      return {
        waiting: Boolean(reg.waiting),
        controllerIsOld: navigator.serviceWorker.controller !== null && reg.active?.state === 'activated',
      };
    });
    check('a new version installs and waits instead of taking over', waiting.waiting && waiting.controllerIsOld);
    const updateDownloads = lazyDownloads(beforeUpdate);
    check(
      'installing the update downloads none of the files cached on first use (not even the new graph)',
      updateDownloads.length === 0,
      updateDownloads.join(', '),
    );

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
    const nextPrecache = `zamch-precache-${nextVersion}`;
    const cleaned = await waitForCaches(page, (k) => k.includes(nextPrecache) && !k.includes(precache));
    check('the old precache is deleted on activate', cleaned.ok, cleaned.names.join(', '));

    if (graph && nextGraphEntry) {
      const nextKeys = await cacheKeys(page, nextPrecache);
      check(
        'the update keeps the old road graph until the new one is loaded',
        hasKey(nextKeys, graph) && !hasKey(nextKeys, nextGraphEntry),
      );
      await context.setOffline(true);
      const stale = await pageFetch(page, new URL(GRAPH, base).href);
      check(
        'offline after the update: the old road graph is served, marked x-zamch-stale',
        stale.ok && stale.stale === graph.revision && stale.bytes === graph.size,
        stale.error ?? `${stale.bytes} bytes, x-zamch-stale: ${stale.stale}`,
      );
      await context.setOffline(false);

      overrides.set(new URL(GRAPH, base).pathname, { type: 'application/gzip', body: nextGraph });
      const fresh = await pageFetch(page, new URL(GRAPH, base).href);
      const replaced = await waitForCache(
        page,
        nextPrecache,
        (k) => hasKey(k, nextGraphEntry) && !hasKey(k, graph),
      );
      check(
        'online, the new road graph replaces the old one the next time it is loaded',
        fresh.ok && fresh.bytes === nextGraph.byteLength && !fresh.stale && replaced.ok,
        `${fresh.bytes ?? 0} bytes`,
      );
    }
    if (errors.length) note(`page errors: ${errors.join(' | ')}`);
  } finally {
    await context.close();
    await browser.close();
    await proxy.close();
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

await main();
const failures = results.filter((r) => !r.ok);
console.log(`\n${results.length - failures.length}/${results.length} checks passed`);
process.exit(failures.length ? 1 : 0);
