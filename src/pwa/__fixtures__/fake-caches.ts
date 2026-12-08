/**
 * In-memory CacheStorage and fetch for testing the service worker logic in
 * Node. Only what sw-runtime.ts uses is implemented. Entries keep insertion
 * order like the real Cache API (a put of an existing key moves it to the end).
 */

interface Stored {
  url: string;
  body: ArrayBuffer;
  status: number;
  statusText: string;
  headers: [string, string][];
}

function urlOf(req: RequestInfo | URL): string {
  if (typeof req === 'string') return new URL(req).href;
  if (req instanceof URL) return req.href;
  return req.url;
}

function withoutSearch(url: string): string {
  const u = new URL(url);
  return u.origin + u.pathname;
}

export class FakeCache {
  entries: Stored[] = [];
  /** When set, the next put throws it once. */
  failNextPut: Error | null = null;

  async match(req: RequestInfo | URL, opts?: CacheQueryOptions): Promise<Response | undefined> {
    const url = urlOf(req);
    const e = this.entries.find((x) =>
      opts?.ignoreSearch ? withoutSearch(x.url) === withoutSearch(url) : x.url === url,
    );
    return e
      ? new Response(e.body.slice(0), { status: e.status, statusText: e.statusText, headers: e.headers })
      : undefined;
  }

  async put(req: RequestInfo | URL, res: Response): Promise<void> {
    if (this.failNextPut) {
      const err = this.failNextPut;
      this.failNextPut = null;
      throw err;
    }
    const url = urlOf(req);
    const body = await res.arrayBuffer();
    this.entries = this.entries.filter((x) => x.url !== url);
    this.entries.push({ url, body, status: res.status, statusText: res.statusText, headers: [...res.headers] });
  }

  async delete(req: RequestInfo | URL): Promise<boolean> {
    const url = urlOf(req);
    const before = this.entries.length;
    this.entries = this.entries.filter((x) => x.url !== url);
    return this.entries.length !== before;
  }

  async keys(req?: RequestInfo | URL, opts?: CacheQueryOptions): Promise<Request[]> {
    const url = req === undefined ? undefined : urlOf(req);
    return this.entries
      .filter(
        (x) =>
          url === undefined || (opts?.ignoreSearch ? withoutSearch(x.url) === withoutSearch(url) : x.url === url),
      )
      .map((e) => new Request(e.url));
  }

  urls(): string[] {
    return this.entries.map((e) => e.url);
  }
}

export class FakeCacheStorage {
  readonly map = new Map<string, FakeCache>();

  async open(name: string): Promise<FakeCache> {
    let c = this.map.get(name);
    if (!c) {
      c = new FakeCache();
      this.map.set(name, c);
    }
    return c;
  }

  async has(name: string): Promise<boolean> {
    return this.map.has(name);
  }

  async delete(name: string): Promise<boolean> {
    return this.map.delete(name);
  }

  async keys(): Promise<string[]> {
    return [...this.map.keys()];
  }

  async match(req: RequestInfo | URL, opts?: CacheQueryOptions): Promise<Response | undefined> {
    for (const c of this.map.values()) {
      const hit = await c.match(req, opts);
      if (hit) return hit;
    }
    return undefined;
  }

  asCacheStorage(): CacheStorage {
    return this as unknown as CacheStorage;
  }
}

export type Route = (req: Request) => Response | Promise<Response>;

export interface FakeFetch {
  (input: Request | string): Promise<Response>;
  calls: { url: string; cache: RequestCache }[];
  routes: Map<string, Route>;
  /** URLs the browser's HTTP cache holds: the only ones a `cache: 'only-if-cached'` request gets. */
  httpCache: Set<string>;
}

/** fetch that answers from a route table keyed by absolute URL (search ignored when no exact match). */
export function fakeFetch(routes: Record<string, Route> = {}): FakeFetch {
  const table = new Map(Object.entries(routes));
  const fn = (async (input: Request | string) => {
    const req = typeof input === 'string' ? new Request(input) : input;
    fn.calls.push({ url: req.url, cache: req.cache });
    if (req.cache === 'only-if-cached' && !fn.httpCache.has(req.url)) {
      throw new TypeError(`Not in the HTTP cache: ${req.url}`);
    }
    const route = table.get(req.url) ?? table.get(withoutSearch(req.url));
    if (!route) throw new TypeError(`Failed to fetch ${req.url}`);
    return route(req);
  }) as FakeFetch;
  fn.calls = [];
  fn.routes = table;
  fn.httpCache = new Set();
  return fn;
}

/** A FetchContext that records waitUntil promises; `settle()` waits for all of them. */
export function fetchContext(preloadResponse?: Promise<Response | undefined>) {
  const pending: Promise<unknown>[] = [];
  return {
    preloadResponse,
    waitUntil(p: Promise<unknown>) {
      pending.push(p);
    },
    async settle() {
      for (let i = 0; i < pending.length; i++) await pending[i];
    },
  };
}

/** A navigation request (Node's Request cannot be constructed with mode "navigate"). */
export function navigationRequest(url: string): Request {
  const req = new Request(url);
  Object.defineProperty(req, 'mode', { value: 'navigate' });
  return req;
}

export const never = <T>() => new Promise<T>(() => undefined);
