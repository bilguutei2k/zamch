/**
 * What both maps show over their base: the view a route is fitted to, and
 * which marks are drawn and where their labels go. The SVG overview draws
 * this layout itself; the detail map (engine.ts) computes it for its own
 * camera after every move and hands MapLibre each label's position and text
 * as its first choice, and the marks to leave out. So at the fitted view the
 * two maps agree, and the swap from the overview to the detail map changes
 * only the picture under the route.
 *
 * The rules (labels.ts places them):
 * - Priority: the trip's ends, the stops on the route (the capital, aimag
 *   centres by size, then towns and passes), and only then the places off
 *   the route (the capital, aimag centres by size, towns, villages).
 * - A stop on the route is named «Нэр ЦЦ:ММ», or by its name alone when that
 *   is all that fits; a stop that cannot be named is not drawn, and neither
 *   is a place dot that cannot be.
 * - A place's name stays inside the country.
 * - The trip's ends are always named, inside the map and off the route: the
 *   fit makes room on a side where an end's label needs it.
 */

import type { OutlineFile, Place, Route, TimelineStop } from '../contracts';
import { boxWith, centreSize, hiddenPlaces, isMainStop, labelPlace, snapLinks, stopLabel, tripDeparture } from './data';
import { fitInsets, STOP_RINGS_MINZOOM, viewZoom, ZOOM_CONTROLS_H, zoomScale, type Insets } from './fit';
import { pointAtDist } from './geometry';
import { placeLabels, polylineHitsBox, type Box, type LabelItem, type PlacedLabel } from './labels';
import {
  atZoom,
  CASING_WIDTH,
  DOT_R,
  DOT_SQUARE,
  LABEL_PAD,
  PLACE_PAD,
  RING_KEEP,
  lineBox,
  MARK_SPECS,
  PLACE_OFFSETS,
  PLACE_POS,
  PLACE_SPECS,
  ringRadius,
  textWidth,
  tripOffsets,
  type Offsets,
  type PlaceKind,
  type PosKey,
  type TripRole,
  type Weight,
} from './marks';
import { countryBBox } from './outline';
import { fitView, project, type View } from './projection';
import type { MapTrip } from './trip';

/** A chosen end: where, and its name (before a route exists). */
type MapEnd = { lat: number; lon: number; label?: string };

/** Labels keep this far from the map's left and right, and top and bottom edges, px. */
export const EDGE_X = 8;
export const EDGE_Y = 4;
/**
 * How far a label keeps from the route's centre line at a zoom, px (its own
 * padding comes on top): the detail map keeps labels off the route with
 * squares as wide as the casing along it. A box grown by half that width
 * meets the line exactly where such a square would meet the box; half a
 * pixel more covers the simplified line.
 */
const corridor = (zoom: number) => atZoom(CASING_WIDTH, zoom) / 2 + 0.25;
/** A place this far outside the view (px) could still reach in with its label: the detail map leaves it out. */
const OUTSIDE_PX = 80;
/** A place label's positions on the home map. */
const HOME_POS: readonly PosKey[] = ['east', 'west', 'ne', 'se', 'nw', 'sw', 'above', 'below', 'aboveE', 'belowE', 'aboveW', 'belowW'];
/** The most a fitted view zooms in (MapLibre's fit takes the same). */
export const FIT_MAX_ZOOM = 12;

export type MarkKind = 'end' | 'main' | 'stop' | 'place';

export interface LayoutMark {
  /** 'end0', 'end1', `stop${i}` (i: the stop's index in the trip), or the place's id. */
  id: string;
  kind: MarkKind;
  placeKind?: PlaceKind;
  x: number;
  y: number;
  /** Outer radius, px. */
  r: number;
  /** The label's texts, longest first. */
  texts: string[];
  size: number;
  weight: Weight;
  /** Not drawn. */
  hidden: boolean;
  /** Where its label went, if it has one. */
  label?: PlacedLabel;
}

