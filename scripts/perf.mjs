#!/usr/bin/env node
/**
 * Load performance of the built app on an emulated low-end Android phone.
 *
 *   npm run build && npx vite preview --port 5190 --strictPort &
 *   node scripts/perf.mjs [--url http://localhost:5190/] [--cpu 6] [--down 1.6] [--up 0.75]
 *                         [--rtt 150] [--map-chunk 'maplibre|engine'] [--runs 1] [--json out.json]
 *                         [--scenarios planner,first-visit,first-visit-2g]
 *
 * Builds nothing; expects the app at --url. Scenarios:
 *
 * planner — a fresh browser context (empty cache, service worker blocked so
 * it cannot compete for bandwidth) with CPU throttling and a slow network
 * (Chrome DevTools Protocol) loads the planner and reports:
 *
 *   - first contentful paint;
 *   - when the «Хаанаас» combobox is on screen and enabled, and how long
 *     after typing «мөр» the first suggestion appears;
 *   - JavaScript transferred before the map chunk is requested, and its
 *     gzip size (the budget);
 *   - everything transferred until the network goes quiet;
 *   - the road graph download and decode (first plan, Улаанбаатар → Мөрөн);
 *   - a long route (Улаанбаатар → Өлгий) once the graph is loaded, timed
 *     between the routing worker's request and response.
 *
 * Chrome cannot CPU-throttle Web Workers ("only supported for pages"), so
 * worker timings are measured at host speed; the table also shows them
 * multiplied by the CPU factor as an estimate for the phone.
 *
 * first-visit — what a first visit costs someone who opens the planner and
 * touches nothing: a fresh context with the service worker allowed, until
 * the worker controls the page and the network has been quiet for 3 s.
 * Counts every byte received from our origin and from third parties (map
 * tiles, the forecast API), by the page, its workers and the service worker
 * (its install included); a page request the service worker answered is
 * counted once, at the service worker's own request if it made one. The
 * slow network applies to the page; Chrome does not throttle the service
 * worker's own requests, so its timing is not meaningful, only its bytes.
 *
 * first-visit-2g — the same with a 1500 ms round trip, which Chrome reports
 * to the page and the service worker as navigator.connection.effectiveType
 * '2g': the service worker then installs from the HTTP cache only and
 * downloads nothing for offline use (data saver does the same; Chrome has
 * no way to emulate data saver).
 *
 * Open-Meteo requests are answered from scripts/lib/meteo-cache.mjs (real
 * responses kept on disk, the API asked only for one not yet kept), so runs
 * do not spend the per-IP quota; their bytes then reach the page without
 * the network throttling. --no-meteo-cache asks the API every time.
 *
 * Exits 1 when FCP > --budget-fcp ms (3000), the initial JS is over
 * --budget-js KB gzip (80), or a first visit transfers more than
 * --budget-first-visit KB (700).
 */
