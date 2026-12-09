/**
 * The map panel, in two tiers.
 *
 * - The overview (Overview.tsx): an SVG of Mongolia from data/outline.json.
 *   It is the map before a route exists, and it carries the route whenever
 *   the detail map cannot be shown. No MapLibre, no tiles.
 * - The detail map (engine.ts, MapLibre): loaded only once a route exists and
 *   the device is online with WebGL 2. It replaces the overview when it has
 *   drawn; if its WebGL context is lost, the overview comes back.
 *
 * The panel's space is reserved by CSS from the first paint, so nothing moves
 * when either map arrives. The legend and the credits sit in a strip under
 * the picture, never over it; the only control over the detail map is
 * «Замыг бүтнээр нь харах», once the view has left the whole route (and the
 * zoom buttons where there is a mouse).
 *
 * When the detail map starts on its own, it waits until the answer is on
 * screen: the route is there (so it never competes with the road network's
 * download), the forecast has arrived or failed (`settled`, at most
 * SETTLE_WAIT_MS), the results have painted and the page is idle. Its code
 * is MAP_DOWNLOAD_BYTES to fetch and the heaviest work on the main thread.
 *
 * It is not fetched on its own, and the overview carries the route with a
 * button to fetch it, when it would not show more than the overview:
 * - with the browser's data saver on or on 2G;
 * - on a touch screen, when the whole route fits only below TILES_MINZOOM
 *   (a long trip on a phone): at that zoom the detail map draws the same
 *   outline as the overview, without tiles. A short trip (a town, the
 *   capital) gets the detail map, with its streets, on its own.
 */

import type { RefObject } from 'preact';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { OutlineFile, Place } from '../contracts';
import { LINKED_QUERY, revealStop, useRouteFocus } from '../app/focus';
import { getRouter } from '../app/services';
import type { Theme } from '../app/theme';
import { HAZARD_ORDER } from '../forecast';
import { formatMB } from '../lib/format';
import { isLowData, type ConnectionHint } from '../pwa/config';
import type { EngineStatus, MapEngine, ViewState } from './engine';
import { legendFacts, smallRings } from './data';
import { TILES_MINZOOM, viewZoom, ZOOM_CONTROLS_PX } from './fit';
import type { Box } from './labels';
import { FIT_MAX_ZOOM, homeView, tripView } from './layout';
import { Legend } from './Legend';
import { loadOutline } from './outline';
import { Overview } from './Overview';
import { paletteVars } from './palette';
import type { MapEnd, MapTrip } from './trip';
import './map.css';

export type { MapEnd, MapTrip };

interface Props {
  theme: Theme;
  places: readonly Place[] | null;
  trip: MapTrip | null;
  /** Use two-finger panning (the map sits in the page flow on phones). */
  cooperative: boolean;
  /** The chosen ends, marked as soon as they are known. */
  from?: MapEnd | null;
  to?: MapEnd | null;
  online?: boolean;
  /**
   * The trip's forecast has arrived or failed (it is not on its way): the
   * detail map starts on its own only then, or after SETTLE_WAIT_MS.
   */
  settled?: boolean;
  /**
   * The suggestion highlighted in a place field's open list: before a route
   * exists, the overview marks it in that end's place, so namesakes in the
   * list can be told apart on the map.
   */
  preview?: { field: 'from' | 'to'; end: MapEnd } | null;
}

/** The detail map's state. */
type Detail = 'off' | 'loading' | 'ready' | 'lost' | 'failed' | 'no-webgl';

/** Hazard kinds in the trip strip's order (darkness first). */
const KIND_ORDER = ['dark' as const, ...HAZARD_ORDER.filter((k) => k !== 'dark')];

/**
 * What the detail map's code costs to fetch, in bytes as transferred
 * (gzip): the engine chunk 303 KB, MapLibre's worker 151 KB and the
 * engine's stylesheet 10 KB. Measured on the production build of
 * 2026-12-08 after round 3 (vite build; gzip -9 of assets/engine-*.js,
 * maplibre-gl-worker-*.mjs, engine-*.css: 464 KB; 465 KB at gzip -6).
 * Tiles come on top.
 */
export const MAP_DOWNLOAD_BYTES = 464_000;

