/**
 * The detail map (MapLibre), loaded as its own chunk only when a route exists
 * and the device is online with WebGL 2. Everything it draws besides the
 * OpenFreeMap tiles is our own data: the outline (mask, low zooms), the road
 * graph's roads, place labels, and the trip.
 */

import {
  Map as MLMap,
  NavigationControl,
  Popup,
  setWorkerUrl,
  type ErrorEvent,
  type GeoJSONSource,
  type IControl,
  type MapSourceDataEvent,
} from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
// MapLibre finds its worker next to its own module, which the bundler moves;
// point it at the emitted file instead.
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import type { OutlineFile, Place, RoadClassId, RoadLines } from '../contracts';
import type { Theme } from '../app/theme';
import { MONGOLIA_BBOX } from '../lib/geo';
import {
  EMPTY_COLLECTION,
  darkFeatures,
  fuelFeatures,
  hiddenPlaces,
  placeFeatures,
  routeEnds,
  routeFeatures,
  stopFeatures,
  stopLabel,
  stopMarks,
  stopSummary,
} from './data';
import { pointAtDist } from './geometry';
import { maskFeature, outlineFeatures, withinPolygon } from './outline';
import { classesForZoom, containsBBox, degreesPerPixel, grow, roadFeatures, ROADS_MINZOOM, type BBox } from './roads';
import {
  buildStyle,
  IMG_DOT,
  IMG_FUEL,
  OMT_ROAD_LAYERS,
  omtRoadFilter,
  OUTLINE_STANDIN_LAYERS,
  paintUpdates,
  SRC_DARK,
  SRC_FUEL,
  SRC_MASK,
  SRC_OUTLINE,
  SRC_PLACES,
  SRC_ROADS,
  SRC_ROUTE,
  SRC_STOPS,
  SRC_TILES,
} from './style';
import type { MapTrip } from './trip';

export type { MapTrip };

export interface Insets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface MapEngine {
  setTheme(theme: Theme): void;
  setPlaces(places: readonly Place[] | null): void;
  setOutline(outline: OutlineFile | null): void;
  setTrip(trip: MapTrip | null): void;
  /** Room taken by the legend and the attribution, kept clear when fitting the route. */
  setInsets(insets: Insets): void;
  /** Whether the map is on screen (fits are instant while it is hidden). */
  setVisible(visible: boolean): void;
  fitTrip(): void;
  destroy(): void;
}

export type EngineStatus = 'ready' | 'lost';

export interface MapEngineOptions {
  theme: Theme;
  /** Two-finger pan on touch, so a one-finger swipe scrolls the page (phone layout). */
  cooperative: boolean;
  /** Mongolia's roads from the road graph (Router.roads). */
  roads?: (bbox: BBox, classes: RoadClassId[]) => Promise<RoadLines>;
  /**
   * 'ready' once the map has drawn the trip (first 'idle' after load, at most READY_WAIT_MS),
   * and again after a lost WebGL context is restored; 'lost' when the context is lost.
   */
  onStatus?: (status: EngineStatus) => void;
  /** The zoom after each move (the legend lists fuel stations only where they are drawn). */
  onZoom?: (zoom: number) => void;
}

const LOCALE = {
  'Map.Title': 'Газрын зураг',
  'NavigationControl.ZoomIn': 'Томруулах',
  'NavigationControl.ZoomOut': 'Жижигрүүлэх',
  'NavigationControl.ResetBearing': 'Хойд зүгийг дээш болгох',
  'CooperativeGesturesHandler.WindowsHelpText': 'Томруулахын тулд Ctrl товчийг дарсаар гүйлгэнэ үү',
  'CooperativeGesturesHandler.MacHelpText': 'Томруулахын тулд ⌘ товчийг дарсаар гүйлгэнэ үү',
  'CooperativeGesturesHandler.MobileHelpText': 'Газрын зургийг хоёр хуруугаар хөдөлгөнө үү',
  'Popup.Close': 'Хаах',
};

/** The trip's marks that answer a tap with their time and weather. */
const STOP_LAYERS = ['trip-ends', 'trip-stops-main', 'trip-stops'];
/** How far from a mark a tap still finds it, px (the rings themselves are a few pixels). */
const TAP_SLOP = 14;

export const REFIT_LABEL = 'Замыг бүтнээр нь харах';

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

