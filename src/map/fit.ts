/**
 * How the detail map frames a route, shared by the engine (which fits) and
 * the map panel (which decides, before loading MapLibre, whether the detail
 * map would show more than the SVG overview). Small and free of MapLibre, so
 * the panel can import it without pulling in the engine chunk.
 */

import { mercY, type View } from './projection';

/** Tiles are used from this zoom; below it the detail map draws the same outline as the overview. */
export const TILES_MINZOOM = 6;
/** The small rings of towns, villages and passes on the way are drawn from this zoom, where they are named. */
export const STOP_RINGS_MINZOOM = 7;
/** Fuel stations on the route are drawn from this zoom. */
export const FUEL_MINZOOM = 8;

export interface Insets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/** An end ring's outer radius, px (marks.ts: radius 6 and a 3 px stroke outside it). */
const END_RING_PX = 9;
/**
 * The zoom buttons' column at the top right where there is a mouse: 36 px
 * buttons with their border and an 8 px margin (map.css). Both maps keep it
 * free from the first paint, so the buttons arriving with the detail map
 * cover nothing.
 */
export const ZOOM_CONTROLS_PX = 46;
/** …and its height: two buttons, their borders and the margin above. */
export const ZOOM_CONTROLS_H = 83;
/** An end label above or below its ring reaches this far from the ring's centre, px (1 em gap, a 15 px line). */
const END_LABEL_REACH_PX = 34;
/** Share of the map's width kept at each side: a long route spans about three quarters of it. */
const SIDE_SHARE = 0.12;

/**
 * Room around a fitted route. The trip's end labels grow inward, towards the
 * middle of the route (style.ts tripAnchorOffsets), so a side needs only the
 * end ring and a margin, not a label's width; above and below there is room
 * for a label line. `overlay` is room taken by things over the map (the
 * dock along the bottom on phones), `controls` the width of the zoom
 * buttons at the top right where there are any. Never squeezes the route
 * into less than a third of the map.
 */
export function fitInsets(w: number, h: number, overlay: Insets, controls = 0): Insets {
  const base = Math.round(Math.min(w, h) * 0.04) + 8;
  const side = Math.max(base + Math.ceil(END_RING_PX), Math.round(w * SIDE_SHARE));
  const vertical = Math.max(base + 14, END_LABEL_REACH_PX);
  const pad = {
    top: vertical + overlay.top,
    bottom: vertical + overlay.bottom,
    left: side + overlay.left,
    right: Math.max(side, controls + base) + overlay.right,
  };
  const fx = Math.min(1, (w * 0.67) / Math.max(1, pad.left + pad.right));
  const fy = Math.min(1, (h * 0.67) / Math.max(1, pad.top + pad.bottom));
  return {
    top: Math.round(pad.top * fy),
    bottom: Math.round(pad.bottom * fy),
    left: Math.round(pad.left * fx),
    right: Math.round(pad.right * fx),
  };
}

/** MapLibre's world is 512 px wide at zoom 0. */
const WORLD_PX = 512;

/**
 * The zoom at which the detail map would fit `bbox` ([w, s, e, n]) into a
 * w × h map with these insets (as MapLibre's cameraForBounds, without
 * MapLibre), capped at `maxZoom` like the engine's fit.
 */
export function fittedZoom(bbox: readonly [number, number, number, number], w: number, h: number, insets: Insets, maxZoom = 12): number {
  const [west, south, east, north] = bbox;
  const spanX = (Math.max(1e-9, east - west) / 360) * WORLD_PX;
  const spanY = (Math.max(1e-9, mercY(north) - mercY(south)) / 360) * WORLD_PX;
  const availW = Math.max(1, w - insets.left - insets.right);
  const availH = Math.max(1, h - insets.top - insets.bottom);
  return Math.min(maxZoom, Math.log2(Math.min(availW / spanX, availH / spanY)));
}

/** Pixels per degree of longitude at a MapLibre zoom. */
export const zoomScale = (zoom: number): number => (WORLD_PX * 2 ** zoom) / 360;
/** The MapLibre zoom of a view. */
export const viewZoom = (v: View): number => Math.log2((v.k * 360) / WORLD_PX);

const invMercY = (y: number): number => (Math.atan(Math.exp((y * Math.PI) / 180)) * 360) / Math.PI - 90;

/** MapLibre's camera for a view on a w × h map: the point at the map's centre, and the zoom. */
export function viewCamera(v: View, w: number, h: number): { center: [number, number]; zoom: number } {
  return { center: [v.cx + (w / 2 - v.sx) / v.k, invMercY(v.cy - (h / 2 - v.sy) / v.k)], zoom: viewZoom(v) };
}

/** The view of a MapLibre camera on a w × h map (north up). */
export function cameraView(center: { lng: number; lat: number }, zoom: number, w: number, h: number): View {
  return { k: zoomScale(zoom), cx: center.lng, cy: mercY(center.lat), sx: w / 2, sy: h / 2 };
}
