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
 *   condition's colour; darkness as ticks across the route.
 *
 * Theme switches update paint properties in place (paintUpdates).
 */

import type { ExpressionSpecification, LayerSpecification, StyleSpecification } from 'maplibre-gl';
import type { Theme } from '../app/theme';
import { PALETTES, type MapPalette } from './palette';
import { ROAD_GROUPS, ROADS_MINZOOM } from './roads';

export const TILES_URL = 'https://tiles.openfreemap.org/planet';
/** The page's own font (src/styles/fonts.css); MapLibre draws its glyphs locally. */
export const FONT = 'IBM Plex Sans Variable';
/**
 * Tiles are used from this zoom; below it the outline layers stand in. A
 * whole-country route (zoom 5 on a desktop) would otherwise cost about 800 KB
 * of tiles that add little the outline does not already show.
 */
export const TILES_MINZOOM = 6;

export const SRC_TILES = 'omt';
export const SRC_OUTLINE = 'outline';
export const SRC_MASK = 'mask';
export const SRC_ROADS = 'mn-roads';
export const SRC_PLACES = 'places';
export const SRC_ROUTE = 'trip-route';
export const SRC_DARK = 'trip-dark';
export const SRC_STOPS = 'trip-stops';
export const SRC_FUEL = 'trip-fuel';

export const IMG_DOT = 'dot';
export const IMG_FUEL = 'fuel';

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

const HALO = 2.5;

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

/**
 * Candidate label positions for a trip mark, by its `place` (data.ts,
 * labelPlace): across the route first (above or below a horizontal stretch,
 * beside a vertical one), on the side towards the middle of the route, so a
 * label neither sits on the line nor runs off the map. `r` is the gap from
 * the mark in ems. (The route fit leaves room for half an end label at each
 * side, so a label centred under a trip end stays on the map.)
 */
export function tripAnchorOffsets(r: number): ExpressionSpecification {
  const d = Math.round(r * 0.75 * 100) / 100;
  type Pair = [string, [number, number]];
  const at: Record<string, Pair> = {
    above: ['bottom', [0, -r]],
    below: ['top', [0, r]],
    west: ['right', [-r, 0]],
    east: ['left', [r, 0]],
    nw: ['bottom-right', [-d, -d]],
    sw: ['top-right', [-d, d]],
    ne: ['bottom-left', [d, -d]],
    se: ['top-left', [d, d]],
  };
  const list = (...keys: string[]) => ['literal', keys.flatMap((k): (string | [number, number])[] => at[k])];
  return [
    'match',
    ['get', 'place'],
    'he',
    list('below', 'above', 'sw', 'nw', 'west'),
    'hw',
    list('below', 'above', 'se', 'ne', 'east'),
    've',
    list('west', 'nw', 'sw', 'east', 'below', 'above'),
    list('east', 'ne', 'se', 'west', 'below', 'above'),
  ] as unknown as ExpressionSpecification;
}

function tripLabelLayer(id: string, role: string, minzoom: number, size: Zoomed | number, p: MapPalette): LayerSpecification {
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
      'text-size': size,
      'text-variable-anchor-offset': tripAnchorOffsets(role === 'end' ? 0.9 : 0.6),
      'text-justify': 'auto',
      'text-max-width': 12,
      'text-padding': 3,
    },
    paint: {
      'text-color': role === 'stop' ? p.labelMinor : p.label,
      'text-halo-color': p.labelHalo,
      'text-halo-width': HALO,
    },
  };
}

const ROUTE_WIDTH = z(3, 2.5, 10, 3.5, 14, 5);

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
      paint: { 'line-color': p.rail, 'line-width': z(6, 0.6, 12, 1.4), 'line-dasharray': [5, 2] },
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

    /* The trip */
    {
      id: 'trip-casing',
      type: 'line',
      source: SRC_ROUTE,
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': p.paper, 'line-width': z(3, 6.5, 10, 8.5, 14, 11) },
    },
    {
      // Darkness: ticks across the route, a pattern no other condition uses.
      id: 'trip-dark',
      type: 'line',
      source: SRC_DARK,
      layout: { 'line-cap': 'butt', 'line-join': 'bevel' },
      paint: { 'line-color': p.night, 'line-width': z(3, 11, 10, 14, 14, 17), 'line-dasharray': [0.22, 0.32] },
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

    /* Labels from places.json */
    placeLabelLayer('village', ['village'], 9, 11, 'labelMinor', p),
    placeLabelLayer('town', ['town'], 7, z(7, 11, 12, 13), 'labelMinor', p),
    placeLabelLayer('aimag', ['aimag'], 3, z(3, 11, 10, 14), 'label', p),
    placeLabelLayer('capital', ['capital'], 2, z(3, 12, 10, 16), 'label', p),

    /* Markers and trip labels on top; the higher a symbol layer, the earlier it is placed. */
    {
      id: 'trip-stops',
      type: 'circle',
      source: SRC_STOPS,
      minzoom: 6,
      filter: ['==', ['get', 'role'], 'stop'],
      paint: {
        'circle-radius': z(6, 2.5, 10, 3.25),
        'circle-color': p.paper,
        'circle-stroke-color': p.ink,
        'circle-stroke-width': 1.5,
      },
    },
    {
      id: 'trip-stops-main',
      type: 'circle',
      source: SRC_STOPS,
      filter: ['==', ['get', 'role'], 'main'],
      paint: {
        'circle-radius': 3.75,
        'circle-color': p.paper,
        'circle-stroke-color': p.ink,
        'circle-stroke-width': 1.75,
      },
    },
    {
      id: 'trip-fuel',
      type: 'symbol',
      source: SRC_FUEL,
      minzoom: 8,
      // Placed after the trip labels (which are higher in the stack): a station
      // that would cover a label, or another station, waits for a closer zoom.
      layout: { 'icon-image': IMG_FUEL, 'icon-allow-overlap': false, 'icon-padding': 1 },
      paint: { 'icon-color': p.ink, 'icon-halo-color': p.paper, 'icon-halo-width': 1.5 },
    },
    tripLabelLayer('trip-stop-labels', 'stop', 7, z(7, 11.5, 12, 13), p),
    tripLabelLayer('trip-main-labels', 'main', 0, z(3, 12, 10, 14), p),
    {
      id: 'trip-ends',
      type: 'circle',
      source: SRC_STOPS,
      filter: ['==', ['get', 'role'], 'end'],
      paint: {
        'circle-radius': 6,
        'circle-color': p.paper,
        'circle-stroke-color': p.ink,
        'circle-stroke-width': 3,
      },
    },
    tripLabelLayer('trip-end-labels', 'end', 0, z(3, 13, 10, 15), p),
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
      [SRC_ROUTE]: { type: 'geojson', data: EMPTY, maxzoom: 14, tolerance: 0.5 },
      [SRC_DARK]: { type: 'geojson', data: EMPTY, maxzoom: 14, tolerance: 0.5 },
      [SRC_STOPS]: { type: 'geojson', data: EMPTY, maxzoom: 14 },
      [SRC_FUEL]: { type: 'geojson', data: EMPTY, maxzoom: 14 },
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