import { gzipSync } from 'node:zlib';
import { writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { launchChromium } from './lib/browser.mjs';
import { useMeteoCache } from './lib/meteo-cache.mjs';

const { values: args } = parseArgs({
  options: {
    url: { type: 'string', default: 'http://localhost:5190/' },
    cpu: { type: 'string', default: '6' },
    down: { type: 'string', default: '1.6' },
    up: { type: 'string', default: '0.75' },
    rtt: { type: 'string', default: '150' },
    'map-chunk': { type: 'string', default: 'maplibre|engine' },
    runs: { type: 'string', default: '1' },
    'budget-fcp': { type: 'string', default: '3000' },
    'budget-js': { type: 'string', default: '80' },
    'budget-first-visit': { type: 'string', default: '700' },
    scenarios: { type: 'string', default: 'planner,first-visit,first-visit-2g' },
    json: { type: 'string' },
    headed: { type: 'boolean', default: false },
    'no-meteo-cache': { type: 'boolean', default: false },
  },
});

const BASE = new URL(args.url).href.replace(/\/?$/, '/');
const CPU = Number(args.cpu);
const NET = {
  offline: false,
  latency: Number(args.rtt),
  downloadThroughput: (Number(args.down) * 1e6) / 8,
  uploadThroughput: (Number(args.up) * 1e6) / 8,
};
const MAP_CHUNK = new RegExp(args['map-chunk'], 'i');
const BUDGET_FCP = Number(args['budget-fcp']);
const BUDGET_JS_KB = Number(args['budget-js']);
const BUDGET_FIRST_VISIT_KB = Number(args['budget-first-visit']);
const SCENARIOS = new Set(args.scenarios.split(',').map((x) => x.trim()));
const PHONE = {
  viewport: { width: 360, height: 780 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
  locale: 'mn-MN',
  timezoneId: 'Asia/Ulaanbaatar',
};

/** Fallbacks if data/places.json cannot be read (OSM nodes of the aimag centres). */
const UB = { lat: 47.9186, lon: 106.9176 };
const FALLBACK = { Мөрөн: { lat: 49.62848, lon: 100.17456 }, Өлгий: { lat: 48.96816, lon: 89.9621 } };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const coord = (p) => `${p.lat},${p.lon}`;
const kb = (b) => (b == null ? '—' : `${(b / 1024).toFixed(1)} KB`);
const ms = (t) => (t == null ? '—' : `${Math.round(t)} ms`);
const median = (xs) => {
  const v = xs.filter((x) => typeof x === 'number').toSorted((a, b) => a - b);
  return v.length ? v[Math.floor((v.length - 1) / 2)] : null;
};

/**
 * Runs in the page before any app code: records when the «Хаанаас» combobox
 * becomes usable and when the first suggestion appears, and timestamps the
 * messages exchanged with Web Workers (the routing worker's protocol has
 * `type` and `id` on every message).
 */
function instrument() {
  const perf = { workers: [], inputReady: null, firstOption: null };
  Object.defineProperty(window, 'zamchPerf', { value: perf });

  // Runs in the page: helpers must live inside this function.
  // oxlint-disable-next-line unicorn/consistent-function-scoping
  const labelOf = (el) => {
    const parts = [el.getAttribute('aria-label') ?? ''];
    for (const id of (el.getAttribute('aria-labelledby') ?? '').split(/\s+/)) {
      if (id) parts.push(document.getElementById(id)?.textContent ?? '');
    }
    for (const l of el.labels ?? []) parts.push(l.textContent ?? '');
    return parts.join(' ');
  };
  const check = () => {
    if (perf.inputReady === null) {
      for (const el of document.querySelectorAll('[role=combobox], input')) {
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.height > 0 && !el.disabled && el.getAttribute('aria-disabled') !== 'true') {
          if (labelOf(el).includes('Хаанаас')) {
            perf.inputReady = performance.now();
            break;
          }
        }
      }
    }
    if (perf.firstOption === null) {
      for (const el of document.querySelectorAll('[role=option]')) {
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) {
          perf.firstOption = performance.now();
          break;
        }
      }
    }
  };
  new MutationObserver(check).observe(document, { subtree: true, childList: true, attributes: true });

  const Native = window.Worker;
  window.Worker = class extends Native {
    constructor(...a) {
      super(...a);
      this.addEventListener('message', (e) => {
        const d = e.data;
        if (d && typeof d === 'object' && 'type' in d) {
          perf.workers.push({
            dir: 'in',
            type: d.type,
            id: d.id,
            t: performance.now(),
            ok: d.result?.ok,
            distanceM: d.result?.route?.distanceM,
          });
        }
      });
    }
    postMessage(msg, ...rest) {
      if (msg && typeof msg === 'object' && 'type' in msg) {
        perf.workers.push({ dir: 'out', type: msg.type, id: msg.id, t: performance.now() });
      }
      return super.postMessage(msg, ...rest);
    }
  };
}

async function findPlaces() {
  const out = { ...FALLBACK };
  try {
    const res = await fetch(new URL('data/places.json', BASE));
    const { places } = await res.json();
    for (const name of Object.keys(FALLBACK)) {
      const p = places.find((x) => x.name === name && x.kind === 'aimag');
      if (p) out[name] = { lat: p.lat, lon: p.lon };
    }
  } catch {
    console.warn('data/places.json not readable; using built-in coordinates');
  }
  return out;
}

/** Waits until a worker message matching `pred` arrives after index `from`. */
async function waitWorker(page, from, pred, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const msgs = await page.evaluate(() => window.zamchPerf.workers).catch(() => []);
    const hit = msgs.slice(from).find((m) => pred(m));
    if (hit) return { hit, msgs };
    await sleep(200);
  }
  return { hit: null, msgs: await page.evaluate(() => window.zamchPerf.workers).catch(() => []) };
}

