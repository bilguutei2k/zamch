import type { LatLon } from '../contracts';

export const EARTH_RADIUS_M = 6371008.8;
const RAD = Math.PI / 180;

/** Great-circle distance in metres. */
export function haversineM(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const dLat = (bLat - aLat) * RAD;
  const dLon = (bLon - aLon) * RAD;
  const s =
    Math.sin(dLat / 2) ** 2 + Math.cos(aLat * RAD) * Math.cos(bLat * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(s)));
}

export function distanceM(a: LatLon, b: LatLon): number {
  return haversineM(a.lat, a.lon, b.lat, b.lon);
}

/**
 * Local equirectangular projection around a reference latitude: good to well
 * under 1% for the few-kilometre distances used in snapping and corridor tests.
 */
export function metresPerDegree(refLat: number): { x: number; y: number } {
  const y = EARTH_RADIUS_M * RAD;
  return { x: y * Math.cos(refLat * RAD), y };
}

/** Initial bearing from a to b, degrees clockwise from north, 0..360. */
export function bearingDeg(a: LatLon, b: LatLon): number {
  const φ1 = a.lat * RAD;
  const φ2 = b.lat * RAD;
  const Δλ = (b.lon - a.lon) * RAD;
  const y = Math.sin(Δλ) * Math.cos(φ2);
  const x = Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(Δλ);
  return (Math.atan2(y, x) / RAD + 360) % 360;
}

/** Bounding box of Mongolia with a small margin: [minLon, minLat, maxLon, maxLat]. */
export const MONGOLIA_BBOX: [number, number, number, number] = [87.6, 41.5, 120.0, 52.2];

export function inMongoliaBBox(p: LatLon): boolean {
  const [w, s, e, n] = MONGOLIA_BBOX;
  return p.lon >= w && p.lon <= e && p.lat >= s && p.lat <= n;
}
