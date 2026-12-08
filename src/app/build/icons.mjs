/**
 * Renders the app icons and the social preview image from public/favicon.svg
 * with Playwright's Chromium, into public/:
 *
 *   icon-32.png, icon-192.png, icon-512.png     rounded square, light theme
 *   icon-maskable-512.png                      full bleed, mark in the safe zone
 *   apple-touch-icon.png (180)                 full bleed (iOS rounds it)
 *   og.png (1200 × 630)                        wordmark, one line, the mark
 *
 * Run after changing the favicon or the description:
 *   node src/app/build/icons.mjs
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchChromium } from './chromium.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const pub = join(root, 'public');
const require = createRequire(import.meta.url);

const PAPER = '#F5F4F0';
const INK = '#15171A';
const INK_2 = '#4A5059';

const favicon = readFileSync(join(pub, 'favicon.svg'), 'utf8');
const mark = favicon.match(/<g id="mark">[\s\S]*?<\/g>/)?.[0];
if (!mark) throw new Error('public/favicon.svg has no <g id="mark">');

/** The mark on paper, light theme only (PNG icons cannot follow the system theme). */
function iconSvg({ rounded, scale = 1 }) {
  const t = scale === 1 ? '' : ` transform="translate(32 32) scale(${scale}) translate(-32 -32)"`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <style>.ink{stroke:${INK}}.ring{fill:${PAPER};stroke:${INK}}</style>
  <rect fill="${PAPER}" width="64" height="64" rx="${rounded ? 12 : 0}"/>
  <g${t}>${mark}</g>
</svg>`;
}

const dataUrl = (type, body) => `data:${type};base64,${Buffer.from(body).toString('base64')}`;

function fontFaces() {
  const files = require.resolve('@fontsource-variable/ibm-plex-sans/files/ibm-plex-sans-latin-wght-normal.woff2');
  const dir = dirname(files);
  return ['latin', 'cyrillic', 'cyrillic-ext']
    .map((subset) => {
      const bytes = readFileSync(join(dir, `ibm-plex-sans-${subset}-wght-normal.woff2`));
      return `@font-face{font-family:'Plex';font-weight:100 700;src:url(${dataUrl('font/woff2', bytes)}) format('woff2')}`;
    })
    .join('\n');
}

const ICONS = [
  { file: 'icon-32.png', size: 32, rounded: true },
  { file: 'icon-192.png', size: 192, rounded: true },
  { file: 'icon-512.png', size: 512, rounded: true },
  // Maskable: the platform crops to a circle or squircle; keep the mark within the central 80 %.
  { file: 'icon-maskable-512.png', size: 512, rounded: false, scale: 0.72 },
  { file: 'apple-touch-icon.png', size: 180, rounded: false, scale: 0.86 },
];

const OG_TITLE = 'Замч';
/** The same sentence as index.html's description, og:description and the manifest. */
const OG_LINE =
  'Монголын аль ч хоёр газрын хооронд машинаар явах замыг олж, хэдэн цагт хаана явж байх, замд ямар цаг агаар таарах, хэзээ харанхуй болох, шатахуун түгээх станц хаана байгааг харуулна.';

const browser = await launchChromium();
try {
  for (const icon of ICONS) {
    const page = await browser.newPage({ viewport: { width: icon.size, height: icon.size }, colorScheme: 'light' });
    const svg = iconSvg(icon);
    await page.setContent(
      `<style>html,body{margin:0;background:transparent}</style><img src="${dataUrl('image/svg+xml', svg)}" width="${icon.size}" height="${icon.size}" style="display:block">`,
    );
    await page.waitForFunction(() => document.images[0]?.complete);
    const png = await page.screenshot({ omitBackground: icon.rounded, type: 'png' });
    writeFileSync(join(pub, icon.file), png);
    await page.close();
    console.log(`public/${icon.file}`);
  }

  const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, colorScheme: 'light' });
  await page.setContent(`<!doctype html><html lang="mn"><head><style>
${fontFaces()}
html,body{margin:0}
body{width:1200px;height:630px;box-sizing:border-box;padding:88px 96px;background:${PAPER};color:${INK};font-family:'Plex',sans-serif;display:flex;flex-direction:column;justify-content:space-between}
.top{display:flex;align-items:center;gap:36px}
.top img{width:132px;height:132px}
h1{margin:0;font-weight:600;font-size:132px;line-height:1;letter-spacing:0}
p{margin:0;max-width:960px;font-weight:400;font-size:42px;line-height:56px;color:${INK_2}}
</style></head><body>
<div class="top"><img src="${dataUrl('image/svg+xml', iconSvg({ rounded: false }))}" alt=""><h1>${OG_TITLE}</h1></div>
<p>${OG_LINE}</p>
</body></html>`);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForFunction(() => document.images[0]?.complete);
  writeFileSync(join(pub, 'og.png'), await page.screenshot({ type: 'png' }));
  console.log('public/og.png');
} finally {
  await browser.close();
}
