/**
 * The MapLibre part of the map, loaded as its own chunk after first paint.
 * Everything else (styles, GeoJSON) is plain data built elsewhere.
 */

import { Map as MLMap, NavigationControl, setWorkerUrl, type ErrorEvent, type GeoJSONSource } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
// MapLibre finds its worker next to its own module, which the bundler moves;
// point it at the emitted file instead.
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import type { AlongItem, FuelStation, HazardSpan, Place, Route, TimelineStop } from '../contracts';
import type { Theme } from '../app/theme';
import { MONGOLIA_BBOX } from '../lib/geo';
import { EMPTY_COLLECTION, fuelFeatures, hazardFeatures, isTripEnd, placeFeatures, routeFeatures, stopFeatures } from './data';
import {
  buildStyle,
  IMG_DOT,
  IMG_FUEL,
  paintUpdates,
  SRC_FUEL,
  SRC_HAZARDS,
  SRC_PLACES,
  SRC_ROUTE,
  SRC_STOPS,
} from './style';

export interface MapTrip {
  route: Route;
  spans: readonly HazardSpan[];
  stops: readonly TimelineStop[];
  fuel: readonly AlongItem<FuelStation>[];
}

export interface MapEngine {
  setTheme(theme: Theme): void;
  setPlaces(places: readonly Place[] | null): void;
  setTrip(trip: MapTrip | null): void;
  destroy(): void;
}

export interface MapEngineOptions {
  theme: Theme;
  /** Two-finger pan on touch, so a one-finger swipe scrolls the page (phone layout). */
  cooperative: boolean;
  onError?: (err: unknown) => void;
}

const LOCALE = {
  'Map.Title': 'Газрын зураг',
  'NavigationControl.ZoomIn': 'Томруулах',
  'NavigationControl.ZoomOut': 'Жижигрүүлэх',
  'NavigationControl.ResetBearing': 'Хойд зүгийг дээш болгох',
  'AttributionControl.ToggleAttribution': 'Эх сурвалж',
  'CooperativeGesturesHandler.WindowsHelpText': 'Томруулахын тулд Ctrl товч дараад гүйлгэнэ үү',
  'CooperativeGesturesHandler.MacHelpText': 'Томруулахын тулд ⌘ товч дараад гүйлгэнэ үү',
  'CooperativeGesturesHandler.MobileHelpText': 'Газрын зургийг хоёр хуруугаар хөдөлгөнө үү',
};

function glyphsUrl(): string {
  // Absolute, built by hand: URL() would percent-encode the {placeholders}.
  const base = new URL(import.meta.env.BASE_URL, location.href).href;
  return `${base}fonts/{fontstack}/{range}.pbf`;
}

/**
 * A small signed-distance image, so icon-color and icon-halo can theme it.
 * `dist(x, y)` returns the signed distance in pixels from the shape's edge
 * (negative inside). Encoding matches MapLibre's SDF icons: edge at 192/255,
 * 8 px of distance across the byte range.
 */
function sdfImage(size: number, dist: (x: number, y: number) => number) {
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const d = dist(x + 0.5, y + 0.5);
      const v = Math.max(0, Math.min(255, Math.round(192 - d * (255 / 8))));
      data[(y * size + x) * 4 + 3] = v;
    }
  }
  return { width: size, height: size, data };
}

const PIXEL_RATIO = 2;

function addImages(map: MLMap): void {
  // Dot: 5 px across at 1×. Fuel: a 7 px square.
  const dotSize = 24;
  const c = dotSize / 2;
  const dot = sdfImage(dotSize, (x, y) => Math.hypot(x - c, y - c) - 2.5 * PIXEL_RATIO);
  const fuelSize = 32;
  const f = fuelSize / 2;
  const half = 3.5 * PIXEL_RATIO;
  const fuel = sdfImage(fuelSize, (x, y) => {
    const dx = Math.abs(x - f) - half;
    const dy = Math.abs(y - f) - half;
    return Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0);
  });
  if (!map.hasImage(IMG_DOT)) map.addImage(IMG_DOT, dot, { sdf: true, pixelRatio: PIXEL_RATIO });
  if (!map.hasImage(IMG_FUEL)) map.addImage(IMG_FUEL, fuel, { sdf: true, pixelRatio: PIXEL_RATIO });
}

