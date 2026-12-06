import type { AlongItem } from '../contracts';
import { metresPerDegree } from '../lib/geo';

/** The parts of a Route a corridor query needs. */
export interface RouteLine {
  /** Flattened [lon0, lat0, lon1, lat1, ...]. */
  coords: Float64Array;
  cumDistM: Float64Array;
}

/**
 * Items within maxOffsetM of the route polyline, with the distance along the
 * route of the closest point and the lateral offset, sorted by distance along.
 *
 * The route's segments go into a sparse grid whose cells are at least
 * maxOffsetM wide, each segment registered in every cell its bounding box
 * (grown by maxOffsetM) touches; then each item only tests the segments of
 * its own cell. Distances use a local equirectangular projection around each
 * item, accurate to well under 1 % at corridor scale.
 */
export function itemsAlong<T extends { lat: number; lon: number }>(
  line: RouteLine,
  items: readonly T[],
  maxOffsetM: number,
): AlongItem<T>[] {
  const { coords, cumDistM } = line;
  const nv = coords.length >> 1;
  if (nv === 0 || items.length === 0 || !(maxOffsetM >= 0)) return [];

  let minLon = Infinity;
  let minLat = Infinity;
  let maxLon = -Infinity;
  let maxLat = -Infinity;
  for (let i = 0; i < nv; i++) {
    const lon = coords[2 * i];
    const lat = coords[2 * i + 1];
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  }

  // Cell size in degrees: at least maxOffsetM (and at least 1 km, to keep the
  // grid small) at the route's highest latitude, where a degree of longitude
  // is shortest.
  const cellM = Math.max(maxOffsetM, 1000);
  const mHigh = metresPerDegree(Math.min(89, Math.max(Math.abs(minLat), Math.abs(maxLat)) + 0.5));
  const cellLat = cellM / mHigh.y;
  const cellLon = cellM / mHigh.x;
  const padLat = maxOffsetM / mHigh.y;
  const padLon = maxOffsetM / mHigh.x;
  const originLon = minLon - padLon;
  const originLat = minLat - padLat;
  const cols = Math.floor((maxLon + padLon - originLon) / cellLon) + 1;
  const cellKey = (cx: number, cy: number) => cy * cols + cx;

  const grid = new Map<number, number[]>();
  if (nv === 1) {
    grid.set(cellKey(Math.floor((coords[0] - originLon) / cellLon), Math.floor((coords[1] - originLat) / cellLat)), [0]);
  }
  for (let s = 0; s < nv - 1; s++) {
    const aLon = coords[2 * s];
    const aLat = coords[2 * s + 1];
    const bLon = coords[2 * s + 2];
    const bLat = coords[2 * s + 3];
    const x0 = Math.floor((Math.min(aLon, bLon) - padLon - originLon) / cellLon);
    const x1 = Math.floor((Math.max(aLon, bLon) + padLon - originLon) / cellLon);
    const y0 = Math.floor((Math.min(aLat, bLat) - padLat - originLat) / cellLat);
    const y1 = Math.floor((Math.max(aLat, bLat) + padLat - originLat) / cellLat);
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const key = cellKey(x, y);
        const list = grid.get(key);
        if (list) list.push(s);
        else grid.set(key, [s]);
      }
    }
  }

  const out: AlongItem<T>[] = [];
  for (const item of items) {
    const { lat, lon } = item;
    if (lon < minLon - padLon || lon > maxLon + padLon || lat < minLat - padLat || lat > maxLat + padLat) continue;
    const list = grid.get(cellKey(Math.floor((lon - originLon) / cellLon), Math.floor((lat - originLat) / cellLat)));
    if (!list) continue;
    const m = metresPerDegree(lat);
    let bestD2 = Infinity;
    let bestAlong = 0;
    for (const s of list) {
      const ax = (coords[2 * s] - lon) * m.x;
      const ay = (coords[2 * s + 1] - lat) * m.y;
      if (nv === 1) {
        const d2 = ax * ax + ay * ay;
        if (d2 < bestD2) {
          bestD2 = d2;
          bestAlong = cumDistM[0];
        }
        continue;
      }
      const dx = (coords[2 * s + 2] - lon) * m.x - ax;
      const dy = (coords[2 * s + 3] - lat) * m.y - ay;
      const len2 = dx * dx + dy * dy;
      let t = len2 > 0 ? -(ax * dx + ay * dy) / len2 : 0;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      const px = ax + t * dx;
      const py = ay + t * dy;
      const d2 = px * px + py * py;
      // Ties (a route passing the same spot twice) keep the earlier pass.
      if (d2 < bestD2) {
        bestD2 = d2;
        bestAlong = cumDistM[s] + t * (cumDistM[s + 1] - cumDistM[s]);
      }
    }
    const offset = Math.sqrt(bestD2);
    if (offset <= maxOffsetM) out.push({ item, distM: bestAlong, offsetM: offset });
  }
  out.sort((a, b) => a.distM - b.distM || a.offsetM - b.offsetM);
  return out;
}