export interface MapLayout {
  view: View;
  zoom: number;
  marks: LayoutMark[];
}

/** What the detail map does with one mark at a view: its label's position and text, or leave it out. */
export interface MarkHint {
  pos?: PosKey;
  text?: string;
  drop?: boolean;
}

/* ------------------------------------------------------------------ */
/* Views                                                               */
/* ------------------------------------------------------------------ */

/** The whole country, with a small margin. */
export function homeView(outline: OutlineFile, width: number, height: number): View {
  const pad = Math.max(12, Math.round(Math.min(width, height) * 0.04));
  return fitView(countryBBox(outline), width, height, { top: pad, right: pad, bottom: pad, left: pad });
}

export interface FitInput {
  trip: MapTrip;
  from: MapEnd | null;
  to: MapEnd | null;
  width: number;
  height: number;
  /** Room taken by things over the map (the dock along the bottom on phones). */
  overlay: Insets;
  /** The zoom buttons' column at the top right, px (0 on touch screens). */
  controls: number;
  maxZoom?: number;
  measure?: typeof textWidth;
}

/** The places at the far end of the connectors (a chosen place the road does not reach). */
export function snapPoints(route: Route, from: MapEnd | null, to: MapEnd | null): [number, number][] {
  return snapLinks(route, from, to)
    .features.filter((f) => f.geometry.type === 'Point')
    .map((f) => f.geometry.coordinates as [number, number]);
}

function cappedFit(bbox: Route['bbox'], w: number, h: number, inset: Insets, maxZoom: number): View {
  const v = fitView(bbox, w, h, inset);
  return { ...v, k: Math.min(v.k, zoomScale(maxZoom)) };
}

/**
 * The view a route is fitted to, the same for both maps: the route and any
 * place it ends short of, with room around it (fit.ts fitInsets). Where an
 * end's label has no clean place inside the map (the route wraps round the
 * end and every inward position is taken), it is fitted again with the
 * label's width kept on the side it needs.
 */
export function tripView(input: FitInput): View {
  const { trip, from, to, width: w, height: h, overlay, controls, maxZoom = FIT_MAX_ZOOM, measure = textWidth } = input;
  const box = boxWith(trip.route.bbox, snapPoints(trip.route, from, to));
  const fit = (extra: Insets) =>
    cappedFit(
      box,
      w,
      h,
      fitInsets(
        w,
        h,
        {
          top: overlay.top + extra.top,
          right: overlay.right + extra.right,
          bottom: overlay.bottom + extra.bottom,
          left: overlay.left + extra.left,
        },
        controls,
      ),
      maxZoom,
    );
  let extra: Insets = { top: 0, right: 0, bottom: 0, left: 0 };
  let view = fit(extra);
  for (let pass = 0; pass < 2; pass++) {
    const need = endRoom(trip, from, to, view, w, h, controls, measure);
    if (!need) break;
    extra = {
      top: Math.max(extra.top, need.top),
      right: Math.max(extra.right, need.right),
      bottom: Math.max(extra.bottom, need.bottom),
      left: Math.max(extra.left, need.left),
    };
    view = fit(extra);
  }
  return view;
}

