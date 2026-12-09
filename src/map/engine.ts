/**
 * The detail map (MapLibre), loaded as its own chunk only when a route exists
 * and the device is online with WebGL 2. Everything it draws besides the
 * OpenFreeMap tiles is our own data: the outline (mask, low zooms), the road
 * graph's roads, place labels, and the trip.
 */

import {
  GPUInitializationError,
  Map as MLMap,
  NavigationControl,
  Popup,
  setWorkerUrl,
  type ErrorEvent,
  type GeoJSONSource,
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
  focusFeatures,
  fuelFeatures,
  hiddenPlaces,
  placeFeatures,
  routeEnds,
  routeFeatures,
  snapLinks,
  stopFeatures,
  tripDeparture,
  stopMarks,
  stopSummary,
  type Along,
  type PlaceAt,
} from './data';
import { cameraView, viewCamera, ZOOM_CONTROLS_PX, type Insets } from './fit';
import { layoutHints, layoutMap, snapPoints, tripView } from './layout';
import { DOT_IMAGE_PX } from './marks';
import { pointAtDist, type LonLat } from './geometry';
import { maskFeature, outlineFeatures, withinPolygon } from './outline';
import { PALETTES } from './palette';
import type { View } from './projection';
import { classesForZoom, containsBBox, degreesPerPixel, grow, roadFeatures, ROADS_MINZOOM, type BBox } from './roads';
import {
  BLANK_PX,
  buildStyle,
  IMG_BLANK,
  IMG_DOT,
  IMG_FUEL,
  IMG_TICK,
  OMT_ROAD_LAYERS,
  omtRoadFilter,
  OUTLINE_STANDIN_LAYERS,
  paintUpdates,
  SRC_CENTRES,
  SRC_DARK,
  SRC_FOCUS,
  SRC_FUEL,
  SRC_MASK,
  SRC_OUTLINE,
  SRC_PLACES,
  SRC_ROADS,
  SRC_ROUTE,
  SRC_SNAP,
  SRC_STOPS,
  SRC_TILES,
} from './style';
import type { MapTrip } from './trip';

export type { Insets, MapTrip };

/**
 * Thrown by createMapEngine when the browser cannot give MapLibre a WebGL
 * context (blocklisted GPU, WebGL turned off): the panel then keeps the
 * overview and says so, instead of probing for WebGL with a context of its own.
 */
export class NoWebGLError extends Error {
  override name = 'NoWebGLError';
}

/** What the map is showing, after each move. */
export interface ViewState {
  zoom: number;
  /** The whole route is in view, at about its fitted size (no need for «Замыг бүтнээр нь харах»). */
  whole: boolean;
}

export interface MapEngine {
  setTheme(theme: Theme): void;
  setPlaces(places: readonly Place[] | null): void;
  setOutline(outline: OutlineFile | null): void;
  setTrip(trip: MapTrip | null): void;
  /** The chosen places, for the connectors drawn where the road ends short of one. */
  setEnds(from: PlaceAt | null, to: PlaceAt | null): void;
  /** Room taken by overlays (the dock over the map's bottom on phones), kept clear when fitting the route. */
  setInsets(insets: Insets): void;
  /** Whether the map is on screen (fits are instant while it is hidden). */
  setVisible(visible: boolean): void;
  /** Mark a point or stretch of the route (from the results column) and bring it into view. */
  setFocus(focus: Along | null): void;
  /** Fit the whole route again (the «Замыг бүтнээр нь харах» button). */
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
  /** After each move: the zoom (the legend lists fuel stations only where they are drawn) and whether the whole route is in view. */
  onView?: (view: ViewState) => void;
  /** A stop on the map was activated: its distance from the start of the route. */
  onStop?: (distM: number) => void;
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

/** A pointed-at stretch shorter than this on screen is marked as a point (its end bars would cross), px. */
const MIN_STRETCH_PX = 24;

/** A zoom this far below the fitted one counts as having left the route's view (it is a speck). */
const WHOLE_ZOOM_SLACK = 0.75;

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

/** «#4a5059» → [74, 80, 89]. */
const hex = (c: string) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));

/**
 * A fuel station: an open 8 px square (surface fill, 1.5 px ink-2 edge) with
 * a 2 px paper halo, 14 px in all, drawn on whole device pixels so it stays crisp.
 */
