import type {
  AlongItem,
  DataMeta,
  FuelStation,
  LatLon,
  LoadProgress,
  Place,
  Profile,
  Route,
  RouteResult,
  Router,
} from '../contracts';
import { RoutingError } from './errors';
import type { WorkerRequest, WorkerResponse } from './protocol';

export { RoutingError, isRoutingError, type RoutingErrorKind } from './errors';

/** Distributive Omit, so each request variant keeps its own fields. */
type RequestBody = WorkerRequest extends infer R ? (R extends WorkerRequest ? Omit<R, 'id'> : never) : never;

interface Pending {
  resolve: (msg: WorkerResponse) => void;
  reject: (err: RoutingError) => void;
  onProgress?: (p: LoadProgress) => void;
}

function spawnWorker(): Worker {
  return new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
}

/**
 * Main-thread side of the router. The road graph lives in a Web Worker,
 * created on the first load(); every call is a message round trip.
 *
 *   const router = new RoutingClient(import.meta.env.BASE_URL + 'data/');
 *   await router.load((p) => showProgress(p));
 *   const res = await router.route(a, b, 'fastest');
 *
 * Errors reject with RoutingError ({ kind: 'network' | 'corrupt' |
 * 'unsupported' }). A failed load() may be retried by calling load() again.
 */
export class RoutingClient implements Router {
  private readonly dataBaseUrl: string;
  private readonly createWorker: () => Worker;
  private worker: Worker | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private loadPromise: Promise<DataMeta> | null = null;
  private readonly progressListeners = new Set<(p: LoadProgress) => void>();
  private lastProgress: LoadProgress | null = null;
  private loading = false;

  /**
   * @param dataBaseUrl URL of the data directory, ending with '/', e.g. import.meta.env.BASE_URL + 'data/'.
   * @param createWorker For tests; defaults to the bundled routing worker.
   */
  constructor(dataBaseUrl: string, createWorker: () => Worker = spawnWorker) {
    this.dataBaseUrl = dataBaseUrl.endsWith('/') ? dataBaseUrl : dataBaseUrl + '/';
    this.createWorker = createWorker;
  }

  /** Loads the road network, places and fuel stations once; later calls return the same promise. */
  load(onProgress?: (p: LoadProgress) => void): Promise<DataMeta> {
    if (!this.loadPromise) {
      this.lastProgress = null;
      this.loading = true;
      const settle = () => {
        // A newer load (after terminate()) owns the listeners now.
        if (this.loadPromise !== promise) return;
        this.loading = false;
        this.progressListeners.clear();
      };
      const promise: Promise<DataMeta> = this.request(
        { type: 'load', baseUrl: absoluteUrl(this.dataBaseUrl) },
        (p) => {
          this.lastProgress = p;
          for (const l of this.progressListeners) l(p);
        },
      ).then(
        (msg) => {
          settle();
          if (msg.type !== 'loaded') throw new RoutingError('corrupt', `Unexpected reply ${msg.type}`);
          return msg.meta;
        },
        (err: RoutingError) => {
          settle();
          // Allow a retry; this promise stays rejected for whoever holds it.
          if (this.loadPromise === promise) this.loadPromise = null;
          throw err;
        },
      );
      this.loadPromise = promise;
    }
    if (onProgress) {
      // A late listener first hears where the download is (or that it finished).
      if (this.lastProgress) onProgress(this.lastProgress);
      if (this.loading) this.progressListeners.add(onProgress);
    }
    return this.loadPromise;
  }

  async route(from: LatLon, to: LatLon, profile: Profile): Promise<RouteResult> {
    if (!this.loadPromise) return { ok: false, reason: 'not-loaded' };
    try {
      await this.loadPromise;
    } catch {
      return { ok: false, reason: 'not-loaded' };
    }
    const msg = await this.request({ type: 'route', from: plain(from), to: plain(to), profile });
    if (msg.type !== 'route') throw new RoutingError('corrupt', `Unexpected reply ${msg.type}`);
    return msg.result;
  }

