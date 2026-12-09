/**
 * The marks both maps draw and how their labels sit: ring sizes, label
 * sizes and weights, and the label positions around a mark. The SVG overview
 * (Overview.tsx) and the detail map (style.ts) read the same numbers, so the
 * swap from one to the other changes only the picture under the route.
 * Small and free of MapLibre: the overview is in the first paint.
 */

/** Zoom stops [z0, v0, z1, v1, …] (one value: the same at every zoom). */
export type ZoomStops = readonly number[];

/** A value at a zoom, linear between stops and held beyond them (MapLibre's linear interpolate). */
export function atZoom(stops: ZoomStops, zoom: number): number {
  if (stops.length === 1) return stops[0];
  if (zoom <= stops[0]) return stops[1];
  for (let i = 2; i < stops.length; i += 2) {
    if (zoom <= stops[i]) {
      const [z0, v0, z1, v1] = [stops[i - 2], stops[i - 1], stops[i], stops[i + 1]];
      return v0 + ((v1 - v0) * (zoom - z0)) / (z1 - z0);
    }
  }
  return stops[stops.length - 1];
}

export type Weight = 400 | 500 | 600;
export type TripRole = 'end' | 'main' | 'stop';

/**
 * A trip mark: a paper disc of `radius` with an ink `stroke` outside it
 * (MapLibre draws a circle's stroke outside its radius), and its label:
 * size, weight, and the gap from the ring's centre in ems, beside the ring
 * (`besideEm`) and above or below it (`acrossEm`).
 */
export interface MarkSpec {
  radius: ZoomStops;
  stroke: number;
  labelSize: ZoomStops;
  weight: Weight;
  besideEm: number;
  acrossEm: number;
  /** A diagonal label's near corner, on each axis. */
  diagEm: number;
}

/*
 * Every offset clears the ring's collision square on the detail map (the
 * ring's outer radius and RING_KEEP, plus the label's LABEL_PAD) at the
 * smallest label size, so MapLibre takes the position the overview chose
 * (detail.test.ts checks it).
 */
export const MARK_SPECS: Record<TripRole, MarkSpec> = {
  end: { radius: [6], stroke: 3, labelSize: [3, 13, 10, 15], weight: 600, besideEm: 0.92, acrossEm: 1, diagEm: 0.92 },
  main: { radius: [3.75], stroke: 1.75, labelSize: [3, 12, 10, 14], weight: 500, besideEm: 0.72, acrossEm: 0.95, diagEm: 0.72 },
  stop: { radius: [6, 2.5, 10, 3.25], stroke: 1.5, labelSize: [7, 11.5, 12, 13], weight: 400, besideEm: 0.7, acrossEm: 0.8, diagEm: 0.68 },
};

/** Extra room in the collision box of a trip label, px (MapLibre text-padding). */
export const LABEL_PAD = 1;
/** How far another label keeps from a ring, px (the ring's collision square grows by it). */
export const RING_KEEP = 1.5;
/** Extra room in the collision box of a place label, px (MapLibre text-padding). */
export const PLACE_PAD = 1.5;
/**
 * A place dot's collision square, half its side, px: the dot icon is a
 * 10 px image (engine.ts DOT_IMAGE_PX; 7.5 px for a village), with no
 * icon-padding round it.
 */
export const DOT_SQUARE = { place: 5, village: 3.75 };
/** The dot icon's side, px. */
export const DOT_IMAGE_PX = 10;

/** A ring's outer radius (disc and stroke) at a zoom, px. */
export function ringRadius(role: TripRole, zoom: number): number {
  const m = MARK_SPECS[role];
  return atZoom(m.radius, zoom) + m.stroke;
}

/** The largest outer radius a role's ring reaches, px. */
export function ringRadiusMax(role: TripRole): number {
  const m = MARK_SPECS[role];
  return Math.max(...m.radius.filter((_, i) => m.radius.length === 1 || i % 2 === 1)) + m.stroke;
}

/** Place labels from places.json: from which zoom, at what size and weight. */
export type PlaceKind = 'capital' | 'aimag' | 'town' | 'village';
export const PLACE_SPECS: Record<PlaceKind, { minzoom: number; size: ZoomStops; weight: Weight }> = {
  capital: { minzoom: 2, size: [3, 12, 10, 16], weight: 600 },
  aimag: { minzoom: 2, size: [3, 11, 10, 14], weight: 500 },
  town: { minzoom: 7, size: [7, 11, 12, 13], weight: 400 },
  village: { minzoom: 9, size: [11], weight: 400 },
};
/** A place label's gap from its dot's centre, em. */
export const PLACE_OFFSET_EM = 0.55;
/** A place dot's outer radius (the dot and its halo), px. */
export const DOT_R = 3.5;

/**
 * Where a label sits around its mark. Beside: east or west, centred on the
 * mark. Above or below: centred, or «aligned» with the label's near end at
 * the ring's edge, the text running east (…E) or west (…W) from there.
 * Diagonals: the label's near corner towards the mark.
 */