/** Extra room the end labels need at a view, or null when both have a clean place. */
function endRoom(
  trip: MapTrip,
  from: MapEnd | null,
  to: MapEnd | null,
  view: View,
  w: number,
  h: number,
  controls: number,
  measure: typeof textWidth,
): Insets | null {
  const zoom = viewZoom(view);
  const ends = tripMarks(trip, from, to, view, zoom, measure).filter((m) => m.mark.kind === 'end');
  const routePx = routePixels(trip.route, view, w, h);
  const items = ends.map((m) => m.item);
  const area = { x0: EDGE_X, y0: EDGE_Y, x1: w - EDGE_X, y1: h - EDGE_Y };
  const route = corridor(zoom);
  const { labels } = placeLabels(items, area, controlsBox(controls, w), [routePx], route);
  let need: Insets | null = null;
  for (const it of items) {
    if (!it.w) continue;
    const l = labels.find((x) => x.id === it.id);
    const p = route + LABEL_PAD;
    const pad = { x0: (l?.box.x0 ?? 0) - p, y0: (l?.box.y0 ?? 0) - p, x1: (l?.box.x1 ?? 0) + p, y1: (l?.box.y1 ?? 0) + p };
    const clean = l && l.variant === 0 && !polylineHitsBox(routePx, pad);
    if (clean) continue;
    // Room for the label beside its ring on the outer side: its width, the gap and the edge.
    const reach = it.w + (it.offsets?.beside ?? it.r) + EDGE_X + 2;
    need ??= { top: 0, right: 0, bottom: 0, left: 0 };
    if (it.x < w / 2) need.left = Math.max(need.left, Math.ceil(reach - it.x));
    else need.right = Math.max(need.right, Math.ceil(reach - (w - it.x)));
  }
  return need && need.left + need.right > 0 ? need : null;
}

/* ------------------------------------------------------------------ */
/* Marks and labels                                                    */
/* ------------------------------------------------------------------ */

/** The zoom buttons' slot as an obstacle for labels. */
function controlsBox(controls: number, w: number): Box[] {
  return controls > 0 ? [{ x0: w - controls, y0: 0, x1: w, y1: ZOOM_CONTROLS_H }] : [];
}

/**
 * The route as a pixel polyline [x0, y0, x1, y1, …] for labels to keep off:
 * points closer than 3 px dropped, and stretches wholly beyond one side of
 * the view (by more than 200 px) left out, the line broken there by a NaN pair.
 */
export function routePixels(route: Route, view: View, w = Infinity, h = Infinity): number[] {
  const c = route.coords;
  const n = c.length / 2;
  const out: number[] = [];
  const M = 200;
  const code = (x: number, y: number) => (x < -M ? 1 : 0) | (x > w + M ? 2 : 0) | (y < -M ? 4 : 0) | (y > h + M ? 8 : 0);
  let lx = NaN;
  let ly = NaN;
  let lc = 0;
  let open = false;
  for (let i = 0; i < n; i++) {
    const [x, y] = project(view, c[2 * i], c[2 * i + 1]);
    const k = code(x, y);
    if (i > 0 && (lc & k) !== 0) {
      // This stretch lies beyond one side of the view: break the line.
      if (open) out.push(NaN, NaN);
      open = false;
    } else if (i > 0) {
      if (!open) out.push(lx, ly);
      open = true;
      if (i === n - 1 || (x - out[out.length - 2]) ** 2 + (y - out[out.length - 1]) ** 2 >= 9) out.push(x, y);
    }
    lx = x;
    ly = y;
    lc = k;
  }
  if (n === 1) out.push(lx, ly);
  return out;
}

/** A time label measured as if every digit were 0, so its box does not change with the departure. */
const steadyText = (s: string) => s.replace(/\d/g, '0');

interface Built {
  mark: LayoutMark;
  item: LabelItem;
}

function sized(texts: string[], size: number, weight: Weight, measure: typeof textWidth) {
  const h = lineBox(size);
  return texts.map((t) => ({ w: Math.ceil(measure(steadyText(t), size, weight)) + 2, h }));
}

function px(o: Offsets, size: number): LabelItem['offsets'] {
  return { beside: o.beside * size, across: o.across * size, diag: o.diag * size, align: o.align * size };
}

