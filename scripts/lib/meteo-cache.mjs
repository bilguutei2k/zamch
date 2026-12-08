/**
 * Test harness only. Answers the app's Open-Meteo requests (forecast and
 * elevation) from a disk cache of REAL responses, so a screenshot run or a
 * review that loads the same trip in four device/theme variants asks the API
 * once per distinct request instead of four times.
 *
 * Open-Meteo's free quota (10,000 calls a day) is per IP address, and a plan
 * costs one call per location (20–40). Automated runs from one machine used
 * it up in a day; this keeps them well inside it.
 *
 * Nothing is invented: a request that is not in the cache goes to the real
 * API, and only a 200 response is stored. A cached forecast is used for
 * FORECAST_MAX_AGE_S (the app itself treats a forecast as fresh for an hour
 * and a run takes minutes); elevation never changes. Requests the caller has
 * routed elsewhere (a forced failure state) are unaffected as long as those
 * routes are registered after this one: Playwright tries the newest first.
 *
 *   import { useMeteoCache } from './lib/meteo-cache.mjs';
 *   await useMeteoCache(context);              // before any page is opened
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const METEO_CACHE_DIR = path.join(ROOT, 'shots', '.meteo-cache');
export const FORECAST_MAX_AGE_S = 2 * 3600;

const PATTERN = /^https:\/\/api\.open-meteo\.com\/v1\/(forecast|elevation)\?/;

export async function useMeteoCache(context, { dir = METEO_CACHE_DIR, log = null } = {}) {
  mkdirSync(dir, { recursive: true });
  await context.route(PATTERN, async (route) => {
    const url = route.request().url();
    const kind = PATTERN.exec(url)[1];
    const file = path.join(dir, `${kind}-${createHash('sha1').update(url).digest('hex')}.json`);
    if (existsSync(file)) {
      const ageS = (Date.now() - statSync(file).mtimeMs) / 1000;
      if (kind === 'elevation' || ageS < FORECAST_MAX_AGE_S) {
        log?.(`meteo cache hit ${kind} (${Math.round(ageS)} s old)`);
        return route.fulfill({
          status: 200,
          headers: { 'content-type': 'application/json; charset=utf-8', 'access-control-allow-origin': '*' },
          body: readFileSync(file, 'utf8'),
        });
      }
    }
    let res;
    try {
      res = await route.fetch();
    } catch {
      return route.abort('failed');
    }
    const body = await res.text();
    log?.(`meteo ${kind} ${res.status()}`);
    if (res.status() === 200) writeFileSync(file, body);
    return route.fulfill({ response: res, body });
  });
}
