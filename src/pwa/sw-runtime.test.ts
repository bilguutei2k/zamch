import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  CACHED_AT_HEADER,
  FORECAST_CACHE,
  REVISION_LENGTH,
  TILE_CACHE,
  forecastCacheKey,
  precacheName,
  type PrecacheEntry,
  type SwManifest,
} from './config';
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
const graphBytes = gzipSync(Buffer.from('ZMCH graph bytes'));

function manifestFor(version = 'v1', overrides: Partial<Record<keyof typeof files, string>> = {}): SwManifest {
  const body = (k: keyof typeof files) => overrides[k] ?? files[k];
  return {
    version,
    shell: [
      entry('index.html', body('index.html')),
      entry('assets/index-abc123.js', body('assets/index-abc123.js')),
      entry('manifest.webmanifest', body('manifest.webmanifest')),
    ],
    data: [
      entry('data/places.json', body('data/places.json')),
      entry('data/meta.json', body('data/meta.json')),
      entry('data/graph.bin.gz', graphBytes, { optional: true }),
    ],
    navigationFallback: 'index.html',
  };
}

function serve(fetch: FakeFetch, contents: Record<string, string | Uint8Array>): void {
  for (const [path, body] of Object.entries(contents)) {
    fetch.routes.set(at(path), () => new Response(body as BodyInit, { status: 200 }));
  }
}

function setup(opts: { manifest?: SwManifest; caches?: FakeCacheStorage; deps?: Partial<WorkerDeps> } = {}) {
  const caches = opts.caches ?? new FakeCacheStorage();
  const fetch = fakeFetch();
  serve(fetch, { ...files, 'data/graph.bin.gz': graphBytes });
  const logs: string[] = [];
  const worker = createWorker({
    manifest: opts.manifest ?? manifestFor(),
    scope: SCOPE,
    caches: caches.asCacheStorage(),
    fetch,
    subtle: crypto.subtle,
    now: () => 1_700_000_000_000,
    log: (m) => logs.push(m),
    ...opts.deps,
  });
  return { caches, fetch, worker, logs };
}

