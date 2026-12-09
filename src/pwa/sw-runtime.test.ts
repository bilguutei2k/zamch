import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  CACHED_AT_HEADER,
  FALLBACK_HEADER,
  FORECAST_CACHE,
  FORECAST_HOST,
  FORECAST_PATH,
  FORECAST_MAX_AGE_S,
  REVISION_LENGTH,
  STALE_HEADER,
  TILE_CACHE,
  forecastCacheKey,
  precacheName,
  type PrecacheEntry,
  type SwManifest,
} from './config';
import {
  CACHED_AT_HEADER as CLIENT_CACHED_AT_HEADER,
  FALLBACK_HEADER as CLIENT_FALLBACK_HEADER,
  forecastUrl,
} from '../forecast/openMeteo';
import { createWorker, type WorkerDeps } from './sw-runtime';
import {
  FakeCacheStorage,
  fakeFetch,
  fetchContext,
  navigationRequest,
  never,
  type FakeFetch,
} from './__fixtures__/fake-caches';

const SCOPE = 'https://example.org/zamch/';
const at = (path: string) => new URL(path, SCOPE).href;

function rev(body: string | Uint8Array): string {
  return createHash('sha256').update(body).digest('hex').slice(0, REVISION_LENGTH);
}

function entry(url: string, body: string | Uint8Array, extra: Partial<PrecacheEntry> = {}): PrecacheEntry {
  return { url, revision: rev(body), size: typeof body === 'string' ? body.length : body.byteLength, ...extra };
}

const files = {
  'index.html': '<!doctype html><title>Замч</title>',
  'assets/index-abc123.js': 'console.log(1)',
  'manifest.webmanifest': '{"name":"Замч"}',
  'data/places.json': '{"version":1,"places":[]}',
  'data/meta.json': '{"version":1}',
};
/** Cached the first time the app asks for them, never on install. */
const graphBytes = gzipSync(Buffer.from('ZMCH graph bytes'));
const engineJs = 'export const map = 1';
const lazyFiles = { 'data/graph2.bin.gz': graphBytes, 'assets/engine-def456.js': engineJs };
const EAGER = Object.keys(files).length;

function manifestFor(
  version = 'v1',
  overrides: Partial<Record<keyof typeof files, string>> = {},
  graph: Uint8Array = graphBytes,
): SwManifest {
  const body = (k: keyof typeof files) => overrides[k] ?? files[k];
  return {
    version,
    shell: [
      entry('index.html', body('index.html')),
      entry('assets/index-abc123.js', body('assets/index-abc123.js')),
      entry('assets/engine-def456.js', engineJs, { lazy: true }),
      entry('manifest.webmanifest', body('manifest.webmanifest')),
    ],
    data: [
      entry('data/places.json', body('data/places.json')),
      entry('data/meta.json', body('data/meta.json')),
      entry('data/graph2.bin.gz', graph, { lazy: true }),
    ],
    navigationFallback: 'index.html',
  };
}

function serve(fetch: FakeFetch, contents: Record<string, string | Uint8Array>): void {
  for (const [path, body] of Object.entries(contents)) {
    fetch.routes.set(at(path), () => new Response(body as BodyInit, { status: 200 }));
  }
}

const T0 = 1_700_000_000_000;

function setup(opts: { manifest?: SwManifest; caches?: FakeCacheStorage; deps?: Partial<WorkerDeps> } = {}) {
  const caches = opts.caches ?? new FakeCacheStorage();
  const fetch = fakeFetch();
  serve(fetch, { ...files, ...lazyFiles });
  const logs: string[] = [];
  const clock = { ms: T0 };
  const worker = createWorker({
    manifest: opts.manifest ?? manifestFor(),
    scope: SCOPE,
    caches: caches.asCacheStorage(),
    fetch,
    subtle: crypto.subtle,
    now: () => clock.ms,
    log: (m) => logs.push(m),
    ...opts.deps,
  });
  return { caches, fetch, worker, logs, clock };
}