/** request→response time of the last worker message pair of this type. */
function pairTime(msgs, outType, inType) {
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    if (m.dir !== 'in' || m.type !== inType) continue;
    const req = msgs.findLast((x, j) => j < i && x.dir === 'out' && x.type === outType && (m.id === undefined || x.id === m.id));
    if (req) return { ms: m.t - req.t, msg: m };
  }
  return null;
}

/** Coarse category of a request for the transfer breakdown. */
function kindOf(r) {
  const u = new URL(r.url);
  if (u.hostname === 'tiles.openfreemap.org') return 'map tiles, glyphs, style';
  if (u.hostname === 'api.open-meteo.com') return 'forecast';
  if (/\/data\/graph\d*\.bin\.gz$/.test(u.pathname)) return 'road graph';
  if (/\/data\//.test(u.pathname)) return 'places, fuel, meta';
  if (/\.m?js$/.test(u.pathname)) return 'JavaScript';
  if (u.pathname.endsWith('.css')) return 'CSS';
  if (/\.(woff2?|pbf)$/.test(u.pathname)) return 'fonts and glyphs';
  if (r.type === 'document') return 'HTML';
  return 'other';
}

async function gzipSizeOf(url) {
  try {
    const res = await fetch(url);
    return gzipSync(Buffer.from(await res.arrayBuffer()), { level: 9 }).byteLength;
  } catch {
    return null;
  }
}

async function run(browser, places, runIndex) {
  const context = await browser.newContext({ ...PHONE, serviceWorkers: 'block' });
  if (!args['no-meteo-cache']) await useMeteoCache(context);
  await context.addInitScript(instrument);
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: false });
  await cdp.send('Network.emulateNetworkConditions', NET);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU });

  // Every request (page and workers) with its transferred size.
  const requests = [];
  const t0 = Date.now();
  page.on('request', (r) => requests.push({ req: r, url: r.url(), type: r.resourceType(), at: Date.now() - t0 }));
  const net = { inflight: 0, lastActivity: Date.now() };
  page.on('request', () => {
    net.inflight++;
    net.lastActivity = Date.now();
  });
  const done = () => {
    net.inflight = Math.max(0, net.inflight - 1);
    net.lastActivity = Date.now();
  };
  page.on('requestfinished', done);
  page.on('requestfailed', done);
  const quiet = async (capMs) => {
    const deadline = Date.now() + capMs;
    while (Date.now() < deadline) {
      if (net.inflight === 0 && Date.now() - net.lastActivity > 1500) return;
      await sleep(200);
    }
  };

  const result = { run: runIndex + 1 };
  try {
    await page.goto(`${BASE}#/`, { waitUntil: 'load', timeout: 120_000 });
    result.loadEvent = await page.evaluate(() => performance.getEntriesByType('navigation')[0]?.loadEventEnd ?? null);
    result.fcp = await page
      .waitForFunction(() => performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? null, null, {
        timeout: 30_000,
      })
      .then((h) => h.jsonValue())
      .catch(() => null);
    result.inputReady = await page
      .waitForFunction(() => window.zamchPerf.inputReady, null, { timeout: 30_000 })
      .then((h) => h.jsonValue())
      .catch(() => null);

    // Suggestions: type into the field, time until the first option.
    if (result.inputReady !== null) {
      const from = page.getByRole('combobox', { name: 'Хаанаас' }).first();
      await from.click().catch(() => undefined);
      const typedAt = await page.evaluate(() => {
        window.zamchPerf.firstOption = null;
        return performance.now();
      });
      await from.pressSequentially('мөр', { delay: 50 }).catch(() => undefined);
      const first = await page
        .waitForFunction(() => window.zamchPerf.firstOption, null, { timeout: 30_000 })
        .then((h) => h.jsonValue())
        .catch(() => null);
      result.suggestAfterTyping = first === null ? null : first - typedAt;
      await page.keyboard.press('Escape').catch(() => undefined);
    }

    await quiet(30_000);
    const finished = await Promise.all(
      requests.map(async (r) => {
        const sizes = await r.req.sizes().catch(() => null);
        return { ...r, bytes: sizes ? Math.max(0, sizes.responseBodySize) + sizes.responseHeadersSize : 0 };
      }),
    );
    const js = finished.filter((r) => r.type === 'script' || /\.m?js(\?|$)/.test(r.url));
    const map = js.find((r) => MAP_CHUNK.test(r.url.split('/').pop() ?? '') && !/worker/i.test(r.url));
    const initial = map ? js.filter((r) => r.at < map.at) : js;
    result.mapChunk = map ? map.url.split('/').pop() : null;
    result.initialJs = initial.map((r) => r.url.split('/').pop());
    result.initialJsTransferred = initial.reduce((s, r) => s + r.bytes, 0);
    const gz = await Promise.all(initial.map((r) => gzipSizeOf(r.url)));
    result.initialJsGzip = gz.every((x) => x !== null) ? gz.reduce((s, x) => s + x, 0) : null;
    result.totalTransferred = finished.reduce((s, r) => s + r.bytes, 0);
    result.requests = finished.length;
    result.byKind = {};
    for (const r of finished) {
      const k = kindOf(r);
      result.byKind[k] = (result.byKind[k] ?? 0) + r.bytes;
    }

    // First plan: downloads and decodes the road graph, then routes.
    let mark = (await page.evaluate(() => window.zamchPerf.workers.length)) ?? 0;
    await page.evaluate((h) => (location.hash = h), `#/?a=${coord(UB)}&b=${coord(places['Мөрөн'])}`);
    let w = await waitWorker(page, mark, (m) => m.dir === 'in' && m.type === 'route', 180_000);
    const load = pairTime(w.msgs, 'load', 'loaded');
    result.graphLoad = load?.ms ?? null;
    const first = pairTime(w.msgs, 'route', 'route');
    result.firstRoute = first?.ms ?? null;
    result.firstRouteKm = first?.msg?.distanceM ? first.msg.distanceM / 1000 : null;

    // Long route with the graph already loaded.
    await quiet(20_000);
    mark = await page.evaluate(() => window.zamchPerf.workers.length);
    await page.evaluate((h) => (location.hash = h), `#/?a=${coord(UB)}&b=${coord(places['Өлгий'])}`);
    w = await waitWorker(page, mark, (m) => m.dir === 'in' && m.type === 'route', 120_000);
    const long = pairTime(w.msgs.slice(mark), 'route', 'route');
    result.longRoute = long?.ms ?? null;
    result.longRouteKm = long?.msg?.distanceM ? long.msg.distanceM / 1000 : null;
    result.longRouteOk = long?.msg?.ok ?? null;
  } catch (err) {
    result.error = err.message.split('\n')[0];
  } finally {
    await context.close();
  }
  return result;
}

