import type { DataMeta, FuelFile, FuelStation, Place, PlacesFile } from '../contracts';
import { RoutingEngine } from './engine';
import { RoutingError } from './errors';
import { decodeGraph, GRAPH_FILE } from './format';
import { type FetchOptions, fetchBytes, fetchJson, gunzip } from './load';
import type { RoutingLoadProgress, WorkerRequest, WorkerResponse } from './protocol';

/** Download clocks (see load.ts); tests shorten them. */
export type LoadOptions = Pick<FetchOptions, 'stallWarnMs' | 'stallTimeoutMs' | 'timeoutMs'>;

export type Post = (msg: WorkerResponse, transfer?: Transferable[]) => void;

export interface LoadedData {
  meta: DataMeta;
  engine: RoutingEngine;
}

function checkMeta(v: unknown): DataMeta {
  if (!v || typeof v !== 'object') throw new RoutingError('corrupt', 'meta.json is not an object');
  const meta = v as DataMeta;
  if (meta.version !== 1) throw new RoutingError('unsupported', `meta.json version ${String(meta.version)}`);
  return meta;
}

function checkPlaces(v: unknown): Place[] {
  const file = v as PlacesFile | null;
  if (!file || typeof file !== 'object') throw new RoutingError('corrupt', 'places.json is not an object');
  if (file.version !== 1) throw new RoutingError('unsupported', `places.json version ${String(file.version)}`);
  if (!Array.isArray(file.places)) throw new RoutingError('corrupt', 'places.json has no places');
  return file.places;
}

function checkFuel(v: unknown): FuelStation[] {
  const file = v as FuelFile | null;
  if (!file || typeof file !== 'object') throw new RoutingError('corrupt', 'fuel.json is not an object');
  if (file.version !== 1) throw new RoutingError('unsupported', `fuel.json version ${String(file.version)}`);
  if (!Array.isArray(file.stations)) throw new RoutingError('corrupt', 'fuel.json has no stations');
  return file.stations;
}

/**
 * The road network as the page downloads it (routing/early.ts): its bytes,
 * and the page's progress and stall reports, which loadRoutingData takes as
 * it would take its own download's (it sets the two callbacks).
 */
export interface PageGraph {
  bytes: Promise<Uint8Array>;
  onProgress?: (loaded: number, total: number | null) => void;
  onStall?: (stalled: boolean) => void;
}

/**
 * Downloads meta.json, the graph (GRAPH_FILE), places.json and fuel.json in parallel and
 * builds the engine. `pagePlaces`, when given, is the page's own copy of places.json (or
 * its promise; null from it means: download it after all), so the file is not
 * downloaded twice. Progress counts the graph download (the only large
 * file); when the server sends no Content-Length, the size recorded in
 * meta.json is used as the total. The phase turns 'stalled' while any of the
 * files has received nothing for STALL_WARN_MS, and 'build' once everything
 * is downloaded. When one file fails, the others are cancelled. `pageGraph`,
 * when given, is the page's own download of the graph (not fetched again).
 */
export async function loadRoutingData(
  baseUrl: string,
  onProgress?: (p: RoutingLoadProgress) => void,
  opts: LoadOptions = {},
  pagePlaces?: Place[] | Promise<Place[] | null> | null,
  pageGraph?: PageGraph,
): Promise<LoadedData> {
  const ctrl = new AbortController();
  let metaBytes: number | null = null;
  let loaded = 0;
  let length: number | null = null;
  let stalledFiles = 0;
  const report = () => {
    let total = length ?? metaBytes;
    if (total !== null && loaded > total) total = null;
    onProgress?.({ loadedBytes: loaded, totalBytes: total, phase: stalledFiles > 0 ? 'stalled' : 'download' });
  };
  const common = (): FetchOptions => ({
    ...opts,
    signal: ctrl.signal,
    onStall: (stalled) => {
      stalledFiles += stalled ? 1 : -1;
      report();
    },
  });
  const metaP = fetchJson(baseUrl + 'meta.json', common()).then((v) => {
    const meta = checkMeta(v);
    const bytes = meta.files?.graph?.bytes;
    if (typeof bytes === 'number' && bytes > 0) metaBytes = bytes;
    return meta;
  });
  const graphOpts: FetchOptions = {
    ...common(),
    onProgress: (l, len) => {
      loaded = l;
      length = len;
      report();
    },
  };
  let graphP: Promise<Uint8Array>;
  if (pageGraph) {
    pageGraph.onProgress = graphOpts.onProgress;
    pageGraph.onStall = graphOpts.onStall;
    graphP = pageGraph.bytes;
  } else graphP = fetchBytes(baseUrl + GRAPH_FILE, graphOpts);
  const placesP = Promise.resolve(pagePlaces ?? null).then((given) =>
    given ? checkPlaces({ version: 1, places: given }) : fetchJson(baseUrl + 'places.json', common()).then(checkPlaces),
  );
  const fuelP = fetchJson(baseUrl + 'fuel.json', common()).then(checkFuel);
  // Avoid unhandled rejections while another download fails first.
  for (const p of [metaP, graphP, placesP, fuelP]) p.catch(() => {});

  let downloaded: [DataMeta, Uint8Array, Place[], FuelStation[]];
  try {
    downloaded = await Promise.all([metaP, graphP, placesP, fuelP]);
  } catch (e) {
    ctrl.abort();
    throw e;
  }
  const [meta, gz, places, fuel] = downloaded;
  onProgress?.({ loadedBytes: gz.length, totalBytes: gz.length, phase: 'build' });
  const graph = decodeGraph(await gunzip(gz));
  return { meta, engine: new RoutingEngine(graph, places, fuel) };
}

