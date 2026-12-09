import type {
  AlongItem,
  DataMeta,
  FuelStation,
  LatLon,
  Place,
  Profile,
  RoadClassId,
  Route,
  RouteResult,
  Router,
} from '../contracts';
import { placesFileIfLoading, placesFileNow } from '../places/file';
import { takeEarlyGraph } from './early';
import { RoutingError } from './errors';
import { GRAPH_FILE } from './format';
import { fetchBytes, toArrayBuffer } from './load';
import type { RoutingLoadProgress, WorkerRequest, WorkerResponse } from './protocol';
import type { RoadLinesResult } from './roads';

export { RoutingError, isRoutingError, type RoutingErrorDetail, type RoutingErrorKind } from './errors';
export { DOWNLOAD_TIMEOUT_MS, STALL_TIMEOUT_MS, STALL_WARN_MS } from './load';
export type { LoadPhase, RoutingLoadProgress } from './protocol';
export { MAX_ROAD_VERTICES, type RoadLinesResult } from './roads';

/** Distributive Omit, so each request variant keeps its own fields. */
type RequestBody = WorkerRequest extends infer R ? (R extends WorkerRequest ? Omit<R, 'id'> : never) : never;

interface Pending {
  resolve: (msg: WorkerResponse) => void;
  reject: (err: RoutingError) => void;
  onProgress?: (p: RoutingLoadProgress) => void;
}

/** The page's own graph download tells the worker how it goes at most this often (ms). */
const PAGE_PROGRESS_MS = 100;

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
 * 'unsupported' }, and for a download that hangs, detail 'stalled' or
 * 'timeout'). A failed load() may be retried by calling load() again, or by
 * terminate() and load().
 *
 * Load progress (RoutingLoadProgress) carries a phase: 'download', 'stalled'
 * (nothing has arrived for STALL_WARN_MS; it fails after STALL_TIMEOUT_MS
 * unless bytes come back) and 'build' (downloaded, being decoded). Announce
 * phase changes, not every tick.
 */
export class RoutingClient implements Router {
  private readonly dataBaseUrl: string;
  private readonly createWorker: () => Worker;
  private worker: Worker | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private loadPromise: Promise<DataMeta> | null = null;
  private readonly progressListeners = new Set<(p: RoutingLoadProgress) => void>();
  private lastProgress: RoutingLoadProgress | null = null;
  private loading = false;

  private readonly sharePage: boolean;

  /**
   * @param dataBaseUrl URL of the data directory, ending with '/', e.g. import.meta.env.BASE_URL + 'data/'.
   * @param createWorker For tests; defaults to the bundled routing worker.
   * @param sharePage Hand the worker the page's copy of places.json (places/file.ts) and the
   *   page's early request for the road network (early.ts) instead of letting it download
   *   them again. On by default with the bundled worker.
   */
  constructor(dataBaseUrl: string, createWorker: () => Worker = spawnWorker, sharePage = createWorker === spawnWorker) {
    this.dataBaseUrl = dataBaseUrl.endsWith('/') ? dataBaseUrl : dataBaseUrl + '/';
    this.createWorker = createWorker;
    this.sharePage = sharePage;
  }

