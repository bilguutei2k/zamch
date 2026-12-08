/**
 * The overview map: Mongolia drawn as SVG from data/outline.json, with no
 * tiles and no WebGL, so it costs one small precached file and works offline.
 * It is the map before a route exists (aimag centres, the trip's ends as soon
 * as they are chosen), and it carries the route itself whenever the detail
 * map is not available (offline, no WebGL, lost context, failed load) or not
 * loaded yet. Colours come from the --m-* custom properties (palette.ts).
 */

import { useMemo } from 'preact/hooks';
import type { OutlineFile, Place } from '../contracts';
import { darkRanges, hiddenPlaces, isMainStop, routePieces, stopLabel, type Tone } from './data';
import { pointAtDist, sliceByDist } from './geometry';
import { placeLabels, type Box, type LabelItem, type PlacedLabel } from './labels';
import { countryBBox } from './outline';
import { atLeast, fitView, pathData, project, type BBox, type View } from './projection';
import type { MapEnd, MapTrip } from './trip';

interface Props {
  outline: OutlineFile;
  places: readonly Place[] | null;
  from: MapEnd | null;
  to: MapEnd | null;
  /** Drawn when given. */
  trip: MapTrip | null;
  width: number;
  height: number;
  /** Overlays on the map (legend, attribution, note), in px: labels keep clear of them. */
  obstacles: readonly Box[];
  /** Room the overlays take at the top and bottom, kept clear when fitting a route. */
  insetTop: number;
  insetBottom: number;
  fontsReady: boolean;
}

type Weight = 400 | 500 | 600;
interface LabelSpec {
  item: LabelItem;
  text: string;
  size: number;
  weight: Weight;
  cls: string;
}

const FONT_STACK = "'IBM Plex Sans Variable', 'IBM Plex Sans', system-ui, sans-serif";
let measureCtx: CanvasRenderingContext2D | null | undefined;

/** Text width in px with the page font (an estimate where there is no canvas). */
export function textWidth(text: string, size: number, weight: Weight): number {
  if (measureCtx === undefined) {
    try {
      measureCtx = typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d');
    } catch {
      measureCtx = null;
    }
  }
  if (!measureCtx) return text.length * size * (weight >= 600 ? 0.6 : 0.56);
  measureCtx.font = `${weight} ${size}px ${FONT_STACK}`;
  return measureCtx.measureText(text).width;
}

const TONE_CLASS: Record<Tone, string> = { none: '', cold: ' ov__route--cold', caution: ' ov__route--caution', severe: ' ov__route--severe' };

function tripBBox(trip: MapTrip): BBox {
  return trip.route.bbox;
}

/** The route as a pixel polyline [x0, y0, x1, y1, …], points closer than 3 px dropped, for labels to keep off. */
function routePixels(trip: MapTrip, view: View): number[] {
  const c = trip.route.coords;
  const n = c.length / 2;
  const out: number[] = [];
  let lx = Infinity;
  let ly = Infinity;
  for (let i = 0; i < n; i++) {
    const [x, y] = project(view, c[2 * i], c[2 * i + 1]);
    if (i < n - 1 && (x - lx) ** 2 + (y - ly) ** 2 < 9) continue;
    out.push(x, y);
    lx = x;
    ly = y;
  }
  return out;
}