export function reducedMotion(): boolean {
  try {
    return matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

/** Longest wait after the style has loaded before the map is shown with whatever it has drawn. */
const READY_WAIT_MS = 6000;

/** Rough advance of one character of an end label (15 px text), px; generous on purpose. */
const END_LABEL_CHAR_PX = 9;

/**
 * Room around a fitted route: the overlays, plus more at the sides where the
 * end labels sit (at least half the longer end label, so a label centred under
 * an end at the edge of the route stays on the map), and on the right at least
 * the zoom buttons' column.
 */
function fitPadding(container: HTMLElement, inset: Insets, endLabelChars = 0): Insets {
  const w = container.clientWidth;
  const h = container.clientHeight;
  const base = Math.round(Math.min(w, h) * 0.05) + 12;
  const side = Math.max(base + Math.round(Math.min(56, w * 0.08)), Math.round((endLabelChars * END_LABEL_CHAR_PX) / 2) + 8);
  const controls = container.querySelector<HTMLElement>('.maplibregl-ctrl-top-right')?.offsetWidth ?? 0;
  const pad = {
    top: base + inset.top,
    bottom: base + inset.bottom,
    left: side + inset.left,
    right: Math.max(side, controls + base) + inset.right,
  };
  // Never squeeze the route into less than a third of the map.
  const fx = Math.min(1, (w * 0.67) / Math.max(1, pad.left + pad.right));
  const fy = Math.min(1, (h * 0.67) / Math.max(1, pad.top + pad.bottom));
  return {
    top: Math.round(pad.top * fy),
    bottom: Math.round(pad.bottom * fy),
    left: Math.round(pad.left * fx),
    right: Math.round(pad.right * fx),
  };
}

/** «Замыг бүтнээр нь харах»: a third button under zoom in / out. */
class RefitControl implements IControl {
  private el: HTMLDivElement | null = null;
  constructor(private readonly onClick: () => void) {}
  onAdd(): HTMLElement {
    const el = document.createElement('div');
    el.className = 'maplibregl-ctrl maplibregl-ctrl-group map__refit';
    const b = document.createElement('button');
    b.type = 'button';
    b.title = REFIT_LABEL;
    b.setAttribute('aria-label', REFIT_LABEL);
    // Four corners of a frame: "show all of it". Drawn in currentColor.
    b.innerHTML =
      '<svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true" focusable="false">' +
      '<path d="M2 6.5V2h4.5M11.5 2H16v4.5M16 11.5V16h-4.5M6.5 16H2v-4.5" fill="none" stroke="currentColor" stroke-width="1.75"/>' +
      '</svg>';
    b.addEventListener('click', this.onClick);
    el.append(b);
    this.el = el;
    return el;
  }
  onRemove(): void {
    this.el?.remove();
    this.el = null;
  }
}

setWorkerUrl(workerUrl);

const [MN_W, MN_S, MN_E, MN_N] = MONGOLIA_BBOX;

function clampToMongolia(b: BBox): BBox | null {
  const out: BBox = [Math.max(b[0], MN_W), Math.max(b[1], MN_S), Math.min(b[2], MN_E), Math.min(b[3], MN_N)];
  return out[0] < out[2] && out[1] < out[3] ? out : null;
}

export function createMapEngine(container: HTMLElement, opts: MapEngineOptions): MapEngine {
  let theme = opts.theme;
  const map = new MLMap({
    container,
    style: buildStyle(theme),
    bounds: [
      [MN_W, MN_S],
      [MN_E, MN_N],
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
  // For browser checks in development only (scripts read the map off its container).
  if (import.meta.env.DEV) (container as HTMLElement & { zamchMap?: MLMap }).zamchMap = map;
  map.touchZoomRotate.disableRotation();
  map.keyboard.disableRotation();
  map.addControl(new NavigationControl({ showCompass: false }), 'top-right');
  map.addControl(new RefitControl(() => fit(true)), 'top-right');

  let loaded = false;
  let visible = false;
  let places: readonly Place[] | null = null;
  let outline: OutlineFile | null = null;
  let trip: MapTrip | null = null;
  let fittedRoute: MapTrip['route'] | null = null;
  let insets: Insets = { top: 0, right: 0, bottom: 0, left: 0 };
  let ownRoads: 'ok' | 'failed' = opts.roads ? 'ok' : 'failed';
  let tilesFailed = false;
  let tileLoaded = false;
  let tileErrors = 0;

  const source = (id: string) => map.getSource(id) as GeoJSONSource | undefined;

  /* Outline: low zooms, the mask, and which tile roads to keep. */

  const applyOmtScope = () => {
    if (!loaded) return;
    const poly = outline ? withinPolygon(outline) : null;
    const show = ownRoads === 'failed' || !!poly;
    for (const id of OMT_ROAD_LAYERS) {
      const scope = ownRoads === 'failed' || !poly ? undefined : (['!', ['within', poly]] as never);
      map.setFilter(id, omtRoadFilter(id.endsWith('unpaved'), scope));
      map.setLayoutProperty(id, 'visibility', show ? 'visible' : 'none');
    }
  };

  const applyOutline = () => {
    if (!loaded) return;
    source(SRC_OUTLINE)?.setData((outline ? outlineFeatures(outline) : EMPTY_COLLECTION) as never);
    source(SRC_MASK)?.setData((outline ? maskFeature(outline) : EMPTY_COLLECTION) as never);
    applyOmtScope();
  };

  /** Without tiles, the outline's lakes and borders stay on at every zoom. */
  const onTilesFailed = () => {
    if (tilesFailed) return;
    tilesFailed = true;
    for (const id of OUTLINE_STANDIN_LAYERS) if (map.getLayer(id)) map.setLayerZoomRange(id, 0, 24);
  };

  /* Mongolia's roads from the road graph, for the current view. */

  let roadsGen = 0;
  let roadsHave: { bbox: BBox; key: string; zoom: number } | null = null;
  let roadsTimer: ReturnType<typeof setTimeout> | undefined;

  const loadRoads = () => {
    if (!loaded || ownRoads === 'failed' || !opts.roads) return;
    const zoom = map.getZoom();
    if (zoom < ROADS_MINZOOM) return;
    const b = map.getBounds();
    const view = clampToMongolia([b.getWest(), b.getSouth(), b.getEast(), b.getNorth()]);
    if (!view) return;
    const classes = classesForZoom(zoom);
    const key = classes.join(',');
    if (roadsHave && roadsHave.key === key && containsBBox(roadsHave.bbox, view) && zoom < roadsHave.zoom + 1.5) return;
    const want = clampToMongolia(grow(view, 0.5)) ?? view;
    const gen = ++roadsGen;
    const fetchRoads = opts.roads;
    Promise.resolve()
      .then(() => fetchRoads(want, classes))
      .then((lines) => {
        if (gen !== roadsGen || !loaded) return;
        source(SRC_ROADS)?.setData(roadFeatures(lines, degreesPerPixel(zoom) * 0.6) as never);
        roadsHave = { bbox: want, key, zoom };
      })
      .catch((err: unknown) => {
        if (gen !== roadsGen) return;
        console.warn('Map: roads from the road graph are unavailable; using the tiles’ roads', err);
        ownRoads = 'failed';
        applyOmtScope();
      });
  };

  const scheduleRoads = () => {
    clearTimeout(roadsTimer);
    roadsTimer = setTimeout(loadRoads, 120);
  };

  /* Places and the trip */

  const applyPlaces = () => {
    if (!loaded) return;
    const hide = trip ? hiddenPlaces(routeEnds(trip.route), trip.stops) : undefined;
    source(SRC_PLACES)?.setData(places ? (placeFeatures(places, hide) as never) : (EMPTY_COLLECTION as never));
  };

  const fit = (animate: boolean) => {
    if (!trip) return;
    const [minLon, minLat, maxLon, maxLat] = trip.route.bbox;
    const endLabelChars = Math.max(
      0,
      ...trip.stops.filter((st) => st.kind === 'start' || st.kind === 'end').map((st) => stopLabel(st).length),
    );
    map.fitBounds(
      [
        [minLon, minLat],
        [maxLon, maxLat],
      ],
      { padding: fitPadding(container, insets, endLabelChars), maxZoom: 12, duration: animate && visible && !reducedMotion() ? 600 : 0 },
    );
  };

  const applyTrip = () => {
    if (!loaded) return;
    popup?.remove();
    if (!trip) {
      for (const id of [SRC_ROUTE, SRC_DARK, SRC_STOPS, SRC_FUEL]) source(id)?.setData(EMPTY_COLLECTION as never);
      fittedRoute = null;
      return;
    }
    const { route, spans, stops, fuel } = trip;
    source(SRC_ROUTE)?.setData(routeFeatures(route, spans) as never);
    source(SRC_DARK)?.setData(darkFeatures(route, spans) as never);
    source(SRC_STOPS)?.setData(stopFeatures(stopMarks(route, stops, (d) => pointAtDist(route, d))) as never);
    source(SRC_FUEL)?.setData(fuelFeatures(fuel) as never);
    if (fittedRoute !== route) {
      fittedRoute = route;
      fit(true);
    }
  };

  map.on('load', () => {
    loaded = true;
    addImages(map);
    applyOutline();
    applyPlaces();
    applyTrip();
    loadRoads();
    opts.onZoom?.(map.getZoom());
    // 'load' comes before the trip is drawn (its GeoJSON is parsed in a worker and the
    // tiles of the fitted view are still on their way), and revealing the canvas then
    // swaps the overview, which already shows the route, for an empty box. Say 'ready'
    // once the map is idle, or after READY_WAIT_MS on a slow connection.
    let told = false;
    const tell = () => {
      if (told) return;
      told = true;
      clearTimeout(readyTimer);
      opts.onStatus?.('ready');
    };
    const readyTimer = setTimeout(tell, READY_WAIT_MS);
    map.once('idle', tell);
  });
  map.on('moveend', () => {
    scheduleRoads();
    opts.onZoom?.(map.getZoom());
  });
  map.on('styleimagemissing', () => addImages(map));

  /* A tapped stop: its name, time and weather in a small popover. */

  let popup: Popup | null = null;
  const stopNear = (x: number, y: number) => {
    if (!loaded || !trip) return null;
    const layers = STOP_LAYERS.filter((id) => map.getLayer(id));
    const hits = map.queryRenderedFeatures(
      [
        [x - TAP_SLOP, y - TAP_SLOP],
        [x + TAP_SLOP, y + TAP_SLOP],
      ],
      { layers },
    );
    let best: { i: number; lngLat: [number, number]; d: number } | null = null;
    for (const f of hits) {
      const i = Number(f.properties?.stop);
      if (!(i >= 0) || f.geometry.type !== 'Point') continue;
      const lngLat = f.geometry.coordinates as [number, number];
      const pt = map.project(lngLat);
      const d = Math.hypot(pt.x - x, pt.y - y);
      if (!best || d < best.d) best = { i, lngLat, d };
    }
    return best;
  };
  map.on('click', (e) => {
    const hit = stopNear(e.point.x, e.point.y);
    const stop = hit && trip ? trip.stops[hit.i] : undefined;
    if (!hit || !stop) return;
    const { title, weather } = stopSummary(stop);
    const el = document.createElement('div');
    el.className = 'map-pop__body';
    const t = document.createElement('p');
    t.className = 'map-pop__title';
    t.textContent = title;
    el.append(t);
    if (weather) {
      const w = document.createElement('p');
      w.className = 'map-pop__line';
      w.textContent = weather;
      el.append(w);
    }
    popup?.remove();
    popup = new Popup({ className: 'map-pop', closeButton: true, maxWidth: '260px', offset: 10, focusAfterOpen: false })
      .setLngLat(hit.lngLat)
      .setDOMContent(el)
      .addTo(map);
  });
  map.on('mousemove', (e) => {
    map.getCanvas().style.cursor = stopNear(e.point.x, e.point.y) ? 'pointer' : '';
  });
  map.on('sourcedata', (e: MapSourceDataEvent) => {
    if (e.sourceId === SRC_TILES && e.tile) tileLoaded = true;
  });
  map.on('error', (ev: ErrorEvent & { sourceId?: string; tile?: unknown }) => {
    if (ev.sourceId !== SRC_TILES) {
      console.warn('Map error', ev.error);
      return;
    }
    // TileJSON failed, or tiles keep failing before any arrived: the outline stands in.
    tileErrors++;
    if (!ev.tile || (!tileLoaded && tileErrors >= 3)) onTilesFailed();
  });
  map.on('webglcontextlost', () => opts.onStatus?.('lost'));
  map.on('webglcontextrestored', () => {
    map.triggerRepaint();
    opts.onStatus?.('ready');
  });

  // The container changes size with the layout (phone ↔ desktop).
  const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => map.resize());
  ro?.observe(container);

  return {
    setTheme(next) {
      if (next === theme) return;
      theme = next;
      if (!loaded) {
        map.setStyle(buildStyle(theme));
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
    setOutline(next) {
      if (next === outline) return;
      outline = next;
      applyOutline();
    },
    setTrip(next) {
      const changed = trip?.stops !== next?.stops || trip?.route !== next?.route;
      trip = next;
      applyTrip();
      if (changed) applyPlaces();
    },
    setInsets(next) {
      insets = next;
    },
    setVisible(next) {
      if (next === visible) return;
      visible = next;
      if (visible) map.resize();
    },
    fitTrip() {
      fit(true);
    },
    destroy() {
      clearTimeout(roadsTimer);
      roadsGen++;
      ro?.disconnect();
      map.remove();
    },
  };
}