/** The button that brings the whole route back into view once the view has left it. */
export const REFIT_LABEL = 'Замыг бүтнээр нь харах';

/** Longest wait for the forecast before the detail map starts anyway, ms. */
const SETTLE_WAIT_MS = 8000;

/** The button in the strip under the overview that fetches the detail map. */
export const MORE_LABEL = 'Дэлгэрэнгүй зураг харах';

/** How long the detail map takes to fade in over the overview, ms (map.css). */
const FADE_MS = 150;

/**
 * Where no detail map is coming (offline, no WebGL, data saver), the overview
 * zooms in no further than this: without streets, a town-sized view is an
 * empty box; this keeps the roads around it in view.
 */
const OVERVIEW_MAX_ZOOM = 9;

function reducedMotionNow(): boolean {
  try {
    return matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

function lowData(): boolean {
  try {
    return isLowData((navigator as Navigator & { connection?: ConnectionHint }).connection);
  } catch {
    return false;
  }
}

function useMedia(query: string): boolean {
  const [on, setOn] = useState(() => {
    try {
      return matchMedia(query).matches;
    } catch {
      return false;
    }
  });
  useEffect(() => {
    let mq: MediaQueryList;
    try {
      mq = matchMedia(query);
    } catch {
      return;
    }
    const update = () => setOn(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, [query]);
  return on;
}

/**
 * Whether the browser has WebGL 2 at all. Cheap on purpose: creating a probe
 * context costs as much as MapLibre's own. A browser that has the API but
 * refuses a context (a blocklisted GPU) is found when the engine starts
 * (engine.ts NoWebGLError).
 */
export function hasWebGL2(): boolean {
  return typeof WebGL2RenderingContext !== 'undefined';
}

/** Runs `fn` when the main thread is idle (at the latest after `timeout` ms); returns a cancel. */
function whenIdle(fn: () => void, timeout: number): () => void {
  const w = window as Window & {
    requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number;
    cancelIdleCallback?: (id: number) => void;
  };
  if (w.requestIdleCallback) {
    const id = w.requestIdleCallback(fn, { timeout });
    return () => w.cancelIdleCallback?.(id);
  }
  const id = setTimeout(fn, 200);
  return () => clearTimeout(id);
}

/**
 * How much of the map's bottom the dock covers, px: the dock is fixed to the
 * bottom of the window (src/app/App.tsx sets its height as --dock-h on the
 * root) and spans the map on phones; on desktops it sits in the results
 * column, beside the map. The fit and the overlays keep clear of it.
 */
function useDockOverlap(stage: RefObject<HTMLElement | null>): number {
  const [h, setH] = useState(0);
  useEffect(() => {
    const root = document.documentElement;
    const read = () => {
      const dockH = parseFloat(root.style.getPropertyValue('--dock-h')) || 0;
      const dock = document.querySelector<HTMLElement>('.dock');
      const el = stage.current;
      let next = 0;
      if (dockH > 0 && dock && el) {
        const d = dock.getBoundingClientRect();
        const m = el.getBoundingClientRect();
        const across = Math.min(d.right, m.right) - Math.max(d.left, m.left);
        if (across > m.width / 2) next = Math.ceil(dockH);
      }
      setH(next);
    };
    read();
    const mo = typeof MutationObserver === 'undefined' ? null : new MutationObserver(read);
    mo?.observe(root, { attributes: true, attributeFilter: ['style'] });
    window.addEventListener('resize', read);
    return () => {
      mo?.disconnect();
      window.removeEventListener('resize', read);
    };
  }, []);
  return h;
}

function useSize<T extends HTMLElement>(): [RefObject<T | null>, { w: number; h: number }] {
  const ref = useRef<T>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () =>
      setSize((s) =>
        s.w === el.clientWidth && s.h === el.clientHeight ? s : { w: el.clientWidth, h: el.clientHeight },
      );
    read();
    if (typeof ResizeObserver === 'undefined') return;
    let raf = 0;
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(read);
    });
    ro.observe(el);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, []);
  return [ref, size];
}

/** An overlay's box relative to the map, kept current as it changes size. */
function useOverlayBox<T extends HTMLElement>(dep: unknown): [RefObject<T | null>, Box | null] {
  const ref = useRef<T>(null);
  const [box, setBox] = useState<Box | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) {
      setBox(null);
      return;
    }
    const read = () => {
      const parent = el.offsetParent as HTMLElement | null;
      const pr = parent?.getBoundingClientRect();
      const r = el.getBoundingClientRect();
      const next = pr
        ? {
            x0: r.left - pr.left,
            y0: r.top - pr.top,
            x1: r.right - pr.left,
            y1: r.bottom - pr.top,
          }
        : null;
      setBox((b) =>
        b && next && b.x0 === next.x0 && b.y0 === next.y0 && b.x1 === next.x1 && b.y1 === next.y1 ? b : next,
      );
    };
    read();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(read);
    ro.observe(el);
    if (el.offsetParent) ro.observe(el.offsetParent);
    return () => ro.disconnect();
  }, [dep]);
  return [ref, box];
}

