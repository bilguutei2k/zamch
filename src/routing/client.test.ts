import { afterEach, describe, expect, it, vi } from 'vitest';
import { ROAD_CLASS, type DataMeta, type FuelFile, type LoadProgress, type PlacesFile } from '../contracts';
import { encodeGraph, gzipGraph, type FxEdge, type FxNode } from './__fixtures__/encode';
import { RoutingClient, RoutingError, type RoutingLoadProgress } from './client';
import { GRAPH_FILE } from './format';
import { loadPlacesFile } from '../places/file';
import { createRoutingHandler, type LoadOptions } from './handler';
import type { WorkerRequest } from './protocol';

/** Runs the real worker handler in-process, with structured cloning (and transfer) like a real worker. */
class FakeWorker extends EventTarget {
  terminated = false;
  /** Sizes of the buffers handed over with a message (detached here, as in a real worker). */
  transferred: number[] = [];
  private readonly handle: (req: WorkerRequest) => Promise<void>;
  constructor(opts?: LoadOptions) {
    super();
    this.handle = createRoutingHandler((msg, transfer) => {
      const data = structuredClone(msg, { transfer });
      setTimeout(() => {
        if (!this.terminated) this.dispatchEvent(new MessageEvent('message', { data }));
      }, 0);
    }, opts);
  }
  postMessage(msg: WorkerRequest, transfer: Transferable[] = []): void {
    this.transferred.push(...(transfer as ArrayBuffer[]).map((b) => b.byteLength));
    const data = structuredClone(msg, { transfer });
    setTimeout(() => void this.handle(data), 0);
  }
  terminate(): void {
    this.terminated = true;
  }
}

const BASE = 'https://example.test/app/data/';

const nodes: FxNode[] = [
  { lat: 47.9, lon: 106.9 },
  { lat: 47.9, lon: 106.6 },
  { lat: 48.0, lon: 106.3 },
];
const edges: FxEdge[] = [
  { a: 0, b: 1, cls: ROAD_CLASS.trunk, surface: 'paved', name: 'А0501' },
  { a: 1, b: 2, cls: ROAD_CLASS.primary, surface: 'unpaved' },
];

const places: PlacesFile = {
  version: 1,
  places: [
    { id: 'n1', name: 'Эхлэл', kind: 'town', lat: 47.9, lon: 106.9, rank: 10, node: 0, snapM: 0 },
    { id: 'n2', name: 'Дунд', kind: 'village', lat: 47.905, lon: 106.6, rank: 5, node: 1, snapM: 550 },
    { id: 'n3', name: 'Хол', kind: 'village', lat: 47.5, lon: 106.6, rank: 5, node: 1, snapM: 44000 },
  ],
};
const fuel: FuelFile = { version: 1, stations: [{ id: 'n9', lat: 47.901, lon: 106.75, brand: 'Петровис' }] };

function meta(graphBytes: number): DataMeta {
  return {
    version: 1,
    osmTimestamp: '2026-12-01T00:00:00Z',
    builtAt: '2026-12-02T00:00:00Z',
    counts: { nodes: 3, edges: 2, shapePoints: 0, places: 3, fuel: 1, roadKm: 60 },
    files: {
      graph: { path: GRAPH_FILE, bytes: graphBytes, sha256: '' },
      places: { path: 'places.json', bytes: 0, sha256: '' },
      fuel: { path: 'fuel.json', bytes: 0, sha256: '' },
    },
  };
}

interface Served {
  body: Uint8Array | string;
  status?: number;
  headers?: Record<string, string>;
}

