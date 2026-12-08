#!/usr/bin/env node
/**
 * Screenshots of every screen and state of the built app, for review.
 *
 *   npm run build
 *   npx vite preview --port 5190 --strictPort     # in another terminal
 *   node scripts/shots.mjs [--url http://localhost:5190/] [--out shots/]
 *                          [--only home,plan-ub-moron] [--device phone|desktop]
 *                          [--theme light|dark] [--jobs 1] [--list] [--no-meteo-cache]
 *
 * Builds nothing and starts no server: it expects the app at --url (default
 * http://localhost:5190/). Each state is reached through the URL hash or the
 * way a person gets there (typing, the theme menu); network conditions
 * (failures, offline, a slow or stalled download, a rate limit) are
 * simulated with context.route() / setOffline(), and the passing of time
 * with the page clock, never by faking app data. Elements are found by role
 * and accessible name, so the layout can change without breaking the script.
 *
 * Devices: phone 360×780 @2x (touch, mobile) and desktop 1440×900, each in
 * light and dark (prefers-color-scheme). Phone shots come as viewport and
 * full-page variants. A missing element is logged and the run continues.
 * Writes <out>/index.json listing every file with notes and failures.
 */
import { createServer } from 'node:http';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { launchChromium } from './lib/browser.mjs';
import { useMeteoCache } from './lib/meteo-cache.mjs';

const { values: args } = parseArgs({
  options: {
    url: { type: 'string', default: 'http://localhost:5190/' },
    out: { type: 'string', default: 'shots/' },
    only: { type: 'string' },
    device: { type: 'string' },
    theme: { type: 'string' },
    // States run one at a time by default: several pages drawing WebGL in
    // software at once slow each other down and make captures flaky.
    jobs: { type: 'string', default: '1' },
    headed: { type: 'boolean', default: false },
    list: { type: 'boolean', default: false },
    // Ask Open-Meteo afresh for every variant instead of reusing real responses
    // already fetched in this run (scripts/lib/meteo-cache.mjs).
    'no-meteo-cache': { type: 'boolean', default: false },
  },
});

const BASE = new URL(args.url).href.replace(/\/?$/, '/');
const OUT = path.resolve(args.out);

/** Улаанбаатар (Сүхбаатарын талбай), as given in the brief. */
const UB = { lat: 47.9186, lon: 106.9176 };
/**
 * Places the plans go to, looked up by name (and kind) in the app's own
 * data/places.json so a plan uses the place the app knows. The coordinates
 * (their OSM nodes) are used only if that file cannot be read.
 */
const PLACES = {
  moron: { name: 'Мөрөн', kind: 'aimag', fallback: { lat: 49.62848, lon: 100.17456 } },
  olgii: { name: 'Өлгий', kind: 'aimag', fallback: { lat: 48.96816, lon: 89.9621 } },
  // Two quarters of Улаанбаатар, about 8 km apart across the city centre.
  khoroolol1: { name: '1-р хороолол', kind: 'district', fallback: { lat: 47.91444, lon: 106.84248 } },
  zaisan: { name: 'Зайсан', kind: 'district', fallback: { lat: 47.88302, lon: 106.91262 } },
  // A lake whose nearest road is about 16 km away: the route ends short of it.
  khovsgolLake: { name: 'Хөвсгөл нуур', kind: 'lake', fallback: { lat: 51.08105, lon: 100.47722 } },
};