function fuelImage(theme: Theme) {
  const p = PALETTES[theme];
  const size = 14 * PIXEL_RATIO;
  const data = new Uint8Array(size * size * 4);
  // Insets from the image's edge, device px: 2 clear, 4 of halo, 3 of edge, then the fill.
  const layers: [number, number[]][] = [
    [2, hex(p.paper)],
    [6, hex(p.ink2)],
    [9, hex(p.surface)],
  ];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const edge = Math.min(x, y, size - 1 - x, size - 1 - y);
      let rgb: number[] | null = null;
      for (const [inset, c] of layers) if (edge >= inset) rgb = c;
      if (!rgb) continue;
      const i = (y * size + x) * 4;
      data[i] = rgb[0];
      data[i + 1] = rgb[1];
      data[i + 2] = rgb[2];
      data[i + 3] = 255;
    }
  }
  return { width: size, height: size, data };
}

function addImages(map: MLMap, theme: Theme): void {
  // Dot: 5 px across at 1×, in a DOT_IMAGE_PX square (its collision box on the map).
  const dotSize = DOT_IMAGE_PX * PIXEL_RATIO;
  const c = dotSize / 2;
  const dot = sdfImage(dotSize, (x, y) => Math.hypot(x - c, y - c) - 2.5 * PIXEL_RATIO);
  // Focus tick: a bar 28 × 3 px at 1×, lying along x (icon-rotate turns it across the route).
  const tickSize = 36 * PIXEL_RATIO;
  const t = tickSize / 2;
  const tick = sdfImage(tickSize, (x, y) => Math.max(Math.abs(x - t) - 14 * PIXEL_RATIO, Math.abs(y - t) - 1.5 * PIXEL_RATIO));
  const blankSize = BLANK_PX * PIXEL_RATIO;
  const blank = { width: blankSize, height: blankSize, data: new Uint8Array(blankSize * blankSize * 4) };
  if (!map.hasImage(IMG_DOT)) map.addImage(IMG_DOT, dot, { sdf: true, pixelRatio: PIXEL_RATIO });
  if (!map.hasImage(IMG_TICK)) map.addImage(IMG_TICK, tick, { sdf: true, pixelRatio: PIXEL_RATIO });
  if (!map.hasImage(IMG_BLANK)) map.addImage(IMG_BLANK, blank, { pixelRatio: PIXEL_RATIO });
  if (!map.hasImage(IMG_FUEL)) map.addImage(IMG_FUEL, fuelImage(theme), { pixelRatio: PIXEL_RATIO });
}

