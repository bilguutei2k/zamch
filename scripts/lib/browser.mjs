/**
 * Launches Playwright's Chromium. If the exact browser build this Playwright
 * version wants is not installed (`npx playwright install chromium` was not
 * run after an upgrade), falls back to the newest Chromium build already in
 * the Playwright cache and says so, instead of failing.
 */
import { existsSync, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';

function cacheDirs() {
  const dirs = [];
  if (process.env.PLAYWRIGHT_BROWSERS_PATH && process.env.PLAYWRIGHT_BROWSERS_PATH !== '0') {
    dirs.push(process.env.PLAYWRIGHT_BROWSERS_PATH);
  }
  const home = os.homedir();
  if (process.platform === 'darwin') dirs.push(path.join(home, 'Library/Caches/ms-playwright'));
  else if (process.platform === 'win32') dirs.push(path.join(process.env.LOCALAPPDATA ?? home, 'ms-playwright'));
  else dirs.push(path.join(process.env.XDG_CACHE_HOME ?? path.join(home, '.cache'), 'ms-playwright'));
  return dirs.filter((d) => existsSync(d));
}

/** Executable candidates inside one installed browser directory, by platform. */
function executablesIn(dir, headlessShell) {
  if (headlessShell) {
    return [
      'chrome-headless-shell-mac-arm64/chrome-headless-shell',
      'chrome-headless-shell-mac-x64/chrome-headless-shell',
      'chrome-headless-shell-linux64/chrome-headless-shell',
      'chrome-headless-shell-win64/chrome-headless-shell.exe',
    ].map((p) => path.join(dir, p));
  }
  return [
    'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
    'chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
    'chrome-mac/Chromium.app/Contents/MacOS/Chromium',
    'chrome-linux64/chrome',
    'chrome-linux/chrome',
    'chrome-win64/chrome.exe',
  ].map((p) => path.join(dir, p));
}

function newestInstalled(headless) {
  const prefix = headless ? 'chromium_headless_shell-' : 'chromium-';
  const found = [];
  for (const root of cacheDirs()) {
    for (const name of readdirSync(root)) {
      if (!name.startsWith(prefix)) continue;
      const rev = Number(name.slice(prefix.length));
      const exe = executablesIn(path.join(root, name), headless).find((p) => existsSync(p));
      if (exe && Number.isFinite(rev)) found.push({ rev, exe });
    }
  }
  found.sort((a, b) => b.rev - a.rev);
  return found[0]?.exe;
}

/** @param {import('playwright').LaunchOptions} options */
export async function launchChromium(options = {}) {
  try {
    return await chromium.launch(options);
  } catch (err) {
    if (!/Executable doesn't exist/i.test(String(err?.message))) throw err;
    const headless = options.headless !== false;
    const exe = newestInstalled(headless) ?? newestInstalled(!headless);
    if (!exe) throw err;
    console.warn(
      `[browser] Playwright's own Chromium build is not installed; using ${exe}.\n` +
        '[browser] Run `npx playwright install chromium` to get the matching build.',
    );
    return chromium.launch({ ...options, executablePath: exe });
  }
}