function reducedMotion(): boolean {
  try {
    return matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

/** Room around a fitted route; more at the sides, where the end labels sit. */
function fitPadding(container: HTMLElement): { top: number; bottom: number; left: number; right: number } {
  const w = container.clientWidth;
  const base = Math.round(Math.min(w, container.clientHeight) * 0.08) + 16;
  const side = base + Math.round(Math.min(64, w * 0.1));
  return { top: base, bottom: base + 16, left: side, right: side };
}

setWorkerUrl(workerUrl);

export function createMapEngine(container: HTMLElement, opts: MapEngineOptions): MapEngine {
  let theme = opts.theme;
  const [w, s, e, n] = MONGOLIA_BBOX;
  const map = new MLMap({
    container,
    style: buildStyle(theme, glyphsUrl()),
    bounds: [
      [w, s],
      [e, n],
    ],
    fitBoundsOptions: { padding: 8 },
    attributionControl: false,
    cooperativeGestures: opts.cooperative,
    dragRotate: false,
    pitchWithRotate: false,
    touchPitch: false,
    maxPitch: 0,
    renderWorldCopies: false,
    minZoom: 2,
    maxZoom: 15,
    locale: LOCALE,
    fadeDuration: reducedMotion() ? 0 : 150,
  });
  map.touchZoomRotate.disableRotation();
  map.keyboard.disableRotation();
  map.addControl(new NavigationControl({ showCompass: false }), 'top-right');

  let loaded = false;
  let places: readonly Place[] | null = null;
  let trip: MapTrip | null = null;
  let fittedRoute: Route | null = null;

  const source = (id: string) => map.getSource(id) as GeoJSONSource | undefined;

  const applyPlaces = () => {
    if (!loaded) return;
    const hide = trip ? isTripEnd(trip.route, trip.stops) : undefined;
    source(SRC_PLACES)?.setData(places ? (placeFeatures(places, hide) as never) : (EMPTY_COLLECTION as never));
  };

  const applyTrip = () => {
    if (!loaded) return;
    if (!trip) {
      for (const id of [SRC_ROUTE, SRC_HAZARDS, SRC_STOPS, SRC_FUEL]) source(id)?.setData(EMPTY_COLLECTION as never);
      fittedRoute = null;
      return;
    }
    source(SRC_ROUTE)?.setData(routeFeatures(trip.route) as never);
    source(SRC_HAZARDS)?.setData(hazardFeatures(trip.route, trip.spans) as never);
    source(SRC_STOPS)?.setData(stopFeatures(trip.route, trip.stops) as never);
    source(SRC_FUEL)?.setData(fuelFeatures(trip.fuel) as never);
    if (fittedRoute !== trip.route) {
      fittedRoute = trip.route;
      const [minLon, minLat, maxLon, maxLat] = trip.route.bbox;
      map.fitBounds(
        [
          [minLon, minLat],
          [maxLon, maxLat],
        ],
        { padding: fitPadding(container), maxZoom: 12, duration: reducedMotion() ? 0 : 700 },
      );
    }
  };

  map.on('load', () => {
    loaded = true;
    addImages(map);
    applyPlaces();
    applyTrip();
  });
  map.on('styleimagemissing', () => addImages(map));
  map.on('error', (ev: ErrorEvent) => opts.onError?.(ev.error));

  // The container changes size with the layout (phone ↔ desktop).
  const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => map.resize());
  ro?.observe(container);

  return {
    setTheme(next) {
      if (next === theme) return;
      theme = next;
      if (!loaded) {
        map.setStyle(buildStyle(theme, glyphsUrl()));
        return;
      }
      for (const u of paintUpdates(theme)) {
        if (map.getLayer(u.layer)) map.setPaintProperty(u.layer, u.prop as never, u.value as never);
      }
    },
    setPlaces(next) {
      places = next;
      applyPlaces();
    },
    setTrip(next) {
      const endsChanged = trip?.stops !== next?.stops || trip?.route !== next?.route;
      trip = next;
      applyTrip();
      if (endsChanged) applyPlaces();
    },
    destroy() {
      ro?.disconnect();
      map.remove();
    },
  };
}