function serve(files: Record<string, Served>, chunk = 64, hangAfter: Record<string, number> = {}) {
  const fetchMock = vi.fn(async (url: string) => {
    const name = url.replace(BASE, '');
    const f = files[name];
    if (!f) return new Response('not found', { status: 404 });
    const bytes = typeof f.body === 'string' ? new TextEncoder().encode(f.body) : f.body;
    let off = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(ctrl) {
        // A dead link: the first bytes arrive, then nothing, ever.
        if (hangAfter[name] !== undefined && off >= hangAfter[name]) return new Promise<void>(() => {});
        if (off >= bytes.length) {
          ctrl.close();
          return;
        }
        ctrl.enqueue(bytes.slice(off, off + chunk));
        off += chunk;
      },
    });
    return new Response(stream, { status: f.status ?? 200, headers: f.headers });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function standardFiles(opts: { contentLength?: boolean; graph?: Uint8Array } = {}): Record<string, Served> {
  const gz = opts.graph ?? gzipGraph(encodeGraph(nodes, edges));
  return {
    [GRAPH_FILE]: {
      body: gz,
      headers: opts.contentLength === false ? {} : { 'content-length': String(gz.length) },
    },
    'meta.json': { body: JSON.stringify(meta(gz.length)) },
    'places.json': { body: JSON.stringify(places) },
    'fuel.json': { body: JSON.stringify(fuel) },
  };
}

function client(opts?: LoadOptions): RoutingClient {
  return new RoutingClient(BASE, () => new FakeWorker(opts) as unknown as Worker);
}

async function rejection(p: Promise<unknown>): Promise<RoutingError> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(RoutingError);
    return e as RoutingError;
  }
  throw new Error('expected a rejection');
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('RoutingClient', () => {
  it('loads with byte progress, then routes and finds things along the route', async () => {
    const files = standardFiles();
    serve(files);
    const router = client();
    const progress: LoadProgress[] = [];
    const p1 = router.load((p) => progress.push(p));
    expect(router.load()).toBe(p1);
    const m = await p1;
    expect(m.counts.edges).toBe(2);
    const total = (files[GRAPH_FILE].body as Uint8Array).length;
    expect(progress.length).toBeGreaterThan(2);
    expect(progress.every((p) => p.totalBytes === total)).toBe(true);
    for (let i = 1; i < progress.length; i++) {
      expect(progress[i].loadedBytes).toBeGreaterThanOrEqual(progress[i - 1].loadedBytes);
    }
    expect(progress[progress.length - 1].loadedBytes).toBe(total);

    const res = await router.route({ lat: 47.9, lon: 106.9 }, { lat: 48.0, lon: 106.3 }, 'fastest');
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const route = res.route;
    expect(route.coords).toBeInstanceOf(Float64Array);
    expect(route.coords.length).toBe(6);
    expect(route.segments.map((s) => s.name ?? null)).toEqual(['А0501', null]);

    const along = await router.placesAlong(route, 1000);
    expect(along.map((a) => a.item.id)).toEqual(['n1', 'n2']);
    // 556 m north of node 1, but nearer to the next edge heading north-west.
    expect(along[1].offsetM).toBeGreaterThan(400);
    expect(along[1].offsetM).toBeLessThan(556);
    const stations = await router.fuelAlong(route, 500);
    expect(stations).toHaveLength(1);
    expect(stations[0].item.brand).toBe('Петровис');
    expect(stations[0].distM).toBeGreaterThan(10_000);
    // The route is still usable after the round trips.
    expect(route.coords.length).toBe(6);
    router.terminate();
  });

  it('lets later callers listen to the same download, and tells late ones it finished', async () => {
    serve(standardFiles());
    const router = client();
    const first: LoadProgress[] = [];
    const second: LoadProgress[] = [];
    const p = router.load((x) => first.push(x));
    expect(router.load((x) => second.push(x))).toBe(p);
    await p;
    expect(second.length).toBe(first.length);
    const late: LoadProgress[] = [];
    await router.load((x) => late.push(x));
    expect(late).toEqual([first[first.length - 1]]);
  });

  it('falls back to the size in meta.json when there is no Content-Length', async () => {
    const files = standardFiles({ contentLength: false });
    serve(files);
    const router = client();
    const progress: LoadProgress[] = [];
    await router.load((p) => progress.push(p));
    const last = progress[progress.length - 1];
    expect(last.loadedBytes).toBe((files[GRAPH_FILE].body as Uint8Array).length);
    expect(last.totalBytes === null || last.totalBytes === last.loadedBytes).toBe(true);
  });

  it('accepts a graph the server already decompressed', async () => {
    const raw = new Uint8Array(encodeGraph(nodes, edges));
    serve(standardFiles({ graph: raw }));
    const router = client();
    await router.load();
    expect((await router.route(nodes[0], nodes[2], 'paved')).ok).toBe(true);
  });

  it('uses fflate when DecompressionStream is missing', async () => {
    vi.stubGlobal('DecompressionStream', undefined);
    serve(standardFiles());
    const router = client();
    await router.load();
    expect((await router.route(nodes[0], nodes[2], 'fastest')).ok).toBe(true);
  });

  it('reports not-loaded before load()', async () => {
    serve(standardFiles());
    expect(await client().route(nodes[0], nodes[2], 'fastest')).toEqual({ ok: false, reason: 'not-loaded' });
  });

  it('rejects with a network error on HTTP failures, and can retry', async () => {
    const files = standardFiles();
    const missing = { ...files };
    delete missing[GRAPH_FILE];
    serve(missing);
    const router = client();
    const err = await rejection(router.load());
    expect(err.kind).toBe('network');
    expect(await router.route(nodes[0], nodes[2], 'fastest')).toEqual({ ok: false, reason: 'not-loaded' });
    serve(files);
    await router.load();
    expect((await router.route(nodes[0], nodes[2], 'fastest')).ok).toBe(true);
  });

  it('rejects with a network error when fetch itself fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      }),
    );
    expect((await rejection(client().load())).kind).toBe('network');
  });

  it('rejects damaged data as corrupt', async () => {
    const gz = gzipGraph(encodeGraph(nodes, edges));
    const damaged = gz.slice(0, gz.length - 20);
    serve(standardFiles({ graph: damaged }));
    expect((await rejection(client().load())).kind).toBe('corrupt');

    serve({ ...standardFiles(), 'places.json': { body: '{"version":1,' } });
    expect((await rejection(client().load())).kind).toBe('corrupt');
  });

  it('rejects newer data formats as unsupported', async () => {
    serve(standardFiles({ graph: gzipGraph(encodeGraph(nodes, edges, { version: 3 })) }));
    expect((await rejection(client().load())).kind).toBe('unsupported');
    serve({ ...standardFiles(), 'meta.json': { body: JSON.stringify({ ...meta(1), version: 2 }) } });
    expect((await rejection(client().load())).kind).toBe('unsupported');
  });

  it('rejects in-flight requests on terminate()', async () => {
    serve(standardFiles());
    const router = client();
    const p = router.load();
    router.terminate();
    expect((await rejection(p)).kind).toBe('network');
    // A terminated client can load again with a fresh worker.
    await router.load();
    expect((await router.route(nodes[0], nodes[2], 'fastest')).ok).toBe(true);
  });

  it('reports the build phase after the download', async () => {
    serve(standardFiles());
    const phases: string[] = [];
    await client().load((p) => phases.push(p.phase));
    expect(phases[0]).toBe('download');
    expect(phases[phases.length - 1]).toBe('build');
    expect(phases.filter((p) => p === 'build')).toHaveLength(1);
  });

  it('fails a stalled download as a network error with detail, then retries cleanly', async () => {
    const files = standardFiles();
    serve(files, 32, { [GRAPH_FILE]: 64 });
    const router = client({ stallWarnMs: 30, stallTimeoutMs: 120 });
    const progress: RoutingLoadProgress[] = [];
    const err = await rejection(router.load((p) => progress.push(p)));
    expect(err.kind).toBe('network');
    expect(err.detail).toBe('stalled');
    const stalled = progress.filter((p) => p.phase === 'stalled');
    expect(stalled).toHaveLength(1);
    expect(stalled[0].loadedBytes).toBe(64);
    expect(stalled[0].totalBytes).toBe((files[GRAPH_FILE].body as Uint8Array).length);
    // The other files were downloaded or cancelled; nothing is left waiting.
    expect(await router.route(nodes[0], nodes[2], 'fastest')).toEqual({ ok: false, reason: 'not-loaded' });

    serve(files);
    await router.load();
    expect((await router.route(nodes[0], nodes[2], 'fastest')).ok).toBe(true);
  });

  it('stalls on any of the files, not only the graph', async () => {
    serve(standardFiles(), 64, { 'places.json': 0 });
    const phases: string[] = [];
    const err = await rejection(client({ stallWarnMs: 20, stallTimeoutMs: 80 }).load((p) => phases.push(p.phase)));
    expect(err.detail).toBe('stalled');
    expect(phases).toContain('stalled');
  });

  it('draws roads from the loaded graph, transferred as typed arrays', async () => {
    serve(standardFiles());
    const router = client();
    await expect(router.roads([106, 47, 107, 49], [ROAD_CLASS.trunk])).rejects.toMatchObject({ kind: 'network' });
    const loading = router.load();
    // Asked while loading: waits for the graph.
    const early = router.roads([106.5, 47.8, 107, 48.1], [ROAD_CLASS.trunk, ROAD_CLASS.primary]);
    await loading;
    const lines = await early;
    expect(lines.truncated).toBe(false);
    expect(Array.from(lines.roadClass)).toEqual([ROAD_CLASS.trunk, ROAD_CLASS.primary]);
    expect(Array.from(lines.surface)).toEqual([1, 2]);
    expect(Array.from(lines.offsets)).toEqual([0, 2, 4]);
    expect(lines.coords).toBeInstanceOf(Float32Array);
    expect(Array.from(lines.coords)).toEqual([106.9, 47.9, 106.6, 47.9, 106.6, 47.9, 106.3, 48.0].map(Math.fround));
    const trunkOnly = await router.roads([106.5, 47.8, 107, 48.1], [ROAD_CLASS.trunk]);
    expect(trunkOnly.roadClass.length).toBe(1);
    const none = await router.roads([90, 42, 91, 43], [ROAD_CLASS.trunk]);
    expect(none.roadClass.length).toBe(0);
    expect(Array.from(none.offsets)).toEqual([0]);
  });

  it('reports a worker that fails to start', async () => {
    serve(standardFiles());
    const router = new RoutingClient(BASE, () => {
      const w = new FakeWorker();
      setTimeout(() => w.dispatchEvent(new Event('error')), 0);
      return w as unknown as Worker;
    });
    expect((await rejection(router.load())).kind).toBe('network');
  });
});

