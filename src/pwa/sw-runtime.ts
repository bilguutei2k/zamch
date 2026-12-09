/**
 * Service worker behaviour, written against injected dependencies so it can
 * be tested in Node with an in-memory CacheStorage. `sw.ts` wires it to the
 * real worker global.
 *
 * Strategies:
 * - navigations: network first (navigation preload when available), the
 *   precached index.html when the network fails, is slow or errors (5xx);
 * - app shell and data files: cache first from this build's precache, keyed
 *   by content revision, so a new build only downloads what changed. Install
 *   downloads only the shell (with Save-Data or on 2G, not even that: only
 *   what the browser already has). Lazy files (road graph, map chunk, map
 *   worker) are cached the first time the app asks for them; a road
 *   graph from the previous deploy is kept as an offline fallback until the
 *   new one has been downloaded once;
 * - OpenFreeMap tiles, glyphs, sprites: cache first, bounded LRU;
 *   TileJSON / style documents: stale-while-revalidate in the same cache;
 * - Open-Meteo: network first, no timeout. The cache answers only when the
 *   request fails or the server says 429/5xx, and never with a response
 *   older than FORECAST_MAX_AGE_S. Cached answers carry x-zamch-cached-at
 *   and x-zamch-fallback.
 */
import {
  CACHE_PREFIX,
  CACHED_AT_HEADER,
  FALLBACK_HEADER,
  FORECAST_CACHE,
  FORECAST_HOST,
  FORECAST_PATH,
  FORECAST_MAX_AGE_S,
  MAX_FORECAST_ENTRIES,
  MAX_TILE_ENTRIES,
  NAVIGATION_TIMEOUT_MS,
  PRECACHE_PREFIX,
  REVISION_LENGTH,
  REVISION_PARAM,
  RUNTIME_CACHES,
  STALE_HEADER,
  TILE_CACHE,
  TILE_HOST,
  forecastCacheKey,
  isImmutableTileResource,
  precacheName,
  revisionKey,
  stripSearch,
  type ForecastFallback,
  type PrecacheEntry,
  type SwManifest,
} from './config';
import { LruIndex } from './lru';

export interface WorkerDeps {
  manifest: SwManifest;
  /** Registration scope, absolute URL ending in "/". */
  scope: string;
  caches: CacheStorage;
  fetch: (input: Request | string) => Promise<Response>;
  subtle: SubtleCrypto;
  /** Milliseconds since the epoch. */
  now?: () => number;
  timeouts?: Partial<{ navigationMs: number }>;
  limits?: Partial<{ tiles: number; forecasts: number }>;
  /** Concurrent downloads while installing. */
  installConcurrency?: number;
  /**
   * True when the person asked the browser to save data (Save-Data) or the
   * connection is 2G. Install then downloads nothing: it keeps only what the
   * browser already has in its HTTP cache, and the rest is cached on use.
   */
  lowData?: () => boolean;
  log?: (message: string, error?: unknown) => void;
}

export interface FetchContext {
  waitUntil(promise: Promise<unknown>): void;
  /** FetchEvent.preloadResponse; resolves to undefined when navigation preload is off. */
  preloadResponse?: Promise<Response | undefined>;
}

export interface ZamchWorker {
  readonly precacheName: string;
  install(): Promise<void>;
  activate(): Promise<void>;
  /** A response for requests this worker handles, or null to leave the request to the browser. */
  handleFetch(request: Request, ctx: FetchContext): Promise<Response> | null;
  /**
   * Stores files of this build that are not cached yet but are in the HTTP
   * cache (the page loaded them before this worker controlled it). A lazy
   * file named in `used` (absolute URLs: the page has loaded it, e.g. the
   * road graph) that the HTTP cache did not keep is downloaded once more,
   * except with data saver on or on 2G; nothing else touches the network.
   * Returns how many were stored.
   */
  keepUsed(used?: readonly string[]): Promise<number>;
}

const TIMEOUT = Symbol('timeout');