describe('install', () => {
  it('precaches the shell and data under revisioned keys', async () => {
    const { caches, worker, fetch } = setup();
    await worker.install();
    const cache = caches.map.get(precacheName('v1'))!;
    expect(cache.urls()).toHaveLength(6);
    expect(cache.urls()).toContain(`${at('index.html')}?__zrev=${rev(files['index.html'])}`);
    expect(fetch.calls.every((c) => c.cache === 'default')).toBe(true);
    const hit = await cache.match(`${at('data/graph.bin.gz')}?__zrev=${rev(graphBytes)}`);
    expect(new Uint8Array(await hit!.arrayBuffer())).toEqual(new Uint8Array(graphBytes));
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
    expect(caches.map.get(precacheName('v1'))!.urls()).toHaveLength(6);
  });

  it('fails when the server keeps sending another revision', async () => {
    const { worker, fetch } = setup();
    fetch.routes.set(at('assets/index-abc123.js'), () => new Response('console.log(2)'));
    await expect(worker.install()).rejects.toThrow(/expected revision/);
  });

  it('fails on an HTTP error for a required file', async () => {
    const { worker, fetch } = setup();
    fetch.routes.set(at('data/places.json'), () => new Response('nope', { status: 404 }));
    await expect(worker.install()).rejects.toThrow(/HTTP 404/);
  });

  it('accepts a .gz body the server decompressed (Content-Encoding: gzip)', async () => {
    const raw = 'ZMCH graph bytes';
    const manifest = manifestFor();
    const graph = manifest.data.find((e) => e.url === 'data/graph.bin.gz')!;
    graph.alt = [rev(raw)];
    const { caches, worker, fetch } = setup({ manifest });
    fetch.routes.set(
      at('data/graph.bin.gz'),
      () => new Response(raw, { headers: { 'content-encoding': 'gzip', 'content-length': '36' } }),
    );
    await worker.install();
    const hit = await caches.map.get(precacheName('v1'))!.match(`${at('data/graph.bin.gz')}?__zrev=${graph.revision}`);
    expect(await hit!.text()).toBe(raw);
    expect(hit!.headers.get('content-encoding')).toBeNull();
    expect(hit!.headers.get('content-length')).toBe(String(raw.length));
  });

  it('reuses unchanged files from the previous build instead of downloading them', async () => {
    const caches = new FakeCacheStorage();
    const first = setup({ caches });
    await first.worker.install();
    await first.worker.activate();

    const next = setup({ caches, manifest: manifestFor('v2', { 'index.html': '<!doctype html><title>v2</title>' }) });
    next.fetch.routes.set(at('index.html'), () => new Response('<!doctype html><title>v2</title>'));
    await next.worker.install();
    expect(next.fetch.calls.map((c) => c.url)).toEqual([at('index.html')]);
    expect(caches.map.get(precacheName('v2'))!.urls()).toHaveLength(6);
  });

  it('goes ahead without the road graph on a first install when it cannot be downloaded', async () => {
    const { caches, worker, fetch, logs } = setup();
    fetch.routes.delete(at('data/graph.bin.gz'));
    await worker.install();
    expect(caches.map.get(precacheName('v1'))!.urls()).toHaveLength(5);
    expect(logs.join('\n')).toMatch(/graph\.bin\.gz not precached/);
  });

  it('keeps the old worker when an update cannot download the new road graph', async () => {
    const caches = new FakeCacheStorage();
    const first = setup({ caches });
    await first.worker.install();
    await first.worker.activate();

    const newGraph = gzipSync(Buffer.from('ZMCH graph v2'));
    const manifest = manifestFor('v2');
    manifest.data = manifest.data.map((e) =>
      e.url === 'data/graph.bin.gz' ? entry(e.url, newGraph, { optional: true }) : e,
    );
    const next = setup({ caches, manifest });
    next.fetch.routes.delete(at('data/graph.bin.gz'));
    await expect(next.worker.install()).rejects.toThrow();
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
      worker.handleFetch(new Request(at('data/graph.bin.gz'), { headers: { range: 'bytes=0-9' } }), ctx),
    ).toBeNull();
    expect(worker.handleFetch(new Request('https://example.org/other/index.html'), ctx)).toBeNull();
    expect(worker.handleFetch(new Request('https://elsewhere.example/x.js'), ctx)).toBeNull();
  });

  it('caches the road graph on first use when it was not precached', async () => {
    const { caches, worker, fetch } = setup();
    fetch.routes.delete(at('data/graph.bin.gz'));
    await worker.install();
    serve(fetch, { 'data/graph.bin.gz': graphBytes });
    const ctx = fetchContext();
    const res = await worker.handleFetch(new Request(at('data/graph.bin.gz')), ctx)!;
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array(graphBytes));
    await ctx.settle();
    expect(caches.map.get(precacheName('v1'))!.urls()).toHaveLength(6);
  });

  it('does not mix a graph from another deploy into this precache', async () => {
    const { caches, worker, fetch, logs } = setup();
    fetch.routes.delete(at('data/graph.bin.gz'));
    await worker.install();
    serve(fetch, { 'data/graph.bin.gz': gzipSync(Buffer.from('ZMCH other deploy')) });
    const ctx = fetchContext();
    const res = await worker.handleFetch(new Request(at('data/graph.bin.gz')), ctx)!;
    expect(res.ok).toBe(true);
    await ctx.settle();
    expect(caches.map.get(precacheName('v1'))!.urls()).toHaveLength(5);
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
    const get = async (i: number) => {
      const ctx = fetchContext();
      const res = await worker.handleFetch(new Request(tile(5, i, 0)), ctx)!;
      const text = await res.text();
      await ctx.settle();
      return text;
    };
    await get(0);
    await get(1);
    await get(2);
    await get(0); // used again: 1 is now the least recently used
    await get(3);
    const urls = caches.map.get(TILE_CACHE)!.urls();
    expect(urls).toHaveLength(3);
    expect(urls).not.toContain(tile(5, 1, 0));
    expect(urls).toContain(tile(5, 0, 0));

    fetch.calls.length = 0;
    expect(await get(0)).toBe('tile 0');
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
    expect(await res.text()).toBe('{"fresh":true}');
    const stored = await caches.map.get(FORECAST_CACHE)!.match(forecastCacheKey(api()));
    expect(stored!.headers.get(CACHED_AT_HEADER)).toBe('1700000000');
  });

  it('falls back to the last response offline, whatever time window was asked for', async () => {
    const { worker, fetch } = setup();
    await prime(worker, fetch, api('&start_hour=2026-12-06T10:00'), '{"old":true}');
    fetch.routes.clear();
    const res = await worker.handleFetch(new Request(api('&start_hour=2026-12-07T08:00')), fetchContext())!;
    expect(await res.text()).toBe('{"old":true}');
    expect(res.headers.get(CACHED_AT_HEADER)).toBe('1700000000');
  });

  it('falls back to the cache after the timeout', async () => {
    const { worker, fetch } = setup({ deps: { timeouts: { forecastMs: 20 } } });
    await prime(worker, fetch, api(), '{"old":true}');
    fetch.routes.set(api(), () => never());
    const res = await worker.handleFetch(new Request(api()), fetchContext())!;
    expect(await res.text()).toBe('{"old":true}');
  });

  it('keeps waiting for a slow network when nothing is cached', async () => {
    const { worker, fetch } = setup({ deps: { timeouts: { forecastMs: 10 } } });
    fetch.routes.set(
      api(),
      () => new Promise((resolve) => setTimeout(() => resolve(new Response('{"late":true}')), 40)),
    );
    const res = await worker.handleFetch(new Request(api()), fetchContext())!;
    expect(await res.text()).toBe('{"late":true}');
  });

  it('fails like the network when offline with nothing cached', async () => {
    const { worker } = setup();
    await expect(worker.handleFetch(new Request(api()), fetchContext())!).rejects.toThrow(TypeError);
  });

  it('passes HTTP errors through instead of hiding them behind the cache', async () => {
    const { worker, fetch } = setup();
    await prime(worker, fetch, api(), '{"old":true}');
    fetch.routes.set(api(), () => new Response('{"reason":"limit"}', { status: 429 }));
    const res = await worker.handleFetch(new Request(api()), fetchContext())!;
    expect(res.status).toBe(429);
  });

  it('keeps only the most recent responses', async () => {
    const { caches, worker, fetch } = setup({ deps: { limits: { forecasts: 2 } } });
    for (const lat of [1, 2, 3]) await prime(worker, fetch, api(`&x=${lat}`), `{"n":${lat}}`);
    const urls = caches.map.get(FORECAST_CACHE)!.urls();
    expect(urls).toHaveLength(2);
    expect(urls.some((u) => u.includes('x=1'))).toBe(false);
  });
});