/**
 * The credits' width as a CSS length, for the room the legend keeps for them
 * at the end of its last row (map.css, .map-key::after), so the credits share
 * that row whenever it has space instead of always taking one of their own.
 */
function useWidthVar<T extends HTMLElement>(dep: unknown): [RefObject<T | null>, string | undefined] {
  const ref = useRef<T>(null);
  const [w, setW] = useState<number | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => setW(Math.ceil(el.getBoundingClientRect().width));
    read();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, [dep]);
  return [ref, w === null ? undefined : `${w}px`];
}

function useFontsReady(): boolean {
  const [ready, setReady] = useState(() => typeof document === 'undefined' || document.fonts?.status === 'loaded');
  useEffect(() => {
    if (ready || !document.fonts) return;
    let live = true;
    document.fonts.ready.then(() => live && setReady(true)).catch(() => undefined);
    return () => {
      live = false;
    };
  }, [ready]);
  return ready;
}

function describe(from: MapEnd | null, to: MapEnd | null, trip: boolean): string {
  const parts = [trip ? 'Замын тойм зураг' : 'Монгол орны тойм зураг'];
  if (from) parts.push(`Хаанаас: ${from.label}`);
  if (to) parts.push(`Хаашаа: ${to.label}`);
  return `${parts.join('. ')}.`;
}

const NOTE: Partial<Record<Detail | 'offline', string>> = {
  offline: 'Интернэт холболтгүй тул дэлгэрэнгүй газрын зургийг харуулах боломжгүй.',
  'no-webgl': 'Энэ хөтөч дэлгэрэнгүй газрын зургийг харуулж чадахгүй.',
  failed: 'Дэлгэрэнгүй газрын зургийг татаж чадсангүй.',
  lost: 'Дэлгэрэнгүй газрын зураг түр харагдахгүй байна.',
};