export function createWorker(deps: WorkerDeps): ZamchWorker {
  const { manifest, caches } = deps;
  const scopeUrl = new URL(deps.scope);
  const now = deps.now ?? Date.now;
  const log = deps.log ?? ((m: string, e?: unknown) => console.warn(`[sw] ${m}`, e ?? ''));
  const navigationMs = deps.timeouts?.navigationMs ?? NAVIGATION_TIMEOUT_MS;
  const precache = precacheName(manifest.version);

  const entries = [...manifest.shell, ...manifest.data];
  /** origin + pathname -> entry */
  const byUrl = new Map<string, PrecacheEntry>();
  const keyOf = new Map<PrecacheEntry, string>();
  for (const e of entries) {
    const abs = new URL(e.url, scopeUrl).href;
    byUrl.set(stripSearch(abs), e);
    keyOf.set(e, revisionKey(abs, e.revision));
  }
  const fallbackEntry = byUrl.get(stripSearch(new URL(manifest.navigationFallback, scopeUrl).href));

  const tiles = new BoundedCache(caches, TILE_CACHE, deps.limits?.tiles ?? MAX_TILE_ENTRIES, log);
  const forecasts = new BoundedCache(caches, FORECAST_CACHE, deps.limits?.forecasts ?? MAX_FORECAST_ENTRIES, log);

  async function digest(body: ArrayBuffer): Promise<string> {
    const bytes = new Uint8Array(await deps.subtle.digest('SHA-256', body));
    let hex = '';
    for (let i = 0; i < REVISION_LENGTH / 2; i++) hex += bytes[i].toString(16).padStart(2, '0');
    return hex;
  }

  /**
   * Downloads one precache entry and checks it is the revision this build
   * expects. A CDN can briefly serve a mix of the old and new deploy; storing
   * the wrong file under this build's key would break the app offline, so a
   * mismatch is retried past the HTTP cache and then fails the install (the
   * browser retries the update later).
   */
  async function fetchVerified(entry: PrecacheEntry): Promise<Response> {
    const url = new URL(entry.url, scopeUrl).href;
    let got = '';
    for (const cache of ['default', 'reload'] as const) {
      const res = await deps.fetch(new Request(url, { cache, credentials: 'same-origin' }));
      if (!res.ok) throw new Error(`${entry.url}: HTTP ${res.status}`);
      const body = await res.arrayBuffer();
      got = await digest(body);
      if (accepts(entry, got)) return storable(res, body);
    }
    throw new Error(`${entry.url}: expected revision ${entry.revision}, server sent ${got}`);
  }

  /** Copies this revision over from this or an older precache. True when the cache has it now. */
  async function carryOver(cache: Cache, entry: PrecacheEntry, older: Cache[]): Promise<boolean> {
    const key = keyOf.get(entry)!;
    if (await cache.match(key)) return true;
    for (const old of older) {
      const hit = await old.match(key);
      if (hit) {
        await cache.put(key, hit);
        return true;
      }
    }
    return false;
  }

  /** Same-origin: what the browser already has, revalidated or not; never the network. */
  async function fromHttpCache(entry: PrecacheEntry): Promise<Response | undefined> {
    const url = new URL(entry.url, scopeUrl).href;
    try {
      const res = await deps.fetch(
        new Request(url, { cache: 'only-if-cached', mode: 'same-origin', credentials: 'same-origin' }),
      );
      if (!res.ok) return undefined;
      const body = await res.arrayBuffer();
      return accepts(entry, await digest(body)) ? storable(res, body) : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Install: the shell is downloaded (or, with lowData, taken from the HTTP
   * cache only). Lazy files are never downloaded here. One the previous
   * build already cached is carried over; one the page already loaded
   * before this worker controlled it (a first visit) is taken from the HTTP
   * cache; otherwise, for the same path, an older revision is carried over
   * as an offline fallback (see `staleCopy`).
   */
  async function install(): Promise<void> {
    const names = await caches.keys();
    const older = await Promise.all(
      names.filter((n) => n.startsWith(PRECACHE_PREFIX) && n !== precache).map((n) => caches.open(n)),
    );
    const cache = await caches.open(precache);
    const lean = deps.lowData?.() ?? false;
    const eager = entries.filter((e) => !e.lazy);
    let skipped = 0;
    await mapLimit(eager, deps.installConcurrency ?? 4, async (e) => {
      if (await carryOver(cache, e, older)) return;
      if (!lean) {
        await cache.put(keyOf.get(e)!, await fetchVerified(e));
        return;
      }
      const res = await fromHttpCache(e);
      if (res) await cache.put(keyOf.get(e)!, res);
      else skipped++;
    });
    if (skipped) log(`save-data: ${skipped} shell files left to be cached when first used`);
    for (const e of entries.filter((x) => x.lazy)) {
      if (await carryOver(cache, e, older)) continue;
      const used = await fromHttpCache(e);
      if (used) {
        await cache.put(keyOf.get(e)!, used);
        continue;
      }
      const abs = new URL(e.url, scopeUrl).href;
      for (const old of older) {
        const keys = await old.keys(abs, { ignoreSearch: true });
        const key = keys[0]?.url;
        const hit = key ? await old.match(key) : undefined;
        if (key && hit) {
          await cache.put(key, hit);
          break;
        }
      }
    }
  }

  async function activate(): Promise<void> {
    const names = await caches.keys();
    await Promise.all(
      names
        .filter((n) => n.startsWith(CACHE_PREFIX) && n !== precache && !RUNTIME_CACHES.includes(n))
        .map((n) => caches.delete(n)),
    );
    if (names.includes(FORECAST_CACHE)) await forecasts.prune((res) => !forecastIsFresh(res));
  }

  async function fromPrecache(entry: PrecacheEntry): Promise<Response | undefined> {
    const cache = await caches.open(precache);
    return cache.match(keyOf.get(entry)!);
  }

  /**
   * Stores a file fetched at runtime if it is the revision this build
   * expects, then drops other revisions of the same path (a road graph kept
   * from the previous deploy). Returns whether it was stored.
   */
  async function adopt(entry: PrecacheEntry, res: Response): Promise<boolean> {
    const body = await res.arrayBuffer();
    const revision = await digest(body);
    if (!accepts(entry, revision)) {
      log(`${entry.url}: server has revision ${revision}, this build expects ${entry.revision}; not cached`);
      return false;
    }
    const cache = await caches.open(precache);
    const key = keyOf.get(entry)!;
    await cache.put(key, storable(res, body));
    const others = await cache.keys(new URL(entry.url, scopeUrl).href, { ignoreSearch: true });
    await Promise.all(others.filter((r) => r.url !== key).map((r) => cache.delete(r)));
    return true;
  }

  /**
   * Another revision of this path kept in the precache: a road graph from
   * the previous deploy, still good for routing (routes snap by coordinates)
   * while the new one cannot be downloaded. Marked with STALE_HEADER.
   */
  async function staleCopy(entry: PrecacheEntry): Promise<Response | undefined> {
    const cache = await caches.open(precache);
    const key = keyOf.get(entry)!;
    const keys = await cache.keys(new URL(entry.url, scopeUrl).href, { ignoreSearch: true });
    const other = keys.find((r) => r.url !== key);
    const hit = other ? await cache.match(other) : undefined;
    if (!other || !hit) return undefined;
    const headers = new Headers(hit.headers);
    headers.set(STALE_HEADER, new URL(other.url).searchParams.get(REVISION_PARAM) ?? 'unknown');
    return new Response(hit.body, { status: hit.status, statusText: hit.statusText, headers });
  }

  /**
   * Cache first. On a miss (a lazy file before its first use, a shell file
   * skipped by a save-data install, or a cache cleared under us) the
   * network answers and the file is kept for next time. When the network
   * fails or errors, an older revision of the same path is better than
   * nothing.
   */
  async function precached(request: Request, entry: PrecacheEntry, ctx: FetchContext): Promise<Response> {
    const hit = await fromPrecache(entry);
    if (hit) return hit;
    let res: Response;
    try {
      res = await deps.fetch(request);
    } catch (err) {
      const stale = request.signal?.aborted ? undefined : await staleCopy(entry);
      if (stale) return stale;
      throw err;
    }
    if (res.ok) {
      ctx.waitUntil(adopt(entry, res.clone()).catch((e: unknown) => log(`caching ${entry.url} failed`, e)));
      return res;
    }
    if (res.status >= 500) return (await staleCopy(entry)) ?? res;
    return res;
  }

  async function navigate(request: Request, ctx: FetchContext): Promise<Response> {
    const preload = ctx.preloadResponse;
    if (preload) ctx.waitUntil(preload.catch(() => undefined));
    const network = (async () => {
      if (preload) {
        try {
          const preloaded = await preload;
          if (preloaded) return preloaded;
        } catch {
          // Preload failed; try a normal fetch.
        }
      }
      return deps.fetch(request);
    })();
    let result: Response | typeof TIMEOUT | undefined;
    try {
      result = await withTimeout(network, navigationMs);
    } catch {
      result = undefined;
    }
    const shell = fallbackEntry ? await fromPrecache(fallbackEntry) : undefined;
    if (result instanceof Response && result.status < 500) {
      // A save-data install may have left the shell out: keep this one.
      if (!shell && fallbackEntry && result.ok && servesShell(request.url)) {
        const copy = result.clone();
        ctx.waitUntil(adopt(fallbackEntry, copy).catch(() => undefined));
      }
      return result;
    }
    if (shell) return shell;
    return network;
  }

  /** The scope root or the fallback file itself: URLs whose body is index.html. */
  function servesShell(url: string): boolean {
    const path = new URL(url).pathname;
    return path === scopeUrl.pathname || (fallbackEntry !== undefined && path === new URL(fallbackEntry.url, scopeUrl).pathname);
  }

  async function cacheFirst(request: Request, ctx: FetchContext): Promise<Response> {
    const hit = await tiles.match(request.url, ctx);
    if (hit) return hit;
    const res = await deps.fetch(request);
    if (cacheable(res)) ctx.waitUntil(tiles.put(request.url, res.clone()));
    return res;
  }

  async function staleWhileRevalidate(request: Request, ctx: FetchContext): Promise<Response> {
    const refresh = deps.fetch(request).then((res) => {
      if (cacheable(res)) ctx.waitUntil(tiles.put(request.url, res.clone()));
      return res;
    });
    refresh.catch(() => undefined);
    const hit = await tiles.match(request.url, ctx);
    if (hit) {
      ctx.waitUntil(refresh.catch(() => undefined));
      return hit;
    }
    return refresh;
  }

  function forecastIsFresh(res: Response): boolean {
    const at = Number(res.headers.get(CACHED_AT_HEADER));
    return at > 0 && now() / 1000 - at <= FORECAST_MAX_AGE_S;
  }

  /** The cached forecast for this key if it is recent enough, marked with why the cache answered. */
  async function cachedForecast(key: string, reason: ForecastFallback, ctx: FetchContext): Promise<Response | undefined> {
    const hit = await forecasts.match(key, ctx);
    if (!hit) return undefined;
    if (!forecastIsFresh(hit)) {
      ctx.waitUntil(forecasts.delete(key));
      return undefined;
    }
    const headers = new Headers(hit.headers);
    headers.set(FALLBACK_HEADER, reason);
    return new Response(hit.body, { status: hit.status, statusText: hit.statusText, headers });
  }

  /**
   * Network first, without a timeout: on a slow connection the page shows
   * its own loading state and timeout. The cache answers only when the
   * request fails or the server answers 429 or 5xx.
   */
  async function forecast(request: Request, ctx: FetchContext): Promise<Response> {
    const key = forecastCacheKey(request.url);
    let res: Response;
    try {
      res = await deps.fetch(request);
    } catch (err) {
      // The page gave up on this request: nothing is listening.
      if (request.signal?.aborted) throw err;
      const cached = await cachedForecast(key, 'offline', ctx);
      if (cached) return cached;
      throw err;
    }
    if (res.ok) {
      // Cloned before the page starts reading the body.
      const copy = res.clone();
      ctx.waitUntil(
        stamped(copy, now())
          .then((r) => forecasts.put(key, r))
          .catch((e: unknown) => log('storing a forecast failed', e)),
      );
      return res;
    }
    const reason: ForecastFallback | null = res.status === 429 ? 'rate-limited' : res.status >= 500 ? 'server' : null;
    if (reason) {
      const cached = await cachedForecast(key, reason, ctx);
      if (cached) return cached;
    }
    return res;
  }

  /** Stores this build's revision of a file under its key and drops other revisions of the same path. */
  async function store(entry: PrecacheEntry, res: Response): Promise<void> {
    const cache = await caches.open(precache);
    const key = keyOf.get(entry)!;
    await cache.put(key, res);
    const others = await cache.keys(new URL(entry.url, scopeUrl).href, { ignoreSearch: true });
    await Promise.all(others.filter((r) => r.url !== key).map((r) => cache.delete(r)));
  }

  /** Downloads of used files in progress, so two messages close together download a file once. */
  const keeping = new Map<PrecacheEntry, Promise<boolean>>();
  /** Files the server sent in another revision (a deploy in between): not downloaded again by this worker. */
  const refused = new Set<PrecacheEntry>();

  /**
   * A lazy file the page has used, downloaded once more and stored if it is
   * this build's revision. The HTTP cache answers first when it can (a fresh
   * copy, or a cheap revalidation). True when stored.
   */
  function keepFromNetwork(entry: PrecacheEntry): Promise<boolean> {
    let p = keeping.get(entry);
    if (!p) {
      p = (async () => {
        const res = await deps.fetch(new Request(new URL(entry.url, scopeUrl).href, { credentials: 'same-origin' }));
        if (!res.ok) return false;
        const body = await res.arrayBuffer();
        const revision = await digest(body);
        if (!accepts(entry, revision)) {
          refused.add(entry);
          log(`${entry.url}: server has revision ${revision}, this build expects ${entry.revision}; not kept`);
          return false;
        }
        // A request of the page may have stored it meanwhile.
        if (await fromPrecache(entry)) return false;
        await store(entry, storable(res, body));
        return true;
      })()
        .catch((err: unknown) => {
          log(`keeping ${entry.url} failed`, err);
          return false;
        })
        .finally(() => keeping.delete(entry));
      keeping.set(entry, p);
    }
    return p;
  }

  async function keepUsed(used: readonly string[] = []): Promise<number> {
    const named = new Set<string>();
    for (const u of used) {
      try {
        named.add(stripSearch(u));
      } catch {
        /* not a URL */
      }
    }
    let kept = 0;
    for (const e of entries) {
      if (await fromPrecache(e)) continue;
      const res = await fromHttpCache(e);
      if (res) {
        await store(e, res);
        kept++;
        continue;
      }
      const wanted = e.lazy && !refused.has(e) && named.has(stripSearch(new URL(e.url, scopeUrl).href));
      if (!wanted || deps.lowData?.()) continue;
      // Counted by the call that started the download.
      const first = !keeping.has(e);
      if ((await keepFromNetwork(e)) && first) kept++;
    }
    return kept;
  }

  function handleFetch(request: Request, ctx: FetchContext): Promise<Response> | null {
    if (request.method !== 'GET') return null;
    if (request.cache === 'only-if-cached' && request.mode !== 'same-origin') return null;
    let url: URL;
    try {
      url = new URL(request.url);
    } catch {
      return null;
    }
    if (url.origin === scopeUrl.origin) {
      if (!url.pathname.startsWith(scopeUrl.pathname)) return null;
      const entry = byUrl.get(url.origin + url.pathname);
      if (request.mode === 'navigate' && isDocumentPath(url.pathname, scopeUrl.pathname)) {
        return navigate(request, ctx);
      }
      if (!entry || request.headers.has('range')) return null;
      return precached(request, entry, ctx);
    }
    if (url.protocol !== 'https:') return null;
    if (url.hostname === TILE_HOST) {
      return isImmutableTileResource(url.pathname)
        ? cacheFirst(request, ctx)
        : staleWhileRevalidate(request, ctx);
    }
    if (url.hostname === FORECAST_HOST && url.pathname === FORECAST_PATH) return forecast(request, ctx);
    return null;
  }

  return { precacheName: precache, install, activate, handleFetch, keepUsed };
}

/**
 * A cache with at most `max` entries, evicting the least recently used. The
 * recency index is loaded lazily and never delays a response.
 */
export class BoundedCache {
  private state: Promise<{ cache: Cache; index: LruIndex }> | undefined;
  private readonly writes = new Map<string, Promise<void>>();

  constructor(
    private readonly caches: CacheStorage,
    readonly name: string,
    private readonly max: number,
    private readonly log: (message: string, error?: unknown) => void,
  ) {}

  private open(): Promise<{ cache: Cache; index: LruIndex }> {
    this.state ??= (async () => {
      const cache = await this.caches.open(this.name);
      const keys = await cache.keys();
      return { cache, index: new LruIndex(this.max, keys.map((r) => r.url)) };
    })().catch((err: unknown) => {
      this.state = undefined;
      throw err;
    });
    return this.state;
  }

  async match(key: string, ctx: FetchContext): Promise<Response | undefined> {
    const cache = await this.caches.open(this.name);
    const hit = await cache.match(key);
    if (hit) ctx.waitUntil(this.touch(key).catch((e) => this.log(`${this.name}: touch failed`, e)));
    return hit;
  }

  private async touch(key: string): Promise<void> {
    const { cache, index } = await this.open();
    if (!index.touch(key)) return;
    // Near the eviction end: re-write so the new position survives a restart.
    // Serialised with puts of the same key so a refresh is never overwritten
    // by the older body read here.
    await this.serial(key, async () => {
      const again = await cache.match(key);
      if (again) await cache.put(key, again);
    });
  }

  async put(key: string, response: Response): Promise<void> {
    try {
      const { cache, index } = await this.open();
      await this.serial(key, async () => {
        try {
          await cache.put(key, response);
        } catch (err) {
          if (isQuotaError(err)) {
            const freed = index.evictOldest(Math.ceil(index.size / 5));
            await Promise.all(freed.map((k) => cache.delete(k)));
          }
          throw err;
        }
      });
      const evicted = index.insert(key);
      await Promise.all(evicted.map((k) => cache.delete(k)));
    } catch (err) {
      this.log(`${this.name}: could not store ${key}`, err);
    }
  }

  async delete(key: string): Promise<void> {
    try {
      const { cache, index } = await this.open();
      index.delete(key);
      await this.serial(key, async () => {
        await cache.delete(key);
      });
    } catch (err) {
      this.log(`${this.name}: could not delete ${key}`, err);
    }
  }

  /** Deletes every entry for which `expired` returns true. */
  async prune(expired: (res: Response) => boolean): Promise<void> {
    try {
      const { cache } = await this.open();
      for (const req of await cache.keys()) {
        const res = await cache.match(req);
        if (!res || expired(res)) await this.delete(req.url);
      }
    } catch (err) {
      this.log(`${this.name}: pruning failed`, err);
    }
  }

  /** Runs writes to one key one after another, in call order. */
  private serial(key: string, write: () => Promise<void>): Promise<void> {
    const previous = this.writes.get(key) ?? Promise.resolve();
    const run = previous.then(write);
    const tail = run.catch(() => undefined);
    this.writes.set(key, tail);
    void tail.then(() => {
      if (this.writes.get(key) === tail) this.writes.delete(key);
    });
    return run;
  }
}

function accepts(entry: PrecacheEntry, revision: string): boolean {
  return revision === entry.revision || (entry.alt?.includes(revision) ?? false);
}

/** Response to keep: the bytes as received, no transfer encoding, no redirect flag. */
function storable(res: Response, body: ArrayBuffer): Response {
  const headers = new Headers(res.headers);
  headers.delete('content-encoding');
  headers.set('content-length', String(body.byteLength));
  return new Response(body, { status: 200, statusText: res.statusText || 'OK', headers });
}

async function stamped(res: Response, nowMs: number): Promise<Response> {
  const body = await res.arrayBuffer();
  const headers = new Headers(res.headers);
  headers.delete('content-encoding');
  headers.set(CACHED_AT_HEADER, String(Math.floor(nowMs / 1000)));
  return new Response(body, { status: res.status, statusText: res.statusText, headers });
}

function cacheable(res: Response): boolean {
  return res.status === 200 && res.type !== 'opaque' && res.type !== 'opaqueredirect';
}

function isQuotaError(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { name?: unknown }).name === 'QuotaExceededError';
}

/** Scope root, *.html, or an extension-less path: something the app shell can answer. */
function isDocumentPath(pathname: string, scopePath: string): boolean {
  if (pathname === scopePath || pathname.endsWith('.html')) return true;
  const last = pathname.slice(pathname.lastIndexOf('/') + 1);
  return !last.includes('.');
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | typeof TIMEOUT> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => resolve(TIMEOUT), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}

async function mapLimit<T>(items: readonly T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const run = async (): Promise<void> => {
    while (next < items.length) await fn(items[next++]);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
}
