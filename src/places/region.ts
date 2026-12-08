import type { OutlineFile } from '../contracts';
import { inMongoliaBBox, metresPerDegree } from '../lib/geo';
import { RoutingError } from '../routing/errors';
import { fetchJson } from '../routing/load';

/**
 * Is a point in Mongolia? For links and GPS positions: a point outside gets
 * «outside Mongolia» instead of «too far from a road».
 *
 *   isInsideMongolia(47.92, 106.92)  // true
 *   isInsideMongolia(55.75, 37.6)    // false (Moscow)
 *
 * Until the country outline is known it answers with MONGOLIA_BBOX (generous:
 * parts of Russia, China and Kazakhstan near the border count as inside).
 * Once outline.json has been loaded (loadOutline(), or setCountryOutline()
 * by whoever loaded it), it uses the country polygon, with BORDER_MARGIN_M of
 * slack so that border towns (Замын-Үүд, Алтанбулаг) are never shut out by the
 * outline's simplification.
 */
export function isInsideMongolia(lat: number, lon: number): boolean {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return false;
  if (!inMongoliaBBox({ lat, lon })) return false;
  if (!country) return true;
  if (lon < country.w || lon > country.e || lat < country.s || lat > country.n) {
    // Outside the polygon's box; only the margin can still let it in.
    if (!nearBox(lat, lon, country)) return false;
  } else if (pointInRings(lon, lat, country.rings)) return true;
  return distanceToRingsM(lat, lon, country.rings) <= BORDER_MARGIN_M;
}

/** Slack around the simplified country outline, metres. */
export const BORDER_MARGIN_M = 2_000;

interface Country {
  /** Rings as flat [lon0, lat0, lon1, lat1, ...]. */
  rings: Float64Array[];
  w: number;
  s: number;
  e: number;
  n: number;
}

let country: Country | null = null;
let outlinePromise: Promise<OutlineFile> | null = null;

/**
 * Uses this outline's country polygon from now on (null goes back to the
 * bounding box). Rings with fewer than three points are ignored; an outline
 * with no usable ring is ignored as a whole.
 */
export function setCountryOutline(outline: Pick<OutlineFile, 'country'> | null): void {
  if (!outline) {
    country = null;
    return;
  }
  const rings: Float64Array[] = [];
  let w = Infinity;
  let s = Infinity;
  let e = -Infinity;
  let n = -Infinity;
  for (const ring of Array.isArray(outline.country) ? outline.country : []) {
    if (!Array.isArray(ring) || ring.length < 3) continue;
    const flat = new Float64Array(ring.length * 2);
    let ok = true;
    ring.forEach((pt, i) => {
      const lon = Number(pt?.[0]);
      const lat = Number(pt?.[1]);
      if (!Number.isFinite(lon) || !Number.isFinite(lat)) ok = false;
      flat[2 * i] = lon;
      flat[2 * i + 1] = lat;
      if (lon < w) w = lon;
      if (lon > e) e = lon;
      if (lat < s) s = lat;
      if (lat > n) n = lat;
    });
    if (ok) rings.push(flat);
  }
  country = rings.length > 0 ? { rings, w, s, e, n } : null;
}

/**
 * Loads data/outline.json once (later calls share the promise) and starts
 * using its country polygon. Rejects with RoutingError 'network', 'corrupt'
 * or 'unsupported'; a failed load can be retried, and isInsideMongolia keeps
 * working on the bounding box meanwhile.
 */
export function loadOutline(dataBaseUrl: string): Promise<OutlineFile> {
  if (!outlinePromise) {
    const base = dataBaseUrl.endsWith('/') ? dataBaseUrl : dataBaseUrl + '/';
    const p = fetchJson(base + 'outline.json').then((v) => {
      const file = v as OutlineFile | null;
      if (!file || typeof file !== 'object') throw new RoutingError('corrupt', 'outline.json is not an object');
      if (file.version !== 1) throw new RoutingError('unsupported', `outline.json version ${String(file.version)}`);
      if (!Array.isArray(file.country)) throw new RoutingError('corrupt', 'outline.json has no country');
      setCountryOutline(file);
      return file;
    });
    p.catch(() => {
      if (outlinePromise === p) outlinePromise = null;
    });
    outlinePromise = p;
  }
  return outlinePromise;
}

/** Even-odd rule over all rings (an outer ring and holes, or several outer rings). */
function pointInRings(x: number, y: number, rings: Float64Array[]): boolean {
  let inside = false;
  for (const r of rings) {
    const n = r.length / 2;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const xi = r[2 * i];
      const yi = r[2 * i + 1];
      const xj = r[2 * j];
      const yj = r[2 * j + 1];
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
  }
  return inside;
}

function nearBox(lat: number, lon: number, c: Country): boolean {
  const m = metresPerDegree(Math.min(Math.abs(lat), 89));
  const dLon = Math.max(c.w - lon, 0, lon - c.e) * m.x;
  const dLat = Math.max(c.s - lat, 0, lat - c.n) * m.y;
  return Math.hypot(dLon, dLat) <= BORDER_MARGIN_M;
}

/** Shortest distance from the point to any ring edge, metres (local projection; exact enough at a few km). */
function distanceToRingsM(lat: number, lon: number, rings: Float64Array[]): number {
  const m = metresPerDegree(lat);
  let best = Infinity;
  for (const r of rings) {
    const n = r.length / 2;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const ax = (r[2 * j] - lon) * m.x;
      const ay = (r[2 * j + 1] - lat) * m.y;
      const dx = (r[2 * i] - lon) * m.x - ax;
      const dy = (r[2 * i + 1] - lat) * m.y - ay;
      const len2 = dx * dx + dy * dy;
      let t = len2 > 0 ? -(ax * dx + ay * dy) / len2 : 0;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      const d2 = (ax + t * dx) ** 2 + (ay + t * dy) ** 2;
      if (d2 < best) best = d2;
    }
  }
  return Math.sqrt(best);
}
