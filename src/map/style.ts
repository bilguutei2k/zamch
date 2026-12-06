/**
 * Our own MapLibre styles over OpenFreeMap's OpenMapTiles vector tiles.
 *
 * - Muted land, water, the Gobi's sand landcover, country and aimag borders,
 *   roads by class with unpaved roads dashed.
 * - No tile place labels (OSM names in Mongolia include traditional script):
 *   labels come from our places.json as a GeoJSON source.
 * - The route in ink on a paper casing, unpaved stretches dashed, hazard
 *   stretches underneath in their condition colour, fuel as ink squares,
 *   stops as rings.
 *
 * Light and dark differ only in paint colours, so a theme switch updates paint
 * properties in place (see paintUpdates) and keeps the GeoJSON data.
 */

import type {
  ExpressionSpecification,
  LayerSpecification,
  StyleSpecification,
} from 'maplibre-gl';
import type { Theme } from '../app/theme';
import { PALETTES, type MapPalette } from './palette';

export const TILES_URL = 'https://tiles.openfreemap.org/planet';
export const FONT_REGULAR = 'IBMPlexSans-Regular';
export const FONT_SEMIBOLD = 'IBMPlexSans-SemiBold';

export const SRC_TILES = 'omt';
export const SRC_PLACES = 'places';
export const SRC_ROUTE = 'trip-route';
export const SRC_HAZARDS = 'trip-hazards';
export const SRC_STOPS = 'trip-stops';
export const SRC_FUEL = 'trip-fuel';

export const IMG_DOT = 'dot';
export const IMG_FUEL = 'fuel';

const EMPTY = { type: 'FeatureCollection' as const, features: [] };

type Zoomed = ExpressionSpecification;
const z = (...stops: number[]): Zoomed => ['interpolate', ['linear'], ['zoom'], ...stops] as Zoomed;
const zExp = (...stops: number[]): Zoomed => ['interpolate', ['exponential', 1.5], ['zoom'], ...stops] as Zoomed;

const isUnpaved: ExpressionSpecification = ['==', ['get', 'surface'], 'unpaved'];
const notUnpaved: ExpressionSpecification = ['!=', ['get', 'surface'], 'unpaved'];

function classIn(...classes: string[]): ExpressionSpecification {
  return ['in', ['get', 'class'], ['literal', classes]];
}

function roadLayers(p: MapPalette): LayerSpecification[] {
  const groups: { id: string; classes: string[]; color: string; width: Zoomed; minzoom: number }[] = [
    { id: 'track', classes: ['track'], color: p.roadTrack, width: z(9, 0.5, 14, 1.4), minzoom: 9 },
    { id: 'minor', classes: ['minor', 'service'], color: p.roadMinor, width: z(10, 0.5, 14, 2), minzoom: 10 },
    {
      id: 'secondary',
      classes: ['secondary', 'tertiary'],
      color: p.roadSecondary,
      width: zExp(6, 0.5, 10, 1.2, 14, 3.5),
      minzoom: 6,
    },
    {
      id: 'major',
      classes: ['motorway', 'trunk', 'primary'],
      color: p.roadMajor,
      width: zExp(4, 0.5, 8, 1.2, 12, 3, 14, 5),
      minzoom: 4,
    },
  ];
  const out: LayerSpecification[] = [];
  for (const g of groups) {
    out.push({
      id: `road-${g.id}`,
      type: 'line',
      source: SRC_TILES,
      'source-layer': 'transportation',
      minzoom: g.minzoom,
      filter: ['all', classIn(...g.classes), notUnpaved, ['!=', ['get', 'brunnel'], 'tunnel']],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': g.color, 'line-width': g.width },
    });
    out.push({
      id: `road-${g.id}-unpaved`,
      type: 'line',
      source: SRC_TILES,
      'source-layer': 'transportation',
      minzoom: g.minzoom,
      filter: ['all', classIn(...g.classes), isUnpaved],
      layout: { 'line-join': 'round' },
      paint: { 'line-color': g.color, 'line-width': g.width, 'line-dasharray': [3, 2] },
    });
  }
  return out;
}