/** Requests a file through the worker and waits for its background work. */
async function get(worker: ReturnType<typeof setup>['worker'], url: string) {
  const ctx = fetchContext();
  const res = await worker.handleFetch(new Request(url), ctx)!;
  const body = new Uint8Array(await res.arrayBuffer());
  await ctx.settle();
  return { res, body };
}

/** URLs requested from the network (not just looked up in the HTTP cache). */
const networkCalls = (fetch: FakeFetch) => fetch.calls.filter((c) => c.cache !== 'only-if-cached').map((c) => c.url);

const graphKey = (bytes: Uint8Array = graphBytes) => `${at('data/graph2.bin.gz')}?__zrev=${rev(bytes)}`;

describe('install', () => {
  it('precaches the shell and data under revisioned keys, and downloads no lazy file', async () => {
    const { caches, worker, fetch } = setup();
    await worker.install();
    const cache = caches.map.get(precacheName('v1'))!;
    expect(cache.urls()).toHaveLength(EAGER);
    expect(cache.urls()).toContain(`${at('index.html')}?__zrev=${rev(files['index.html'])}`);
    const network = fetch.calls.filter((c) => c.cache !== 'only-if-cached');
    expect(network.every((c) => c.cache === 'default')).toBe(true);
    const fetched = network.map((c) => c.url);
    expect(fetched).not.toContain(at('data/graph2.bin.gz'));
    expect(fetched).not.toContain(at('assets/engine-def456.js'));
  });

  it('keeps lazy files the page loaded before the worker controlled it, from the HTTP cache only', async () => {
    const { caches, worker, fetch } = setup();
    fetch.httpCache.add(at('assets/engine-def456.js'));
    await worker.install();
    const urls = caches.map.get(precacheName('v1'))!.urls();
    expect(urls).toHaveLength(EAGER + 1);
    expect(urls).toContain(`${at('assets/engine-def456.js')}?__zrev=${rev(engineJs)}`);
    const lazyCalls = fetch.calls.filter((c) => c.url.includes('engine-') || c.url.includes('graph2.bin'));
    expect(lazyCalls.every((c) => c.cache === 'only-if-cached')).toBe(true);
  });

  it('retries past the HTTP cache when it holds another revision', async () => {
    const { caches, worker, fetch } = setup();
    let first = true;
    fetch.routes.set(at('index.html'), () => {
      const body = first ? '<!doctype html><title>old</title>' : files['index.html'];
      first = false;
      return new Response(body);
    });
    await worker.install();
    const calls = fetch.calls.filter((c) => c.url === at('index.html')).map((c) => c.cache);
    expect(calls).toEqual(['default', 'reload']);
    expect(caches.map.get(precacheName('v1'))!.urls()).toHaveLength(EAGER);
  });

  it('fails when the server keeps sending another revision', async () => {
    const { worker, fetch } = setup();
    fetch.routes.set(at('assets/index-abc123.js'), () => new Response('console.log(2)'));
    await expect(worker.install()).rejects.toThrow(/expected revision/);
  });

  it('fails on an HTTP error for a shell file', async () => {
    const { worker, fetch } = setup();
    fetch.routes.set(at('data/places.json'), () => new Response('nope', { status: 404 }));
    await expect(worker.install()).rejects.toThrow(/HTTP 404/);
  });

  it('reuses unchanged files from the previous build, lazy ones included, instead of downloading them', async () => {
    const caches = new FakeCacheStorage();
    const first = setup({ caches });
    await first.worker.install();
    await first.worker.activate();
    await get(first.worker, at('data/graph2.bin.gz'));

    const next = setup({ caches, manifest: manifestFor('v2', { 'index.html': '<!doctype html><title>v2</title>' }) });
    next.fetch.routes.set(at('index.html'), () => new Response('<!doctype html><title>v2</title>'));
    await next.worker.install();
    expect(networkCalls(next.fetch)).toEqual([at('index.html')]);
    const urls = caches.map.get(precacheName('v2'))!.urls();
    expect(urls).toHaveLength(EAGER + 1);
    expect(urls).toContain(graphKey());
  });

  describe('with data saver on or on 2G', () => {
    it('downloads nothing: keeps what the HTTP cache has, the rest is cached on first use', async () => {
      const { caches, worker, fetch, logs } = setup({ deps: { lowData: () => true } });
      fetch.httpCache.add(at('index.html'));
      fetch.httpCache.add(at('assets/index-abc123.js'));
      await worker.install();
      expect(fetch.calls.every((c) => c.cache === 'only-if-cached')).toBe(true);
      const cache = caches.map.get(precacheName('v1'))!;
      expect(cache.urls().toSorted()).toEqual(
        [
          `${at('index.html')}?__zrev=${rev(files['index.html'])}`,
          `${at('assets/index-abc123.js')}?__zrev=${rev(files['assets/index-abc123.js'])}`,
        ].toSorted(),
      );
      expect(logs.join('\n')).toMatch(/3 shell files left/);

      const { body } = await get(worker, at('data/places.json'));
      expect(new TextDecoder().decode(body)).toBe(files['data/places.json']);
      expect(cache.urls()).toHaveLength(3);
    });

    it('keeps index.html from a navigation when the install could not', async () => {
      const { caches, worker, fetch } = setup({ deps: { lowData: () => true } });
      await worker.install();
      expect(caches.map.get(precacheName('v1'))!.urls()).toHaveLength(0);
      fetch.routes.set(at(''), () => new Response(files['index.html']));
      const ctx = fetchContext();
      await worker.handleFetch(navigationRequest(at('?a=1')), ctx);
      await ctx.settle();
      fetch.routes.clear();
      const res = await worker.handleFetch(navigationRequest(at('')), fetchContext())!;
      expect(await res.text()).toBe(files['index.html']);
    });
  });
});

