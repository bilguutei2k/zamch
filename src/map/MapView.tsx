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
 * when either map arrives.
 */

import type { RefObject } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { OutlineFile, Place } from '../contracts';
import { getRouter } from '../app/services';
import type { Theme } from '../app/theme';
import { HAZARD_ORDER } from '../forecast';
import type { EngineStatus, MapEngine } from './engine';
import { legendFacts } from './data';
import type { Box } from './labels';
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
}

/** The detail map's state. */
type Detail = 'off' | 'loading' | 'ready' | 'lost' | 'failed' | 'no-webgl';

/** Hazard kinds in the trip strip's order (darkness first). */
const KIND_ORDER = ['dark' as const, ...HAZARD_ORDER.filter((k) => k !== 'dark')];

/** Fuel stations are drawn from this zoom of the detail map (style.ts, trip-fuel). */
const FUEL_MINZOOM = 8;

export function hasWebGL2(): boolean {
  try {
    const canvas = document.createElement('canvas');
    return !!canvas.getContext('webgl2');
  } catch {
    return false;
  }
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

export function MapView({ theme, places, trip, cooperative, from = null, to = null, online = true }: Props) {
  const [mapRef, size] = useSize<HTMLDivElement>();
  const canvas = useRef<HTMLDivElement>(null);
  const engine = useRef<MapEngine | null>(null);
  const [detail, setDetail] = useState<Detail>('off');
  const [zoom, setZoom] = useState(0);
  const [outline, setOutline] = useState<OutlineFile | null>(null);
  const [outlineFailed, setOutlineFailed] = useState(false);
  const fontsReady = useFontsReady();
  const latest = useRef({ theme, places, trip, outline });
  latest.current = { theme, places, trip, outline };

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
  const wantDetail = !!trip && online && detail === 'off';
  useEffect(() => {
    if (!wantDetail) return;
    if (!hasWebGL2()) {
      setDetail('no-webgl');
      return;
    }
    setDetail('loading');
    import('./engine')
      .then(({ createMapEngine }) => {
        if (!mounted.current || !canvas.current) return;
        const { theme: t, places: p, trip: tr, outline: o } = latest.current;
        const e = createMapEngine(canvas.current, {
          theme: t,
          cooperative,
          roads: (bbox, classes) => getRouter().roads(bbox, classes),
          onStatus: (s: EngineStatus) => setDetail(s === 'ready' ? 'ready' : 'lost'),
          onZoom: setZoom,
        });
        e.setOutline(o);
        e.setPlaces(p);
        e.setTrip(tr);
        engine.current = e;
      })
      .catch((err: unknown) => {
        console.error('Map failed to start', err);
        if (mounted.current) setDetail('failed');
      });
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
  useEffect(() => engine.current?.setTrip(trip), [trip, detail]);

  const vars = useMemo(() => paletteVars(theme), [theme]);
  const overview = !showDetail && !!outline && size.w > 0 && size.h > 0;
  const facts = useMemo(() => (trip ? legendFacts(trip.route, trip.spans, KIND_ORDER) : null), [trip]);
  const legendShown = !!facts && (showDetail || overview);
  const note = trip && !showDetail ? (!online && detail === 'off' ? NOTE.offline : NOTE[detail]) : undefined;
  const noteShown = note && (overview || outlineFailed) ? note : null;
  const [legendRef, legendBox] = useOverlayBox<HTMLUListElement>(legendShown);
  const [noteRef, noteBox] = useOverlayBox<HTMLParagraphElement>(noteShown);

  const insetTop = legendBox ? Math.ceil(legendBox.y1) : 0;
  const insetBottom = noteBox ? size.h - noteBox.y0 : 0;
  useEffect(() => {
    engine.current?.setInsets({
      top: insetTop,
      right: 0,
      bottom: insetBottom,
      left: 0,
    });
  }, [insetTop, insetBottom, detail]);

  const obstacles = useMemo(() => [legendBox, noteBox].filter((b): b is Box => !!b), [legendBox, noteBox]);

  return (
    <div class="map" style={vars} data-detail={detail}>
      <div class="map__stage" ref={mapRef}>
        <div class={showDetail ? 'map__canvas' : 'map__canvas map__canvas--hidden'} ref={canvas} />
        {overview && outline && (
          <div class="map__overview" role="img" aria-label={describe(from, to, !!trip)}>
            <Overview
              outline={outline}
              places={places}
              from={from}
              to={to}
              trip={trip}
              width={size.w}
              height={size.h}
              obstacles={obstacles}
              insetTop={insetTop}
              insetBottom={insetBottom}
              fontsReady={fontsReady}
            />
          </div>
        )}
        {!showDetail && !outline && outlineFailed && (
          <p class="map__fallback">
            {online ? 'Газрын зургийг татаж чадсангүй.' : 'Газрын зургийг интернэтгүй үед харуулах боломжгүй.'}
          </p>
        )}
        {legendShown && (
          <Legend
            facts={facts!}
            fuel={showDetail && trip!.fuel.length > 0 && zoom >= FUEL_MINZOOM}
            legendRef={legendRef}
          />
        )}
        {noteShown && (
          <p class="map__note" ref={noteRef}>
            {noteShown}
          </p>
        )}
      </div>
      <p class="map__attr">
        ©{' '}
        <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">
          OpenStreetMap
        </a>
        {showDetail && (
          <>
            {' '}
            ·{' '}
            <a href="https://openfreemap.org" target="_blank" rel="noopener">
              OpenFreeMap
            </a>{' '}
            ·{' '}
            <a href="https://www.openmaptiles.org/" target="_blank" rel="noopener">
              OpenMapTiles
            </a>
          </>
        )}
      </p>
    </div>
  );
}
