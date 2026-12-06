/**
 * Shared between the build plugin (Node), the service worker and the page.
 * Keep this file free of DOM, worker and Node imports.
 */

/** File name of the generated service worker, at the root of the build output. */
export const SW_FILE = 'sw.js';

/** Every cache this app creates starts with this prefix. */
export const CACHE_PREFIX = 'zamch-';
/** Precache for one build: `zamch-precache-<build hash>`. Replaced on every deploy. */
export const PRECACHE_PREFIX = `${CACHE_PREFIX}precache-`;
/** Map tiles, glyphs, sprites and TileJSON from OpenFreeMap. Survives deploys. */
export const TILE_CACHE = `${CACHE_PREFIX}tiles-v1`;
/** The last Open-Meteo responses. Survives deploys. */
export const FORECAST_CACHE = `${CACHE_PREFIX}forecast-v1`;
/** Runtime caches that outlive a build; anything else with our prefix is deleted on activate. */
export const RUNTIME_CACHES: readonly string[] = [TILE_CACHE, FORECAST_CACHE];

export const MAX_TILE_ENTRIES = 2500;
export const MAX_FORECAST_ENTRIES = 20;

/** Open-Meteo: wait this long for the network before answering from the cache. */
export const FORECAST_TIMEOUT_MS = 6000;
/** Navigations: wait this long for the network before answering with the precached shell. */
export const NAVIGATION_TIMEOUT_MS = 4000;
/** TileJSON and style documents: wait this long before answering from the cache. */
export const TILE_META_TIMEOUT_MS = 3000;

export const TILE_HOST = 'tiles.openfreemap.org';
export const FORECAST_HOST = 'api.open-meteo.com';

/** Message the page posts to a waiting worker to activate it. */
export const SKIP_WAITING = 'SKIP_WAITING';

/**
 * Header added to Open-Meteo responses served from the cache: unix seconds
 * when the response was stored. Absent on fresh network responses.
 */
export const CACHED_AT_HEADER = 'x-zamch-cached-at';

/** Query parameter that makes a precache key unique per content revision. */
export const REVISION_PARAM = '__zrev';

/** Hex characters of SHA-256 kept as a revision. 64 bits: plenty for content identity. */
export const REVISION_LENGTH = 16;

export interface PrecacheEntry {
  /** Path relative to the service worker scope, e.g. "assets/index-3f2a.js", "index.html". */
  url: string;
  /** First REVISION_LENGTH hex characters of the SHA-256 of the file. */
  revision: string;
  /**
   * Other acceptable revisions of the body as the browser sees it. A server
   * that sends a `.gz` file with `Content-Encoding: gzip` makes the browser
   * hand over the decompressed bytes, so their hash is accepted too.
   */
  alt?: string[];
  /** Bytes on disk. */
  size: number;
  /**
   * Best effort on first install: a failure does not fail the install, and
   * the file is cached the first time the app fetches it. Used for the road
   * graph so a weak connection cannot keep the app shell from going offline.
   */
  optional?: boolean;
}

export interface SwManifest {
  /** Build hash; part of the precache name. */
  version: string;
  /** App shell: index.html, emitted JS/CSS/fonts/worker chunks, web manifest, icons. */
  shell: PrecacheEntry[];
  /** data/*: road graph, places, fuel stations, meta. */
  data: PrecacheEntry[];
  /** Shell entry served for navigations when the network is unavailable. */
  navigationFallback: string;
}

/** Global the build plugin defines at the top of sw.js. */
export const MANIFEST_GLOBAL = '__ZAMCH_SW__';

export function precacheName(version: string): string {
  return PRECACHE_PREFIX + version;
}

/** Absolute cache key for one revision of a precached file. */
export function revisionKey(absoluteUrl: string, revision: string): string {
  const u = new URL(absoluteUrl);
  u.hash = '';
  u.searchParams.set(REVISION_PARAM, revision);
  return u.href;
}

/** origin + pathname: how requests are matched against the precache. */
export function stripSearch(url: string): string {
  const u = new URL(url);
  return u.origin + u.pathname;
}

export function isSkipWaitingMessage(data: unknown): boolean {
  return (
    data === SKIP_WAITING ||
    (typeof data === 'object' && data !== null && (data as { type?: unknown }).type === SKIP_WAITING)
  );
}

/** Open-Meteo parameters that only move the time window; dropped from cache keys. */
const FORECAST_WINDOW_PARAMS = [
  'start_date',
  'end_date',
  'start_hour',
  'end_hour',
  'start_minutely_15',
  'end_minutely_15',
  'past_days',
  'past_hours',
];

/**
 * Cache key for an Open-Meteo request: the same places and variables map to
 * the same entry whatever time window was asked for, so a plan opened offline
 * the next day still finds its last forecast. Parameters are sorted so their
 * order does not matter.
 */
export function forecastCacheKey(url: string): string {
  const u = new URL(url);
  u.hash = '';
  for (const p of FORECAST_WINDOW_PARAMS) u.searchParams.delete(p);
  u.searchParams.sort();
  return u.href;
}

/** OpenFreeMap: tiles, glyphs and sprites are immutable; TileJSON and styles change weekly. */
export function isImmutableTileResource(pathname: string): boolean {
  return (
    /\.(?:pbf|mvt|png|webp|jpg|jpeg)$/i.test(pathname) ||
    pathname.startsWith('/fonts/') ||
    pathname.startsWith('/sprites/')
  );
}