/**
 * A first visit with the service worker allowed and no interaction. Returns
 * bytes by origin and kind, and whether the worker took control.
 */
async function firstVisit(browser, conditions = NET) {
  const context = await browser.newContext({ ...PHONE, serviceWorkers: 'allow' });
  if (!args['no-meteo-cache']) await useMeteoCache(context);
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', conditions);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU });

  const net = { inflight: 0, lastActivity: Date.now() };
  const pending = [];
  const items = [];
  const pageAsked = new Set();
  context.on('request', (r) => {
    net.inflight++;
    net.lastActivity = Date.now();
    if (!r.serviceWorker()) pageAsked.add(r.url().split('#')[0]);
  });
  const settle = (r, failed) => {
    net.inflight = Math.max(0, net.inflight - 1);
    net.lastActivity = Date.now();
    pending.push(
      (async () => {
        const res = failed ? null : await r.response().catch(() => null);
        // Answered by the service worker: its own request (if any) is what crossed the network.
        if (res?.fromServiceWorker()) return;
        const sizes = failed ? null : await r.sizes().catch(() => null);
        const bytes = sizes ? Math.max(0, sizes.responseBodySize) + sizes.responseHeadersSize : 0;
        items.push({ url: r.url(), type: r.resourceType(), bytes, sw: Boolean(r.serviceWorker()), failed });
      })(),
    );
  };
  context.on('requestfinished', (r) => settle(r, false));
  context.on('requestfailed', (r) => settle(r, true));
  const quiet = async (capMs) => {
    const deadline = Date.now() + capMs;
    while (Date.now() < deadline) {
      if (net.inflight === 0 && Date.now() - net.lastActivity > 3000) return true;
      await sleep(250);
    }
    return false;
  };

  const result = {};
  try {
    await page.goto(`${BASE}#/`, { waitUntil: 'load', timeout: 120_000 });
    result.controlled = await page
      .waitForFunction(() => navigator.serviceWorker?.controller?.state === 'activated', null, { timeout: 120_000 })
      .then(() => true)
      .catch(() => false);
    result.quiet = await quiet(60_000);
    await Promise.all(pending);
    const origin = new URL(BASE).origin;
    result.ours = 0;
    result.thirdParty = 0;
    result.byKind = {};
    result.byServiceWorker = 0;
    for (const r of items) {
      const own = new URL(r.url).origin === origin;
      if (own) result.ours += r.bytes;
      else result.thirdParty += r.bytes;
      if (r.sw) result.byServiceWorker += r.bytes;
      const k = `${own ? '' : 'third party: '}${kindOf(r)}`;
      result.byKind[k] = (result.byKind[k] ?? 0) + r.bytes;
    }
    result.total = result.ours + result.thirdParty;
    // What the service worker fetched that the page never asked for: the
    // shell files it keeps for offline use.
    const ahead = items.filter((r) => r.sw && r.bytes > 0 && !pageAsked.has(r.url.split('#')[0]));
    result.aheadOfUse = ahead.reduce((n, r) => n + r.bytes, 0);
    result.aheadOfUseFiles = ahead.map((r) => r.url.replace(origin, ''));
    result.effectiveType = await page.evaluate(() => navigator.connection?.effectiveType ?? null).catch(() => null);
    result.requests = items.length;
    result.largest = items
      .toSorted((a, b) => b.bytes - a.bytes)
      .slice(0, 8)
      .map((r) => ({ url: r.url.replace(origin, ''), bytes: r.bytes, sw: r.sw }));
  } catch (err) {
    result.error = err.message.split('\n')[0];
  } finally {
    await context.close();
  }
  return result;
}