describe('keepUsed', () => {
  it('keeps files the page loaded before the worker took over, from the HTTP cache only', async () => {
    const { caches, worker, fetch } = setup();
    await worker.install();
    fetch.httpCache.add(at('data/graph2.bin.gz'));
    fetch.calls.length = 0;
    expect(await worker.keepUsed()).toBe(1);
    expect(fetch.calls.every((c) => c.cache === 'only-if-cached')).toBe(true);
    expect(caches.map.get(precacheName('v1'))!.urls()).toContain(graphKey());
    expect(await worker.keepUsed()).toBe(0);
  });

  describe('a file the page names as used (the road graph of a first visit)', () => {
    it('is downloaded once more when the HTTP cache did not keep it', async () => {
      const { caches, worker, fetch } = setup();
      await worker.install();
      fetch.calls.length = 0;
      const used = [at('data/graph2.bin.gz')];
      const [a, b] = await Promise.all([worker.keepUsed(used), worker.keepUsed(used)]);
      expect(a + b).toBe(1);
      expect(networkCalls(fetch)).toEqual([at('data/graph2.bin.gz')]);
      expect(caches.map.get(precacheName('v1'))!.urls()).toContain(graphKey());
      fetch.calls.length = 0;
      expect(await worker.keepUsed(used)).toBe(0);
      expect(networkCalls(fetch)).toEqual([]);
    });

    it('comes from the HTTP cache when it is there', async () => {
      const { worker, fetch } = setup();
      await worker.install();
      fetch.httpCache.add(at('data/graph2.bin.gz'));
      fetch.calls.length = 0;
      expect(await worker.keepUsed([at('data/graph2.bin.gz')])).toBe(1);
      expect(networkCalls(fetch)).toEqual([]);
    });

    it('is not downloaded with data saver on, and files not named never are', async () => {
      const saver = setup({ deps: { lowData: () => true } });
      await saver.worker.install();
      saver.fetch.calls.length = 0;
      expect(await saver.worker.keepUsed([at('data/graph2.bin.gz')])).toBe(0);
      expect(networkCalls(saver.fetch)).toEqual([]);

      const { worker, fetch } = setup();
      await worker.install();
      fetch.calls.length = 0;
      expect(await worker.keepUsed([at('assets/index-abc123.js')])).toBe(0);
      expect(networkCalls(fetch)).toEqual([]);
    });

    it('is not kept, nor asked for again, when the server has another revision', async () => {
      const { caches, worker, fetch, logs } = setup();
      await worker.install();
      serve(fetch, { 'data/graph2.bin.gz': gzipSync(Buffer.from('ZMCH graph of the next deploy')) });
      fetch.calls.length = 0;
      expect(await worker.keepUsed([at('data/graph2.bin.gz')])).toBe(0);
      expect(await worker.keepUsed([at('data/graph2.bin.gz')])).toBe(0);
      expect(networkCalls(fetch)).toHaveLength(1);
      expect(caches.map.get(precacheName('v1'))!.urls()).not.toContain(graphKey());
      expect(logs.some((l) => l.includes('not kept'))).toBe(true);
    });
  });
});