/** The places along the test route, by id. */
async function stopsAlong(router: RoutingClient): Promise<string[]> {
  const res = await router.route({ lat: 47.9, lon: 106.9 }, { lat: 48.0, lon: 106.3 }, 'fastest');
  if (!res.ok) throw new Error('no route');
  return (await router.placesAlong(res.route, 1000)).map((a) => a.item.id);
}

describe('RoutingClient and the page\'s places (a11y-perf-7)', () => {
  // A data directory of its own: workers of earlier tests may still be fetching from BASE.
  const OWN = 'https://example.test/shared/data/';
  const sharing = () => new RoutingClient(OWN, () => new FakeWorker() as unknown as Worker, true);
  const placeFetches = (m: { mock: { calls: unknown[][] } }) => m.mock.calls.filter(([url]) => url === OWN + 'places.json').length;
  /** Serves the standard files from OWN; `fail` answers the first request for places.json with 503. */
  const serveOwn = (fail = false) => {
    const inner = serve(standardFiles());
    let failed = !fail;
    const fetchMock = vi.fn(async (url: string) => {
      if (!url.startsWith(OWN)) return new Response('not found', { status: 404 });
      if (!failed && url.endsWith('places.json')) {
        failed = true;
        return new Response('', { status: 503 });
      }
      return inner(url.replace(OWN, BASE));
    });
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  };

  it('downloads places.json itself when the page\'s download fails', async () => {
    const fetchMock = serveOwn(true);
    const page = loadPlacesFile(OWN);
    page.catch(() => {});
    const router = sharing();
    await router.load();
    await expect(page).rejects.toMatchObject({ kind: 'network' });
    expect(placeFetches(fetchMock)).toBe(2);
    expect(await stopsAlong(router)).toEqual(['n1', 'n2']);
    router.terminate();
  });

  it('waits for the page\'s download instead of starting its own, or takes the copy it has', async () => {
    const fetchMock = serveOwn();
    const page = loadPlacesFile(OWN);
    const router = sharing();
    await Promise.all([router.load(), page]);
    expect(placeFetches(fetchMock)).toBe(1);
    expect(await stopsAlong(router)).toEqual(['n1', 'n2']);
    router.terminate();
    // A later worker (after a failed graph download) is handed the copy at once.
    const again = sharing();
    await again.load();
    expect(placeFetches(fetchMock)).toBe(1);
    expect(await stopsAlong(again)).toEqual(['n1', 'n2']);
    again.terminate();
  });
});