export function Overview(props: Props) {
  const { outline, places, from, to, trip, width, height, obstacles, insetTop, insetBottom, fontsReady } = props;
  const small = width < 480;

  const view: View = useMemo(() => {
    if (trip) {
      const side = Math.min(64, Math.round(width * 0.12)) + 12;
      return fitView(atLeast(tripBBox(trip), 1.6), width, height, {
        top: insetTop + 20,
        bottom: insetBottom + 16,
        left: side,
        right: side,
      });
    }
    const pad = Math.max(8, Math.round(Math.min(width, height) * 0.04));
    return fitView(countryBBox(outline), width, height, { top: pad, right: pad, bottom: pad, left: pad });
  }, [trip, outline, width, height, insetTop, insetBottom]);

  const base = useMemo(() => {
    const roads = (cls: 1 | 2) =>
      pathData(
        view,
        outline.roads.filter((r) => r.cls === cls).map((r) => r.coords),
        false,
      );
    return {
      country: pathData(view, outline.country, true),
      aimags: pathData(view, outline.aimags.flatMap((a) => a.rings), true),
      lakes: pathData(view, outline.lakes.flatMap((l) => l.rings), true),
      trunk: roads(1),
      primary: roads(2),
    };
  }, [outline, view]);

  const route = useMemo(() => {
    if (!trip) return null;
    const r = trip.route;
    const total = r.cumDistM[r.cumDistM.length - 1] ?? 0;
    const line = (a: number, b: number) => pathData(view, [sliceByDist(r, a, b)], false);
    return {
      casing: line(0, total),
      dark: darkRanges(trip.spans).map((d) => line(d.fromM, d.toM)),
      pieces: routePieces(r, trip.spans).map((p) => ({ d: line(p.fromM, p.toM), surface: p.surface, tone: p.tone })),
    };
  }, [trip, view]);

  const marks = useMemo(() => {
    const inView = (x: number, y: number) => x >= 0 && y >= 0 && x <= width && y <= height;
    const specs: LabelSpec[] = [];
    const dots: { x: number; y: number }[] = [];
    const rings: { x: number; y: number; end: boolean }[] = [];
    const sz = (n: number) => (width < 340 ? n - 1 : small ? n : width < 900 ? n + 1 : n + 2);

    const add = (id: string, x: number, y: number, r: number, text: string, size: number, weight: Weight, priority: number, cls: string) => {
      if (!text) return;
      const w = Math.ceil(textWidth(text, size, weight)) + 2;
      const h = Math.ceil(size * 1.25);
      specs.push({ item: { id, x, y, r, w, h, priority }, text, size, weight, cls });
    };

    // The trip's ends: from the route when there is one, else as chosen.
    const ends: { lat: number; lon: number; label: string }[] = [];
    if (trip) {
      const n = trip.route.coords.length / 2;
      const start = trip.stops.find((s) => s.kind === 'start');
      const end = trip.stops.find((s) => s.kind === 'end');
      if (n > 0) {
        ends.push({ lon: trip.route.coords[0], lat: trip.route.coords[1], label: start ? stopLabel(start) : (from?.label ?? '') });
        ends.push({ lon: trip.route.coords[2 * n - 2], lat: trip.route.coords[2 * n - 1], label: end ? stopLabel(end) : (to?.label ?? '') });
      }
    } else {
      if (from) ends.push(from);
      if (to) ends.push(to);
    }
    ends.forEach((e, i) => {
      const [x, y] = project(view, e.lon, e.lat);
      rings.push({ x, y, end: true });
      add(`end${i}`, x, y, 6, e.label, sz(13), 600, 1000 - i, 'ov__label ov__label--end');
    });

    if (trip) {
      trip.stops.forEach((s, i) => {
        if (!isMainStop(s)) return;
        const [lon, lat] = pointAtDist(trip.route, s.distM);
        const [x, y] = project(view, lon, lat);
        if (!inView(x, y)) return;
        rings.push({ x, y, end: false });
        add(`stop${i}`, x, y, 4, stopLabel(s), sz(11), 500, 500 - i, 'ov__label');
      });
    }

    const hide = hiddenPlaces(ends, trip?.stops ?? []);
    for (const p of places ?? []) {
      if ((p.kind !== 'aimag' && p.kind !== 'capital') || hide(p)) continue;
      const [x, y] = project(view, p.lon, p.lat);
      if (!inView(x, y)) continue;
      dots.push({ x, y });
      const capital = p.kind === 'capital';
      add(p.id, x, y, 2.5, p.name, sz(capital ? 12 : 11), capital ? 600 : 500, (capital ? 300 : 200) + p.rank, 'ov__label ov__label--place');
    }

    const area: Box = { x0: 2, y0: 2, x1: width - 2, y1: height - 2 };
    const placed = new Map<string, PlacedLabel>();
    const avoid = trip ? [routePixels(trip, view)] : [];
    for (const l of placeLabels(
      specs.map((s) => s.item),
      area,
      obstacles,
      avoid,
    )) {
      placed.set(l.id, l);
    }
    return { specs, placed, dots, rings };
    // fontsReady: re-measure once the page font has loaded.
  }, [trip, from, to, places, view, width, height, small, obstacles, fontsReady]);

  return (
    <svg class="ov" width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true" focusable="false">
      <rect class="ov__outside" width={width} height={height} />
      <path class="ov__land" d={base.country} />
      <path class="ov__lakes" d={base.lakes} />
      <path class="ov__aimags" d={base.aimags} />
      <path class="ov__road ov__road--primary" d={base.primary} />
      <path class="ov__road ov__road--trunk" d={base.trunk} />
      <path class="ov__border-halo" d={base.country} />
      <path class="ov__border" d={base.country} />

      {route && (
        <g class="ov__trip">
          <path class="ov__casing" d={route.casing} />
          {route.dark.map((d, i) => (
            <path key={`d${i}`} class="ov__dark" d={d} />
          ))}
          {route.pieces.map((p, i) => (
            <path key={`p${i}`} class={`ov__route ov__route--${p.surface}${TONE_CLASS[p.tone]}`} d={p.d} />
          ))}
        </g>
      )}

      {[...marks.placed.values()].map((l) =>
        l.leader ? <line key={`l${l.id}`} class="ov__leader" x1={l.leader[0]} y1={l.leader[1]} x2={l.leader[2]} y2={l.leader[3]} /> : null,
      )}
      {marks.dots.map((d, i) => (
        <circle key={`c${i}`} class="ov__dot" cx={d.x} cy={d.y} r={2.5} />
      ))}
      {marks.rings.map((r, i) => (
        <circle key={`r${i}`} class={r.end ? 'ov__ring ov__ring--end' : 'ov__ring'} cx={r.x} cy={r.y} r={r.end ? 5.5 : 3.5} />
      ))}
      {marks.specs.map((s) => {
        const l = marks.placed.get(s.item.id);
        if (!l) return null;
        return (
          <text
            key={s.item.id}
            class={s.cls}
            x={l.tx}
            y={l.box.y0 + s.size * 0.98}
            text-anchor={l.anchor}
            style={{ fontSize: `${s.size}px`, fontWeight: s.weight }}
          >
            {s.text}
          </text>
        );
      })}
    </svg>
  );
}