const DEVICES = {
  phone: { viewport: { width: 360, height: 780 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  desktop: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, isMobile: false, hasTouch: false },
};
const THEMES = ['light', 'dark'];

const PLAN_TIMEOUT_MS = 60_000;
const QUIET_CAP_MS = 15_000;
const STABLE_MS = 8000;
/** Tallest full-page capture, in device pixels, attempted at 2×. */
const MAX_CAPTURE_PX = 10_000;

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

const coord = (p) => (p.id ? p.id : `${p.lat},${p.lon}`);
const planOf = (a, b) => `#/?a=${coord(a)}&b=${coord(b)}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const TRANSLIT = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'yo', ж: 'j', з: 'z', и: 'i', й: 'i', к: 'k',
  л: 'l', м: 'm', н: 'n', о: 'o', ө: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ү: 'u', ф: 'f',
  х: 'kh', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sh', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
};
function slug(text) {
  return (
    [...text.toLowerCase()]
      .map((c) => TRANSLIT[c] ?? c)
      .join('')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 40) || 'section'
  );
}

async function serverReachable() {
  try {
    const res = await fetch(BASE);
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Every place in PLACES from the app's own places file. Aimag centres are
 * used by coordinates (as the original plans were); other places by their
 * id, the way a person picks them from the suggestions.
 */
async function findPlaces(log) {
  let list = null;
  try {
    const res = await fetch(new URL('data/places.json', BASE));
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    list = (await res.json()).places;
  } catch (err) {
    log(`data/places.json unavailable (${err.message}); using known coordinates`);
  }
  const out = {};
  for (const [key, want] of Object.entries(PLACES)) {
    const hit =
      list?.find((p) => p.name === want.name && p.kind === want.kind) ?? list?.find((p) => p.name === want.name);
    if (!hit) {
      if (list) log(`${want.name} not found in data/places.json; using its known coordinates`);
      out[key] = want.fallback;
    } else {
      out[key] = want.kind === 'aimag' ? { lat: hit.lat, lon: hit.lon } : { id: hit.id };
    }
  }
  return out;
}

/** Waits until no request has been in flight for `quietMs`, at most `capMs`. */
async function networkQuiet(tracker, quietMs = 700, capMs = QUIET_CAP_MS) {
  const deadline = Date.now() + capMs;
  while (Date.now() < deadline) {
    if (tracker.inflight === 0 && Date.now() - tracker.lastChange >= quietMs) return true;
    await sleep(100);
  }
  return false;
}

function trackRequests(context) {
  const tracker = { inflight: 0, lastChange: Date.now() };
  const pending = new Set();
  const start = (r) => {
    pending.add(r);
    tracker.inflight = pending.size;
    tracker.lastChange = Date.now();
  };
  const end = (r) => {
    if (!pending.delete(r)) return;
    tracker.inflight = pending.size;
    tracker.lastChange = Date.now();
  };
  context.on('request', start);
  context.on('requestfinished', end);
  context.on('requestfailed', end);
  return tracker;
}

/** Visible-state summary used to decide whether a plan has finished. */
function planState(page) {
  return page.evaluate(() => {
    // Runs in the page, so it cannot live at module scope.
    // oxlint-disable-next-line unicorn/consistent-function-scoping
    const visible = (el) => {
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none';
    };
    const busy = [...document.querySelectorAll('[role=progressbar], progress, [aria-busy=true]')].some(visible);
    const alert = [...document.querySelectorAll('[role=alert]')].some((el) => visible(el) && el.textContent.trim());
    const text = document.body.innerText;
    let hash = 2166136261;
    for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
    return {
      busy,
      alert,
      hasDistance: /\d\s?км/.test(text),
      h2: document.querySelectorAll('h2').length,
      sig: `${text.length}:${hash >>> 0}`,
    };
  });
}

/**
 * Waits until the plan shows a distance or an alert with nothing busy, or,
 * failing that, until nothing busy is on screen and the page text has not
 * changed for STABLE_MS (an error or empty state without role=alert).
 */
async function waitForPlan(page, notes) {
  const started = Date.now();
  const deadline = started + PLAN_TIMEOUT_MS;
  let s;
  let sig = '';
  let stableSince = Date.now();
  while (Date.now() < deadline) {
    s = await planState(page).catch(() => null);
    if (s && !s.busy && (s.hasDistance || s.alert)) {
      if (s.alert) notes.push('an alert is shown');
      return true;
    }
    if (s && s.sig !== sig) {
      sig = s.sig;
      stableSince = Date.now();
    }
    if (s && !s.busy && Date.now() - stableSince > STABLE_MS) {
      notes.push(`no route result; page unchanged for ${STABLE_MS / 1000} s`);
      return false;
    }
    await sleep(250);
  }
  notes.push(`plan did not settle within ${PLAN_TIMEOUT_MS / 1000} s (${JSON.stringify(s)})`);
  return false;
}

async function waitForShell(page, notes) {
  try {
    await page.waitForFunction(() => (document.getElementById('app')?.childElementCount ?? 0) > 0, null, {
      timeout: 15_000,
    });
  } catch {
    notes.push('#app stayed empty');
  }
  await page.evaluate(() => document.fonts?.ready).catch(() => undefined);
}

/**
 * Serves the real road graph slowly (about 40 s for the whole file) so a
 * screenshot can catch the download progress. Returns null if the graph is
 * not on the server.
 */
async function startSlowGraphServer() {
  const res = await fetch(new URL('data/graph2.bin.gz', BASE)).catch(() => null);
  if (!res?.ok) return null;
  const body = Buffer.from(await res.arrayBuffer());
  const server = createServer((req, out) => {
    out.writeHead(200, {
      'content-type': 'application/gzip',
      'content-length': String(body.length),
      'access-control-allow-origin': '*',
      'cache-control': 'no-store',
    });
    const step = Math.max(1, Math.ceil(body.length / 80));
    let offset = 0;
    const timer = setInterval(() => {
      if (offset >= body.length) {
        clearInterval(timer);
        out.end();
        return;
      }
      out.write(body.subarray(offset, (offset += step)));
    }, 500);
    req.on('close', () => clearInterval(timer));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}/graph2.bin.gz`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

/* ------------------------------------------------------------------ */
/* States                                                              */
/* ------------------------------------------------------------------ */

/**
 * Each state: { name, run(ctx) } where ctx has page, context, notes and
 * shoot(name, { full }) to take the screenshot(s). Plan URLs are filled in
 * once Мөрөн is known.
 */
async function showPlan({ page, notes, shoot }, hash) {
  await page.goto(BASE + hash);
  await waitForShell(page, notes);
  await waitForPlan(page, notes);
  await shoot();
}

/** The «Хаанаас» place field (a combobox; the departure selects are comboboxes too, with other names). */
const fromField = (page) => page.getByRole('combobox', { name: 'Хаанаас' }).first();

/** Types into «Хаанаас» and waits for suggestions. */
async function typeFrom({ page, notes }, text) {
  const from = fromField(page);
  try {
    await from.waitFor({ state: 'visible', timeout: 10_000 });
  } catch {
    notes.push('combobox «Хаанаас» not found');
    return;
  }
  await from.click();
  // A person looks at the field before typing; typing within the same frame
  // as the tap is a separate check (the value is compared below).
  await sleep(300);
  await from.pressSequentially(text, { delay: 60 });
  const typed = await from.inputValue().catch(() => text);
  if (typed !== text) notes.push(`typed «${text}», the field shows «${typed}»`);
  try {
    await page.getByRole('option').first().waitFor({ state: 'visible', timeout: 10_000 });
  } catch {
    notes.push(`no suggestions (role=option) appeared after typing «${text}»`);
  }
}

/**
 * Opens the full trip form where it is collapsed (phones, after a plan):
 * the button that controls it is «Засах». Returns whether the form is open.
 */
async function openTripForm({ page, notes }) {
  const form = page.getByRole('form', { name: 'Аяллын мэдээлэл' });
  if (await form.isVisible().catch(() => false)) return true;
  const edit = page.getByRole('button', { name: 'Засах', exact: true }).first();
  if (!(await edit.isVisible().catch(() => false))) {
    notes.push('trip form hidden and no «Засах» button to open it');
    return false;
  }
  await edit.click();
  const open = await form
    .waitFor({ state: 'visible', timeout: 5000 })
    .then(() => true)
    .catch(() => false);
  if (!open) notes.push('«Засах» did not show the trip form');
  return open;
}

/** Chooses a theme in the «Харагдац» menu, as a person would. */
async function chooseTheme({ page, notes }, label) {
  const button = page.getByRole('button', { name: /^Харагдац/ }).first();
  try {
    await button.click({ timeout: 10_000 });
    await page.getByRole('radio', { name: label }).click({ timeout: 5000 });
    return true;
  } catch (err) {
    notes.push(`could not choose «${label}» in the «Харагдац» menu: ${err.message.split('\n')[0]}`);
    return false;
  }
}

function defineStates({ planHash, places, slowGraph }) {
  return [
    {
      name: 'home',
      async run({ page, notes, shoot }) {
        await page.goto(`${BASE}#/`);
        await waitForShell(page, notes);
        await shoot();
      },
    },
    {
      name: 'search-open',
      async run(ctx) {
        await ctx.page.goto(`${BASE}#/`);
        await waitForShell(ctx.page, ctx.notes);
        await typeFrom(ctx, 'мөр');
        await ctx.shoot();
      },
    },
    {
      // Typed on a Latin keyboard: the place search knows Latin spellings.
      name: 'search-latin',
      async run(ctx) {
        await ctx.page.goto(`${BASE}#/`);
        await waitForShell(ctx.page, ctx.notes);
        await typeFrom(ctx, 'murun');
        const first = (await ctx.page.getByRole('option').first().textContent().catch(() => '')) ?? '';
        if (first && !first.includes('Мөрөн')) ctx.notes.push(`first suggestion for «murun» is «${first.trim()}»`);
        await ctx.shoot();
      },
    },
    {
      // Letters that match no place: the field says so, and offers no options.
      name: 'search-no-match',
      async run(ctx) {
        const { page, notes } = ctx;
        await page.goto(`${BASE}#/`);
        await waitForShell(page, notes);
        const from = fromField(page);
        try {
          await from.click({ timeout: 10_000 });
          await sleep(300);
          await from.pressSequentially('zzzz', { delay: 60 });
          await sleep(800);
        } catch (err) {
          notes.push(`could not type into «Хаанаас»: ${err.message.split('\n')[0]}`);
        }
        const options = await page.getByRole('listbox').getByRole('option').count();
        if (options > 0) notes.push(`«zzzz» shows ${options} options`);
        await ctx.shoot();
      },
    },
    {
      name: 'plan-ub-moron',
      async run(ctx) {
        await showPlan(ctx, planHash);
      },
    },
    {
      // Phones collapse the form to one line after a plan; open it again.
      name: 'plan-form-open',
      variants: 'viewport',
      async run(ctx) {
        await ctx.page.goto(BASE + planHash);
        await waitForShell(ctx.page, ctx.notes);
        await waitForPlan(ctx.page, ctx.notes);
        if (await openTripForm(ctx)) {
          await ctx.page
            .getByRole('form', { name: 'Аяллын мэдээлэл' })
            .evaluate((el) => el.scrollIntoView({ block: 'start', behavior: 'instant' }))
            .catch(() => undefined);
        }
        await ctx.shoot();
      },
    },
    {
      // About 1 700 km and a day of driving: overnight stops, many passes.
      name: 'plan-ub-olgii',
      async run(ctx) {
        await showPlan(ctx, planOf(UB, places.olgii));
      },
    },
    {
      // Both ends inside Улаанбаатар: city speeds, start and end in one place.
      name: 'plan-in-city',
      async run(ctx) {
        await showPlan(ctx, planOf(places.khoroolol1, places.zaisan));
      },
    },
    {
      name: 'plan-sections',
      variants: 'viewport',
      async run({ page, notes, shoot, shootAs }) {
        await page.goto(BASE + planHash);
        await waitForShell(page, notes);
        await waitForPlan(page, notes);
        const headings = page.getByRole('heading', { level: 2 });
        const count = await headings.count();
        if (count === 0) {
          notes.push('no level-2 headings (result sections) found');
          await shoot();
          return;
        }
        for (let i = 0; i < count; i++) {
          const h = headings.nth(i);
          const text = ((await h.textContent().catch(() => '')) ?? '').trim();
          if (!(await h.isVisible().catch(() => false))) {
            notes.push(`heading «${text}» is not visible`);
            continue;
          }
          await h.evaluate((el) => el.scrollIntoView({ block: 'start', behavior: 'instant' }));
          await sleep(300);
          await shootAs(`plan-section-${String(i + 1).padStart(2, '0')}-${slug(text)}`, `section «${text}»`);
        }
      },
    },
    {
      // The nearest road ends about 16 km short of the lake: the summary, the
      // end row and the map say so.
      name: 'plan-snap',
      async run(ctx) {
        await showPlan(ctx, planOf(UB, places.khovsgolLake));
      },
    },
    {
      // Data saver on: no road graph download until both ends are chosen, and
      // the detail map only on request. The browser's connection hint is
      // set before the page loads (Chrome cannot emulate data saver itself).
      name: 'low-data',
      async run(ctx) {
        const { page, notes } = ctx;
        await page.addInitScript(() => {
          const c = navigator.connection;
          if (c) Object.defineProperty(c, 'saveData', { get: () => true });
        });
        await page.goto(BASE + planHash);
        await waitForShell(page, notes);
        await waitForPlan(page, notes);
        await sleep(1500);
        await ctx.shoot();
      },
    },
    {
      name: 'plan-paved',
      async run(ctx) {
        await showPlan(ctx, `${planHash}&p=paved`);
      },
    },
    {
      name: 'forecast-error',
      async run(ctx) {
        await ctx.context.route('https://api.open-meteo.com/**', (route) => route.abort('failed'));
        await showPlan(ctx, planHash);
      },
    },
    {
      // What Open-Meteo answers when the free hourly quota of this IP is used up.
      name: 'forecast-rate-limited',
      async run(ctx) {
        await ctx.context.route('https://api.open-meteo.com/**', (route) =>
          route.fulfill({
            status: 429,
            headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' },
            body: JSON.stringify({ error: true, reason: 'Hourly API request limit exceeded. Please try again in the next hour.' }),
          }),
        );
        await showPlan(ctx, planHash);
      },
    },
    {
      // The same plan two hours later with the forecast server unreachable:
      // the forecast fetched the first time is shown, saying when it was fetched.
      name: 'forecast-from-cache',
      async run({ page, context, notes, shoot }) {
        await page.goto(BASE + planHash);
        await waitForShell(page, notes);
        await waitForPlan(page, notes);
        await context.route('https://api.open-meteo.com/**', (route) => route.abort('failed'));
        await page.clock.setFixedTime(Date.now() + 2 * 3600 * 1000);
        await page.reload();
        await waitForShell(page, notes);
        await waitForPlan(page, notes);
        await shoot();
      },
    },
    {
      name: 'offline',
      async run({ page, context, notes, shoot }) {
        await page.goto(`${BASE}#/`);
        await waitForShell(page, notes);
        await sleep(1000);
        await context.setOffline(true);
        await page.evaluate((hash) => {
          location.hash = hash.slice(1);
        }, planHash);
        await waitForPlan(page, notes);
        await sleep(500);
        await shoot();
      },
    },
    {
      name: 'offline-reload',
      serviceWorkers: 'allow',
      async run({ page, context, notes, shoot }) {
        // A returning visitor without network: the service worker answers.
        await page.goto(BASE + planHash);
        await waitForShell(page, notes);
        const controlled = await page
          .waitForFunction(() => navigator.serviceWorker?.controller?.state === 'activated', null, {
            timeout: 60_000,
          })
          .then(() => true)
          .catch(() => false);
        if (!controlled) notes.push('no service worker took control (is registerServiceWorker wired?)');
        await waitForPlan(page, notes);
        await context.setOffline(true);
        await page.reload().catch((e) => notes.push(`offline reload failed: ${e.message}`));
        await waitForShell(page, notes);
        await waitForPlan(page, notes);
        await shoot();
      },
    },
    {
      name: 'graph-loading',
      async run({ page, context, notes, shoot }) {
        if (!slowGraph) {
          notes.push('data/graph2.bin.gz is not on the server; cannot show its download');
          await page.goto(BASE + planHash);
          await waitForShell(page, notes);
          await sleep(2000);
          await shoot();
          return;
        }
        await context.route('**/data/graph2.bin.gz', (route) => route.continue({ url: slowGraph.url }));
        await page.goto(BASE + planHash);
        await waitForShell(page, notes);
        const progress = page.locator('[role=progressbar], progress').first();
        try {
          await progress.waitFor({ state: 'visible', timeout: 15_000 });
          await sleep(6000); // a few chunks in: the bar is part-way
        } catch {
          notes.push('no progress bar (role=progressbar or <progress>) while the road network downloads');
        }
        await shoot();
      },
    },
    {
      // The road graph request gets no answer at all: the stalled notice,
      // then the error with its retry button.
      name: 'graph-stalled',
      variants: 'viewport',
      async run({ page, context, notes, shootAs }) {
        await context.route('**/data/graph2.bin.gz', () => {
          // Never answered; the context closing ends it.
        });
        const started = Date.now();
        await page.goto(BASE + planHash);
        await waitForShell(page, notes);
        await sleep(Math.max(0, started + 11_000 - Date.now()));
        await shootAs('graph-stalled', 'no data for 11 s');
        await sleep(Math.max(0, started + 24_000 - Date.now()));
        await shootAs('graph-stalled-error', 'no data for 24 s');
      },
    },
    {
      // The person chose «Бараан» in the menu on a device set to light: the
      // choice wins over the system and survives a reload.
      name: 'theme-dark-explicit',
      themes: ['light'],
      async run(ctx) {
        const { page, notes } = ctx;
        await page.goto(BASE + planHash);
        await waitForShell(page, notes);
        await waitForPlan(page, notes);
        notes.push('system colour scheme light; «Бараан» chosen in the «Харагдац» menu');
        if (await chooseTheme(ctx, 'Бараан')) {
          await page.reload();
          await waitForShell(page, notes);
          await waitForPlan(page, notes);
          const theme = await page.evaluate(() => document.documentElement.dataset.theme ?? null);
          if (theme !== 'dark') notes.push(`after a reload <html data-theme> is ${theme ?? 'not set'}`);
        }
        await ctx.shoot();
      },
    },
    {
      name: 'about',
      async run({ page, notes, shoot }) {
        await page.goto(`${BASE}#/tuhai`);
        await waitForShell(page, notes);
        await shoot();
      },
    },
    {
      name: 'not-found',
      async run({ page, notes, shoot }) {
        await page.goto(`${BASE}#/nope`);
        await waitForShell(page, notes);
        await shoot();
      },
    },
  ];
}

/* ------------------------------------------------------------------ */
/* Runner                                                              */
/* ------------------------------------------------------------------ */

const LAUNCH = {
  headless: !args.headed,
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
};

/**
 * One browser per state: headless Chromium's software GPU can be lost after
 * a very large capture, and a browser that lost it reports no WebGL for the
 * rest of its life, which would blank the map in every later shot.
 */
async function runState(state, device, theme, index) {
  const browser = await launchChromium(LAUNCH);
  try {
    await runStateIn(browser, state, device, theme, index);
  } finally {
    await browser.close().catch(() => undefined);
  }
}

async function runStateIn(browser, state, device, theme, index) {
  const label = `${state.name} ${device} ${theme}`;
  const notes = [];
  const context = await browser.newContext({
    ...DEVICES[device],
    colorScheme: theme,
    reducedMotion: 'reduce',
    locale: 'mn-MN',
    timezoneId: 'Asia/Ulaanbaatar',
    serviceWorkers: state.serviceWorkers ?? 'block',
  });
  if (!args['no-meteo-cache']) await useMeteoCache(context);
  const tracker = trackRequests(context);
  const page = await context.newPage();
  page.on('pageerror', (e) => notes.push(`page error: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') notes.push(`console error: ${m.text().slice(0, 300)}`);
  });

  const variants = state.variants === 'viewport' || device !== 'phone' ? ['viewport'] : ['viewport', 'full'];
  const mine = [];
  const webgl = () =>
    page
      .evaluate(() => {
        const gl = document.createElement('canvas').getContext('webgl2');
        gl?.getExtension('WEBGL_lose_context')?.loseContext();
        return Boolean(gl);
      })
      .catch(() => true);
  const shootAs = async (name, what = '') => {
    await networkQuiet(tracker);
    // The detail map replaces the overview once it has drawn the trip (map idle,
    // at most 6 s after its style loads); capture after that, not during the swap.
    await page
      .waitForFunction(() => !document.querySelector('.map[data-detail="loading"]'), null, { timeout: 10_000 })
      .catch(() => notes.push('detail map still loading at capture'));
    await sleep(300);
    for (const variant of variants) {
      const file = `${name}--${device}-${theme}${variant === 'full' ? '--full' : ''}.png`;
      const own = [];
      if (!(await webgl())) own.push('WebGL 2 unavailable in the test browser: the map is not drawn');
      try {
        let scale = 'device';
        if (variant === 'full') {
          // Very tall captures at 2× fail in headless Chromium and can take the
          // software GPU down with them: take them at CSS pixels instead.
          const h = await page.evaluate(() => document.documentElement.scrollHeight * devicePixelRatio);
          if (h > MAX_CAPTURE_PX) {
            scale = 'css';
            own.push('full-page shot at 1× (page too tall for 2×)');
          }
        }
        const opts = { path: path.join(OUT, file), fullPage: variant === 'full', animations: 'disabled' };
        // The first full-page capture of a tall page with a live map canvas
        // often fails once ("Unable to capture screenshot") and then works:
        // retry, falling back to CSS pixels.
        const attempts = variant === 'full' ? [scale, 'css', 'css'] : [scale];
        for (const [i, s] of attempts.entries()) {
          try {
            if (i > 0) await sleep(500);
            await page.screenshot({ ...opts, scale: s });
            if (s !== scale) own.push('full-page shot at 1× (2× capture failed)');
            break;
          } catch (err) {
            if (i === attempts.length - 1) throw err;
          }
        }
        const item = { state: name, device, theme, variant, file, what, notes: own };
        mine.push(item);
        index.items.push(item);
      } catch (err) {
        index.failures.push({ state: name, device, theme, variant, error: err.message.split('\n')[0] });
        console.log(`  ! ${name} ${device} ${theme} ${variant}: ${err.message.split('\n')[0]}`);
      }
    }
  };
  const shoot = () => shootAs(state.name);
  const checkOverflow = async () => {
    const o = await page
      .evaluate(() => ({ scroll: document.documentElement.scrollWidth, view: window.innerWidth }))
      .catch(() => null);
    if (o && o.scroll > o.view + 1) notes.push(`horizontal overflow: page is ${o.scroll} px wide in a ${o.view} px viewport`);
  };

  const started = Date.now();
  try {
    await state.run({ page, context, notes, shoot, shootAs });
    await checkOverflow();
  } catch (err) {
    notes.push(`failed: ${err.message.split('\n')[0]}`);
    index.failures.push({ state: state.name, device, theme, error: err.message.split('\n')[0] });
    await shoot().catch(() => undefined);
  } finally {
    await context.close().catch(() => undefined);
  }
  for (const item of mine) item.notes = [...notes, ...item.notes];
  const summary = notes.length ? ` — ${notes.join('; ')}` : '';
  console.log(`${label} (${((Date.now() - started) / 1000).toFixed(1)} s)${summary}`);
}

async function main() {
  if (args.list) {
    const placeholder = Object.fromEntries(Object.entries(PLACES).map(([k, v]) => [k, v.fallback]));
    for (const s of defineStates({ planHash: '', places: placeholder, slowGraph: null })) {
      console.log(`${s.name}${s.themes ? ` (${s.themes.join(', ')} only)` : ''}`);
    }
    return;
  }
  if (!(await serverReachable())) {
    console.error(`No app at ${BASE}.`);
    console.error('This script starts nothing. Build and serve first:');
    console.error('  npm run build && npx vite preview --port 5190 --strictPort');
    process.exit(2);
  }
  await mkdir(OUT, { recursive: true });

  const runLog = [];
  const places = await findPlaces((m) => runLog.push(m));
  const planHash = planOf(UB, places.moron);
  const slowGraph = await startSlowGraphServer();
  if (!slowGraph) runLog.push('data/graph2.bin.gz not on the server: graph-loading will show no download');

  const only = args.only?.split(',').map((s) => s.trim()).filter(Boolean);
  const states = defineStates({ planHash, places, slowGraph }).filter((s) => !only || only.includes(s.name));
  if (only) {
    const unknown = only.filter((n) => !states.some((s) => s.name === n));
    if (unknown.length) console.warn(`unknown state(s): ${unknown.join(', ')}`);
  }
  const devices = args.device ? [args.device] : Object.keys(DEVICES);
  const themes = args.theme ? [args.theme] : THEMES;

  const index = {
    url: BASE,
    startedAt: new Date().toISOString(),
    plan: planHash,
    notes: runLog,
    items: [],
    failures: [],
  };
  for (const m of runLog) console.log(`note: ${m}`);

  const jobs = [];
  for (const state of states) {
    for (const device of devices) {
      for (const theme of themes) if (!state.themes || state.themes.includes(theme)) jobs.push([state, device, theme]);
    }
  }
  let next = 0;
  const worker = async () => {
    while (next < jobs.length) {
      const [state, device, theme] = jobs[next++];
      await runState(state, device, theme, index);
    }
  };
  try {
    await Promise.all(Array.from({ length: Math.max(1, Number(args.jobs) || 1) }, worker));
  } finally {
    await slowGraph?.close();
  }

  index.finishedAt = new Date().toISOString();
  index.items = index.items.toSorted((a, b) => a.file.localeCompare(b.file));
  await writeFile(path.join(OUT, 'index.json'), `${JSON.stringify(index, null, 2)}\n`);
  console.log(`\n${index.items.length} screenshots, ${index.failures.length} failures → ${path.join(OUT, 'index.json')}`);
}

await main();
