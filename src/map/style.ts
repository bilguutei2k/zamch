/**
 * The detail map's MapLibre style (light and dark differ only in colours).
 *
 * - Below zoom 6 nothing comes from tiles: lakes, aimag and country borders
 *   (and below zoom 5 the main roads) are drawn from data/outline.json, so a
 *   whole-country route costs no tile downloads.
 * - From zoom 6, OpenFreeMap's OpenMapTiles tiles give water, landcover and
 *   borders. Their roads are kept only outside Mongolia (and from zoom 7);
 *   Mongolia's roads come from our own road graph (source SRC_ROADS), which
 *   has the minor roads the tiles lack.
 * - Land outside Mongolia is muted by a paper-coloured mask (SRC_MASK).
 * - No tile place labels (OSM names in Mongolia include traditional script):
 *   labels come from our places.json. Glyphs are drawn on the device from the
 *   page's own IBM Plex Sans (no `glyphs` URL), so they cost no download.
 * - The trip: ink on a paper casing; unpaved stretches dashed, unknown
 *   surface dotted; a stretch with a weather condition is drawn in that
 *   condition's colour; darkness as a neutral band under the casing, so the
 *   line's own pattern stays readable at night. The route and the darkness
 *   are simplified finely enough (ROUTE_TOLERANCE) that the band stays
 *   centred on the line at low zooms.
 * - Trip labels never cross the route or cover another stop's ring: invisible
 *   collision symbols along the route and on every ring are placed first
 *   (they are the topmost layers), and a label that finds no free position
 *   beside its own ring is dropped while the ring stays. They carry a paper
 *   halo, so a border line breaks behind them.
 * - What the results column points at (desktop) is drawn in the focus colour,
 *   a style no legend entry uses.
 *
 * Theme switches update paint properties in place (paintUpdates).
 */

import type { ExpressionSpecification, LayerSpecification, StyleSpecification } from 'maplibre-gl';
import type { Theme } from '../app/theme';
import { FUEL_MINZOOM, STOP_RINGS_MINZOOM, TILES_MINZOOM } from './fit';
import {
  CASING_WIDTH as CASING_STOPS_PX,
  DARK_WIDTH as DARK_STOPS,
  FOCUS_WIDTH as FOCUS_STOPS,
  FONT,
  fontStack,
  LABEL_PAD,
  MARK_SPECS,
  PLACE_PAD,
  PLACE_OFFSETS,
  PLACE_POS,
  PLACE_SPECS,
  POS_ANCHOR,
  POS_KEYS,
  posOffset,
  RING_KEEP,
  ringRadiusMax,
  ROUTE_WIDTH as ROUTE_STOPS,
  tripOffsets,
  type PlaceKind,
  type PosKey,
  type TripRole,
  type ZoomStops,
} from './marks';
import { PALETTES, type MapPalette } from './palette';
import { ROAD_GROUPS, ROADS_MINZOOM } from './roads';

export { FONT, LABEL_PAD, RING_KEEP, TILES_MINZOOM };

export const TILES_URL = 'https://tiles.openfreemap.org/planet';
/*
 * Tiles are used from TILES_MINZOOM (fit.ts); below it the outline layers
 * stand in. A whole-country route (zoom 5 on a desktop) would otherwise cost
 * about 800 KB of tiles that add little the outline does not already show.
 */

export const SRC_TILES = 'omt';
export const SRC_OUTLINE = 'outline';
export const SRC_MASK = 'mask';
export const SRC_ROADS = 'mn-roads';
/** Towns and villages from places.json. */
export const SRC_PLACES = 'places';
/** The capital and the aimag centres: their labels follow the overview's layout (layout.ts). */
export const SRC_CENTRES = 'centres';
export const SRC_ROUTE = 'trip-route';
export const SRC_DARK = 'trip-dark';
export const SRC_STOPS = 'trip-stops';
export const SRC_FUEL = 'trip-fuel';
/** Dashed connectors from a route end to a chosen place the road network does not reach. */
export const SRC_SNAP = 'trip-snap';
/** The point or stretch the results column is pointing at (desktop). */
export const SRC_FOCUS = 'trip-focus';

export const IMG_DOT = 'dot';
export const IMG_FUEL = 'fuel';
/** A short bar across the route at each end of a stretch the results column points at. */
export const IMG_TICK = 'focus-tick';
/** A transparent square, BLANK_PX across: the footprint of the collision-only symbols. */
export const IMG_BLANK = 'blank';
export const BLANK_PX = 8;