/** Label positions for a stop on the route (data.ts labelPlace): across the route, towards its middle. */
const STOP_ORDER: Record<string, PosKey[]> = {
  he: ['below', 'above', 'belowW', 'aboveW', 'west', 'belowE', 'aboveE', 'east', 'sw', 'nw', 'se', 'ne'],
  hw: ['below', 'above', 'belowE', 'aboveE', 'east', 'belowW', 'aboveW', 'west', 'se', 'ne', 'sw', 'nw'],
  ve: ['west', 'nw', 'sw', 'east', 'ne', 'se', 'below', 'above', 'belowW', 'aboveW', 'belowE', 'aboveE'],
  vw: ['east', 'ne', 'se', 'west', 'nw', 'sw', 'below', 'above', 'belowE', 'aboveE', 'belowW', 'aboveW'],
};
export function stopOrder(place: string): readonly PosKey[] {
  return STOP_ORDER[place] ?? STOP_ORDER.vw;
}

/** The ends' marks and the stops' rings with their labels, at a view. */
function tripMarks(
  trip: MapTrip | null,
  from: MapEnd | null,
  to: MapEnd | null,
  view: View,
  zoom: number,
  measure: typeof textWidth,
  inView: (x: number, y: number) => boolean = () => true,
): Built[] {
  const out: Built[] = [];
  const add = (
    kind: MarkKind,
    role: TripRole,
    id: string,
    x: number,
    y: number,
    texts: string[],
    priority: number,
    extra: Partial<LabelItem> = {},
  ) => {
    texts = texts.filter(Boolean);
    const spec = MARK_SPECS[role];
    const size = atZoom(spec.labelSize, zoom);
    const r = ringRadius(role, zoom);
    const boxes = texts.length ? sized(texts, size, spec.weight, measure) : [];
    const mark: LayoutMark = { id, kind, x, y, r, texts, size, weight: spec.weight, hidden: false };
    const item: LabelItem = {
      id,
      x,
      y,
      r,
      w: boxes[0]?.w ?? 0,
      h: boxes[0]?.h ?? 0,
      alts: boxes.slice(1),
      priority,
      trip: true,
      pad: LABEL_PAD,
      square: r + RING_KEEP,
      offsets: px(tripOffsets(role), size),
      ...extra,
    };
    out.push({ mark, item });
  };

  const route = trip?.route ?? null;
  const stops = trip?.stops ?? [];
  const start = stops.find((s) => s.kind === 'start');
  const end = stops.find((s) => s.kind === 'end');
  const dep = tripDeparture(stops);
  const n = route ? route.coords.length / 2 : 0;
  const ends: { lon: number; lat: number; texts: string[] }[] = route
    ? n === 0
      ? []
      : [
          { lon: route.coords[0], lat: route.coords[1], texts: start ? withName(stopLabel(start, dep), start.label) : [from?.label ?? ''] },
          { lon: route.coords[2 * n - 2], lat: route.coords[2 * n - 1], texts: end ? withName(stopLabel(end, dep), end.label) : [to?.label ?? ''] },
        ]
    : [from, to].filter((e): e is MapEnd => !!e).map((e) => ({ lon: e.lon, lat: e.lat, texts: [e.label ?? ''] }));
  const at = ends.map((e) => project(view, e.lon, e.lat));
  const rEnd = ringRadius('end', zoom);
  if (ends.length === 2 && Math.hypot(at[0][0] - at[1][0], at[0][1] - at[1][1]) < 2 * rEnd) {
    // Both ends on one spot (the same place twice, or two places this close at this scale): one mark, one name.
    const [a, b] = ends;
    const label = a.texts[0] === b.texts[0] ? a.texts[0] : `${a.texts[0]} → ${b.texts[0]}`;
    add('end', 'end', 'end0', at[0][0], at[0][1], [label], 1000, { must: true });
    add('end', 'end', 'end1', at[1][0], at[1][1], [], 999);
  } else {
    // With a route, each end's label grows towards the middle of the route, never past its end.
    let toward: ({ x: -1 | 1; y: -1 | 1 } | undefined)[] = [];
    if (route && at.length === 2) {
      const [x0, y0, x1, y1] = [Math.min(at[0][0], at[1][0]), Math.min(at[0][1], at[1][1]), Math.max(at[0][0], at[1][0]), Math.max(at[0][1], at[1][1])];
      const [cx, cy] = project(view, (route.bbox[0] + route.bbox[2]) / 2, (route.bbox[1] + route.bbox[3]) / 2);
      toward = at.map(([x, y]) => ({
        x: (x1 - x0 > 1 ? (x <= (x0 + x1) / 2 ? 1 : -1) : x <= cx ? 1 : -1) as -1 | 1,
        y: (y1 - y0 > 1 ? (y <= (y0 + y1) / 2 ? 1 : -1) : y <= cy ? 1 : -1) as -1 | 1,
      }));
    }
    ends.forEach((e, i) => add('end', 'end', `end${i}`, at[i][0], at[i][1], e.texts, 1000 - i, { must: true, toward: toward[i] }));
  }

  if (route) {
    stops.forEach((s: TimelineStop, i) => {
      if (s.kind !== 'place' && s.kind !== 'pass') return;
      const main = isMainStop(s);
      if (!main && zoom < STOP_RINGS_MINZOOM) return;
      const [x, y] = project(view, ...pointAtDist(route, s.distM));
      if (!inView(x, y)) return;
      const texts = withName(stopLabel(s, dep), s.label);
      const size = centreSize(s.place);
      const priority = s.place?.kind === 'capital' ? 900 : main ? 700 + size : 400 - Math.min(i, 99);
      const order = stopOrder(labelPlace(route, s.distM, (d) => pointAtDist(route, d)));
      // A ring without its name is not drawn.
      add(main ? 'main' : 'stop', main ? 'main' : 'stop', `stop${i}`, x, y, texts, priority, { order, dropMark: true });
    });
  }
  return out;
}

