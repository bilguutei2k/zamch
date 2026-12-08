#!/usr/bin/env node
/**
 * The theme control («Харагдац») works by touch, mouse and keyboard.
 *
 *   npx vite --port 5304 --strictPort &
 *   node scripts/check-theme.mjs [--url http://localhost:5304/] [--headed]
 *
 * In a real Chromium, at phone size with touch (tap) and at desktop size
 * (mouse click): open the menu, choose each option in turn and check that
 * <html data-theme>, localStorage and the button's label follow, and that the
 * menu closes; then the same with the keyboard (arrow keys apply at once,
 * Escape closes and gives focus back to the button). The choice must survive
 * a reload. Exits 1 if any check fails.
 */
import { parseArgs } from 'node:util';
import { launchChromium } from './lib/browser.mjs';

const { values: args } = parseArgs({
  options: {
    url: { type: 'string', default: 'http://localhost:5304/' },
    headed: { type: 'boolean', default: false },
  },
});

const KEY = 'zamch.theme';
const OPTIONS = [
  { pref: 'dark', label: 'Бараан', attr: 'dark', stored: 'dark' },
  { pref: 'light', label: 'Цайвар', attr: 'light', stored: 'light' },
  { pref: 'system', label: 'Автомат', attr: null, stored: null },
];

const failures = [];
function check(name, ok, detail = '') {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`);
  if (!ok) failures.push(name);
}

async function read(page) {
  return page.evaluate((key) => {
    const btn = document.querySelector('.theme__btn');
    return {
      attr: document.documentElement.getAttribute('data-theme'),
      stored: localStorage.getItem(key),
      label: btn?.textContent?.trim() ?? '',
      open: btn?.getAttribute('aria-expanded') === 'true',
      popHidden: document.querySelector('.theme__pop')?.hidden ?? true,
    };
  }, KEY);
}

function matches(state, o) {
  return state.attr === o.attr && state.stored === o.stored && state.label.includes(o.label);
}

async function run(browser, name, contextOptions, press) {
  const context = await browser.newContext({ serviceWorkers: 'block', ...contextOptions });
  const page = await context.newPage();
  await page.goto(args.url);
  await page.waitForSelector('.theme__btn');
  for (const o of OPTIONS) {
    await press(page, '.theme__btn');
    const opened = await read(page);
    check(`${name}: menu opens`, opened.open && !opened.popHidden);
    await press(page, `.theme__opt:has(input[value="${o.pref}"]) .theme__text`);
    await page.waitForTimeout(50);
    const s = await read(page);
    check(`${name}: «${o.label}» applies`, matches(s, o), JSON.stringify(s));
    check(`${name}: menu closes after «${o.label}»`, !s.open && s.popHidden);
  }
  // Keyboard: open, arrow to «Бараан» (applies at once), Escape closes and refocuses.
  await page.focus('.theme__btn');
  await page.keyboard.press('Enter');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  const k = await read(page);
  check(`${name}: arrow keys apply`, matches(k, OPTIONS[0]), JSON.stringify(k));
  await page.keyboard.press('Escape');
  const e = await read(page);
  const focused = await page.evaluate(() => document.activeElement?.classList.contains('theme__btn'));
  check(`${name}: Escape closes and returns focus`, !e.open && focused);
  await page.reload();
  await page.waitForSelector('.theme__btn');
  const r = await read(page);
  check(`${name}: choice survives a reload`, matches(r, OPTIONS[0]), JSON.stringify(r));
  await context.close();
}

const browser = await launchChromium({ headless: !args.headed });
try {
  await run(
    browser,
    'phone, touch',
    { viewport: { width: 360, height: 780 }, hasTouch: true, isMobile: true },
    (page, sel) => page.tap(sel),
  );
  await run(browser, 'desktop, mouse', { viewport: { width: 1440, height: 900 } }, (page, sel) => page.click(sel));
} finally {
  await browser.close();
}

if (failures.length) {
  console.error(`\n${failures.length} check(s) failed.`);
  process.exit(1);
}
console.log('\nAll theme checks passed.');
