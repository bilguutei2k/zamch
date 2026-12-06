/**
 * Map colours per theme. The basemap is muted paper and grey so that the
 * route (ink) and the condition colours are the only strong marks on it.
 * Condition colours match tokens.css.
 */

import type { Theme } from '../app/theme';

export interface MapPalette {
  land: string;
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
  night: string;
  cold: string;
  caution: string;
  severe: string;
}

export const PALETTES: Record<Theme, MapPalette> = {
  light: {
    land: '#f1efe9',
    water: '#c6d4dd',
    waterway: '#a9bfcc',
    sand: '#ebe3cf',
    ice: '#f8f9f9',
    rock: '#e6e3dc',
    wood: '#e1e5d6',
    wetland: '#dde5e0',
    settlement: '#e5e1d8',
    borderCountry: '#7a756b',
    borderCountryHalo: '#dcd8ce',
    borderAimag: '#a39e93',
    roadMajor: '#9a958b',
    roadSecondary: '#aca79d',
    roadMinor: '#bdb8ae',
    roadTrack: '#b9b4a9',
    rail: '#8e8a82',
    label: '#3b4048',
    labelMinor: '#5a5f68',
    labelHalo: '#f5f4f0',
    dot: '#4a5059',
    paper: '#f5f4f0',
    ink: '#15171a',
    night: '#3b3a8c',
    cold: '#0a5fb4',
    caution: '#b86a10',
    severe: '#a61b1b',
  },
  dark: {
    land: '#16191d',
    water: '#1c2a34',
    waterway: '#26394a',
    sand: '#25231e',
    ice: '#23272b',
    rock: '#1e2124',
    wood: '#1a1f1b',
    wetland: '#1b2321',
    settlement: '#20242a',
    borderCountry: '#858a92',
    borderCountryHalo: '#262a30',
    borderAimag: '#4f555d',
    roadMajor: '#626872',
    roadSecondary: '#535961',
    roadMinor: '#454a52',
    roadTrack: '#4a5058',
    rail: '#5d636b',
    label: '#d6d8dc',
    labelMinor: '#aeb2b9',
    labelHalo: '#111316',
    dot: '#b4b8bf',
    paper: '#111316',
    ink: '#ecedee',
    night: '#a9a7f5',
    cold: '#7db8f5',
    caution: '#f2b85c',
    severe: '#ff8a7a',
  },
};
