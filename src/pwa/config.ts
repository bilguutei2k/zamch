/**
 * Shared between the build plugin (Node), the service worker and the page.
 * Keep this file free of DOM, worker and Node imports.
 */

/** File name of the generated service worker, at the root of the build output. */
export const SW_FILE = 'sw.js';

/** Every cache this app creates starts with this prefix. */
export const CACHE_PREFIX = 'zamch-';
/**
 * Precache for one build: `zamch-precache-<build hash>`. Replaced on every
 * deploy. Holds the app shell from install on, and the lazy files (road
 * graph, map chunk, map worker) once the app has used them.
 */
export const PRECACHE_PREFIX = `${CACHE_PREFIX}precache-`;
/** Map tiles, glyphs, sprites and TileJSON from OpenFreeMap. Survives deploys. */
export const TILE_CACHE = `${CACHE_PREFIX}tiles-v1`;
/** The last Open-Meteo responses. Survives deploys. */
export const FORECAST_CACHE = `${CACHE_PREFIX}forecast-v1`;
/** Runtime caches that outlive a build; anything else with our prefix is deleted on activate. */
export const RUNTIME_CACHES: readonly string[] = [TILE_CACHE, FORECAST_CACHE];

export const MAX_TILE_ENTRIES = 2500;
export const MAX_FORECAST_ENTRIES = 30;

/**
 * Open-Meteo responses older than this are never served from the cache, and
 * are deleted when found. Six hours: the model runs every few hours, and an
 * older forecast is no longer the forecast for the trip.
 */
export const FORECAST_MAX_AGE_S = 6 * 3600;
/** Navigations: wait this long for the network before answering with the precached shell. */
export const NAVIGATION_TIMEOUT_MS = 4000;
/** TileJSON and style documents: wait this long before answering from the cache. */
export const TILE_META_TIMEOUT_MS = 3000;

export const TILE_HOST = 'tiles.openfreemap.org';
export const FORECAST_HOST = 'api.open-meteo.com';
/**
 * Only forecast requests go through the forecast cache. Elevation requests
 * (same host, /v1/elevation) are kept by the page itself and pass through.
 */
export const FORECAST_PATH = '/v1/forecast';

/** Message the page posts to a waiting worker to activate it. */
export const SKIP_WAITING = 'SKIP_WAITING';

/**
 * Message the page posts to the active worker when it is hidden, once after
 * the worker first takes over, and when it has used a lazy file: keep the
 * files the page has used that are not cached yet (a road graph downloaded
 * before the worker controlled the page). The worker takes them from the
 * browser's HTTP cache when it has them. The files the message names (as
 * `used`, see KeepUsedMessage) the page has certainly used, so when the HTTP
 * cache did not keep one (no-store, evicted, a cache that was off), the
 * worker downloads it once more rather than leave it to fail offline; never
 * with data saver on or on 2G.
 */
export const KEEP_USED = 'KEEP_USED';

export interface KeepUsedMessage {
  type: typeof KEEP_USED;
  /** Absolute URLs of lazy files the page has used (the road graph once it loaded). */
  used: string[];
}

/** At most this many files are named in one KEEP_USED message. */
const MAX_USED = 16;

/** The plain message when the page has named no file, else the message with its files. */
export function keepUsedMessage(used: readonly string[]): typeof KEEP_USED | KeepUsedMessage {
  return used.length ? { type: KEEP_USED, used: used.slice(0, MAX_USED) } : KEEP_USED;
}

/** The files a KEEP_USED message names; none for the plain message or anything malformed. */
export function usedFiles(data: unknown): string[] {
  if (!data || typeof data !== 'object') return [];
  const used = (data as { used?: unknown }).used;
  return Array.isArray(used) ? used.filter((u): u is string => typeof u === 'string').slice(0, MAX_USED) : [];
}

/**
 * Header added to Open-Meteo responses served from the cache: unix seconds
 * when the response was stored. Absent on fresh network responses. The page
 * uses it as the forecast's fetchedAt.
 */
export const CACHED_AT_HEADER = 'x-zamch-cached-at';

/**
 * Header added next to CACHED_AT_HEADER saying why the cache answered:
 * `offline` (the request failed: no connection, DNS, aborted connection),
 * `rate-limited` (HTTP 429) or `server` (HTTP 5xx). Values match
 * ForecastErrorKind so the page can word the notice with its own copy.
 */
export const FALLBACK_HEADER = 'x-zamch-fallback';
export type ForecastFallback = 'offline' | 'rate-limited' | 'server';

/**
 * Added to a lazy file (the road graph) served from an older deploy because
 * the current one could not be downloaded: value is the revision served.
 */
export const STALE_HEADER = 'x-zamch-stale';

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
   * Never downloaded on install. Cached (cache first) the first time the app
   * requests it, so a first visit only costs what the person actually uses:
   * the road graph, the MapLibre chunk and its CSS, the map worker.
   * Install still copies a lazy file over from the previous build's cache
   * when it is already there (the same revision, or, for the same path, an
   * older one kept as an offline fallback until the new one is downloaded).
   */
  lazy?: boolean;
}

export interface SwManifest {
  /** Build hash; part of the precache name. */
  version: string;
  /**
   * index.html, emitted JS/CSS/fonts/worker chunks, web manifest, icons.
   * Entries marked `lazy` are cached on first use.
   */
  shell: PrecacheEntry[];
  /** data/*: places, fuel stations, meta, outline; the road graph (lazy). */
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

/** The parts of NetworkInformation (Chromium only) this app looks at. */
export interface ConnectionHint {
  saveData?: boolean;
  effectiveType?: string;
}

/**
 * True when nothing should be downloaded in the background: the person
 * turned on the browser's data saver, or the connection is 2G.
 */
export function isLowData(connection: ConnectionHint | undefined | null): boolean {
  if (!connection) return false;
  return connection.saveData === true || connection.effectiveType === '2g' || connection.effectiveType === 'slow-2g';
}

function isMessage(data: unknown, type: string): boolean {
  return data === type || (typeof data === 'object' && data !== null && (data as { type?: unknown }).type === type);
}

export function isSkipWaitingMessage(data: unknown): boolean {
  return isMessage(data, SKIP_WAITING);
}

export function isKeepUsedMessage(data: unknown): boolean {
  return isMessage(data, KEEP_USED);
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
