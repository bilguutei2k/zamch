#!/usr/bin/env node
/**
 * Every external link the app shows (About page and the map's credits) opens:
 * a valid TLS certificate and a 2xx/3xx answer.
 *
 *   npx vite preview --port 5190 --strictPort &
 *   node scripts/check-links.mjs [--url http://localhost:5190/]
 *
 * The links are read from the rendered pages, not from the source, so a link
 * added later is checked too. Each is fetched up to three times (GET, redirects
 * followed; Node's fetch rejects an invalid certificate). Exits 1 if any link
 * fails, printing why.
 */
import { parseArgs } from 'node:util';
import { launchChromium } from './lib/browser.mjs';

const { values: args } = parseArgs({
  options: {
    url: { type: 'string', default: 'http://localhost:5190/' },
    timeout: { type: 'string', default: '20000' },
  },
});
const base = new URL(args.url);
const timeoutMs = Number(args.timeout);
const PAGES = ['#/tuhai', ''];

async function collect() {
  const browser = await launchChromium();
  const found = new Map();
  try {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
    const page = await ctx.newPage();
    for (const hash of PAGES) {
      await page.goto(new URL(hash, base).href, { waitUntil: 'load' });
      await page.waitForTimeout(1500);
      const hrefs = await page.$$eval('a[href^="http"]', (as) =>
        as.map((a) => ({ href: a.href, text: (a.textContent ?? '').trim() })),
      );
      for (const h of hrefs) {
        if (new URL(h.href).origin === base.origin) continue;
        if (!found.has(h.href)) found.set(h.href, `${h.text} (${hash || '#/'})`);
      }
    }
  } finally {
    await browser.close();
  }
  return found;
}

async function probe(href) {
  let last = '';
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(href, {
        redirect: 'follow',
        signal: AbortSignal.timeout(timeoutMs),
        headers: { 'user-agent': 'zamch-link-check' },
      });
      await res.body?.cancel();
      if (res.status < 400) return { ok: true, detail: String(res.status) };
      last = `HTTP ${res.status}`;
    } catch (err) {
      const cause = err?.cause;
      last = cause?.code ? `${cause.code}: ${cause.message}` : String(err?.message ?? err);
    }
    await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
  }
  return { ok: false, detail: last };
}

const links = await collect();
if (links.size === 0) {
  console.log('FAIL no external links found; did the About page render?');
  process.exit(1);
}
let failed = 0;
for (const [href, where] of links) {
  const r = await probe(href);
  console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${href} — ${where} (${r.detail})`);
  if (!r.ok) failed++;
}
console.log(`${links.size - failed}/${links.size} links open`);
process.exit(failed ? 1 : 0);
