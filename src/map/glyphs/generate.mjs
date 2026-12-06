#!/usr/bin/env node
/**
 * Generates MapLibre SDF glyph ranges (PBF) for IBM Plex Sans into
 * public/fonts/<fontstack>/<start>-<end>.pbf.
 *
 *   node src/map/glyphs/generate.mjs
 *
 * Rasterising happens in Playwright's Chromium with TinySDF, the same
 * rasteriser MapLibre uses for locally drawn glyphs, from the very woff2 files
 * the page uses (@fontsource-variable/ibm-plex-sans: latin, cyrillic,
 * cyrillic-ext). Metrics follow the server-glyph convention (24 px em,
 * 3 px buffer, `top` relative to the ascender), so MapLibre lays them out like
 * any other glyph PBF. Only code points the font itself covers are written.
 *
 * Re-run after upgrading the font package. Output is committed.
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PbfWriter as Pbf } from 'pbf';
import { launchChromium } from '../../app/build/chromium.mjs';

const require = createRequire(import.meta.url);
const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../..');
const outDir = join(root, 'public/fonts');

const FONT_PKG = dirname(require.resolve('@fontsource-variable/ibm-plex-sans/package.json'));
const unicode = JSON.parse(await readFile(join(FONT_PKG, 'unicode.json'), 'utf8'));
const SUBSETS = ['latin', 'cyrillic', 'cyrillic-ext'];

const STACKS = [
  { name: 'IBMPlexSans-Regular', weight: 400 },
  { name: 'IBMPlexSans-SemiBold', weight: 600 },
];
const RANGES = [0, 256, 1024, 8192];

/** Parse "U+0000-00FF,U+0131" into [start, end] pairs. */
function parseRanges(s) {
  return s.split(',').map((part) => {
    const [a, b] = part.trim().replace(/^U\+/i, '').split('-');
    const start = parseInt(a, 16);
    return [start, b ? parseInt(b, 16) : start];
  });
}
const covered = SUBSETS.flatMap((s) => parseRanges(unicode[s]));
const inSubsets = (cp) => covered.some(([a, b]) => cp >= a && cp <= b);

const fonts = await Promise.all(
  SUBSETS.map(async (s) => ({
    subset: s,
    range: unicode[s],
    base64: (await readFile(join(FONT_PKG, `files/ibm-plex-sans-${s}-wght-normal.woff2`))).toString('base64'),
  })),
);

const tinySdfSource = (await readFile(require.resolve('@mapbox/tiny-sdf'), 'utf8')).replace(
  'export default class TinySDF',
  'window.TinySDF = class TinySDF',
);

const browser = await launchChromium();
const page = await browser.newPage();
await page.setContent('<!doctype html><meta charset="utf-8"><body></body>');
await page.addScriptTag({ content: tinySdfSource });
await page.evaluate(async (faces) => {
  for (const f of faces) {
    const bytes = Uint8Array.from(atob(f.base64), (c) => c.charCodeAt(0));
    const face = new FontFace('ZamchPlex', bytes, { weight: '100 700', unicodeRange: f.range });
    document.fonts.add(await face.load());
  }
}, fonts);

function encodeGlyphs(stackName, rangeLabel, glyphs) {
  const pbf = new Pbf();
  pbf.writeMessage(1, (_, p) => {
    p.writeStringField(1, stackName);
    p.writeStringField(2, rangeLabel);
    for (const g of glyphs) {
      p.writeMessage(3, (__, q) => {
        q.writeVarintField(1, g.id);
        if (g.bitmap.length) q.writeBytesField(2, Uint8Array.from(g.bitmap));
        q.writeVarintField(3, g.width);
        q.writeVarintField(4, g.height);
        q.writeSVarintField(5, g.left);
        q.writeSVarintField(6, g.top);
        q.writeVarintField(7, g.advance);
      });
    }
  });
  return pbf.finish();
}

let total = 0;
for (const stack of STACKS) {
  for (const start of RANGES) {
    const end = start + 255;
    const ids = [];
    for (let cp = start; cp <= end; cp++) {
      const control = cp < 32 || (cp >= 127 && cp < 160) || cp === 0xad || (cp >= 0x200b && cp <= 0x200f);
      if (!control && inSubsets(cp)) ids.push(cp);
    }
    const glyphs = await page.evaluate(
      ({ ids: codePoints, weight }) => {
        const sdf = new window.TinySDF({
          fontSize: 24,
          buffer: 3,
          radius: 8,
          cutoff: 0.25,
          fontFamily: 'ZamchPlex',
          fontWeight: String(weight),
        });
        // Coverage: a code point the font lacks falls back to a generic family,
        // and the three generic fallbacks rarely agree on its width.
        const probe = document.createElement('canvas').getContext('2d');
        const widthWith = (ch, generic) => {
          probe.font = `${weight} 24px ZamchPlex, ${generic}`;
          return probe.measureText(ch).width;
        };
        probe.font = `${weight} 24px ZamchPlex`;
        const ascent = Math.round(probe.measureText('H').fontBoundingBoxAscent);
        const out = [];
        for (const id of codePoints) {
          const ch = String.fromCodePoint(id);
          const w1 = widthWith(ch, 'monospace');
          if (w1 !== widthWith(ch, 'serif') || w1 !== widthWith(ch, 'cursive')) continue;
          const g = sdf.draw(ch);
          out.push({
            id,
            bitmap: Array.from(g.data),
            width: g.glyphWidth,
            height: g.glyphHeight,
            left: g.glyphLeft,
            top: g.glyphTop - ascent,
            advance: Math.round(g.glyphAdvance),
          });
        }
        return out;
      },
      { ids, weight: stack.weight },
    );
    const bytes = encodeGlyphs(stack.name, `${start}-${end}`, glyphs);
    const dir = join(outDir, stack.name);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, `${start}-${end}.pbf`), bytes);
    total += bytes.length;
    console.log(`${stack.name} ${start}-${end}: ${glyphs.length} glyphs, ${(bytes.length / 1024).toFixed(1)} KB`);
  }
}
await browser.close();
console.log(`total ${(total / 1024).toFixed(0)} KB in ${outDir}`);
