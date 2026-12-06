/**
 * Service worker behaviour, written against injected dependencies so it can
 * be tested in Node with an in-memory CacheStorage. `sw.ts` wires it to the
 * real worker global.
 *
 * Strategies:
 * - navigations: network first (navigation preload when available), the
 *   precached index.html when the network fails, is slow or errors (5xx);
 * - app shell and data files: cache first from this build's precache, keyed
 *   by content revision, so a new build only downloads what changed;
 * - OpenFreeMap tiles, glyphs, sprites: cache first, bounded LRU;
 *   TileJSON / style documents: stale-while-revalidate in the same cache;
 * - Open-Meteo: network first with a timeout, the last responses kept.
 */
import {
  CACHE_PREFIX,
  CACHED_AT_HEADER,
  FORECAST_CACHE,
  FORECAST_HOST,
  FORECAST_TIMEOUT_MS,
  MAX_FORECAST_ENTRIES,
  MAX_TILE_ENTRIES,
  NAVIGATION_TIMEOUT_MS,
  PRECACHE_PREFIX,
  REVISION_LENGTH,
  RUNTIME_CACHES,
  TILE_CACHE,
  TILE_HOST,
  forecastCacheKey,
  isImmutableTileResource,
  precacheName,
  revisionKey,
  stripSearch,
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
  timeouts?: Partial<{ forecastMs: number; navigationMs: number }>;
  limits?: Partial<{ tiles: number; forecasts: number }>;
  /** Concurrent downloads while installing. */
  installConcurrency?: number;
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
}

const TIMEOUT = Symbol('timeout');

export function createWorker(deps: WorkerDeps): ZamchWorker {
  const { manifest, caches } = deps;
  const scopeUrl = new URL(deps.scope);
  const now = deps.now ?? Date.now;
  const log = deps.log ?? ((m: string, e?: unknown) => console.warn(`[sw] ${m}`, e ?? ''));
  const forecastMs = deps.timeouts?.forecastMs ?? FORECAST_TIMEOUT_MS;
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

  async function precacheEntry(cache: Cache, entry: PrecacheEntry, older: Cache[]): Promise<void> {
    const key = keyOf.get(entry)!;
    if (await cache.match(key)) return;
    for (const old of older) {
      const hit = await old.match(key);
      if (hit) {
        await cache.put(key, hit);
        return;
      }
    }
    await cache.put(key, await fetchVerified(entry));
  }

  async function install(): Promise<void> {
    const names = await caches.keys();
    const older = await Promise.all(
      names.filter((n) => n.startsWith(PRECACHE_PREFIX) && n !== precache).map((n) => caches.open(n)),
    );
    const cache = await caches.open(precache);
    const required = entries.filter((e) => !e.optional);
    await mapLimit(required, deps.installConcurrency ?? 4, (e) => precacheEntry(cache, e, older));
    for (const e of entries.filter((x) => x.optional)) {
      try {
        await precacheEntry(cache, e, older);
      } catch (err) {
        // A user who already has an older revision keeps the old worker and
        // its consistent data set; a first install goes ahead without it.
        const abs = new URL(e.url, scopeUrl).href;
        const hadOlder = await anyMatch(older, abs);
        if (hadOlder) throw err;
        log(`${e.url} not precached; it will be cached when the app first loads it`, err);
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
  }

  async function fromPrecache(entry: PrecacheEntry): Promise<Response | undefined> {
    const cache = await caches.open(precache);
    return cache.match(keyOf.get(entry)!);
  }

  /** Stores a file fetched at runtime if it is the revision this build expects. */
  async function adopt(entry: PrecacheEntry, res: Response): Promise<void> {
    const body = await res.arrayBuffer();
    const revision = await digest(body);
    if (!accepts(entry, revision)) {
      log(`${entry.url}: server has revision ${revision}, this build expects ${entry.revision}; not cached`);
      return;
    }
    const cache = await caches.open(precache);
    await cache.put(keyOf.get(entry)!, storable(res, body));
  }

  async function precached(request: Request, entry: PrecacheEntry, ctx: FetchContext): Promise<Response> {
    const hit = await fromPrecache(entry);
    if (hit) return hit;
    // Not in the precache yet: the optional road graph before its first use,
    // or the cache was cleared under us.
    const res = await deps.fetch(request);
    if (res.ok) ctx.waitUntil(adopt(entry, res.clone()).catch((e) => log(`caching ${entry.url} failed`, e)));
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
    if (result instanceof Response && result.status < 500) return result;
    const shell = fallbackEntry ? await fromPrecache(fallbackEntry) : undefined;
    if (shell) return shell;
    return network;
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

  async function forecast(request: Request, ctx: FetchContext): Promise<Response> {
    const key = forecastCacheKey(request.url);
    const network = deps.fetch(request);
    // Registered first, so the clone is taken before the page reads the body.
    ctx.waitUntil(
      network.then(
        async (res) => {
          if (res.ok) await forecasts.put(key, await stamped(res.clone(), now()));
        },
        () => undefined,
      ),
    );
    let result: Response | typeof TIMEOUT | undefined;
    try {
      result = await withTimeout(network, forecastMs);
    } catch {
      result = undefined;
    }
    if (result instanceof Response) return result;
    const cached = await forecasts.match(key, ctx);
    if (cached) return cached;
    // Nothing cached: let the page see what the network does (a TypeError
    // offline, or the response whenever it arrives).
    return network;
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
    if (url.hostname === FORECAST_HOST) return forecast(request, ctx);
    return null;
  }

  return { precacheName: precache, install, activate, handleFetch };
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

async function anyMatch(caches: Cache[], absUrl: string): Promise<boolean> {
  for (const c of caches) if (await c.match(absUrl, { ignoreSearch: true })) return true;
  return false;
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
