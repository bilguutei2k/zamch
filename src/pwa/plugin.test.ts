import { promises as fs } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { precacheName, type SwManifest } from './config';
import {
  bundleServiceWorker,
  collectPrecache,
  gzipAsStoredMiddleware,
  manifestVersion,
  renderServiceWorker,
  revisionOf,
} from './plugin';
import { FakeCacheStorage, fakeFetch } from './__fixtures__/fake-caches';

let dir: string;
const graph = gzipSync(Buffer.from('ZMCH fixture graph'));

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'zamch-pwa-'));
  const files: Record<string, string | Buffer> = {
    'index.html': '<!doctype html><title>Замч</title>',
    'assets/index-abc123.js': 'console.log(1)',
    'assets/index-abc123.js.map': '{}',
    'assets/ibm-plex-sans-cyrillic-ext-wght-normal-x1.woff2': 'font',
    'manifest.webmanifest': '{}',
    'icon.svg': '<svg/>',
    '.nojekyll': '',
    'sw.js': 'old worker',
    '404.html': 'not found',
    'data/graph.bin.gz': graph,
    'data/places.json': '{"version":1,"places":[]}',
    'data/meta.json': '{"version":1}',
  };
  for (const [rel, body] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
    await fs.writeFile(path.join(dir, rel), body);
  }
});

afterAll(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

describe('collectPrecache', () => {
  it('lists the shell and data files with content revisions', async () => {
    const warnings: string[] = [];
    const m = await collectPrecache(dir, { warn: (w) => warnings.push(w) });
    expect(m.shell.map((e) => e.url)).toEqual([
      'assets/ibm-plex-sans-cyrillic-ext-wght-normal-x1.woff2',
      'assets/index-abc123.js',
      'icon.svg',
      'index.html',
      'manifest.webmanifest',
    ]);
    expect(m.data.map((e) => e.url)).toEqual(['data/graph.bin.gz', 'data/meta.json', 'data/places.json']);
    const g = m.data[0];
    expect(g.optional).toBe(true);
    expect(g.revision).toBe(revisionOf(graph));
    expect(g.alt).toEqual([revisionOf(Buffer.from('ZMCH fixture graph'))]);
    expect(g.size).toBe(graph.byteLength);
    expect(m.data[1].optional).toBeUndefined();
    expect(warnings).toEqual([expect.stringContaining('data/fuel.json not found')]);
  });

  it('requires the navigation fallback', async () => {
    await expect(collectPrecache(dir, { navigationFallback: 'app.html' })).rejects.toThrow(/app\.html is missing/);
  });

  it('changes the version when any file changes', async () => {
    const a = await collectPrecache(dir, { warn: () => undefined });
    const b = structuredClone(a);
    b.shell[0].revision = '0000000000000000';
    expect(manifestVersion('code', a)).not.toBe(manifestVersion('code', b));
    expect(manifestVersion('code', a)).not.toBe(manifestVersion('code2', a));
  });
});

describe('the bundled service worker', () => {
  it('is a self-contained script that installs and serves the shell offline', async () => {
    const code = await bundleServiceWorker(path.resolve('src/pwa/sw.ts'), process.cwd());
    expect(code).not.toMatch(/^\s*(import|export)\s/m);

    const partial = await collectPrecache(dir, { warn: () => undefined });
    const manifest: SwManifest = { version: manifestVersion(code, partial), ...partial };
    const source = renderServiceWorker(manifest, code);

    const scope = 'https://example.org/zamch/';
    const listeners = new Map<string, (event: unknown) => void>();
    const caches = new FakeCacheStorage();
    const fetch = fakeFetch();
    for (const e of [...manifest.shell, ...manifest.data]) {
      const body = await fs.readFile(path.join(dir, e.url));
      fetch.routes.set(new URL(e.url, scope).href, () => new Response(body));
    }
    const self = {
      registration: { scope, navigationPreload: { enable: async () => undefined } },
      caches: caches.asCacheStorage(),
      crypto,
      fetch,
      clients: { claim: async () => undefined },
      skipWaiting: async () => undefined,
      addEventListener: (type: string, fn: (event: unknown) => void) => listeners.set(type, fn),
    };
    vm.runInNewContext(source, {
      self,
      URL,
      Request,
      Response,
      Headers,
      setTimeout,
      clearTimeout,
      console,
    });
    expect([...listeners.keys()].toSorted()).toEqual(['activate', 'fetch', 'install', 'message']);

    const lifecycle = async (type: string) => {
      let done: Promise<unknown> = Promise.resolve();
      listeners.get(type)!({ waitUntil: (p: Promise<unknown>) => (done = p) });
      await done;
    };
    await lifecycle('install');
    await lifecycle('activate');
    expect(caches.map.get(precacheName(manifest.version))!.urls()).toHaveLength(
      manifest.shell.length + manifest.data.length,
    );

    fetch.routes.clear();
    const nav = new Request(scope);
    Object.defineProperty(nav, 'mode', { value: 'navigate' });
    let response: Promise<Response> | undefined;
    listeners.get('fetch')!({
      request: nav,
      preloadResponse: Promise.resolve(undefined),
      waitUntil: () => undefined,
      respondWith: (r: Promise<Response>) => (response = r),
    });
    expect(await (await response!).text()).toContain('<title>Замч</title>');
  });
});

function fakeResponse() {
  const headers = new Map<string, unknown>([['content-encoding', 'gzip']]);
  const written: { status: number; headers: Record<string, unknown> }[] = [];
  const res = {
    removeHeader: (n: string) => headers.delete(n.toLowerCase()),
    setHeader: (n: string, v: unknown) => headers.set(n.toLowerCase(), v),
    writeHead(status: number, h: Record<string, unknown> = {}) {
      written.push({ status, headers: h });
      return this;
    },
  };
  return { res: res as unknown as ServerResponse, headers, written };
}

describe('gzipAsStoredMiddleware', () => {
  it('serves .gz files as stored bytes, like GitHub Pages', () => {
    const { res, headers, written } = fakeResponse();
    let nextCalled = false;
    gzipAsStoredMiddleware({ url: '/zamch/data/graph.bin.gz?v=1' } as IncomingMessage, res, () => {
      nextCalled = true;
    });
    expect(nextCalled).toBe(true);
    res.writeHead(200, { 'Content-Encoding': 'gzip', 'Content-Type': 'application/octet-stream', 'Content-Length': 9 });
    expect(written[0].headers).toEqual({ 'Content-Length': 9 });
    expect(headers.get('content-encoding')).toBeUndefined();
    expect(headers.get('content-type')).toBe('application/gzip');
  });

  it('leaves other files alone', () => {
    const { res, written } = fakeResponse();
    gzipAsStoredMiddleware({ url: '/zamch/data/places.json' } as IncomingMessage, res, () => undefined);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    expect(written[0].headers).toEqual({ 'Content-Type': 'application/json' });
  });
});