export function MapView({
  theme,
  places,
  trip,
  cooperative,
  from = null,
  to = null,
  online = true,
  settled = true,
  preview = null,
}: Props) {
  const [mapRef, size] = useSize<HTMLDivElement>();
  const canvas = useRef<HTMLDivElement>(null);
  const engine = useRef<MapEngine | null>(null);
  const [detail, setDetail] = useState<Detail>('off');
  const [view, setView] = useState<ViewState>({ zoom: 0, whole: true });
  const [outline, setOutline] = useState<OutlineFile | null>(null);
  const [outlineFailed, setOutlineFailed] = useState(false);
  // The reader asked for the detail map (the button over the overview).
  const [asked, setAsked] = useState(false);
  const [low] = useState(lowData);
  const coarse = useMedia('(pointer: coarse)');
  // The detail map has zoom buttons where there is a mouse or a trackpad (engine.ts).
  const fine = useMedia('(any-pointer: fine)');
  const dockH = useDockOverlap(mapRef);
  const linked = useMedia(LINKED_QUERY);
  const linkedRef = useRef(linked);
  linkedRef.current = linked;
  const focus = useRouteFocus();
  const fontsReady = useFontsReady();
  const insets = useMemo(() => ({ top: 0, right: 0, bottom: dockH, left: 0 }), [dockH]);
  const latest = useRef({ theme, places, trip, outline, from, to, insets });
  latest.current = { theme, places, trip, outline, from, to, insets };

  // The outline: once, again after a failure when the connection returns.
  useEffect(() => {
    let live = true;
    const load = () =>
      loadOutline().then(
        (o) => {
          if (!live) return;
          setOutline(o);
          setOutlineFailed(false);
        },
        (err: unknown) => {
          console.warn('Map outline failed to load', err);
          if (live) setOutlineFailed(true);
        },
      );
    load();
    const retry = () => {
      if (!latest.current.outline) load();
    };
    window.addEventListener('online', retry);
    return () => {
      live = false;
      window.removeEventListener('online', retry);
    };
  }, []);

  // The detail map: only for a route, online, with WebGL 2. Created once, then kept.
  // Its start is not tied to this render: setting 'loading' must not cancel it.
  const mounted = useRef(true);
  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );
  // Would the detail map show more than the overview? Not on a touch screen when the
  // whole route fits only below TILES_MINZOOM: there it draws the same outline, no tiles.
  const route = trip?.route ?? null;
  const overviewEnough = useMemo(() => {
    if (!coarse || !trip || size.w === 0 || size.h === 0) return false;
    const overlay = { top: 0, right: 0, bottom: dockH, left: 0 };
    return viewZoom(tripView({ trip, from, to, width: size.w, height: size.h, overlay, controls: 0 })) < TILES_MINZOOM;
    // The route decides, not the plan's times.
  }, [coarse, route, size.w, size.h, dockH]);
  const auto = !low && !overviewEnough;

  // On its own, the detail map starts once the answer is on screen: the forecast settled
  // (or SETTLE_WAIT_MS passed), the results painted, the page idle. Once open, it stays open.
  const [gate, setGate] = useState(false);
  const hasTrip = !!trip;
  useEffect(() => {
    if (gate || !hasTrip) return;
    let cancel = () => {};
    const afterPaint = () => {
      const raf = requestAnimationFrame(() => {
        const t = setTimeout(() => {
          cancel = whenIdle(() => setGate(true), 2000);
        }, 0);
        cancel = () => clearTimeout(t);
      });
      cancel = () => cancelAnimationFrame(raf);
    };
    if (settled) afterPaint();
    else {
      const t = setTimeout(afterPaint, SETTLE_WAIT_MS);
      cancel = () => clearTimeout(t);
    }
    return () => cancel();
  }, [gate, hasTrip, settled]);

  const wantDetail = !!trip && online && detail === 'off' && (asked || (auto && gate));
  useEffect(() => {
    if (!wantDetail) return;
    if (!hasWebGL2()) {
      setDetail('no-webgl');
      return;
    }
    setDetail('loading');
    let cancelIdle = () => {};
    import('./engine')
      .then(
        ({ createMapEngine, NoWebGLError }) =>
          new Promise<void>((resolve, reject) => {
            // MapLibre's start-up is the heaviest task on the main thread: not in the middle of a render.
            cancelIdle = whenIdle(() => {
              try {
                if (!mounted.current || !canvas.current) return resolve();
                const { theme: t, places: p, trip: tr, outline: o, from: f, to: d } = latest.current;
                const e = createMapEngine(canvas.current, {
                  theme: t,
                  cooperative,
                  roads: (bbox, classes) => getRouter().roads(bbox, classes),
                  onStatus: (s: EngineStatus) => setDetail(s === 'ready' ? 'ready' : 'lost'),
                  onView: setView,
                  onStop: (distM) => {
                    if (linkedRef.current) revealStop(distM);
                  },
                });
                e.setInsets(latest.current.insets);
                e.setOutline(o);
                e.setPlaces(p);
                e.setEnds(f, d);
                e.setTrip(tr);
                engine.current = e;
                resolve();
              } catch (err) {
                reject(err instanceof NoWebGLError ? Object.assign(err, { noWebGL: true }) : err);
              }
            }, 1000);
          }),
      )
      .catch((err: unknown) => {
        if (!mounted.current) return;
        if ((err as { noWebGL?: boolean })?.noWebGL) {
          console.warn('Map: no WebGL 2 context', err);
          setDetail('no-webgl');
          return;
        }
        console.error('Map failed to start', err);
        setDetail('failed');
      });
    return () => cancelIdle();
    // `cooperative` is read once, when the map is created.
  }, [wantDetail]);

  // A map chunk that failed to load (a dropped connection) is tried again once the connection is back.
  useEffect(() => {
    if (online && detail === 'failed' && !engine.current) setDetail('off');
  }, [online]);

  useEffect(
    () => () => {
      engine.current?.destroy();
      engine.current = null;
    },
    [],
  );

  const showDetail = !!trip && detail === 'ready';
  useEffect(() => engine.current?.setTheme(theme), [theme, detail]);
  useEffect(() => engine.current?.setPlaces(places), [places, detail]);
  useEffect(() => engine.current?.setOutline(outline), [outline, detail]);
  useEffect(() => engine.current?.setVisible(showDetail), [showDetail]);
  useEffect(() => engine.current?.setEnds(from, to), [from, to, detail]);
  useEffect(() => engine.current?.setTrip(trip), [trip, detail]);
  useEffect(() => engine.current?.setFocus(linked && showDetail ? focus : null), [focus, linked, showDetail]);
  useEffect(() => engine.current?.setInsets(insets), [insets, detail]);

  const vars = useMemo(() => paletteVars(theme), [theme]);
  // The detail map fades in over the overview (instantly under reduced motion); the overview
  // stays under it until the fade is over.
  const [fading, setFading] = useState(false);
  useEffect(() => {
    if (!showDetail) return;
    setFading(true);
    const t = setTimeout(() => setFading(false), reducedMotionNow() ? 0 : FADE_MS + 50);
    return () => clearTimeout(t);
  }, [showDetail]);
  const overview = (!showDetail || fading) && !!outline && size.w > 0 && size.h > 0;
  const facts = useMemo(() => (trip ? legendFacts(trip.route, trip.spans, KIND_ORDER) : null), [trip]);
  const legendShown = !!facts && (showDetail || overview);
  const offer = !!trip && online && !asked && !auto && detail === 'off';
  // The detail map is on its way (by itself, or the reader may ask for it): the strip under the
  // map holds the detail map's keys and credits (hidden) from the start, so it keeps its height
  // when the map swaps.
  const expectDetail = !!trip && online && hasWebGL2() && (auto || offer) && (detail === 'off' || detail === 'loading');
  const holdDetail = showDetail || expectDetail;
  // The zoom buttons' column (a mouse) is kept free on the overview too while the detail map may come.
  const controls = fine && !!trip && (holdDetail || detail === 'loading' || detail === 'lost') ? ZOOM_CONTROLS_PX : 0;

  const note = trip && !showDetail ? (!online && detail === 'off' ? NOTE.offline : NOTE[detail]) : undefined;
  const noteShown = note && (overview || outlineFailed) ? note : null;
  const [noteRef, noteBox] = useOverlayBox<HTMLDivElement>(noteShown);
  const insetBottom = Math.max(noteBox ? size.h - noteBox.y0 : 0, dockH);

  const obstacles = useMemo(() => {
    const out: Box[] = noteBox ? [noteBox] : [];
    if (dockH > 0 && size.w > 0) out.push({ x0: 0, y0: size.h - dockH, x1: size.w, y1: size.h });
    return out;
  }, [noteBox, dockH, size.w, size.h]);

  // The overview's view: the whole country, or the route fitted as the detail map fits it
  // (layout.ts tripView). Where no detail map is coming, it does not zoom in as far: without
  // streets, a town-sized view would be an empty box.
  const ovView = useMemo(() => {
    if (!outline || size.w === 0 || size.h === 0) return null;
    if (!trip) return homeView(outline, size.w, size.h);
    return tripView({
      trip,
      from,
      to,
      width: size.w,
      height: size.h,
      overlay: { top: 0, right: 0, bottom: insetBottom, left: 0 },
      controls,
      maxZoom: holdDetail || detail === 'loading' ? FIT_MAX_ZOOM : OVERVIEW_MAX_ZOOM,
    });
    // The route and the ends decide, not the plan's times; fontsReady: end labels measured again.
  }, [outline, route, from, to, size.w, size.h, insetBottom, controls, holdDetail, detail, fontsReady]);
  const ovZoom = ovView ? viewZoom(ovView) : 0;

  const detailKey = useMemo(
    () =>
      trip ? { zoom: showDetail ? view.zoom : ovView ? ovZoom : -1, fuel: trip.fuel.length > 0, rings: smallRings(trip.stops) } : null,
    [trip, showDetail, view.zoom, ovView, ovZoom],
  );
  const [attrRef, attrWidth] = useWidthVar<HTMLParagraphElement>(holdDetail);
  const refitShown = showDetail && !view.whole;
  // Once offered, the button's place in the strip is kept (hidden) while the map loads, so nothing moves.
  const offeredOnce = useRef(false);
  if (offer) offeredOnce.current = true;
  const moreSlot = !!trip && offeredOnce.current;

  const refit = () => {
    engine.current?.fitTrip();
    // The button goes once the route is back in view; focus stays on the map, not on nothing.
    canvas.current?.querySelector<HTMLElement>('.maplibregl-canvas')?.focus();
  };
  const home = !trip && !(from && to);

  return (
    <div
      class={home ? 'map map--home' : 'map'}
      style={dockH > 0 ? { ...vars, '--map-dock': `${dockH}px` } : vars}
      data-detail={detail}
    >
      <div class="map__stage" ref={mapRef}>
        {overview && outline && ovView && (
          <div class="map__overview" role={showDetail ? undefined : 'img'} aria-label={showDetail ? undefined : describe(from, to, !!trip)} aria-hidden={showDetail ? 'true' : undefined}>
            <Overview
              outline={outline}
              places={places}
              from={!trip && preview?.field === 'from' ? preview.end : from}
              to={!trip && preview?.field === 'to' ? preview.end : to}
              trip={trip}
              view={ovView}
              zoom={ovZoom}
              width={size.w}
              height={size.h}
              obstacles={obstacles}
              controls={controls}
              fontsReady={fontsReady}
            />
          </div>
        )}
        <div class={showDetail ? 'map__canvas' : 'map__canvas map__canvas--hidden'} ref={canvas} />
        {!showDetail && !outline && outlineFailed && (
          <p class="map__fallback">
            {online ? 'Газрын зургийг татаж чадсангүй.' : 'Газрын зургийг интернэтгүй үед харуулах боломжгүй.'}
          </p>
        )}
        {noteShown && (
          <div class="map__note" ref={noteRef}>
            <p>{noteShown}</p>
          </div>
        )}
        {refitShown && (
          <button type="button" class="map__refit" onClick={refit}>
            {REFIT_LABEL}
          </button>
        )}
      </div>
      <div
        // Both ends chosen: a row of keys is held before the route arrives, so the strip does not grow then.
        class={`map__foot${legendShown ? ' map__foot--keyed' : ''}${from && to ? ' map__foot--trip' : ''}${moreSlot ? ' map__foot--more' : ''}`}
        style={attrWidth ? { '--attr-w': attrWidth } : undefined}
      >
        {legendShown && <Legend facts={facts!} detail={detailKey} />}
        {moreSlot && (
          <button
            type="button"
            class={offer ? 'map__more' : 'map__more map__more--held'}
            onClick={() => setAsked(true)}
            aria-hidden={offer ? undefined : 'true'}
            tabIndex={offer ? undefined : -1}
          >
            {MORE_LABEL} ({formatMB(MAP_DOWNLOAD_BYTES)})
          </button>
        )}
        <p class="map__attr" ref={attrRef}>
          {holdDetail && (
            // The tiles' credits come first and are held (hidden) until the detail map shows,
            // so «© OpenStreetMap» stays flush right in every state.
            <span class={showDetail ? undefined : 'map__attr-held'} aria-hidden={showDetail ? undefined : 'true'}>
              <a href="https://openfreemap.org" target="_blank" rel="noopener" tabIndex={showDetail ? undefined : -1}>
                OpenFreeMap
              </a>{' '}
              ·{' '}
              <a href="https://www.openmaptiles.org/" target="_blank" rel="noopener" tabIndex={showDetail ? undefined : -1}>
                OpenMapTiles
              </a>{' '}
              ·{' '}
            </span>
          )}
          {/* «©» never ends a line apart from its name. */}
          ©{'\u00a0'}
          <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">
            OpenStreetMap
          </a>
        </p>
      </div>
    </div>
  );
}