/** A label and, when it has a time, its name alone as the shorter text. */
function withName(full: string, name: string): string[] {
  return full !== name && name ? [full, name] : [full];
}

/** The country's outline in pixels, for keeping place names inside it. */
function countryTest(outline: OutlineFile, view: View): (b: Box) => boolean {
  const rings = outline.country.map((ring) => {
    const pts: number[] = [];
    for (const [lon, lat] of ring) {
      const [x, y] = project(view, lon, lat);
      const k = pts.length;
      if (k >= 2 && (x - pts[k - 2]) ** 2 + (y - pts[k - 1]) ** 2 < 2) continue;
      pts.push(x, y);
    }
    return pts;
  });
  const insidePt = (x: number, y: number) => {
    let inside = false;
    for (const p of rings) {
      for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
        const [xi, yi, xj, yj] = [p[i], p[i + 1], p[j], p[j + 1]];
        if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
      }
    }
    return inside;
  };
  return (b) => {
    const mx = (b.x0 + b.x1) / 2;
    return (
      insidePt(b.x0, b.y0) &&
      insidePt(b.x1, b.y0) &&
      insidePt(b.x0, b.y1) &&
      insidePt(b.x1, b.y1) &&
      insidePt(mx, b.y0) &&
      insidePt(mx, b.y1) &&
      // A border line crossing between the corners (a narrow inlet) stops it too.
      !rings.some((p) => polylineHitsBox(p, b))
    );
  };
}

export interface LayoutInput {
  view: View;
  width: number;
  height: number;
  outline: OutlineFile | null;
  places: readonly Place[] | null;
  trip: MapTrip | null;
  from: MapEnd | null;
  to: MapEnd | null;
  /** Overlays on the map (the note, the dock), px: labels keep clear of them. */
  obstacles?: readonly Box[];
  /** The zoom buttons' column, px, kept free. */
  controls?: number;
  measure?: typeof textWidth;
}

