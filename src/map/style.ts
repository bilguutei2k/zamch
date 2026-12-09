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
import { PALETTES, type MapPalette } from './palette';
import { ROAD_GROUPS, ROADS_MINZOOM } from './roads';

export { TILES_MINZOOM };

export const TILES_URL = 'https://tiles.openfreemap.org/planet';
/** The page's own font (src/styles/fonts.css); MapLibre draws its glyphs locally. */
export const FONT = 'IBM Plex Sans Variable';
/*
 * Tiles are used from TILES_MINZOOM (fit.ts); below it the outline layers
 * stand in. A whole-country route (zoom 5 on a desktop) would otherwise cost
 * about 800 KB of tiles that add little the outline does not already show.
 */

export const SRC_TILES = 'omt';
export const SRC_OUTLINE = 'outline';
export const SRC_MASK = 'mask';
export const SRC_ROADS = 'mn-roads';
export const SRC_PLACES = 'places';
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

function placeLabelLayer(
  id: string,
  kinds: string[],
  minzoom: number,
  size: Zoomed | number,
  color: 'label' | 'labelMinor',
  p: MapPalette,
): LayerSpecification {
  return {
    id: `place-${id}`,
    type: 'symbol',
    source: SRC_PLACES,
    minzoom,
    filter: ['in', ['get', 'kind'], ['literal', kinds]],
    layout: {
      'symbol-sort-key': ['-', 0, ['get', 'rank']],
      'icon-image': IMG_DOT,
      'icon-size': id === 'village' ? 0.75 : 1,
      'icon-allow-overlap': false,
      'text-field': ['get', 'name'],
      'text-font': [FONT],
      'text-size': size,
      'text-variable-anchor': ['left', 'right', 'top', 'bottom'],
      'text-radial-offset': 0.55,
      'text-justify': 'auto',
      'text-max-width': 8,
      'text-padding': 3,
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

/** Extra room in the collision boxes of a trip label, px. */
export const LABEL_PAD = 1;
/** How far another trip label keeps from a ring, px (on top of LABEL_PAD). */
export const RING_KEEP = 1.5;
/** A diagonal position's offset as a share of the beside one's, on each axis. */
export const DIAGONAL = 0.86;
/** Trip labels: a paper halo, so a border or road line breaks behind the text. */
export const TRIP_HALO = { end: 2, main: 1.5, stop: 1.5 } as const;

/**
 * Each trip mark's ring: outer radius in px (circle radius plus half the
 * stroke), and its label: size, and the gap from the ring's centre in ems,
 * beside the ring (`besideEm`) and above or below it (`acrossEm`). Every
 * position clears the ring (see detail.test.ts).
 */
export const MARKS = {
  end: { radius: 6, stroke: 3, labelSize: z(3, 13, 10, 15), minLabelPx: 13, maxLabelPx: 15, besideEm: 0.9, acrossEm: 1 },
  main: { radius: 3.75, stroke: 1.75, labelSize: z(3, 12, 10, 14), minLabelPx: 12, maxLabelPx: 14, besideEm: 0.7, acrossEm: 0.8 },
  stop: {
    radius: z(6, 2.5, 10, 3.25),
    stroke: 1.5,
    labelSize: z(7, 11.5, 12, 13),
    minLabelPx: 11.5,
    maxLabelPx: 13,
    besideEm: 0.7,
    acrossEm: 0.8,
  },
} as const;
/** The largest outer radius of a stop ring (at zoom 10 and over). */
export const STOP_RING_MAX = 3.25 + 1.5 / 2;

/** A ring's outer radius in ems of its largest label: an aligned label's edge meets the ring's edge. */
function ringEm(role: keyof typeof MARKS): number {
  const m = MARKS[role];
  const r = typeof m.radius === 'number' ? m.radius + m.stroke / 2 : STOP_RING_MAX;
  return Math.round((r / m.maxLabelPx) * 100) / 100;
}

/** The route's paper casing; the collision corridor along the route has the same width. */
export const CASING_WIDTH = z(3, 6.5, 10, 8.5, 14, 11);
export const CASING_STOPS = [3, 6.5, 10, 8.5, 14, 11];

type Pair = [string, [number, number]];

/**
 * A trip mark's label positions, in MapLibre's anchor and offset terms.
 * Beside: east or west of the ring, vertically centred. Across: above or
 * below, centred, or «aligned», with the label's near end at the ring's edge
 * and the text running east or west from there, so the first letters sit
 * right over or under the ring and nobody reads the label as a neighbour's.
 */
function positions(role: keyof typeof MARKS): Record<string, Pair> {
  const m = MARKS[role];
  const b = m.besideEm;
  const y = m.acrossEm;
  const a = ringEm(role);
  const d = Math.round(b * DIAGONAL * 100) / 100;
  return {
    above: ['bottom', [0, -y]],
    below: ['top', [0, y]],
    west: ['right', [-b, 0]],
    east: ['left', [b, 0]],
    // Aligned: the label above or below, running away from the ring's west (…E) or east (…W) edge.
    aboveE: ['bottom-left', [-a, -y]],
    belowE: ['top-left', [-a, y]],
    aboveW: ['bottom-right', [a, -y]],
    belowW: ['top-right', [a, y]],
    // Diagonals, for a vertical stretch (an aligned label would lie across it).
    nw: ['bottom-right', [-d, -d]],
    sw: ['top-right', [-d, d]],
    ne: ['bottom-left', [d, -d]],
    se: ['top-left', [d, d]],
  };
}

/**
 * Candidate label positions for a trip mark, by its `place` (data.ts,
 * labelPlace / endPlace), in order of preference. MapLibre takes the first
 * that is free of the route, the rings and the labels placed before it.
 *
 * - Places on the way: across the route first (above or below a horizontal
 *   stretch, beside a vertical one), on the side towards the middle of the
 *   route, then aligned above or below (diagonals on a vertical stretch).
 * - The trip's ends (`end-<x><y>`, the direction of the route's middle):
 *   only positions that grow inward come first, beside, then aligned below or
 *   above, so an end label never reaches out past its ring towards the map's
 *   edge (fit.ts keeps no label width there); centred and outward positions
 *   are the last resort.
 */
export function tripAnchorOffsets(role: keyof typeof MARKS): ExpressionSpecification {
  const at = positions(role);
  const list = (...keys: string[]) => ['literal', keys.flatMap((k): (string | [number, number])[] => at[k])];
  const end = (x: 'e' | 'w', y: 'n' | 's') => {
    const into = x === 'e' ? 'east' : 'west';
    const out = x === 'e' ? 'west' : 'east';
    const X = x === 'e' ? 'E' : 'W';
    const O = x === 'e' ? 'W' : 'E';
    const [near, far] = y === 's' ? ['below', 'above'] : ['above', 'below'];
    return list(into, `${near}${X}`, `${far}${X}`, near, far, out, `${near}${O}`, `${far}${O}`);
  };
  return [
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
}

function tripLabelLayer(id: string, role: keyof typeof MARKS, minzoom: number, p: MapPalette): LayerSpecification {
  const m = MARKS[role];
  return {
    id,
    type: 'symbol',
    source: SRC_STOPS,
    minzoom,
    filter: ['all', ['==', ['get', 'role'], role], ['!=', ['get', 'label'], '']],
    layout: {
      'symbol-sort-key': ['get', 'sort'],
      'text-field': ['get', 'label'],
      'text-font': [FONT],
      'text-size': m.labelSize,
      'text-variable-anchor-offset': tripAnchorOffsets(role),
      'text-justify': 'auto',
      'text-max-width': 12,
      'text-padding': LABEL_PAD,
    },
    paint: {
      'text-color': role === 'stop' ? p.labelMinor : p.label,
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
function ringCollisionLayer(role: keyof typeof MARKS, minzoom: number): LayerSpecification {
  const m = MARKS[role];
  const size =
    typeof m.radius === 'number'
      ? blankSize(2 * (m.radius + m.stroke / 2))
      : z(6, blankSize(2 * (2.5 + m.stroke / 2)), 10, blankSize(2 * STOP_RING_MAX));
  return {
    id: `trip-rings-${role}`,
    type: 'symbol',
    source: SRC_STOPS,
    minzoom,
    filter: ['==', ['get', 'role'], role],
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

const ROUTE_WIDTH = z(3, 2.5, 10, 3.5, 14, 5);
/** The darkness band, wider than the casing (3 px on each side at low zooms). */
const DARK_WIDTH = z(3, 12, 10, 15, 14, 19);
/** A pointed-at stretch: wider than the darkness band, so it shows over it too. */
const FOCUS_WIDTH = z(3, 18, 10, 21, 14, 25);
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
    placeLabelLayer('village', ['village'], 9, 11, 'labelMinor', p),
    placeLabelLayer('town', ['town'], 7, z(7, 11, 12, 13), 'labelMinor', p),
    placeLabelLayer('aimag', ['aimag'], 3, z(3, 11, 10, 14), 'label', p),
    placeLabelLayer('capital', ['capital'], 2, z(3, 12, 10, 16), 'label', p),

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
      filter: ['==', ['get', 'role'], 'stop'],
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
      filter: ['==', ['get', 'role'], 'main'],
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
      filter: ['==', ['get', 'role'], 'end'],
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
