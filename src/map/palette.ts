/**
 * Map colours per theme, for both maps: the MapLibre detail map reads them as
 * paint values, the SVG overview as CSS custom properties (paletteVars) set
 * on the map element, so the two always agree. The basemap is muted paper and
 * grey so that the route (ink) and the condition colours are the only strong
 * marks on it. Condition colours are the tokens.css values.
 */

import type { Theme } from '../app/theme';

export interface MapPalette {
  /** Land inside Mongolia (and the map background). */
  land: string;
  /** Land outside Mongolia on the SVG map: the same land under the mask. */
  outside: string;
  /** Laid over everything outside Mongolia on the detail map. */
  mask: string;
  maskOpacity: number;
  water: string;
  waterway: string;
  sand: string;
  ice: string;
  rock: string;
  wood: string;
  wetland: string;
  settlement: string;
  borderCountry: string;
  borderCountryHalo: string;
  borderAimag: string;
  roadMajor: string;
  roadSecondary: string;
  roadMinor: string;
  roadTrack: string;
  rail: string;
  label: string;
  labelMinor: string;
  labelHalo: string;
  dot: string;
  /** Route */
  paper: string;
  ink: string;
  /** Secondary ink: the outline of a fuel station, the connector to a place off the road. */
  ink2: string;
  /** Popover and fuel-station fill. */
  surface: string;
  night: string;
  /**
   * Darkness on the map: a neutral band under the route's casing, wider than
   * it. Never a hue (it must not read as cold), and light enough that the
   * route's own solid / dashed / dotted line stays the strongest mark.
   */
  nightBand: string;
  cold: string;
  caution: string;
  severe: string;
  /**
   * What the results column points at (desktop): the focus-ring token, a
   * colour no legend entry uses, so a pointed-at stretch is never read as a
   * condition or as darkness.
   */
  focus: string;
}

export const PALETTES: Record<Theme, MapPalette> = {
  light: {
    land: '#eeebe3',
    outside: '#f7f6f2',
    mask: '#faf9f6',
    maskOpacity: 0.7,
    water: '#c3d2dc',
    waterway: '#a9bfcc',
    sand: '#e9e1cc',
    ice: '#f8f9f9',
    rock: '#e4e0d8',
    wood: '#dfe3d3',
    wetland: '#dbe3dd',
    settlement: '#e3ded4',
    borderCountry: '#6f6a60',
    borderCountryHalo: '#dcd7cb',
    borderAimag: '#c2bdb2',
    roadMajor: '#9a958b',
    roadSecondary: '#aaa59b',
    roadMinor: '#bcb7ad',
    roadTrack: '#b2ada2',
    rail: '#8e8a82',
    label: '#2f343b',
    labelMinor: '#535861',
    labelHalo: '#f5f4f0',
    dot: '#4a5059',
    paper: '#f5f4f0',
    ink: '#15171a',
    ink2: '#4a5059',
    surface: '#ffffff',
    night: '#34363c',
    nightBand: '#b9bbc1',
    cold: '#0a5fb4',
    caution: '#8a4b00',
    severe: '#a61b1b',
    focus: '#1f5edb',
  },
  dark: {
    land: '#181b1f',
    outside: '#111316',
    mask: '#0d0f11',
    maskOpacity: 0.65,
    water: '#1c2a34',
    waterway: '#26394a',
    sand: '#24221d',
    ice: '#23272b',
    rock: '#1f2225',
    wood: '#1a1f1b',
    wetland: '#1b2321',
    settlement: '#22262c',
    borderCountry: '#8d929a',
    borderCountryHalo: '#262a30',
    borderAimag: '#3f444c',
    roadMajor: '#6a707a',
    roadSecondary: '#575d66',
    roadMinor: '#474c54',
    roadTrack: '#50565e',
    rail: '#5d636b',
    label: '#dcdee2',
    labelMinor: '#b2b6bd',
    labelHalo: '#111316',
    dot: '#b4b8bf',
    paper: '#111316',
    ink: '#ecedee',
    ink2: '#b4b8bf',
    surface: '#1a1d21',
    night: '#c9ccd3',
    nightBand: '#454a53',
    cold: '#7db8f5',
    caution: '#f2b85c',
    severe: '#ff8a7a',
    focus: '#7fa8ff',
  },
};

/** The palette as CSS custom properties (--m-land, --m-road-major, …) for the SVG map and the legend. */
export function paletteVars(theme: Theme): Record<string, string> {
  const p = PALETTES[theme];
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(p)) {
    if (typeof v !== 'string') continue;
    out[`--m-${k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`] = v;
  }
  return out;
}