describe('road graph versions', () => {
  const newGraph = gzipSync(Buffer.from('ZMCH graph v2'));

  /** v1 installed and its graph used once; then v2, with a new graph, installed and activated. */
  async function updated() {
    const caches = new FakeCacheStorage();
    const first = setup({ caches });
    await first.worker.install();
    await first.worker.activate();
    await get(first.worker, at('data/graph2.bin.gz'));
    const next = setup({ caches, manifest: manifestFor('v2', {}, newGraph) });
    serve(next.fetch, { 'data/graph2.bin.gz': newGraph });
    await next.worker.install();
    await next.worker.activate();
    return { caches, next };
  }

  it('an update does not download the new graph on install, and keeps the old one', async () => {
    const { caches, next } = await updated();
    expect(networkCalls(next.fetch)).not.toContain(at('data/graph2.bin.gz'));
    expect(await caches.keys()).not.toContain(precacheName('v1'));
    expect(caches.map.get(precacheName('v2'))!.urls()).toContain(graphKey(graphBytes));
  });

  it('the new graph replaces the old one the next time the app loads it', async () => {
    const { caches, next } = await updated();
    const { res, body } = await get(next.worker, at('data/graph2.bin.gz'));
    expect(body).toEqual(new Uint8Array(newGraph));
    expect(res.headers.get(STALE_HEADER)).toBeNull();
    const urls = caches.map.get(precacheName('v2'))!.urls();
    expect(urls).toContain(graphKey(newGraph));
    expect(urls).not.toContain(graphKey(graphBytes));

    next.fetch.routes.clear();
    expect((await get(next.worker, at('data/graph2.bin.gz'))).body).toEqual(new Uint8Array(newGraph));
  });

  it('offline before that, the old graph is served and marked stale', async () => {
    const { next } = await updated();
    next.fetch.routes.clear();
    const { res, body } = await get(next.worker, at('data/graph2.bin.gz'));
    expect(body).toEqual(new Uint8Array(graphBytes));
    expect(res.headers.get(STALE_HEADER)).toBe(rev(graphBytes));
  });

  it('on a server error too', async () => {
    const { next } = await updated();
    next.fetch.routes.set(at('data/graph2.bin.gz'), () => new Response('bad gateway', { status: 502 }));
    const { res, body } = await get(next.worker, at('data/graph2.bin.gz'));
    expect(res.status).toBe(200);
    expect(body).toEqual(new Uint8Array(graphBytes));
  });

  it('without an old graph, offline fails like the network', async () => {
    const { worker, fetch } = setup();
    await worker.install();
    fetch.routes.clear();
    await expect(worker.handleFetch(new Request(at('data/graph2.bin.gz')), fetchContext())!).rejects.toThrow(TypeError);
  });
});