  async placesAlong(route: Route, maxOffsetM: number): Promise<AlongItem<Place>[]> {
    return (await this.along('places', route, maxOffsetM)) as AlongItem<Place>[];
  }

  async fuelAlong(route: Route, maxOffsetM: number): Promise<AlongItem<FuelStation>[]> {
    return (await this.along('fuel', route, maxOffsetM)) as AlongItem<FuelStation>[];
  }

  /** Stops the worker and rejects anything in flight. The client can be loaded again afterwards. */
  terminate(): void {
    this.worker?.terminate();
    this.worker = null;
    this.loadPromise = null;
    this.lastProgress = null;
    this.loading = false;
    this.progressListeners.clear();
    this.rejectAll(new RoutingError('network', 'Routing worker terminated'));
  }

  private async along(what: 'places' | 'fuel', route: Route, maxOffsetM: number) {
    await this.load();
    // Copied, not transferred: the caller keeps using the route.
    const msg = await this.request({
      type: 'along',
      what,
      coords: route.coords,
      cumDistM: route.cumDistM,
      maxOffsetM,
    });
    if (msg.type !== 'along') throw new RoutingError('corrupt', `Unexpected reply ${msg.type}`);
    return msg.items;
  }

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    if (typeof Worker === 'undefined' && this.createWorker === spawnWorker) {
      throw new RoutingError('unsupported', 'This browser has no Web Workers');
    }
    let worker: Worker;
    try {
      worker = this.createWorker();
    } catch (cause) {
      throw new RoutingError('unsupported', 'Could not start the routing worker', { cause });
    }
    worker.addEventListener('message', (ev: MessageEvent<WorkerResponse>) => this.onMessage(ev.data));
    worker.addEventListener('error', (ev: Event) => {
      // The worker script failed to load or crashed: nothing in flight will be answered.
      ev.preventDefault?.();
      const message = (ev as ErrorEvent).message || 'Routing worker failed';
      this.worker?.terminate();
      this.worker = null;
      this.loadPromise = null;
      this.rejectAll(new RoutingError('network', message));
    });
    worker.addEventListener('messageerror', () => {
      this.rejectAll(new RoutingError('corrupt', 'Routing worker sent an unreadable message'));
    });
    this.worker = worker;
    return worker;
  }

  private request(body: RequestBody, onProgress?: (p: LoadProgress) => void): Promise<WorkerResponse> {
    return new Promise<WorkerResponse>((resolve, reject) => {
      let worker: Worker;
      try {
        worker = this.ensureWorker();
      } catch (e) {
        reject(e);
        return;
      }
      const id = this.nextId++;
      this.pending.set(id, { resolve, reject, onProgress });
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- Worker.postMessage has no target origin
      worker.postMessage({ ...body, id } as WorkerRequest);
    });
  }

  private onMessage(msg: WorkerResponse): void {
    const p = this.pending.get(msg.id);
    if (!p) return;
    if (msg.type === 'progress') {
      p.onProgress?.(msg.progress);
      return;
    }
    this.pending.delete(msg.id);
    if (msg.type === 'error') p.reject(new RoutingError(msg.kind, msg.message));
    else p.resolve(msg);
  }

  private rejectAll(err: RoutingError): void {
    const all = [...this.pending.values()];
    this.pending.clear();
    for (const p of all) p.reject(err);
  }
}

/** Only the coordinates: callers may pass richer objects (e.g. a Place). */
function plain(p: LatLon): LatLon {
  return { lat: p.lat, lon: p.lon };
}

/** The worker resolves URLs against its own script URL, so hand it an absolute one. */
function absoluteUrl(url: string): string {
  try {
    const base = typeof location !== 'undefined' ? location.href : undefined;
    return new URL(url, base).href;
  } catch {
    return url;
  }
}