function printFirstVisit(label, r) {
  console.log(`\n${label}: opens #/ and touches nothing (service worker allowed)\n`);
  if (r.error) {
    console.log(`error: ${r.error}`);
    return;
  }
  const rows = [
    ['Total transferred', kb(r.total), `budget ${BUDGET_FIRST_VISIT_KB} KB, ${r.requests} requests`],
    ['  from our origin', kb(r.ours), ''],
    ['  from third parties', kb(r.thirdParty), 'map tiles, forecast API'],
    ['  by the service worker itself', kb(r.byServiceWorker), 'install and first-use caching'],
    ['  for offline use, never asked for', kb(r.aheadOfUse), `${r.aheadOfUseFiles.length} files`],
  ];
  const w0 = Math.max(...rows.map((x) => x[0].length));
  for (const [a, b, c] of rows) console.log(`${a.padEnd(w0)}  ${b.padStart(10)}  ${c}`);
  if (r.effectiveType) console.log(`navigator.connection.effectiveType: ${r.effectiveType}`);
  if (r.aheadOfUseFiles.length) console.log(`kept for offline use: ${r.aheadOfUseFiles.join(', ')}`);
  if (!r.controlled) console.log('the service worker did not take control within 120 s');
  if (!r.quiet) console.log('the network did not go quiet within 60 s; the total may be incomplete');
  console.log('\nBy kind:');
  for (const [k, v] of Object.entries(r.byKind).toSorted((a, b) => b[1] - a[1])) {
    console.log(`  ${k.padEnd(40)} ${kb(v).padStart(10)}`);
  }
  console.log('\nLargest:');
  for (const x of r.largest) console.log(`  ${kb(x.bytes).padStart(10)}  ${x.url}${x.sw ? '  (service worker)' : ''}`);
}