describe('activate', () => {
  it('deletes older precaches and unknown caches of ours, keeps runtime and foreign caches', async () => {
    const caches = new FakeCacheStorage();
    for (const n of [precacheName('old'), 'zamch-tiles-v0', TILE_CACHE, FORECAST_CACHE, 'someone-else']) {
      await caches.open(n);
    }
    const { worker } = setup({ caches });
    await worker.install();
    await worker.activate();
    expect((await caches.keys()).toSorted()).toEqual(
      [precacheName('v1'), TILE_CACHE, FORECAST_CACHE, 'someone-else'].toSorted(),
    );
  });
});

describe('precached requests', () => {
  it('serves shell and data files from the cache, ignoring query strings', async () => {
    const { worker, fetch } = setup();
    await worker.install();
    fetch.calls.length = 0;
    const ctx = fetchContext();
    const res = await worker.handleFetch(new Request(at('data/places.json?t=1')), ctx)!;
    expect(await res.text()).toBe(files['data/places.json']);
    expect(fetch.calls).toHaveLength(0);
  });

  it('leaves other requests to the browser', async () => {
    const { worker } = setup();
    const ctx = fetchContext();
    expect(worker.handleFetch(new Request(at('assets/unknown.js')), ctx)).toBeNull();
    expect(worker.handleFetch(new Request(at('data/places.json'), { method: 'POST', body: 'x' }), ctx)).toBeNull();
    expect(
      worker.handleFetch(new Request(at('data/graph2.bin.gz'), { headers: { range: 'bytes=0-9' } }), ctx),
    ).toBeNull();
    expect(worker.handleFetch(new Request('https://example.org/other/index.html'), ctx)).toBeNull();
    expect(worker.handleFetch(new Request('https://elsewhere.example/x.js'), ctx)).toBeNull();
  });

  it('caches lazy files the first time the app asks for them', async () => {
    const { caches, worker, fetch } = setup();
    await worker.install();
    const { body } = await get(worker, at('data/graph2.bin.gz'));
    expect(body).toEqual(new Uint8Array(graphBytes));
    await get(worker, at('assets/engine-def456.js'));
    expect(caches.map.get(precacheName('v1'))!.urls()).toHaveLength(EAGER + 2);
    fetch.calls.length = 0;
    await get(worker, at('data/graph2.bin.gz'));
    expect(fetch.calls).toHaveLength(0);
  });

  it('accepts a .gz body the server decompressed (Content-Encoding: gzip)', async () => {
    const raw = 'ZMCH graph bytes';
    const manifest = manifestFor();
    const graph = manifest.data.find((e) => e.url === 'data/graph2.bin.gz')!;
    graph.alt = [rev(raw)];
    const { caches, worker, fetch } = setup({ manifest });
    await worker.install();
    fetch.routes.set(
      at('data/graph2.bin.gz'),
      () => new Response(raw, { headers: { 'content-encoding': 'gzip', 'content-length': '36' } }),
    );
    await get(worker, at('data/graph2.bin.gz'));
    const hit = await caches.map.get(precacheName('v1'))!.match(`${at('data/graph2.bin.gz')}?__zrev=${graph.revision}`);
    expect(await hit!.text()).toBe(raw);
    expect(hit!.headers.get('content-encoding')).toBeNull();
    expect(hit!.headers.get('content-length')).toBe(String(raw.length));
  });

  it('does not mix a graph from another deploy into this precache', async () => {
    const { caches, worker, fetch, logs } = setup();
    await worker.install();
    serve(fetch, { 'data/graph2.bin.gz': gzipSync(Buffer.from('ZMCH other deploy')) });
    const { res } = await get(worker, at('data/graph2.bin.gz'));
    expect(res.ok).toBe(true);
    expect(caches.map.get(precacheName('v1'))!.urls()).toHaveLength(EAGER);
    expect(logs.join('\n')).toMatch(/not cached/);
  });
});