export function reducedMotion(): boolean {
  try {
    return matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

/** Zoom buttons only where there is a mouse or a trackpad; on touch screens, pinch zooms. */
function hasFinePointer(): boolean {
  try {
    return matchMedia('(any-pointer: fine)').matches;
  } catch {
    return true;
  }
}

/** Longest wait after the style has loaded before the map is shown with whatever it has drawn. */
const READY_WAIT_MS = 6000;

/** The zoom buttons' column, px, where there are any: both maps keep it free (fit.ts). */
const controlsPx = (): number => (hasFinePointer() ? ZOOM_CONTROLS_PX : 0);

setWorkerUrl(workerUrl);

const [MN_W, MN_S, MN_E, MN_N] = MONGOLIA_BBOX;

function clampToMongolia(b: BBox): BBox | null {
  const out: BBox = [Math.max(b[0], MN_W), Math.max(b[1], MN_S), Math.min(b[2], MN_E), Math.min(b[3], MN_N)];
  return out[0] < out[2] && out[1] < out[3] ? out : null;
}

export function createMapEngine(container: HTMLElement, opts: MapEngineOptions): MapEngine {
  let map: MLMap;
  try {
    map = createMap(container, opts);
  } catch (err) {
    // MapLibre throws GPUInitializationError when the browser refuses it a WebGL 2 context.
    container.replaceChildren();
    if (err instanceof GPUInitializationError || /webgl/i.test(String((err as Error)?.message))) {
      throw new NoWebGLError(String((err as Error)?.message));
    }
    throw err;
  }
  return engineFor(map, container, opts);
}

function createMap(container: HTMLElement, opts: MapEngineOptions): MLMap {
  return new MLMap({
    container,
    style: buildStyle(opts.theme),
    bounds: [
      [MN_W, MN_S],
      [MN_E, MN_N],
    ],
    fitBoundsOptions: { padding: 8 },
    // Resizes are ours (onResize below): MapLibre's own would count as leaving the fitted view.
    trackResize: false,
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
}

function engineFor(map: MLMap, container: HTMLElement, opts: MapEngineOptions): MapEngine {
  let theme = opts.theme;
  // For browser checks in development only (scripts read the map off its container).
  if (import.meta.env.DEV) (container as HTMLElement & { zamchMap?: MLMap }).zamchMap = map;
  map.touchZoomRotate.disableRotation();
  map.keyboard.disableRotation();
  if (hasFinePointer()) map.addControl(new NavigationControl({ showCompass: false }), 'top-right');

  let loaded = false;
  let visible = false;
  let places: readonly Place[] | null = null;
  let outline: OutlineFile | null = null;
  let trip: MapTrip | null = null;
  let ends: { from: PlaceAt | null; to: PlaceAt | null } = { from: null, to: null };
  let focus: Along | null = null;
  let fittedRoute: MapTrip['route'] | null = null;
  let insets: Insets = { top: 0, right: 0, bottom: 0, left: 0 };
  let ownRoads: 'ok' | 'failed' = opts.roads ? 'ok' : 'failed';
  let tilesFailed = false;
  let tileLoaded = false;
  let tileErrors = 0;

  /*
   * Whether the view is still the route's fit, untouched since: then a change
   * of the container's size (the layout settling, a phone turned) fits again.
   * `quiet` marks moves the engine makes itself without leaving the fit.
   */
  let fitted = false;
  let quiet = 0;
  let fitZoom = 0;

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

  /** Towns and villages: MapLibre places their labels. */
  const applyPlaces = () => {
    if (!loaded) return;
    const hide = trip ? hiddenPlaces(routeEnds(trip.route), trip.stops) : undefined;
    const towns = places?.filter((p) => p.kind !== 'capital' && p.kind !== 'aimag') ?? null;
    source(SRC_PLACES)?.setData(towns ? (placeFeatures(towns, hide) as never) : (EMPTY_COLLECTION as never));
    layoutSig = '';
    relayout();
  };

  /*
   * The trip's marks and the capital and aimag centres follow the overview's
   * layout (layout.ts) at the current view: each label's position as
   * MapLibre's first choice, the shorter text where only that fits, and the
   * marks the layout leaves out (a stop it cannot name, a dot without room
   * for its name). Worked out after every move, for the view the map has
   * come to rest at; at the fitted view it is the overview's own layout.
   */
  let layoutSig = '';
  /** At the map's view, or at `target` while the camera flies there. */
  const relayout = (target?: View) => {
    if (!loaded) return;
    const w = container.clientWidth;
    const h = container.clientHeight;
    if (w === 0 || h === 0) return;
    const view = target ?? cameraView(map.getCenter(), map.getZoom(), w, h);
    const centres = places?.filter((p) => p.kind === 'capital' || p.kind === 'aimag') ?? [];
    const layout = layoutMap({
      view,
      width: w,
      height: h,
      outline,
      places: centres,
      trip,
      from: ends.from,
      to: ends.to,
      obstacles: insets.bottom > 0 ? [{ x0: 0, y0: h - insets.bottom, x1: w, y1: h }] : [],
      controls: controlsPx(),
    });
    const hints = layoutHints(layout);
    const sig = JSON.stringify([...hints]);
    if (sig === layoutSig) return;
    layoutSig = sig;
    const hide = trip ? hiddenPlaces(routeEnds(trip.route), trip.stops) : undefined;
    source(SRC_CENTRES)?.setData(placeFeatures(centres, hide, hints) as never);
    if (trip) source(SRC_STOPS)?.setData(stopFeatures(stopMarks(trip.route, trip.stops, (d) => pointAtDist(trip!.route, d)), hints) as never);
  };

  /** The places at the far end of the connectors, if any. */
  const snapPlaces = (): LonLat[] => (trip ? snapPoints(trip.route, ends.from, ends.to) : []);

  /** Whether the whole route is in view at about its fitted size. */
  const wholeInView = (): boolean => {
    if (!trip) return true;
    const box: BBox = [...trip.route.bbox];
    for (const [lon, lat] of snapPlaces()) {
      box[0] = Math.min(box[0], lon);
      box[1] = Math.min(box[1], lat);
      box[2] = Math.max(box[2], lon);
      box[3] = Math.max(box[3], lat);
    }
    if (map.getZoom() < fitZoom - WHOLE_ZOOM_SLACK) return false;
    const w = container.clientWidth;
    const h = container.clientHeight;
    const corners: LonLat[] = [
      [box[0], box[1]],
      [box[2], box[3]],
    ];
    return corners.every((c) => {
      const pt = map.project(c);
      return pt.x >= -1 && pt.y >= -1 && pt.x <= w + 1 && pt.y <= h + 1;
    });
  };

  const tellView = () => opts.onView?.({ zoom: map.getZoom(), whole: !trip || fitted || wholeInView() });

  /**
   * Fits the whole route: the view the overview shows too (layout.ts
   * tripView, from the same size, overlays and zoom buttons), so the swap
   * from the overview changes nothing but the picture under the route.
   */
  const fit = (animate: boolean) => {
    if (!trip) return;
    const w = container.clientWidth;
    const h = container.clientHeight;
    if (w === 0 || h === 0) return;
    const view = tripView({ trip, from: ends.from, to: ends.to, width: w, height: h, overlay: insets, controls: controlsPx() });
    const camera = viewCamera(view, w, h);
    fitZoom = camera.zoom;
    const duration = animate && visible && !reducedMotion() ? 600 : 0;
    quiet++;
    try {
      if (duration > 0) map.easeTo({ ...camera, duration });
      else map.jumpTo(camera);
    } finally {
      quiet--;
    }
    fitted = true;
    if (duration === 0) {
      relayout();
      tellView();
    } else {
      // Labelled for where the flight ends (moveend lays out again, to the same).
      relayout(view);
    }
  };

  const applySnap = () => {
    if (!loaded) return;
    source(SRC_SNAP)?.setData((trip ? snapLinks(trip.route, ends.from, ends.to) : EMPTY_COLLECTION) as never);
  };

  const applyTrip = () => {
    if (!loaded) return;
    popup?.remove();
    if (!trip) {
      for (const id of [SRC_ROUTE, SRC_DARK, SRC_STOPS, SRC_FUEL, SRC_SNAP, SRC_FOCUS]) source(id)?.setData(EMPTY_COLLECTION as never);
      fittedRoute = null;
      fitted = false;
      return;
    }
    const { route, spans, fuel } = trip;
    source(SRC_ROUTE)?.setData(routeFeatures(route, spans) as never);
    source(SRC_DARK)?.setData(darkFeatures(route, spans) as never);
    layoutSig = '';
    source(SRC_FUEL)?.setData(fuelFeatures(fuel) as never);
    applySnap();
    applyFocus(false);
    if (fittedRoute !== route) {
      fittedRoute = route;
      fit(true);
    } else {
      relayout();
    }
  };

  /* The point or stretch the results column points at (desktop). */

  let revealTimer: ReturnType<typeof setTimeout> | undefined;

  /** Pan (never zoom in) so the focus is on screen, if it is not. */
  const reveal = () => {
    if (!loaded || !trip || !focus || !visible) return;
    const fc = focusFeatures(trip.route, focus);
    const g = fc.features[0]?.geometry;
    if (!g) return;
    const pts: LonLat[] = g.type === 'Point' ? [g.coordinates] : g.coordinates;
    const w = container.clientWidth;
    const h = container.clientHeight;
    const margin = 24;
    const px = pts.map((c) => map.project(c));
    const inside = px.every((p) => p.x >= margin && p.y >= margin && p.x <= w - margin && p.y <= h - margin);
    if (inside) return;
    const duration = reducedMotion() ? 0 : 400;
    let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const p of px) {
      x0 = Math.min(x0, p.x);
      y0 = Math.min(y0, p.y);
      x1 = Math.max(x1, p.x);
      y1 = Math.max(y1, p.y);
    }
    if (x1 - x0 <= w - 2 * margin && y1 - y0 <= h - 2 * margin) {
      map.easeTo({ center: map.unproject([(x0 + x1) / 2, (y0 + y1) / 2]), duration });
      return;
    }
    let [w0, s0, e0, n0] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const [lon, lat] of pts) {
      w0 = Math.min(w0, lon);
      e0 = Math.max(e0, lon);
      s0 = Math.min(s0, lat);
      n0 = Math.max(n0, lat);
    }
    map.fitBounds(
      [
        [w0, s0],
        [e0, n0],
      ],
      { padding: margin + 16, maxZoom: map.getZoom(), duration },
    );
  };

  /** The focus as drawn: a stretch too short to show its two end bars apart is marked as a point. */
  const drawnFocus = (): Along | null => {
    if (!trip || !focus || focus.toM === undefined) return focus;
    const a = map.project(pointAtDist(trip.route, focus.fromM));
    const b = map.project(pointAtDist(trip.route, focus.toM));
    return Math.hypot(a.x - b.x, a.y - b.y) < MIN_STRETCH_PX ? { fromM: (focus.fromM + focus.toM) / 2 } : focus;
  };

  const applyFocus = (move: boolean) => {
    if (!loaded) return;
    source(SRC_FOCUS)?.setData((trip ? focusFeatures(trip.route, drawnFocus()) : EMPTY_COLLECTION) as never);
    clearTimeout(revealTimer);
    // A pointer sweeping down the timeline should not drag the map along: wait for it to rest.
    if (move && focus) revealTimer = setTimeout(reveal, 160);
  };

  map.on('load', () => {
    loaded = true;
    addImages(map, theme);
    applyOutline();
    // The trip first: it moves the camera to the fitted view, where the first layout is made
    // (MapLibre keeps a label where it was first placed while it still fits).
    applyTrip();
    applyPlaces();
    loadRoads();
    tellView();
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
  map.on('movestart', () => {
    if (quiet === 0) fitted = false;
  });
  map.on('moveend', () => {
    scheduleRoads();
    relayout();
    tellView();
  });
  map.on('styleimagemissing', () => addImages(map, theme));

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
    const { title, weather } = stopSummary(stop, tripDeparture(trip!.stops));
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
    opts.onStop?.(stop.distM);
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

  // The container changes size with the layout (phone ↔ desktop, the panel settling to
  // its final height). While the view is still the route's fit, fit again to the new size,
  // so both ends stay on screen.
  let resizeRaf = 0;
  const onResize = () => {
    cancelAnimationFrame(resizeRaf);
    resizeRaf = requestAnimationFrame(() => {
      const keep = fitted;
      quiet++;
      try {
        map.resize();
      } finally {
        quiet--;
      }
      if (keep && trip && loaded) fit(false);
      else tellView();
    });
  };
  const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(onResize);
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
      if (map.hasImage(IMG_FUEL)) map.updateImage(IMG_FUEL, fuelImage(theme));
    },
    setPlaces(next) {
      places = next;
      applyPlaces();
    },
    setOutline(next) {
      if (next === outline) return;
      outline = next;
      applyOutline();
      layoutSig = '';
      relayout();
    },
    setTrip(next) {
      const changed = trip?.stops !== next?.stops || trip?.route !== next?.route;
      trip = next;
      applyTrip();
      if (changed) applyPlaces();
    },
    setEnds(from, to) {
      if (from === ends.from && to === ends.to) return;
      const before = snapPlaces().join(';');
      ends = { from, to };
      applySnap();
      // A connector that appears or goes changes what the fit has to show.
      if (fitted && loaded && trip && snapPlaces().join(';') !== before) fit(false);
      else relayout();
    },
    setInsets(next) {
      if (next.top === insets.top && next.right === insets.right && next.bottom === insets.bottom && next.left === insets.left) return;
      insets = next;
      // Still the route's own view: frame it again around the new overlay.
      if (fitted && loaded && trip) fit(false);
      else relayout();
    },
    setVisible(next) {
      if (next === visible) return;
      visible = next;
      if (visible) onResize();
    },
    setFocus(next) {
      focus = next;
      applyFocus(true);
    },
    fitTrip() {
      fit(true);
    },
    destroy() {
      clearTimeout(roadsTimer);
      clearTimeout(revealTimer);
      cancelAnimationFrame(resizeRaf);
      roadsGen++;
      ro?.disconnect();
      map.remove();
    },
  };
}