export type PosKey = 'east' | 'west' | 'above' | 'below' | 'aboveE' | 'belowE' | 'aboveW' | 'belowW' | 'ne' | 'se' | 'nw' | 'sw';
export const POS_KEYS: readonly PosKey[] = ['east', 'west', 'above', 'below', 'aboveE', 'belowE', 'aboveW', 'belowW', 'ne', 'se', 'nw', 'sw'];
/** The positions a place label tries (MapLibre's own order for the detail map's places). */
export const PLACE_POS: readonly PosKey[] = ['east', 'west', 'ne', 'se', 'nw', 'sw', 'above', 'below'];

/** MapLibre's text anchor for a position: the point of the label box put at the offset. */
export const POS_ANCHOR: Record<PosKey, string> = {
  east: 'left',
  west: 'right',
  above: 'bottom',
  below: 'top',
  aboveE: 'bottom-left',
  belowE: 'top-left',
  aboveW: 'bottom-right',
  belowW: 'top-right',
  ne: 'bottom-left',
  se: 'top-left',
  nw: 'bottom-right',
  sw: 'top-right',
};

/** Offsets of a label from its mark's centre, in ems of the label's size. */
export interface Offsets {
  beside: number;
  across: number;
  diag: number;
  /** An aligned label's near end, from the mark's centre (the ring's edge). */
  align: number;
}

const r2 = (v: number) => Math.round(v * 100) / 100;

/** A trip role's label offsets, em (the ring's edge in ems of its largest label for alignment). */
export function tripOffsets(role: TripRole): Offsets {
  const m = MARK_SPECS[role];
  return {
    beside: m.besideEm,
    across: m.acrossEm,
    diag: m.diagEm,
    align: r2(ringRadiusMax(role) / m.labelSize[m.labelSize.length - 1]),
  };
}

export const PLACE_OFFSETS: Offsets = {
  beside: PLACE_OFFSET_EM,
  across: PLACE_OFFSET_EM,
  diag: r2(PLACE_OFFSET_EM * 0.86),
  align: 0.3,
};

/** A position's offset in ems, as MapLibre's text-variable-anchor-offset takes it. */
export function posOffset(pos: PosKey, o: Offsets): [number, number] {
  switch (pos) {
    case 'east':
      return [o.beside, 0];
    case 'west':
      return [-o.beside, 0];
    case 'above':
      return [0, -o.across];
    case 'below':
      return [0, o.across];
    case 'aboveE':
      return [-o.align, -o.across];
    case 'belowE':
      return [-o.align, o.across];
    case 'aboveW':
      return [o.align, -o.across];
    case 'belowW':
      return [o.align, o.across];
    case 'ne':
      return [o.diag, -o.diag];
    case 'se':
      return [o.diag, o.diag];
    case 'nw':
      return [-o.diag, -o.diag];
    case 'sw':
      return [-o.diag, o.diag];
  }
}

/** A label's line box height for its size, px (MapLibre's 1.2 em line). */
export const lineBox = (size: number): number => Math.ceil(size * 1.2);

/** The page's font; MapLibre draws its glyphs from it on the device. */
export const FONT = 'IBM Plex Sans Variable';
const WEIGHT_NAME: Record<Weight, string> = { 400: '', 500: ' Medium', 600: ' SemiBold' };
/**
 * MapLibre's font stack for a weight. MapLibre reads the weight from the
 * first name («… SemiBold» is 600) and draws with the first family the page
 * has: no family carries that name, so the page's own variable font is used
 * at that weight.
 */
export function fontStack(weight: Weight): string[] {
  return weight === 400 ? [FONT] : [`${FONT}${WEIGHT_NAME[weight]}`, FONT];
}

let measureCtx: CanvasRenderingContext2D | null | undefined;

/** Text width in px in the page font (an estimate where there is no canvas). */
export function textWidth(text: string, size: number, weight: Weight): number {
  if (measureCtx === undefined) {
    try {
      measureCtx = typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d');
    } catch {
      measureCtx = null;
    }
  }
  if (!measureCtx) return text.length * size * (weight >= 600 ? 0.6 : 0.56);
  measureCtx.font = `${weight} ${size}px '${FONT}', system-ui, sans-serif`;
  return measureCtx.measureText(text).width;
}

/** The route's line, its paper casing and the darkness band under it, px by zoom (both maps). */
export const ROUTE_WIDTH: ZoomStops = [3, 2.5, 10, 3.5, 14, 5];
export const CASING_WIDTH: ZoomStops = [3, 6.5, 10, 8.5, 14, 11];
export const DARK_WIDTH: ZoomStops = [3, 12, 10, 15, 14, 19];
/** A pointed-at stretch: wider than the darkness band, so it shows over it too. */
export const FOCUS_WIDTH: ZoomStops = [3, 18, 10, 21, 14, 25];