/** Layers drawn from the outline below TILES_MINZOOM; kept at every zoom if the tiles fail. */
export const OUTLINE_STANDIN_LAYERS = ['outline-lakes', 'outline-aimags', 'outline-country-halo', 'outline-country'];
/** The tiles' road layers (foreign roads only, see setOmtRoadScope in engine.ts). */
export const OMT_ROAD_LAYERS = ['omt-roads', 'omt-roads-unpaved'];

const EMPTY = { type: 'FeatureCollection' as const, features: [] };

type Zoomed = ExpressionSpecification;
const z = (...stops: number[]): Zoomed => ['interpolate', ['linear'], ['zoom'], ...stops] as Zoomed;
const zExp = (...stops: number[]): Zoomed => ['interpolate', ['exponential', 1.5], ['zoom'], ...stops] as Zoomed;

function classIn(...classes: string[]): ExpressionSpecification {
  return ['in', ['get', 'class'], ['literal', classes]];
}

const isTileUnpaved: ExpressionSpecification = ['==', ['get', 'surface'], 'unpaved'];

/** Filter for the tiles' roads: classes, minus tunnels. The scope (foreign only) is added by the engine. */
export function omtRoadFilter(unpaved: boolean, scope?: ExpressionSpecification): ExpressionSpecification {
  const parts: ExpressionSpecification[] = [
    classIn('motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'minor', 'track'),
    ['!=', ['get', 'brunnel'], 'tunnel'],
    unpaved ? isTileUnpaved : ['!', isTileUnpaved],
  ];
  if (scope) parts.push(scope);
  return ['all', ...parts] as ExpressionSpecification;
}

function omtRoadLayers(p: MapPalette): LayerSpecification[] {
  const color: ExpressionSpecification = [
    'match',
    ['get', 'class'],
    ['motorway', 'trunk', 'primary'],
    p.roadMajor,
    ['secondary', 'tertiary'],
    p.roadSecondary,
    p.roadTrack,
  ];
  const width = zExp(7, 0.6, 10, 1.1, 14, 3);
  return [
    {
      id: 'omt-roads',
      type: 'line',
      source: SRC_TILES,
      'source-layer': 'transportation',
      minzoom: 7,
      filter: omtRoadFilter(false),
      layout: { 'line-cap': 'round', 'line-join': 'round', visibility: 'none' },
      paint: { 'line-color': color, 'line-width': width },
    },
    {
      id: 'omt-roads-unpaved',
      type: 'line',
      source: SRC_TILES,
      'source-layer': 'transportation',
      minzoom: 7,
      filter: omtRoadFilter(true),
      layout: { 'line-join': 'round', visibility: 'none' },
      paint: { 'line-color': color, 'line-width': width, 'line-dasharray': [3, 2] },
    },
  ];
}

/** Mongolia's roads from the road graph, by class group, solid and dashed. */
function graphRoadLayers(p: MapPalette): LayerSpecification[] {
  const look: Record<string, { color: string; width: Zoomed }> = {
    major: { color: p.roadMajor, width: zExp(5, 0.9, 8, 1.5, 12, 3, 15, 6) },
    secondary: { color: p.roadSecondary, width: zExp(7, 0.5, 10, 1.1, 14, 3.2) },
    minor: { color: p.roadTrack, width: z(9, 0.6, 14, 1.5) },
    local: { color: p.roadMinor, width: z(12, 0.5, 15, 2.5) },
    service: { color: p.roadMinor, width: z(13, 0.4, 15, 1.5) },
  };
  const out: LayerSpecification[] = [];
  // Lesser roads first, so the main roads are drawn over them.
  for (let gi = ROAD_GROUPS.length - 1; gi >= 0; gi--) {
    const g = ROAD_GROUPS[gi];
    const l = look[g.id];
    const classes: ExpressionSpecification = ['in', ['get', 'c'], ['literal', g.classes]];
    out.push({
      id: `roads-${g.id}`,
      type: 'line',
      source: SRC_ROADS,
      minzoom: g.minzoom,
      filter: ['all', classes, ['==', ['get', 'd'], 0]],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': l.color, 'line-width': l.width },
    });
    out.push({
      id: `roads-${g.id}-dashed`,
      type: 'line',
      source: SRC_ROADS,
      minzoom: g.minzoom,
      filter: ['all', classes, ['==', ['get', 'd'], 1]],
      layout: { 'line-join': 'round' },
      paint: { 'line-color': l.color, 'line-width': l.width, 'line-dasharray': [3, 2] },
    });
  }
  return out;
}

function landcover(id: string, cls: string, color: string, minzoom: number, opacity = 1): LayerSpecification {
  return {
    id: `landcover-${id}`,
    type: 'fill',
    source: SRC_TILES,
    'source-layer': 'landcover',
    minzoom: Math.max(TILES_MINZOOM, minzoom),
    filter: ['==', ['get', 'class'], cls],
    paint: { 'fill-color': color, 'fill-opacity': opacity, 'fill-antialias': false },
  };
}

/** Label halo, px: enough to lift a label off the roads under it, too thin to cut a line. */
const HALO = 1;

/**
 * MapLibre moves a label anchored at its top up, and one anchored at its
 * bottom down, by 7/24 em (its guess at the baseline; variable_text_anchor.ts),
 * which would put its box over the ring the layout kept it off. Undone here,
 * so the box lies where the layout placed it.
 */
const BASELINE_EM = 7 / 24;

/** A position's offset as MapLibre takes it, in em. */
export function anchorOffset(k: PosKey, offsets: ReturnType<typeof tripOffsets>): [number, number] {
  const [x, y] = posOffset(k, offsets);
  const a = POS_ANCHOR[k];
  const shift = a.startsWith('top') ? BASELINE_EM : a.startsWith('bottom') ? -BASELINE_EM : 0;
  return [x, Math.round((y + shift) * 1000) / 1000];
}

/** A list of label positions with their offsets, as text-variable-anchor-offset takes it. */
function anchorList(keys: readonly PosKey[], offsets: ReturnType<typeof tripOffsets>): ExpressionSpecification {
  return ['literal', keys.flatMap((k): (string | [number, number])[] => [POS_ANCHOR[k], anchorOffset(k, offsets)])] as unknown as ExpressionSpecification;
}

/**
 * Label positions by the feature's `pos` (the overview's choice at this
 * view, layout.ts): that position alone, as MapLibre would otherwise keep
 * a label where it was before the view changed (placement.ts, prevAnchor),
 * cut by the map's edge; without `pos`, `fallback`.
 */
function atPos(order: readonly PosKey[], offsets: ReturnType<typeof tripOffsets>, fallback: ExpressionSpecification): ExpressionSpecification {
  const arms = order.flatMap((k) => [k, anchorList([k], offsets)]);
  return ['match', ['get', 'pos'], ...arms, fallback] as unknown as ExpressionSpecification;
}

/** Features the layout leaves out at this view (a stop it cannot name, a place dot without room for its name). */
const NOT_DROPPED: ExpressionSpecification = ['!=', ['get', 'drop'], true];

function placeLabelLayer(kind: PlaceKind, color: 'label' | 'labelMinor', p: MapPalette): LayerSpecification {
  const spec = PLACE_SPECS[kind];
  const centre = kind === 'capital' || kind === 'aimag';
  return {
    id: `place-${kind}`,
    type: 'symbol',
    source: centre ? SRC_CENTRES : SRC_PLACES,
    minzoom: spec.minzoom,
    filter: ['all', ['==', ['get', 'kind'], kind], NOT_DROPPED],
    layout: {
      'symbol-sort-key': ['-', 0, ['get', 'rank']],
      'icon-image': IMG_DOT,
      'icon-size': kind === 'village' ? 0.75 : 1,
      'icon-allow-overlap': false,
      // The collision box is the dot's image (marks.ts DOT_SQUARE), as the overview counts it.
      'icon-padding': 0,
      'text-field': ['get', 'name'],
      'text-font': fontStack(spec.weight),
      'text-size': zs(spec.size),
      'text-variable-anchor-offset': atPos(PLACE_POS, PLACE_OFFSETS, anchorList(PLACE_POS, PLACE_OFFSETS)),
      'text-justify': 'auto',
      'text-max-width': 40,
      'text-padding': PLACE_PAD,
    },
    paint: {
      'text-color': p[color],
      'text-halo-color': p.labelHalo,
      'text-halo-width': HALO,
      'icon-color': p.dot,
      'icon-halo-color': p.labelHalo,
      'icon-halo-width': 1,
    },
  };
}

/** Trip labels: a paper halo, so a border or road line breaks behind the text. */
export const TRIP_HALO = { end: 2, main: 1.5, stop: 1.5 } as const;

/** Zoom stops as a MapLibre expression (one value as is). */
const zs = (stops: ZoomStops): Zoomed | number => (stops.length === 1 ? stops[0] : z(...stops));

/**
 * Each trip mark's ring (marks.ts: a paper disc of `radius` with the stroke
 * outside it) and its label: size, and the gap from the ring's centre in
 * ems, beside the ring (`besideEm`) and above or below it (`acrossEm`).
 * Every position clears the ring (see detail.test.ts).
 */
export const MARKS = Object.fromEntries(
  (Object.keys(MARK_SPECS) as TripRole[]).map((role) => {
    const m = MARK_SPECS[role];
    return [
      role,
      {
        radius: zs(m.radius),
        stroke: m.stroke,
        labelSize: zs(m.labelSize),
        minLabelPx: m.labelSize[m.labelSize.length === 1 ? 0 : 1],
        maxLabelPx: m.labelSize[m.labelSize.length - 1],
        besideEm: m.besideEm,
        acrossEm: m.acrossEm,
        diagEm: m.diagEm,
      },
    ];
  }),
) as Record<TripRole, { radius: Zoomed | number; stroke: number; labelSize: Zoomed | number; minLabelPx: number; maxLabelPx: number; besideEm: number; acrossEm: number; diagEm: number }>;
/** The largest outer radius of a stop ring (at zoom 10 and over): the disc and the stroke outside it. */
export const STOP_RING_MAX = ringRadiusMax('stop');

/** The route's paper casing; the collision corridor along the route has the same width. */
export const CASING_WIDTH = z(...CASING_STOPS_PX);
export const CASING_STOPS = [...CASING_STOPS_PX];

/**
 * Candidate label positions for a trip mark, in order of preference.
 * MapLibre takes the first that is free of the route, the rings and the
 * labels placed before it.
 *
 * - With `pos` (the overview's layout at this view, layout.ts): that
 *   position first, so both maps put the label in the same place.
 * - Otherwise by its `place` (data.ts labelPlace / endPlace). Places on the
 *   way: across the route first (above or below a horizontal stretch, beside
 *   a vertical one), on the side towards the middle of the route, then
 *   aligned above or below (diagonals on a vertical stretch). The trip's ends
 *   (`end-<x><y>`, the direction of the route's middle): only positions that
 *   grow inward come first, beside, then aligned below or above, so an end
 *   label never reaches out past its ring towards the map's edge (fit.ts
 *   keeps no label width there); centred and outward positions are the last
 *   resort.
 */
export function tripAnchorOffsets(role: TripRole): ExpressionSpecification {
  const o = tripOffsets(role);
  const list = (...keys: PosKey[]) => anchorList(keys, o);
  const end = (x: 'e' | 'w', y: 'n' | 's') => {
    const into = x === 'e' ? 'east' : 'west';
    const out = x === 'e' ? 'west' : 'east';
    const X = x === 'e' ? 'E' : 'W';
    const O = x === 'e' ? 'W' : 'E';
    const [near, far] = y === 's' ? (['below', 'above'] as const) : (['above', 'below'] as const);
    return list(into, `${near}${X}`, `${far}${X}`, near, far, out, `${near}${O}`, `${far}${O}`);
  };
  const byPlace = [
    'match',
    ['get', 'place'],
    'he',
    list('below', 'above', 'belowW', 'aboveW', 'west', 'belowE', 'aboveE', 'east'),
    'hw',
    list('below', 'above', 'belowE', 'aboveE', 'east', 'belowW', 'aboveW', 'west'),
    've',
    list('west', 'nw', 'sw', 'east', 'ne', 'se', 'below', 'above'),
    'end-en',
    end('e', 'n'),
    'end-es',
    end('e', 's'),
    'end-wn',
    end('w', 'n'),
    'end-ws',
    end('w', 's'),
    list('east', 'ne', 'se', 'west', 'nw', 'sw', 'below', 'above'),
  ] as unknown as ExpressionSpecification;
  return atPos(POS_KEYS, o, byPlace);
}

function tripLabelLayer(id: string, role: TripRole, minzoom: number, p: MapPalette): LayerSpecification {
  const m = MARKS[role];
  return {
    id,
    type: 'symbol',
    source: SRC_STOPS,
    minzoom,
    // Named where the layout found room (it gives `pos`); a ring it could not name is dropped.
    filter: ['all', ['==', ['get', 'role'], role], ['!=', ['get', 'label'], ''], ['has', 'pos'], NOT_DROPPED],
    layout: {
      'symbol-sort-key': ['get', 'sort'],
      'text-field': ['get', 'label'],
      'text-font': fontStack(MARK_SPECS[role].weight),
      'text-size': m.labelSize,
      'text-variable-anchor-offset': tripAnchorOffsets(role),
      'text-justify': 'auto',
      // One line, as the layout measured it.
      'text-max-width': 40,
      'text-padding': LABEL_PAD,
      // The layout kept it off the rings, the route and the other labels at this view; drawn
      // where it says even while a gesture moves the map, until the next layout.
      'text-allow-overlap': true,
    },
    paint: {
      // The trip's ends in ink, as on the overview.
      'text-color': role === 'stop' ? p.labelMinor : role === 'end' ? p.ink : p.label,
      'text-halo-color': p.paper,
      'text-halo-width': TRIP_HALO[role],
    },
  };
}

/** Icon size that makes the blank square `px` across. */
const blankSize = (px: number) => Math.round((px / BLANK_PX) * 1000) / 1000;

/**
 * An invisible square on each ring of one role, as wide as the ring: always
 * placed, and placed before any label (it is higher in the stack), so no
 * label covers a ring, its own included (the label's offset clears it).
 */
function ringCollisionLayer(role: TripRole, minzoom: number): LayerSpecification {
  const m = MARK_SPECS[role];
  const size =
    m.radius.length === 1
      ? blankSize(2 * (m.radius[0] + m.stroke))
      : z(m.radius[0], blankSize(2 * (m.radius[1] + m.stroke)), m.radius[2], blankSize(2 * (m.radius[3] + m.stroke)));
  return {
    id: `trip-rings-${role}`,
    type: 'symbol',
    source: SRC_STOPS,
    minzoom,
    filter: ['all', ['==', ['get', 'role'], role], NOT_DROPPED],
    layout: {
      'icon-image': IMG_BLANK,
      'icon-size': size,
      'icon-overlap': 'always',
      'icon-ignore-placement': false,
      'icon-padding': RING_KEEP,
      'icon-rotation-alignment': 'viewport',
    },
    paint: { 'icon-opacity': 0 },
  };
}

const ROUTE_WIDTH = z(...ROUTE_STOPS);
/** The darkness band, wider than the casing (3 px on each side at low zooms). */
const DARK_WIDTH = z(...DARK_STOPS);
/** A pointed-at stretch: wider than the darkness band, so it shows over it too. */
const FOCUS_WIDTH = z(...FOCUS_STOPS);
const FOCUS_OPACITY = 0.4;
/**
 * Douglas–Peucker tolerance of the route, its darkness and the focus, in tile
 * px. MapLibre's default (0.375) and the 0.5 used before let the line and the
 * band simplify apart by a pixel or two at low zooms, which read as a grey
 * road running beside the route.
 */
export const ROUTE_TOLERANCE = 0.12;
/** Gap between the route's collision squares, px: smaller than a square, so the corridor has no holes. */
export const CORRIDOR_SPACING = 4;

function routeColor(p: MapPalette): ExpressionSpecification {
  return ['match', ['get', 'tone'], 'cold', p.cold, 'caution', p.caution, 'severe', p.severe, p.ink];
}

export function buildStyle(theme: Theme): StyleSpecification {
  const p = PALETTES[theme];
  const layers: LayerSpecification[] = [
    { id: 'land', type: 'background', paint: { 'background-color': p.land } },
    landcover('sand', 'sand', p.sand, 5),
    landcover('ice', 'ice', p.ice, 5),
    landcover('rock', 'rock', p.rock, 6),
    landcover('wood', 'wood', p.wood, 5, 0.8),
    landcover('wetland', 'wetland', p.wetland, 7),
    {
      id: 'settlement',
      type: 'fill',
      source: SRC_TILES,
      'source-layer': 'landuse',
      minzoom: 9,
      filter: classIn('residential', 'commercial', 'industrial', 'retail'),
      paint: { 'fill-color': p.settlement },
    },
    {
      id: 'water',
      type: 'fill',
      source: SRC_TILES,
      'source-layer': 'water',
      minzoom: TILES_MINZOOM,
      filter: ['!=', ['get', 'brunnel'], 'tunnel'],
      paint: { 'fill-color': p.water, 'fill-antialias': true },
    },
    {
      id: 'outline-lakes',
      type: 'fill',
      source: SRC_OUTLINE,
      maxzoom: TILES_MINZOOM,
      filter: ['==', ['get', 'layer'], 'lake'],
      paint: { 'fill-color': p.water },
    },
    {
      id: 'waterway',
      type: 'line',
      source: SRC_TILES,
      'source-layer': 'waterway',
      minzoom: 6,
      filter: classIn('river', 'canal'),
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': p.waterway, 'line-width': z(6, 0.5, 12, 2) },
    },
    ...omtRoadLayers(p),
    {
      id: 'rail',
      type: 'line',
      source: SRC_TILES,
      'source-layer': 'transportation',
      minzoom: 6,
      filter: ['all', ['==', ['get', 'class'], 'rail'], ['!=', ['get', 'brunnel'], 'tunnel']],
      paint: { 'line-color': p.rail, 'line-width': z(6, 0.6, 12, 1) },
    },
    {
      // Short ticks across the line: the atlas sign for a railway, unlike any road or the route.
      id: 'rail-ticks',
      type: 'line',
      source: SRC_TILES,
      'source-layer': 'transportation',
      minzoom: 8,
      filter: ['all', ['==', ['get', 'class'], 'rail'], ['!=', ['get', 'brunnel'], 'tunnel']],
      layout: { 'line-cap': 'butt', 'line-join': 'bevel' },
      paint: { 'line-color': p.rail, 'line-width': z(8, 3.5, 12, 5), 'line-dasharray': [0.25, 3] },
    },
    {
      id: 'border-aimag',
      type: 'line',
      source: SRC_TILES,
      'source-layer': 'boundary',
      minzoom: TILES_MINZOOM,
      filter: ['all', ['==', ['get', 'admin_level'], 4], ['!=', ['get', 'maritime'], 1]],
      layout: { 'line-join': 'round' },
      paint: { 'line-color': p.borderAimag, 'line-width': z(5, 0.6, 10, 1.2) },
    },
    {
      id: 'outline-aimags',
      type: 'line',
      source: SRC_OUTLINE,
      maxzoom: TILES_MINZOOM,
      filter: ['==', ['get', 'layer'], 'aimag'],
      layout: { 'line-join': 'round' },
      paint: { 'line-color': p.borderAimag, 'line-width': 0.6 },
    },
    {
      id: 'mask',
      type: 'fill',
      source: SRC_MASK,
      paint: { 'fill-color': p.mask, 'fill-opacity': p.maskOpacity, 'fill-antialias': false },
    },
    {
      id: 'border-country-halo',
      type: 'line',
      source: SRC_TILES,
      'source-layer': 'boundary',
      minzoom: TILES_MINZOOM,
      filter: ['all', ['==', ['get', 'admin_level'], 2], ['!=', ['get', 'maritime'], 1]],
      layout: { 'line-join': 'round' },
      paint: { 'line-color': p.borderCountryHalo, 'line-width': z(5, 3, 10, 6) },
    },
    {
      id: 'border-country',
      type: 'line',
      source: SRC_TILES,
      'source-layer': 'boundary',
      minzoom: TILES_MINZOOM,
      filter: ['all', ['==', ['get', 'admin_level'], 2], ['!=', ['get', 'maritime'], 1]],
      layout: { 'line-join': 'round' },
      paint: { 'line-color': p.borderCountry, 'line-width': z(5, 1, 10, 1.6) },
    },
    {
      id: 'outline-country-halo',
      type: 'line',
      source: SRC_OUTLINE,
      maxzoom: TILES_MINZOOM,
      filter: ['==', ['get', 'layer'], 'country'],
      layout: { 'line-join': 'round' },
      paint: { 'line-color': p.borderCountryHalo, 'line-width': 3 },
    },
    {
      id: 'outline-country',
      type: 'line',
      source: SRC_OUTLINE,
      maxzoom: TILES_MINZOOM,
      filter: ['==', ['get', 'layer'], 'country'],
      layout: { 'line-join': 'round' },
      paint: { 'line-color': p.borderCountry, 'line-width': 1 },
    },
    {
      id: 'outline-roads',
      type: 'line',
      source: SRC_OUTLINE,
      // Until the road graph's own roads take over.
      maxzoom: ROADS_MINZOOM,
      filter: ['==', ['get', 'layer'], 'road'],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': p.roadMajor, 'line-width': ['match', ['get', 'cls'], 1, 0.9, 0.6] },
    },
    ...graphRoadLayers(p),

    /* The trip, from the bottom: darkness, what the results point at, casing, connectors, stations, the line. */
    {
      // Darkness: a continuous neutral band under the casing, wider than it, centred on the line.
      id: 'trip-dark',
      type: 'line',
      source: SRC_DARK,
      layout: { 'line-cap': 'butt', 'line-join': 'round' },
      paint: { 'line-color': p.nightBand, 'line-width': DARK_WIDTH },
    },
    {
      // A stretch the results column points at: a wide wash in the focus colour, over darkness
      // and under the casing, ending square (with a bar across each end, trip-focus-ticks).
      id: 'trip-focus-band',
      type: 'line',
      source: SRC_FOCUS,
      filter: ['==', ['geometry-type'], 'LineString'],
      layout: { 'line-cap': 'butt', 'line-join': 'round' },
      paint: { 'line-color': p.focus, 'line-opacity': FOCUS_OPACITY, 'line-width': FOCUS_WIDTH },
    },
    {
      id: 'trip-casing',
      type: 'line',
      source: SRC_ROUTE,
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': p.paper, 'line-width': CASING_WIDTH },
    },
    {
      id: 'trip-snap-casing',
      type: 'line',
      source: SRC_SNAP,
      filter: ['==', ['geometry-type'], 'LineString'],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': p.paper, 'line-width': 4 },
    },
    {
      // From the end of the road to the chosen place: not driven, not counted.
      id: 'trip-snap',
      type: 'line',
      source: SRC_SNAP,
      filter: ['==', ['geometry-type'], 'LineString'],
      layout: { 'line-cap': 'butt', 'line-join': 'round' },
      paint: { 'line-color': p.ink2, 'line-width': 1.5, 'line-dasharray': [2.5, 2] },
    },
    {
      // Open squares under the route line; nearby stations merge (source clustering)
      // instead of piling up. Shown over the invisible collision symbols, but not over a label.
      id: 'trip-fuel',
      type: 'symbol',
      source: SRC_FUEL,
      minzoom: FUEL_MINZOOM,
      layout: { 'icon-image': IMG_FUEL, 'icon-overlap': 'cooperative', 'icon-padding': 2 },
    },
    {
      id: 'trip-line',
      type: 'line',
      source: SRC_ROUTE,
      filter: ['==', ['get', 'surface'], 'paved'],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': routeColor(p), 'line-width': ROUTE_WIDTH },
    },
    {
      id: 'trip-line-unpaved',
      type: 'line',
      source: SRC_ROUTE,
      filter: ['==', ['get', 'surface'], 'unpaved'],
      layout: { 'line-cap': 'butt', 'line-join': 'round' },
      paint: { 'line-color': routeColor(p), 'line-width': ROUTE_WIDTH, 'line-dasharray': [2.2, 1.4] },
    },
    {
      id: 'trip-line-unknown',
      type: 'line',
      source: SRC_ROUTE,
      filter: ['==', ['get', 'surface'], 'unknown'],
      // Zero-length dashes with round caps: a row of dots.
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': routeColor(p), 'line-width': ROUTE_WIDTH, 'line-dasharray': [0, 1.8] },
    },

    /* Labels from places.json (placed after the trip's own symbols, so they keep off the route too) */
    placeLabelLayer('village', 'labelMinor', p),
    placeLabelLayer('town', 'labelMinor', p),
    placeLabelLayer('aimag', 'label', p),
    placeLabelLayer('capital', 'label', p),

    /* Rings and trip labels on top; the higher a symbol layer, the earlier it is placed. */
    {
      // The chosen place at the far end of a connector.
      id: 'trip-snap-place',
      type: 'circle',
      source: SRC_SNAP,
      filter: ['==', ['geometry-type'], 'Point'],
      paint: {
        'circle-radius': 3,
        'circle-color': p.paper,
        'circle-stroke-color': p.ink2,
        'circle-stroke-width': 1.5,
      },
    },
    {
      id: 'trip-stops',
      type: 'circle',
      source: SRC_STOPS,
      minzoom: STOP_RINGS_MINZOOM,
      filter: ['all', ['==', ['get', 'role'], 'stop'], NOT_DROPPED],
      paint: {
        'circle-radius': MARKS.stop.radius,
        'circle-color': p.paper,
        'circle-stroke-color': p.ink,
        'circle-stroke-width': MARKS.stop.stroke,
      },
    },
    {
      id: 'trip-stops-main',
      type: 'circle',
      source: SRC_STOPS,
      filter: ['all', ['==', ['get', 'role'], 'main'], NOT_DROPPED],
      paint: {
        'circle-radius': MARKS.main.radius,
        'circle-color': p.paper,
        'circle-stroke-color': p.ink,
        'circle-stroke-width': MARKS.main.stroke,
      },
    },
    {
      id: 'trip-ends',
      type: 'circle',
      source: SRC_STOPS,
      filter: ['all', ['==', ['get', 'role'], 'end'], NOT_DROPPED],
      paint: {
        'circle-radius': MARKS.end.radius,
        'circle-color': p.paper,
        'circle-stroke-color': p.ink,
        'circle-stroke-width': MARKS.end.stroke,
      },
    },
    {
      // A point the results column points at: an ink ring with a paper halo.
      id: 'trip-focus-halo',
      type: 'circle',
      source: SRC_FOCUS,
      filter: ['all', ['==', ['geometry-type'], 'Point'], ['!', ['has', 'tick']]],
      paint: {
        'circle-radius': 11,
        'circle-opacity': 0,
        'circle-stroke-color': p.paper,
        'circle-stroke-width': 5,
      },
    },
    {
      id: 'trip-focus-ring',
      type: 'circle',
      source: SRC_FOCUS,
      filter: ['all', ['==', ['geometry-type'], 'Point'], ['!', ['has', 'tick']]],
      paint: {
        'circle-radius': 11,
        'circle-opacity': 0,
        'circle-stroke-color': p.focus,
        'circle-stroke-width': 2.5,
      },
    },
    {
      // The ends of a stretch the results column points at: a bar across the route.
      id: 'trip-focus-ticks',
      type: 'symbol',
      source: SRC_FOCUS,
      filter: ['has', 'tick'],
      layout: {
        'icon-image': IMG_TICK,
        'icon-rotate': ['get', 'tick'],
        'icon-rotation-alignment': 'map',
        'icon-size': z(3, 0.8, 10, 0.9, 14, 1),
        'icon-allow-overlap': true,
        'icon-ignore-placement': true,
      },
      paint: { 'icon-color': p.focus, 'icon-halo-color': p.paper, 'icon-halo-width': 1 },
    },
    // Towns and passes are named from zoom 7; their rings show from zoom 6.
    tripLabelLayer('trip-stop-labels', 'stop', 7, p),
    tripLabelLayer('trip-main-labels', 'main', 0, p),
    tripLabelLayer('trip-end-labels', 'end', 0, p),

    /* Collision only (invisible, placed first): the route corridor and every ring. */
    ringCollisionLayer('stop', STOP_RINGS_MINZOOM),
    ringCollisionLayer('main', 0),
    ringCollisionLayer('end', 0),
    {
      // The connector to a place off the road keeps labels off it too (thinner: it is a thin line).
      id: 'trip-snap-corridor',
      type: 'symbol',
      source: SRC_SNAP,
      filter: ['==', ['geometry-type'], 'LineString'],
      layout: {
        'symbol-placement': 'line',
        'symbol-spacing': CORRIDOR_SPACING,
        'icon-image': IMG_BLANK,
        'icon-size': blankSize(4),
        'icon-overlap': 'always',
        'icon-ignore-placement': false,
        'icon-padding': 0,
        'icon-rotation-alignment': 'viewport',
      },
      paint: { 'icon-opacity': 0 },
    },
    {
      id: 'trip-corridor',
      type: 'symbol',
      source: SRC_ROUTE,
      layout: {
        'symbol-placement': 'line',
        'symbol-spacing': CORRIDOR_SPACING,
        'icon-image': IMG_BLANK,
        'icon-size': z(...CASING_STOPS.map((v, i) => (i % 2 ? blankSize(v) : v))),
        'icon-overlap': 'always',
        'icon-ignore-placement': false,
        'icon-padding': 0,
        'icon-rotation-alignment': 'viewport',
      },
      paint: { 'icon-opacity': 0 },
    },
  ];

  return {
    version: 8,
    name: `Замч ${theme}`,
    sources: {
      [SRC_TILES]: { type: 'vector', url: TILES_URL },
      [SRC_OUTLINE]: { type: 'geojson', data: EMPTY, maxzoom: 8, tolerance: 0.6 },
      [SRC_MASK]: { type: 'geojson', data: EMPTY, maxzoom: 8 },
      [SRC_ROADS]: { type: 'geojson', data: EMPTY, maxzoom: 14, tolerance: 0.45, buffer: 32 },
      [SRC_PLACES]: { type: 'geojson', data: EMPTY, maxzoom: 12, buffer: 64 },
      [SRC_CENTRES]: { type: 'geojson', data: EMPTY, maxzoom: 12, buffer: 64 },
      [SRC_ROUTE]: { type: 'geojson', data: EMPTY, maxzoom: 14, tolerance: ROUTE_TOLERANCE },
      [SRC_DARK]: { type: 'geojson', data: EMPTY, maxzoom: 14, tolerance: ROUTE_TOLERANCE },
      [SRC_STOPS]: { type: 'geojson', data: EMPTY, maxzoom: 14 },
      [SRC_FUEL]: { type: 'geojson', data: EMPTY, maxzoom: 14, cluster: true, clusterRadius: 9, clusterMaxZoom: 13 },
      [SRC_SNAP]: { type: 'geojson', data: EMPTY, maxzoom: 14 },
      [SRC_FOCUS]: { type: 'geojson', data: EMPTY, maxzoom: 14, tolerance: ROUTE_TOLERANCE },
    },
    layers,
  };
}

/** Paint changes that turn one theme's style into the other's, layer by layer. */
export function paintUpdates(theme: Theme): { layer: string; prop: string; value: unknown }[] {
  const style = buildStyle(theme);
  const out: { layer: string; prop: string; value: unknown }[] = [];
  for (const layer of style.layers) {
    const paint = (layer as { paint?: Record<string, unknown> }).paint ?? {};
    for (const [prop, value] of Object.entries(paint)) {
      if (prop.endsWith('color') || (layer.id === 'mask' && prop === 'fill-opacity')) out.push({ layer: layer.id, prop, value });
    }
  }
  return out;
}