  /**
   * Loads the road network, places and fuel stations once; later calls return
   * the same promise. A listener added while loading first hears the latest
   * progress. places.json is not downloaded again when the page has it (or is
   * downloading it): the worker is handed that copy. Neither is the road
   * network when the page asked for it before the app started (early.ts): the
   * page reads that response and transfers the bytes.
   */
  load(onProgress?: (p: RoutingLoadProgress) => void): Promise<DataMeta> {
    if (!this.loadPromise) {
      this.lastProgress = null;
      this.loading = true;
      const settle = () => {
        // A newer load (after terminate()) owns the listeners now.
        if (this.loadPromise !== promise) return;
        this.loading = false;
        this.progressListeners.clear();
      };
      const request: { type: 'load'; baseUrl: string; places?: Place[] | 'later'; graph?: 'later' } = {
        type: 'load',
        baseUrl: absoluteUrl(this.dataBaseUrl),
      };
      const pending = this.sharePage ? placesFileIfLoading(this.dataBaseUrl) : undefined;
      const now = this.sharePage ? placesFileNow(this.dataBaseUrl) : undefined;
      if (now) request.places = now;
      else if (pending) request.places = 'later';
      const graphUrl = request.baseUrl + GRAPH_FILE;
      const early = this.sharePage ? takeEarlyGraph(graphUrl) : null;
      if (early) request.graph = 'later';
      const promise: Promise<DataMeta> = this.request(
        request,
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
      if (!now && pending) {
        // The worker waits for them; on failure it downloads them itself.
        const worker = this.worker;
        const send = (places: Place[] | null) => {
          // oxlint-disable-next-line unicorn/require-post-message-target-origin -- Worker.postMessage has no target origin
          if (worker && this.worker === worker) worker.postMessage({ type: 'places', places, id: this.nextId++ } as WorkerRequest);
        };
        pending.then(send, () => send(null));
      }
      if (early) this.handOverGraph(graphUrl, early, promise);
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

  /**
   * Roads of the given classes whose geometry meets bbox [w, s, e, n], with
   * their full shape geometry, for drawing on the map. The typed arrays are
   * transferred from the worker, not copied. Lines are grouped by class in the
   * order given, which is also the priority under the MAX_ROAD_VERTICES cap
   * (`truncated` says whether anything was left out). Cheap enough for every
   * map moveend: a z8 view of all classes (≈ 110 000 lines, 350 000
   * vertices) takes about 5 ms round trip in Chromium on a laptop, all trunk to
   * secondary roads of Mongolia about 2 ms. Drawing that many lines is the
   * expensive part, so ask only for the classes the zoom level shows.
   *
   * Never starts the download itself: rejects with RoutingError('network')
   * when load() has not been called or failed; waits while it is running.
   */
  async roads(bbox: [number, number, number, number], classes: RoadClassId[]): Promise<RoadLinesResult> {
    if (!this.loadPromise) throw new RoutingError('network', 'Road network is not loaded');
    await this.loadPromise;
    const msg = await this.request({
      type: 'roads',
      bbox: [bbox[0], bbox[1], bbox[2], bbox[3]],
      classes: [...classes],
    });
    if (msg.type !== 'roads') throw new RoutingError('corrupt', `Unexpected reply ${msg.type}`);
    return msg.lines;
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

  /**
   * Reads the page's early request for the road network and hands the worker
   * its progress, then its bytes (the buffer transferred, not copied), or how
   * it failed: the worker's load then fails the same way. Stops reading when
   * the load fails for another reason or the worker is gone.
   */
  private handOverGraph(url: string, res: Promise<Response>, load: Promise<DataMeta>): void {
    const worker = this.worker;
    const ctrl = new AbortController();
    load.catch(() => ctrl.abort());
    const send = (body: RequestBody, transfer: Transferable[] = []) => {
      if (!worker || this.worker !== worker) {
        ctrl.abort();
        return;
      }
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- Worker.postMessage has no target origin
      worker.postMessage({ ...body, id: this.nextId++ } as WorkerRequest, transfer);
    };
    let said = 0;
    fetchBytes(url, {
      started: res,
      signal: ctrl.signal,
      onProgress: (loaded, total) => {
        const t = Date.now();
        if (t - said < PAGE_PROGRESS_MS && loaded !== total) return;
        said = t;
        send({ type: 'graph-progress', loaded, total });
      },
      onStall: (stalled) => send({ type: 'graph-progress', stalled }),
    }).then(
      (bytes) => {
        const buffer = toArrayBuffer(bytes);
        send({ type: 'graph', bytes: new Uint8Array(buffer) }, [buffer]);
      },
      (err: unknown) => {
        const e = err instanceof RoutingError ? err : new RoutingError('network', String(err));
        send({
          type: 'graph',
          bytes: null,
          error: e.detail ? { kind: e.kind, message: e.message, detail: e.detail } : { kind: e.kind, message: e.message },
        });
      },
    );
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

  private request(body: RequestBody, onProgress?: (p: RoutingLoadProgress) => void): Promise<WorkerResponse> {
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
    if (msg.type === 'error') {
      p.reject(new RoutingError(msg.kind, msg.message, msg.detail ? { detail: msg.detail } : undefined));
    }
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