/** Marks and labels at a view, as both maps draw them. */
export function layoutMap(input: LayoutInput): MapLayout {
  const { view, width: w, height: h, outline, places, trip, from, to, obstacles = [], controls = 0, measure = textWidth } = input;
  const zoom = viewZoom(view);
  const inView = (x: number, y: number) => x >= 0 && y >= 0 && x <= w && y <= h;
  const built = tripMarks(trip, from, to, view, zoom, measure, inView);

  const route = trip?.route ?? null;
  const stops = trip?.stops ?? [];
  const endsAt = route
    ? [0, route.coords.length / 2 - 1].map((i) => ({ lon: route.coords[2 * i], lat: route.coords[2 * i + 1] }))
    : [from, to].filter((e): e is MapEnd => !!e);
  const hide = hiddenPlaces(endsAt, stops);
  const outside: LayoutMark[] = [];
  for (const p of places ?? []) {
    const kind = p.kind as PlaceKind;
    const spec = PLACE_SPECS[kind];
    if (!spec || zoom < spec.minzoom || hide(p)) continue;
    const [x, y] = project(view, p.lon, p.lat);
    const mark: LayoutMark = {
      id: p.id,
      kind: 'place',
      placeKind: kind,
      x,
      y,
      r: DOT_R,
      texts: [p.name],
      size: atZoom(spec.size, zoom),
      weight: spec.weight,
      hidden: false,
    };
    if (!inView(x, y)) {
      // Just outside: its label could reach into the view, cut by the edge. Not drawn there.
      if (x > -OUTSIDE_PX && y > -OUTSIDE_PX && x < w + OUTSIDE_PX && y < h + OUTSIDE_PX) outside.push({ ...mark, hidden: true });
      continue;
    }
    const [box] = sized(mark.texts, mark.size, mark.weight, measure);
    const capital = kind === 'capital';
    const priority = capital ? (trip ? 350 : 900) : kind === 'aimag' ? 100 + centreSize(p) : kind === 'town' ? 50 + p.rank / 100 : 20 + p.rank / 100;
    built.push({
      mark,
      item: {
        id: p.id,
        x,
        y,
        r: DOT_R,
        w: box.w,
        h: box.h,
        priority,
        must: capital && !trip,
        dropMark: true,
        keepIn: true,
        // With no trip there is no detail map to agree with: every position around the dot, and only
        // the dot itself and a hairline kept clear. With a trip, the detail map's own collision boxes.
        pad: trip ? PLACE_PAD : 0.75,
        square: !trip ? DOT_R : kind === 'village' ? DOT_SQUARE.village : DOT_SQUARE.place,
        order: trip ? PLACE_POS : HOME_POS,
        offsets: px(PLACE_OFFSETS, mark.size),
      },
    });
  }

  const avoid: number[][] = [];
  if (route) {
    avoid.push(routePixels(route, view, w, h));
    for (const f of snapLinks(route, from, to).features) {
      if (f.geometry.type !== 'LineString') continue;
      avoid.push(f.geometry.coordinates.flatMap(([lon, lat]) => project(view, lon, lat)));
    }
  }
  const area = { x0: EDGE_X, y0: EDGE_Y, x1: w - EDGE_X, y1: h - EDGE_Y };
  const placement = placeLabels(
    built.map((b) => b.item),
    area,
    [...obstacles, ...controlsBox(controls, w)],
    avoid,
    corridor(zoom),
    outline ? countryTest(outline, view) : undefined,
  );
  const byId = new Map(placement.labels.map((l) => [l.id, l]));
  const marks = built.map(({ mark }) => {
    mark.hidden = placement.hidden.has(mark.id);
    mark.label = byId.get(mark.id);
    return mark;
  });
  return { view, zoom, marks: [...marks, ...outside] };
}

/** What the detail map needs from a layout: per mark id, its label's place and text, or to leave it out. */
export function layoutHints(layout: MapLayout): Map<string, MarkHint> {
  const out = new Map<string, MarkHint>();
  for (const m of layout.marks) {
    if (m.hidden) out.set(m.id, { drop: true });
    else if (m.label) out.set(m.id, { pos: m.label.pos, text: m.texts[m.label.variant] });
    else if (m.texts.length) out.set(m.id, { text: m.texts[0] });
  }
  return out;
}
