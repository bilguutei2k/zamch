/**
 * How the detail map frames a route, shared by the engine (which fits) and
 * the map panel (which decides, before loading MapLibre, whether the detail
 * map would show more than the SVG overview). Small and free of MapLibre, so
 * the panel can import it without pulling in the engine chunk.
 */

import { mercY } from './projection';

/** Tiles are used from this zoom; below it the detail map draws the same outline as the overview. */
export const TILES_MINZOOM = 6;
/** The small rings of towns, villages and passes on the way are drawn from this zoom. */
export const STOP_RINGS_MINZOOM = 6;
/** Fuel stations on the route are drawn from this zoom. */
export const FUEL_MINZOOM = 8;

export interface Insets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/** An end ring's outer radius on the detail map, px (style.ts MARKS.end: radius 6, stroke 3). */
const END_RING_PX = 7.5;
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