describe('navigations', () => {
  it('prefers the network', async () => {
    const { worker, fetch } = setup();
    await worker.install();
    fetch.routes.set(at(''), () => new Response('fresh'));
    const res = await worker.handleFetch(navigationRequest(at('?a=1')), fetchContext())!;
    expect(await res.text()).toBe('fresh');
  });

  it('uses the navigation preload response when there is one', async () => {
    const { worker, fetch } = setup();
    await worker.install();
    fetch.calls.length = 0;
    const res = await worker.handleFetch(
      navigationRequest(at('')),
      fetchContext(Promise.resolve(new Response('preloaded'))),
    )!;
    expect(await res.text()).toBe('preloaded');
    expect(fetch.calls).toHaveLength(0);
  });

  it('answers with the precached shell offline', async () => {
    const { worker } = setup();
    await worker.install();
    const res = await worker.handleFetch(navigationRequest(at('index.html')), fetchContext())!;
    expect(await res.text()).toBe(files['index.html']);
  });

  it('answers with the precached shell when the network is too slow', async () => {
    const { worker, fetch } = setup({ deps: { timeouts: { navigationMs: 20 } } });
    await worker.install();
    fetch.routes.set(at(''), () => never());
    const res = await worker.handleFetch(navigationRequest(at('')), fetchContext())!;
    expect(await res.text()).toBe(files['index.html']);
  });

  it('answers with the precached shell on a server error', async () => {
    const { worker, fetch } = setup();
    await worker.install();
    fetch.routes.set(at(''), () => new Response('bad gateway', { status: 502 }));
    const res = await worker.handleFetch(navigationRequest(at('')), fetchContext())!;
    expect(await res.text()).toBe(files['index.html']);
  });

  it('passes a 404 from the network through', async () => {
    const { worker, fetch } = setup();
    await worker.install();
    fetch.routes.set(at('nope'), () => new Response('not found', { status: 404 }));
    const res = await worker.handleFetch(navigationRequest(at('nope')), fetchContext())!;
    expect(res.status).toBe(404);
  });
});

const tile = (z: number, x: number, y: number) =>
  `https://tiles.openfreemap.org/planet/20251203_001001_pt/${z}/${x}/${y}.pbf`;

describe('map tiles', () => {
  it('serves tiles cache first and keeps at most the limit, least recently used out first', async () => {
    const { caches, worker, fetch } = setup({ deps: { limits: { tiles: 3 } } });
    for (let i = 0; i < 5; i++) fetch.routes.set(tile(5, i, 0), () => new Response(`tile ${i}`));
    const getTile = async (i: number) => {
      const ctx = fetchContext();
      const res = await worker.handleFetch(new Request(tile(5, i, 0)), ctx)!;
      const text = await res.text();
      await ctx.settle();
      return text;
    };
    await getTile(0);
    await getTile(1);
    await getTile(2);
    await getTile(0); // used again: 1 is now the least recently used
    await getTile(3);
    const urls = caches.map.get(TILE_CACHE)!.urls();
    expect(urls).toHaveLength(3);
    expect(urls).not.toContain(tile(5, 1, 0));
    expect(urls).toContain(tile(5, 0, 0));

    fetch.calls.length = 0;
    expect(await getTile(0)).toBe('tile 0');
    expect(fetch.calls).toHaveLength(0);
  });

  it('does not store failed or empty responses', async () => {
    const { caches, worker, fetch } = setup();
    fetch.routes.set(tile(1, 0, 0), () => new Response(null, { status: 204 }));
    fetch.routes.set(tile(1, 1, 0), () => new Response('err', { status: 500 }));
    for (const url of [tile(1, 0, 0), tile(1, 1, 0)]) {
      const ctx = fetchContext();
      await worker.handleFetch(new Request(url), ctx);
      await ctx.settle();
    }
    expect(caches.map.get(TILE_CACHE)?.urls() ?? []).toHaveLength(0);
  });

  it('serves TileJSON from the cache and refreshes it in the background', async () => {
    const url = 'https://tiles.openfreemap.org/planet';
    const { worker, fetch } = setup();
    fetch.routes.set(url, () => new Response('{"v":1}'));
    let ctx = fetchContext();
    expect(await (await worker.handleFetch(new Request(url), ctx)!).text()).toBe('{"v":1}');
    await ctx.settle();

    fetch.routes.set(url, () => new Response('{"v":2}'));
    ctx = fetchContext();
    expect(await (await worker.handleFetch(new Request(url), ctx)!).text()).toBe('{"v":1}');
    await ctx.settle();
    ctx = fetchContext();
    expect(await (await worker.handleFetch(new Request(url), ctx)!).text()).toBe('{"v":2}');
  });
});