function landcover(id: string, cls: string, color: string, minzoom = 0, opacity = 1): LayerSpecification {
  return {
    id: `landcover-${id}`,
    type: 'fill',
    source: SRC_TILES,
    'source-layer': 'landcover',
    minzoom,
    filter: ['==', ['get', 'class'], cls],
    paint: { 'fill-color': color, 'fill-opacity': opacity, 'fill-antialias': false },
  };
}

function placeLabelLayer(
  id: string,
  kinds: string[],
  minzoom: number,
  font: string,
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
      'text-font': [font],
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
      'text-halo-width': 1.5,
      'icon-color': p.dot,
      'icon-halo-color': p.labelHalo,
      'icon-halo-width': 1,
    },
  };
}

export function buildStyle(theme: Theme, glyphsUrl: string): StyleSpecification {
  const p = PALETTES[theme];
  const layers: LayerSpecification[] = [
    { id: 'land', type: 'background', paint: { 'background-color': p.land } },
    landcover('sand', 'sand', p.sand),
    landcover('ice', 'ice', p.ice),
    landcover('rock', 'rock', p.rock, 5),
    landcover('wood', 'wood', p.wood, 4, 0.8),
    landcover('wetland', 'wetland', p.wetland, 6),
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
      filter: ['!=', ['get', 'brunnel'], 'tunnel'],
      paint: { 'fill-color': p.water, 'fill-antialias': true },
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
    {
      id: 'border-aimag',
      type: 'line',
      source: SRC_TILES,
      'source-layer': 'boundary',
      minzoom: 4,
      filter: ['all', ['==', ['get', 'admin_level'], 4], ['!=', ['get', 'maritime'], 1]],
      layout: { 'line-join': 'round' },
      paint: { 'line-color': p.borderAimag, 'line-width': z(4, 0.6, 10, 1.2), 'line-dasharray': [4, 3] },
    },
    {
      id: 'border-country-halo',
      type: 'line',
      source: SRC_TILES,
      'source-layer': 'boundary',
      filter: ['all', ['==', ['get', 'admin_level'], 2], ['!=', ['get', 'maritime'], 1]],
      layout: { 'line-join': 'round' },
      paint: { 'line-color': p.borderCountryHalo, 'line-width': z(2, 2, 8, 6) },
    },
    {
      id: 'border-country',
      type: 'line',
      source: SRC_TILES,
      'source-layer': 'boundary',
      filter: ['all', ['==', ['get', 'admin_level'], 2], ['!=', ['get', 'maritime'], 1]],
      layout: { 'line-join': 'round' },
      paint: { 'line-color': p.borderCountry, 'line-width': z(2, 0.8, 8, 1.6) },
    },
    ...roadLayers(p),
    {
      id: 'rail',
      type: 'line',
      source: SRC_TILES,
      'source-layer': 'transportation',
      minzoom: 5,
      filter: ['all', ['==', ['get', 'class'], 'rail'], ['!=', ['get', 'brunnel'], 'tunnel']],
      paint: { 'line-color': p.rail, 'line-width': z(5, 0.6, 12, 1.4), 'line-dasharray': [5, 2] },
    },

    /* The trip */
    {
      id: 'trip-hazard',
      type: 'line',
      source: SRC_HAZARDS,
      layout: { 'line-cap': 'butt', 'line-join': 'round', 'line-sort-key': ['get', 'order'] },
      paint: {
        'line-color': [
          'match',
          ['get', 'tone'],
          'dark',
          p.night,
          'cold',
          p.cold,
          'severe',
          p.severe,
          p.caution,
        ],
        'line-width': z(4, 11, 10, 16, 14, 22),
        'line-opacity': 0.6,
      },
    },
    {
      id: 'trip-casing',
      type: 'line',
      source: SRC_ROUTE,
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': p.paper, 'line-width': z(4, 6, 10, 8, 14, 11) },
    },
    {
      id: 'trip-line',
      type: 'line',
      source: SRC_ROUTE,
      filter: notUnpaved,
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': p.ink, 'line-width': z(4, 2.5, 10, 3.5, 14, 5) },
    },
    {
      id: 'trip-line-unpaved',
      type: 'line',
      source: SRC_ROUTE,
      filter: isUnpaved,
      layout: { 'line-join': 'round' },
      paint: { 'line-color': p.ink, 'line-width': z(4, 2.5, 10, 3.5, 14, 5), 'line-dasharray': [2, 1.4] },
    },

    /* Labels from places.json */
    placeLabelLayer('village', ['village'], 9, FONT_REGULAR, 11, 'labelMinor', p),
    placeLabelLayer('town', ['town'], 7, FONT_REGULAR, z(7, 11, 12, 13), 'labelMinor', p),
    placeLabelLayer('aimag', ['aimag'], 4, FONT_SEMIBOLD, z(4, 11, 10, 14), 'label', p),
    placeLabelLayer('capital', ['capital'], 2, FONT_SEMIBOLD, z(3, 12, 10, 16), 'label', p),

    /* Markers on top */
    {
      id: 'trip-fuel',
      type: 'symbol',
      source: SRC_FUEL,
      minzoom: 6,
      layout: { 'icon-image': IMG_FUEL, 'icon-allow-overlap': true, 'icon-ignore-placement': true },
      paint: { 'icon-color': p.ink, 'icon-halo-color': p.paper, 'icon-halo-width': 1.5 },
    },
    {
      id: 'trip-stops',
      type: 'circle',
      source: SRC_STOPS,
      filter: ['!=', ['get', 'kind'], 'end'],
      minzoom: 5,
      paint: {
        'circle-radius': 3.5,
        'circle-color': p.paper,
        'circle-stroke-color': p.ink,
        'circle-stroke-width': 1.75,
      },
    },
    {
      id: 'trip-ends',
      type: 'circle',
      source: SRC_STOPS,
      filter: ['==', ['get', 'kind'], 'end'],
      paint: {
        'circle-radius': 6,
        'circle-color': p.paper,
        'circle-stroke-color': p.ink,
        'circle-stroke-width': 3,
      },
    },
    /* The two ends are always named, at any zoom; placed before the place labels, which give way. */
    {
      id: 'trip-end-labels',
      type: 'symbol',
      source: SRC_STOPS,
      filter: ['all', ['==', ['get', 'kind'], 'end'], ['!=', ['get', 'label'], '']],
      layout: {
        'text-field': ['get', 'label'],
        'text-font': [FONT_SEMIBOLD],
        'text-size': z(3, 13, 10, 15),
        // Below or above the ring first: centred, so a long name at the edge of the fitted view stays inside it.
        'text-variable-anchor': ['top', 'bottom', 'left', 'right'],
        'text-radial-offset': 0.9,
        'text-justify': 'auto',
        'text-max-width': 10,
        'text-padding': 4,
      },
      paint: {
        'text-color': p.label,
        'text-halo-color': p.labelHalo,
        'text-halo-width': 2,
      },
    },
  ];

  return {
    version: 8,
    name: `Замч ${theme}`,
    glyphs: glyphsUrl,
    sources: {
      [SRC_TILES]: { type: 'vector', url: TILES_URL },
      [SRC_PLACES]: { type: 'geojson', data: EMPTY, maxzoom: 12, buffer: 64 },
      [SRC_ROUTE]: { type: 'geojson', data: EMPTY, maxzoom: 14, tolerance: 0.5 },
      [SRC_HAZARDS]: { type: 'geojson', data: EMPTY, maxzoom: 14, tolerance: 0.5 },
      [SRC_STOPS]: { type: 'geojson', data: EMPTY, maxzoom: 14 },
      [SRC_FUEL]: { type: 'geojson', data: EMPTY, maxzoom: 14 },
    },
    layers,
  };
}

/** Paint changes that turn one theme's style into the other's, layer by layer. */
export function paintUpdates(theme: Theme): { layer: string; prop: string; value: unknown }[] {
  const style = buildStyle(theme, '');
  const out: { layer: string; prop: string; value: unknown }[] = [];
  for (const layer of style.layers) {
    const paint = (layer as { paint?: Record<string, unknown> }).paint ?? {};
    for (const [prop, value] of Object.entries(paint)) {
      if (prop.endsWith('color')) out.push({ layer: layer.id, prop, value });
    }
  }
  return out;
}