function printTable(results) {
  const pick = (k) => median(results.map((r) => r[k]));
  const r0 = results[0];
  const est = (v) => (v == null ? '—' : `${ms(v)} (≈ ${ms(v * CPU)} at ${CPU}×)`);
  const rows = [
    ['First contentful paint', ms(pick('fcp')), `budget ${BUDGET_FCP} ms`],
    ['Load event', ms(pick('loadEvent')), ''],
    ['«Хаанаас» usable', ms(pick('inputReady')), 'combobox visible and enabled'],
    ['First suggestion after typing «мөр»', ms(pick('suggestAfterTyping')), ''],
    [
      'JS before the map chunk (transferred)',
      kb(pick('initialJsTransferred')),
      r0.mapChunk ? `map chunk: ${r0.mapChunk}` : 'map chunk not seen',
    ],
    ['JS before the map chunk (gzip -9)', kb(pick('initialJsGzip')), `budget ${BUDGET_JS_KB} KB`],
    ['Total transferred, planner load', kb(pick('totalTransferred')), `${pick('requests') ?? '—'} requests`],
    ['Road graph download + decode', ms(pick('graphLoad')), 'worker load → loaded'],
    [
      'First route (Улаанбаатар → Мөрөн)',
      est(pick('firstRoute')),
      r0.firstRouteKm ? `${Math.round(r0.firstRouteKm)} km` : '',
    ],
    [
      'Long route, graph loaded (→ Өлгий)',
      est(pick('longRoute')),
      r0.longRouteKm ? `${Math.round(r0.longRouteKm)} km` : r0.longRouteOk === false ? 'no route' : '',
    ],
  ];
  const w0 = Math.max(...rows.map((r) => r[0].length));
  const w1 = Math.max(...rows.map((r) => r[1].length));
  console.log(
    `\nLow-end Android: CPU ${CPU}× slower, ${args.down} Mbps down / ${args.up} Mbps up, ${args.rtt} ms RTT, ` +
      `${results.length} run(s), median\n`,
  );
  for (const [a, b, c] of rows) console.log(`${a.padEnd(w0)}  ${b.padStart(w1)}  ${c}`);
  if (r0.byKind) {
    console.log('\nTransferred during the planner load (run 1):');
    for (const [k, v] of Object.entries(r0.byKind).toSorted((a, b) => b[1] - a[1])) {
      console.log(`  ${k.padEnd(26)} ${kb(v).padStart(10)}`);
    }
  }
  if (r0.initialJs?.length) console.log(`\nInitial JS: ${r0.initialJs.join(', ')}`);
  for (const r of results) if (r.error) console.log(`run ${r.run} error: ${r.error}`);
}

async function main() {
  try {
    const res = await fetch(BASE);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
  } catch (err) {
    console.error(`No app at ${BASE} (${err.cause?.code ?? err.message}). This script starts nothing:`);
    console.error('  npm run build && npx vite preview --port 5190 --strictPort');
    process.exit(2);
  }
  const places = await findPlaces();
  const results = [];
  const visits = {};
  const browser = await launchChromium({ headless: !args.headed });
  try {
    if (SCENARIOS.has('planner')) {
      for (let i = 0; i < Math.max(1, Number(args.runs)); i++) results.push(await run(browser, places, i));
    }
    if (SCENARIOS.has('first-visit')) visits['first-visit'] = await firstVisit(browser);
    if (SCENARIOS.has('first-visit-2g')) visits['first-visit-2g'] = await firstVisit(browser, { ...NET, latency: 1500 });
  } finally {
    await browser.close();
  }
  if (results.length) printTable(results);
  if (visits['first-visit']) printFirstVisit('First visit', visits['first-visit']);
  if (visits['first-visit-2g']) {
    printFirstVisit('First visit on 2G (1500 ms round trip; install from the HTTP cache only)', visits['first-visit-2g']);
  }
  if (args.json) await writeFile(args.json, `${JSON.stringify({ planner: results, ...visits }, null, 2)}\n`);

  const failures = [];
  if (results.length) {
    const fcp = median(results.map((r) => r.fcp));
    const js = median(results.map((r) => r.initialJsGzip));
    if (fcp === null) failures.push('no first contentful paint recorded');
    else if (fcp > BUDGET_FCP) failures.push(`FCP ${Math.round(fcp)} ms > ${BUDGET_FCP} ms`);
    if (js === null) failures.push('initial JS size unknown');
    else if (js / 1024 > BUDGET_JS_KB) failures.push(`initial JS ${kb(js)} gzip > ${BUDGET_JS_KB} KB`);
  }
  for (const [name, v] of Object.entries(visits)) {
    if (v.error || typeof v.total !== 'number') failures.push(`${name}: ${v.error ?? 'no result'}`);
    else if (v.total / 1024 > BUDGET_FIRST_VISIT_KB) {
      failures.push(`${name}: ${kb(v.total)} transferred > ${BUDGET_FIRST_VISIT_KB} KB`);
    }
  }
  if (failures.length) {
    console.log(`\nOVER BUDGET: ${failures.join('; ')}`);
    process.exit(1);
  }
  console.log('\nWithin budget.');
}

await main();