const api = (extra = '') =>
  `https://api.open-meteo.com/v1/forecast?latitude=47.9,49.6&longitude=106.9,100.2&hourly=temperature_2m${extra}`;

async function prime(worker: ReturnType<typeof setup>['worker'], fetch: FakeFetch, url: string, body: string) {
  fetch.routes.set(url, () => new Response(body, { headers: { 'content-type': 'application/json' } }));
  const ctx = fetchContext();
  const res = await worker.handleFetch(new Request(url), ctx)!;
  await ctx.settle();
  return res;
}

describe('forecast', () => {
  it('returns the network response untouched and keeps a stamped copy', async () => {
    const { caches, worker, fetch } = setup();
    const res = await prime(worker, fetch, api(), '{"fresh":true}');
    expect(res.headers.get(CACHED_AT_HEADER)).toBeNull();
    expect(res.headers.get(FALLBACK_HEADER)).toBeNull();
    expect(await res.text()).toBe('{"fresh":true}');
    const stored = await caches.map.get(FORECAST_CACHE)!.match(forecastCacheKey(api()));
    expect(stored!.headers.get(CACHED_AT_HEADER)).toBe('1700000000');
  });

  it('falls back to the last response offline, whatever time window was asked for', async () => {
    const { worker, fetch, clock } = setup();
    await prime(worker, fetch, api('&start_hour=2026-12-06T10:00'), '{"old":true}');
    fetch.routes.clear();
    clock.ms += 2 * 3600 * 1000;
    const res = await worker.handleFetch(new Request(api('&start_hour=2026-12-07T08:00')), fetchContext())!;
    expect(await res.text()).toBe('{"old":true}');
    expect(res.headers.get(CACHED_AT_HEADER)).toBe('1700000000');
    expect(res.headers.get(FALLBACK_HEADER)).toBe('offline');
  });

  it('waits for a slow network instead of answering from the cache', async () => {
    const { worker, fetch } = setup();
    await prime(worker, fetch, api(), '{"old":true}');
    fetch.routes.set(
      api(),
      () => new Promise((resolve) => setTimeout(() => resolve(new Response('{"late":true}')), 60)),
    );
    const res = await worker.handleFetch(new Request(api()), fetchContext())!;
    expect(await res.text()).toBe('{"late":true}');
    expect(res.headers.get(CACHED_AT_HEADER)).toBeNull();
  });

  it('fails like the network when offline with nothing cached', async () => {
    const { worker } = setup();
    await expect(worker.handleFetch(new Request(api()), fetchContext())!).rejects.toThrow(TypeError);
  });

  it('answers a rate limit or a server error from a recent copy, saying why', async () => {
    const { worker, fetch } = setup();
    await prime(worker, fetch, api(), '{"old":true}');
    for (const [status, reason] of [
      [429, 'rate-limited'],
      [503, 'server'],
    ] as const) {
      fetch.routes.set(api(), () => new Response('{"reason":"limit"}', { status }));
      const res = await worker.handleFetch(new Request(api()), fetchContext())!;
      expect(res.status).toBe(200);
      expect(await res.text()).toBe('{"old":true}');
      expect(res.headers.get(FALLBACK_HEADER)).toBe(reason);
      expect(res.headers.get(CACHED_AT_HEADER)).toBe('1700000000');
    }
  });

  it('leaves elevation requests on the same host alone', async () => {
    const { caches, worker } = setup();
    const url = 'https://api.open-meteo.com/v1/elevation?latitude=47.9&longitude=106.9';
    expect(worker.handleFetch(new Request(url), fetchContext())).toBeNull();
    expect(caches.map.get(FORECAST_CACHE)?.urls() ?? []).toHaveLength(0);
  });

  it('passes a 429 through when nothing recent is cached, and a 400 through always', async () => {
    const { worker, fetch } = setup();
    fetch.routes.set(api(), () => new Response('{"reason":"limit"}', { status: 429 }));
    expect((await worker.handleFetch(new Request(api()), fetchContext())!).status).toBe(429);
    await prime(worker, fetch, api(), '{"old":true}');
    fetch.routes.set(api(), () => new Response('{"reason":"bad"}', { status: 400 }));
    expect((await worker.handleFetch(new Request(api()), fetchContext())!).status).toBe(400);
  });

  it('never serves a copy older than six hours, and deletes it', async () => {
    const { caches, worker, fetch, clock } = setup();
    await prime(worker, fetch, api(), '{"old":true}');
    fetch.routes.clear();
    clock.ms += (FORECAST_MAX_AGE_S + 1) * 1000;
    const ctx = fetchContext();
    await expect(worker.handleFetch(new Request(api()), ctx)!).rejects.toThrow(TypeError);
    await ctx.settle();
    expect(caches.map.get(FORECAST_CACHE)!.urls()).toHaveLength(0);
  });

  it('drops expired copies when a new version activates', async () => {
    const { caches, worker, fetch, clock } = setup();
    await prime(worker, fetch, api('&x=1'), '{"n":1}');
    clock.ms += (FORECAST_MAX_AGE_S - 60) * 1000;
    await prime(worker, fetch, api('&x=2'), '{"n":2}');
    clock.ms += 120 * 1000;
    await worker.install();
    await worker.activate();
    const urls = caches.map.get(FORECAST_CACHE)!.urls();
    expect(urls).toHaveLength(1);
    expect(urls[0]).toContain('x=2');
  });

  it('works with the URLs and headers of the forecast client', async () => {
    expect(CACHED_AT_HEADER).toBe(CLIENT_CACHED_AT_HEADER);
    expect(FALLBACK_HEADER).toBe(CLIENT_FALLBACK_HEADER);
    const cells = [
      { lat: 47.9186, lon: 106.9176, distM: 0 },
      { lat: 49.6285, lon: 100.1746, distM: 650_000 },
    ];
    const url = forecastUrl(cells);
    expect(new URL(url).hostname).toBe(FORECAST_HOST);
    expect(new URL(url).pathname).toBe(FORECAST_PATH);
    const { worker, fetch, clock } = setup();
    await prime(worker, fetch, url, '{"cells":2}');
    fetch.routes.clear();
    clock.ms += 3600 * 1000;
    // The same cells an hour later, offline: the copy answers.
    const same = await worker.handleFetch(new Request(forecastUrl(cells)), fetchContext())!;
    expect(await same.text()).toBe('{"cells":2}');
    expect(same.headers.get(CACHED_AT_HEADER)).toBe('1700000000');
    // Another set of cells is another entry: never answered with the wrong places.
    await expect(worker.handleFetch(new Request(forecastUrl(cells.slice(1))), fetchContext())!).rejects.toThrow(
      TypeError,
    );
  });

  it('keeps only the most recent responses', async () => {
    const { caches, worker, fetch } = setup({ deps: { limits: { forecasts: 2 } } });
    for (const lat of [1, 2, 3]) await prime(worker, fetch, api(`&x=${lat}`), `{"n":${lat}}`);
    const urls = caches.map.get(FORECAST_CACHE)!.urls();
    expect(urls).toHaveLength(2);
    expect(urls.some((u) => u.includes('x=1'))).toBe(false);
  });
});
