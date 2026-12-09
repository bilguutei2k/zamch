/**
 * places.json, downloaded once per page. The place search (main thread) and
 * the routing worker both need it; the worker is handed this copy
 * (RoutingClient.load) instead of fetching the file a second time, which on a
 * cold shared link would happen at the same moment and miss the HTTP cache.
 */

import type { Place, PlacesFile } from '../contracts';
import { RoutingError } from '../routing/errors';
import { fetchJson } from '../routing/load';

const loads = new Map<string, Promise<Place[]>>();
const loaded = new Map<string, Place[]>();

/** The places.json URL in the data directory, absolute when the page has a location. */
function fileUrl(dataBaseUrl: string): string {
  const url = (dataBaseUrl.endsWith('/') ? dataBaseUrl : dataBaseUrl + '/') + 'places.json';
  try {
    return typeof location === 'undefined' ? url : new URL(url, location.href).href;
  } catch {
    return url;
  }
}

/** Checks the parsed file; throws RoutingError 'corrupt' or 'unsupported'. */
export function checkPlacesFile(v: unknown): Place[] {
  const file = v as PlacesFile | null;
  if (!file || typeof file !== 'object') throw new RoutingError('corrupt', 'places.json is not an object');
  if (file.version !== 1) throw new RoutingError('unsupported', `places.json version ${String(file.version)}`);
  if (!Array.isArray(file.places)) throw new RoutingError('corrupt', 'places.json has no places');
  return file.places;
}

/**
 * The places of the data directory (URL ending with '/'), downloaded once.
 * A failed download is forgotten, so the next call tries again. Rejects with
 * RoutingError: 'network', 'corrupt' or 'unsupported'.
 */
export function loadPlacesFile(dataBaseUrl: string): Promise<Place[]> {
  const url = fileUrl(dataBaseUrl);
  const had = loads.get(url);
  if (had) return had;
  const p = fetchJson(url).then(checkPlacesFile);
  loads.set(url, p);
  p.then(
    (places) => {
      if (loads.get(url) === p) loaded.set(url, places);
    },
    () => {
      if (loads.get(url) === p) loads.delete(url);
    },
  );
  return p;
}

/** The places of the data directory while this page is downloading them (or has them). */
export function placesFileIfLoading(dataBaseUrl: string): Promise<Place[]> | undefined {
  return loads.get(fileUrl(dataBaseUrl));
}

/** The places of the data directory if this page has them already. */
export function placesFileNow(dataBaseUrl: string): Place[] | undefined {
  return loaded.get(fileUrl(dataBaseUrl));
}
