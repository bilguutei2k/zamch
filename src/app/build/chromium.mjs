/**
 * Launch Playwright's Chromium for the asset generators (glyphs, icons,
 * og.png). If the browser build Playwright expects is not downloaded but an
 * older one is in the cache, use that instead of failing; set
 * PLAYWRIGHT_CHROMIUM to force a specific executable.
 */

import { existsSync, readdirSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';

function cachedHeadlessShell() {
  const cache =
    process.env.PLAYWRIGHT_BROWSERS_PATH ||
    (platform() === 'darwin'
      ? join(homedir(), 'Library/Caches/ms-playwright')
      : platform() === 'win32'
        ? join(process.env.LOCALAPPDATA || homedir(), 'ms-playwright')
        : join(homedir(), '.cache/ms-playwright'));
  if (!existsSync(cache)) return null;
  const dirs = readdirSync(cache).filter((d) => d.startsWith('chromium_headless_shell-'));
  // Newest build first.
  // oxlint-disable-next-line unicorn/no-array-sort -- sorting a fresh array
  dirs.sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]));
  for (const d of dirs) {
    for (const sub of readdirSync(join(cache, d))) {
      const exe = join(cache, d, sub, platform() === 'win32' ? 'chrome-headless-shell.exe' : 'chrome-headless-shell');
      if (existsSync(exe)) return exe;
    }
  }
  return null;
}

export async function launchChromium(options = {}) {
  const forced = process.env.PLAYWRIGHT_CHROMIUM;
  if (forced) return chromium.launch({ ...options, executablePath: forced });
  try {
    return await chromium.launch(options);
  } catch (err) {
    const exe = cachedHeadlessShell();
    if (!exe) throw err;
    return chromium.launch({ ...options, executablePath: exe });
  }
}