function toRoutingError(e: unknown): RoutingError {
  if (e instanceof RoutingError) return e;
  return new RoutingError('corrupt', e instanceof Error ? e.message : String(e), { cause: e });
}

/**
 * The worker's message handler, separate from the worker global so it can run
 * in tests. Requests are answered in order; route results transfer their
 * typed arrays instead of copying them.
 */
export function createRoutingHandler(post: Post, opts: LoadOptions = {}): (req: WorkerRequest) => Promise<void> {
  let loading: Promise<LoadedData> | null = null;
  let loadingUrl = '';
  let data: LoadedData | null = null;
  /** Hands a load waiting for the page's places (places: 'later') what arrived. */
  let placesArrived: ((places: Place[] | null) => void) | null = null;
  /** A load waiting for the page's download of the graph (graph: 'later'). */
  let pageGraph: (PageGraph & { settle: (bytes: Uint8Array | RoutingError) => void }) | null = null;

  const fail = (id: number, e: unknown) => {
    const err = toRoutingError(e);
    post(
      err.detail
        ? { id, type: 'error', kind: err.kind, message: err.message, detail: err.detail }
        : { id, type: 'error', kind: err.kind, message: err.message },
    );
  };

  return async (req) => {
    try {
      switch (req.type) {
        case 'places': {
          placesArrived?.(req.places);
          placesArrived = null;
          return;
        }
        case 'graph': {
          const e = req.error;
          pageGraph?.settle(req.bytes ?? new RoutingError(e!.kind, e!.message, e!.detail ? { detail: e!.detail } : undefined));
          pageGraph = null;
          return;
        }
        case 'graph-progress': {
          if ('stalled' in req) pageGraph?.onStall?.(req.stalled);
          else pageGraph?.onProgress?.(req.loaded, req.total);
          return;
        }
        case 'load': {
          if (!loading || loadingUrl !== req.baseUrl) {
            loadingUrl = req.baseUrl;
            data = null;
            placesArrived?.(null);
            placesArrived = null;
            pageGraph?.settle(new RoutingError('network', 'A newer load replaced this one'));
            pageGraph = null;
            const places =
              req.places === 'later'
                ? new Promise<Place[] | null>((resolve) => (placesArrived = resolve))
                : (req.places ?? null);
            let graph: PageGraph | undefined;
            if (req.graph === 'later') {
              let settle!: (bytes: Uint8Array | RoutingError) => void;
              const bytes = new Promise<Uint8Array>((resolve, reject) => {
                settle = (b) => (b instanceof RoutingError ? reject(b) : resolve(b));
              });
              pageGraph = { bytes, settle };
              graph = pageGraph;
            }
            loading = loadRoutingData(
              req.baseUrl,
              (progress) => post({ id: req.id, type: 'progress', progress }),
              opts,
              places,
              graph,
            );
            loading.then(
              (d) => (data = d),
              () => (loading = null),
            );
          }
          const d = await loading;
          post({ id: req.id, type: 'loaded', meta: d.meta });
          return;
        }
        case 'route': {
          if (!data) {
            post({ id: req.id, type: 'route', result: { ok: false, reason: 'not-loaded' } });
            return;
          }
          const result = data.engine.route(req.from, req.to, req.profile);
          const transfer: Transferable[] = result.ok
            ? [result.route.coords.buffer, result.route.cumDistM.buffer, result.route.cumTimeS.buffer]
            : [];
          post({ id: req.id, type: 'route', result }, transfer);
          return;
        }
        case 'along': {
          if (!data) throw new RoutingError('network', 'Road network is not loaded');
          const line = { coords: req.coords, cumDistM: req.cumDistM };
          const items =
            req.what === 'places'
              ? data.engine.placesAlong(line, req.maxOffsetM)
              : data.engine.fuelAlong(line, req.maxOffsetM);
          post({ id: req.id, type: 'along', items });
          return;
        }
        case 'roads': {
          if (!data) throw new RoutingError('network', 'Road network is not loaded');
          const lines = data.engine.roads(req.bbox, req.classes);
          post({ id: req.id, type: 'roads', lines }, [
            lines.roadClass.buffer,
            lines.surface.buffer,
            lines.offsets.buffer,
            lines.coords.buffer,
          ]);
          return;
        }
      }
    } catch (e) {
      fail(req.id, e);
    }
  };
}
