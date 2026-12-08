/**
 * Web Mercator for the SVG overview: the same projection as the detail map,
 * so Mongolia has the same shape on both. Coordinates are fitted to a box in
 * CSS pixels; paths are written in pixels (rounded, near-duplicate points
 * dropped) so that strokes and dashes keep their screen size.
 */

export type BBox = [number, number, number, number];

export interface Insets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

const RAD = Math.PI / 180;

/** Mercator y in degrees (equal to longitude degrees at the equator), north positive. */
export function mercY(lat: number): number {
  const φ = Math.max(-85, Math.min(85, lat)) * RAD;
  return Math.log(Math.tan(Math.PI / 4 + φ / 2)) / RAD;
}

export interface View {
  /** Pixels per degree of longitude. */
  k: number;
  cx: number;
  cy: number;
  sx: number;
  sy: number;
}

/** The view that fits bbox [w, s, e, n] inside width × height less the insets, centred. */
export function fitView(bbox: BBox, width: number, height: number, inset: Insets): View {
  const [w, s, e, n] = bbox;
  const spanX = Math.max(1e-6, e - w);
  const spanY = Math.max(1e-6, mercY(n) - mercY(s));
  const availW = Math.max(1, width - inset.left - inset.right);
  const availH = Math.max(1, height - inset.top - inset.bottom);
  return {
    k: Math.min(availW / spanX, availH / spanY),
    cx: (w + e) / 2,
    cy: (mercY(s) + mercY(n)) / 2,
    sx: inset.left + availW / 2,
    sy: inset.top + availH / 2,
  };
}

export function project(v: View, lon: number, lat: number): [number, number] {
  return [(lon - v.cx) * v.k + v.sx, (v.cy - mercY(lat)) * v.k + v.sy];
}

/** Grows a bbox around its centre so that it spans at least minDeg degrees each way. */
export function atLeast(bbox: BBox, minDeg: number): BBox {
  let [w, s, e, n] = bbox;
  if (e - w < minDeg) {
    const c = (w + e) / 2;
    w = c - minDeg / 2;
    e = c + minDeg / 2;
  }
  if (n - s < minDeg * 0.66) {
    const c = (s + n) / 2;
    s = c - minDeg * 0.33;
    n = c + minDeg * 0.33;
  }
  return [w, s, e, n];
}

export function ringsBBox(rings: readonly (readonly number[])[][]): BBox {
  let w = Infinity;
  let s = Infinity;
  let e = -Infinity;
  let n = -Infinity;
  for (const ring of rings) {
    for (const [lon, lat] of ring) {
      if (lon < w) w = lon;
      if (lon > e) e = lon;
      if (lat < s) s = lat;
      if (lat > n) n = lat;
    }
  }
  return [w, s, e, n];
}

const r1 = (x: number) => Math.round(x * 10) / 10;

/**
 * SVG path data for lines or rings of [lon, lat] points in the view. Points
 * closer than minPx to the last written one are skipped (a line keeps its
 * last point); closed rings end in Z.
 */
export function pathData(
  v: View,
  lines: readonly (readonly (readonly number[])[])[],
  closed: boolean,
  minPx = 0.6,
): string {
  const parts: string[] = [];
  const min2 = minPx * minPx;
  for (const line of lines) {
    if (line.length < 2) continue;
    let lx = 0;
    let ly = 0;
    let wrote = 0;
    let seg = '';
    for (let i = 0; i < line.length; i++) {
      const [x, y] = project(v, line[i][0], line[i][1]);
      const last = i === line.length - 1;
      if (wrote > 0 && !last && (x - lx) * (x - lx) + (y - ly) * (y - ly) < min2) continue;
      seg += `${wrote === 0 ? 'M' : 'L'}${r1(x)} ${r1(y)}`;
      lx = x;
      ly = y;
      wrote++;
    }
    if (wrote < 2) continue;
    parts.push(closed ? `${seg}Z` : seg);
  }
  return parts.join('');
}

/** pathData for a flattened [lon, lat, …] polyline between vertex indices (inclusive). */
export function flatPathData(v: View, coords: ArrayLike<number>, from: number, to: number, minPx = 0.6): string {
  const pts: number[][] = [];
  for (let i = from; i <= to; i++) pts.push([coords[2 * i], coords[2 * i + 1]]);
  return pathData(v, [pts], false, minPx);
}
