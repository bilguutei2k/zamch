import type { DataMeta, FuelFile, FuelStation, LoadProgress, Place, PlacesFile } from '../contracts';
import { RoutingEngine } from './engine';
import { RoutingError } from './errors';
import { decodeGraph } from './format';
import { fetchBytes, fetchJson, gunzip } from './load';
import type { WorkerRequest, WorkerResponse } from './protocol';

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
 * Downloads meta.json, graph.bin.gz, places.json and fuel.json in parallel and
 * builds the engine. Progress counts the graph download (the only large
 * file); when the server sends no Content-Length, the size recorded in
 * meta.json is used as the total.
 */
export async function loadRoutingData(baseUrl: string, onProgress?: (p: LoadProgress) => void): Promise<LoadedData> {
  let metaBytes: number | null = null;
  const report = (loaded: number, contentLength: number | null) => {
    let total = contentLength ?? metaBytes;
    if (total !== null && loaded > total) total = null;
    onProgress?.({ loadedBytes: loaded, totalBytes: total });
  };
  const metaP = fetchJson(baseUrl + 'meta.json').then((v) => {
    const meta = checkMeta(v);
    const bytes = meta.files?.graph?.bytes;
    if (typeof bytes === 'number' && bytes > 0) metaBytes = bytes;
    return meta;
  });
  const graphP = fetchBytes(baseUrl + 'graph.bin.gz', report);
  const placesP = fetchJson(baseUrl + 'places.json').then(checkPlaces);
  const fuelP = fetchJson(baseUrl + 'fuel.json').then(checkFuel);
  // Avoid unhandled rejections while another download fails first.
  for (const p of [metaP, graphP, placesP, fuelP]) p.catch(() => {});

  const [meta, gz, places, fuel] = await Promise.all([metaP, graphP, placesP, fuelP]);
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
export function createRoutingHandler(post: Post): (req: WorkerRequest) => Promise<void> {
  let loading: Promise<LoadedData> | null = null;
  let loadingUrl = '';
  let data: LoadedData | null = null;

  const fail = (id: number, e: unknown) => {
    const err = toRoutingError(e);
    post({ id, type: 'error', kind: err.kind, message: err.message });
  };

  return async (req) => {
    try {
      switch (req.type) {
        case 'load': {
          if (!loading || loadingUrl !== req.baseUrl) {
            loadingUrl = req.baseUrl;
            data = null;
            loading = loadRoutingData(req.baseUrl, (progress) => post({ id: req.id, type: 'progress', progress }));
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
      }
    } catch (e) {
      fail(req.id, e);
    }
  };
}