describe('RoutingClient and the page\'s early request for the road network (a11y-perf-2)', () => {
  const OWN = 'https://example.test/early/data/';
  const GRAPH_URL = OWN + GRAPH_FILE;
  /** Serves the standard files from OWN; `graphStatus` answers the graph with that status. */
  const serveOwn = (graphStatus = 200) => {
    const files = standardFiles();
    const inner = serve(files);
    const fetchMock = vi.fn(async (url: string) => {
      if (!url.startsWith(OWN)) return new Response('not found', { status: 404 });
      if (url === GRAPH_URL && graphStatus !== 200) return new Response('', { status: graphStatus });
      return inner(url.replace(OWN, BASE));
    });
    vi.stubGlobal('fetch', fetchMock);
    return { fetchMock, total: (files[GRAPH_FILE].body as Uint8Array).length };
  };
  const graphFetches = (m: { mock: { calls: unknown[][] } }) => m.mock.calls.filter(([url]) => url === GRAPH_URL).length;
  /** What index.html's inline script leaves for the app. */
  const pageAsks = (fetchMock: (url: string) => Promise<Response>) => {
    const win: { zamchGraph?: { url: string; res: Promise<Response> } } = {
      zamchGraph: { url: GRAPH_URL, res: fetchMock(GRAPH_URL) },
    };
    vi.stubGlobal('window', win);
    return win;
  };

  it('reads the page\'s request and transfers the bytes: the graph is downloaded once, with progress', async () => {
    const { fetchMock, total } = serveOwn();
    const win = pageAsks(fetchMock);
    let worker: FakeWorker | null = null;
    const router = new RoutingClient(OWN, () => (worker = new FakeWorker()) as unknown as Worker, true);
    const progress: RoutingLoadProgress[] = [];
    await router.load((p) => progress.push(p));
    expect(win.zamchGraph).toBeUndefined();
    expect(graphFetches(fetchMock)).toBe(1);
    expect(worker!.transferred).toEqual([total]);
    const download = progress.filter((p) => p.phase === 'download');
    expect(download.length).toBeGreaterThan(1);
    expect(download.at(-1)!.loadedBytes).toBe(total);
    expect(progress.at(-1)!.phase).toBe('build');
    expect(await stopsAlong(router)).toEqual(['n1', 'n2']);
    router.terminate();
  });

  it('fails as the page\'s request failed, and a retry downloads the graph itself', async () => {
    const { fetchMock } = serveOwn(503);
    pageAsks(fetchMock);
    const router = new RoutingClient(OWN, () => new FakeWorker() as unknown as Worker, true);
    const err = await rejection(router.load());
    expect(err.kind).toBe('network');
    expect(graphFetches(fetchMock)).toBe(1);
    const again = serveOwn();
    await router.load();
    expect(graphFetches(again.fetchMock)).toBe(1);
    expect(await stopsAlong(router)).toEqual(['n1', 'n2']);
    router.terminate();
  });

  it('leaves a request for another file alone', async () => {
    const { fetchMock } = serveOwn();
    const win = pageAsks(fetchMock);
    win.zamchGraph!.url = OWN + 'old.bin.gz';
    const router = new RoutingClient(OWN, () => new FakeWorker() as unknown as Worker, true);
    await router.load();
    expect(win.zamchGraph).toBeDefined();
    expect(graphFetches(fetchMock)).toBe(2);
    router.terminate();
  });
});
