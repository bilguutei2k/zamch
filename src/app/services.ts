/**
 * The app's long-lived data services, created once and shared by screens:
 * the places index (loaded at start), data/meta.json (freshness, sizes), and
 * the routing client (graph downloaded on demand, in a Web Worker).
 */

import type { DataMeta } from '../contracts';
import { loadPlaces } from '../places/search';
import { RoutingClient } from '../routing/client';
import { GRAPH_FILE } from '../routing/format';

export type PlaceIndex = Awaited<ReturnType<typeof loadPlaces>>;

/** Where the generated data files are served from (public/data/). */
export const DATA_BASE_URL = `${import.meta.env.BASE_URL}data/`;

/** The road network file the routing worker downloads. */
export const GRAPH_URL = `${DATA_BASE_URL}${GRAPH_FILE}`;

let placesPromise: Promise<PlaceIndex> | null = null;

/** places.json, loaded once. A failed load is forgotten so that a retry fetches again. */
export function getPlaces(): Promise<PlaceIndex> {
  if (!placesPromise) {
    placesPromise = loadPlaces(DATA_BASE_URL).catch((err: unknown) => {
      placesPromise = null;
      throw err;
    });
  }
  return placesPromise;
}

let metaPromise: Promise<DataMeta> | null = null;

function isDataMeta(v: unknown): v is DataMeta {
  if (!v || typeof v !== 'object') return false;
  const m = v as Partial<DataMeta>;
  return m.version === 1 && typeof m.osmTimestamp === 'string' && !!m.files && !!m.counts;
}

/** data/meta.json: small, describes the data build (dates, counts, file sizes). */
export function getMeta(): Promise<DataMeta> {
  if (!metaPromise) {
    metaPromise = fetch(`${DATA_BASE_URL}meta.json`)
      .then(async (res) => {
        if (!res.ok) throw new Error(`meta.json: HTTP ${res.status}`);
        const json: unknown = await res.json();
        if (!isDataMeta(json)) throw new Error('meta.json: unexpected content');
        return json;
      })
      .catch((err: unknown) => {
        metaPromise = null;
        throw err;
      });
  }
  return metaPromise;
}

let router: RoutingClient | null = null;

/** The routing client. Creating it is cheap; the graph downloads on load(). */
export function getRouter(): RoutingClient {
  if (!router) router = new RoutingClient(DATA_BASE_URL);
  return router;
}

/**
 * Drop the routing client after a failed graph download so that the next
 * attempt starts clean (the client caches its load promise).
 */
export function resetRouter(): void {
  const r = router as (RoutingClient & { dispose?: () => void; terminate?: () => void }) | null;
  try {
    r?.dispose?.();
    r?.terminate?.();
  } catch {
    /* the old worker is gone either way */
  }
  router = null;
}
