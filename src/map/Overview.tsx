/**
 * The overview map: Mongolia drawn as SVG from data/outline.json, with no
 * tiles and no WebGL, so it costs one small precached file and works offline.
 * It is the map before a route exists (aimag centres, the trip's ends as soon
 * as they are chosen), and it carries the route itself whenever the detail
 * map is not available (offline, no WebGL, lost context, failed load) or not
 * loaded yet. Colours come from the --m-* custom properties (palette.ts).
 *
 * Work is split by what it depends on, so that a new departure time (new
 * stop times, new conditions) only redraws the route's colours and the label
 * text: the view and the outline follow the size and the route; the label
 * layout follows only the labels' geometry (times are measured as «00:00»).
 */

import { useMemo } from 'preact/hooks';
import { LINKED_QUERY, useRouteFocus } from '../app/focus';
import type { OutlineFile, Place, Route, TimelineStop } from '../contracts';
import { centreSize, darkRanges, hiddenPlaces, isMainStop, routePieces, stopLabel, tripDeparture, type Tone } from './data';
import { pointAtDist, sliceByDist } from './geometry';
import { placeLabels, type Box, type LabelItem, type Placement } from './labels';
import { countryBBox } from './outline';
import { atLeast, fitView, pathData, project, type View } from './projection';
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
  /** Overlays on the map (legend, note), in px: labels keep clear of them. */
  obstacles: readonly Box[];
  /** Room the overlays take at the top and bottom, kept clear when fitting a route. */
  insetTop: number;
  insetBottom: number;
  fontsReady: boolean;
}

type Weight = 400 | 500 | 600;
export type MarkKind = 'end' | 'stop' | 'place';

interface Mark {
  item: LabelItem;
  kind: MarkKind;
  text: string;
  size: number;
  weight: Weight;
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

/**
 * Label priority: the trip's ends, the capital, the aimag centres the trip
 * passes (by size), its passes (in order), then the other aimag centres by size.
 */
export function labelPriority(kind: MarkKind, place: { kind: string; name: string } | null | undefined, order: number): number {
  if (kind === 'end') return 1000 - order;
  if (place?.kind === 'capital') return 900;
  const size = centreSize(place);
  if (kind === 'stop') return size >= 0 ? 700 + size : 600 - Math.min(order, 99);
  return 100 + size;
}

/** Labels keep this far from the map's left and right, and top and bottom edges, px. */
const EDGE_X = 8;
const EDGE_Y = 4;
/** Half the length of the bar across each end of a pointed-at stretch, px. */
const TICK_HALF = 13;
/** A pointed-at stretch shorter than this on screen is marked as a point, px. */
const MIN_STRETCH_PX = 24;

const round1 = (v: number) => Math.round(v * 10) / 10;

/** Bars across the route at the given distances (the ends of a pointed-at stretch), as path data. */
function tickPath(route: Route, view: View, at: readonly number[]): string {
  const total = route.cumDistM[route.cumDistM.length - 1] ?? 0;
  // About 4 px of route either side gives the direction.
  const lat = route.bbox[1];
  const mPerPx = (111_320 * Math.cos((lat * Math.PI) / 180)) / view.k;
  const step = Math.max(10, 4 * mPerPx);
  let d = '';
  for (const m of at) {
    const [x0, y0] = project(view, ...pointAtDist(route, Math.max(0, m - step)));
    const [x1, y1] = project(view, ...pointAtDist(route, Math.min(total, m + step)));
    const len = Math.hypot(x1 - x0, y1 - y0);
    if (len < 1e-6) continue;
    const [nx, ny] = [-(y1 - y0) / len, (x1 - x0) / len];
    const [x, y] = project(view, ...pointAtDist(route, m));
    d += `M${round1(x - nx * TICK_HALF)} ${round1(y - ny * TICK_HALF)}L${round1(x + nx * TICK_HALF)} ${round1(y + ny * TICK_HALF)}`;
  }
  return d;
}

/** Outer radii of the marks (circle plus outline), px. */
const R_END = 7;
const R_STOP = 4.5;
const R_DOT = 3;

const TONE_CLASS: Record<Tone, string> = { none: '', cold: ' ov__route--cold', caution: ' ov__route--caution', severe: ' ov__route--severe' };

/** The route as a pixel polyline [x0, y0, x1, y1, …], points closer than 3 px dropped, for labels to keep off. */
function routePixels(route: Route, view: View): number[] {
  const c = route.coords;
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

/** A time label measured as if every digit were 0, so its box does not change with the departure. */
const steadyText = (s: string) => s.replace(/\d/g, '0');

interface End {
  lat: number;
  lon: number;
  label: string;
}

/** The trip's ends: from the route when there is one, else as chosen. */
function tripEnds(trip: MapTrip | null, from: MapEnd | null, to: MapEnd | null): End[] {
  if (!trip) return [from, to].filter((e): e is MapEnd => !!e);
  const c = trip.route.coords;
  const n = c.length / 2;
  if (n === 0) return [];
  const start = trip.stops.find((s) => s.kind === 'start');
  const end = trip.stops.find((s) => s.kind === 'end');
  return [
    { lon: c[0], lat: c[1], label: start ? stopLabel(start, start.eta) : (from?.label ?? '') },
    { lon: c[2 * n - 2], lat: c[2 * n - 1], label: end ? stopLabel(end, start?.eta) : (to?.label ?? '') },
  ];
}

export function Overview(props: Props) {
  const { outline, places, from, to, trip, width, height, obstacles, insetTop, insetBottom, fontsReady } = props;
  const route = trip?.route ?? null;
  const spans = trip?.spans;
  const stops = trip?.stops;

  // The view follows the size and the route, never the plan. A long route spans
  // about four fifths of the width: the end labels grow inward (towardOrder).
  const view: View = useMemo(() => {
    if (route) {
      const side = Math.max(28, Math.round(width * 0.1));
      return fitView(atLeast(route.bbox, 1.6), width, height, {
        top: insetTop + 24,
        bottom: insetBottom + 20,
        left: side,
        right: side,
      });
    }
    const pad = Math.max(12, Math.round(Math.min(width, height) * 0.04));
    return fitView(countryBBox(outline), width, height, { top: pad, right: pad, bottom: pad, left: pad });
  }, [route, outline, width, height, insetTop, insetBottom]);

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

  const routePx = useMemo(() => (route ? routePixels(route, view) : null), [route, view]);

  // Desktop: the point or stretch the results column points at, drawn as on the detail map:
  // a wash in the focus colour with a bar across each end, or a ring.
  const focus = useRouteFocus();
  const linked = !!focus && typeof matchMedia === 'function' && matchMedia(LINKED_QUERY).matches;
  const focusMark = useMemo(() => {
    if (!route || !focus || !linked) return null;
    const total = route.cumDistM[route.cumDistM.length - 1] ?? 0;
    const a = Math.max(0, Math.min(total, focus.fromM));
    if (focus.toM !== undefined && focus.toM - a > 1) {
      const b = Math.min(total, focus.toM);
      const [ax, ay] = project(view, ...pointAtDist(route, a));
      const [bx, by] = project(view, ...pointAtDist(route, b));
      // Too short on screen for its two end bars to stand apart: a ring at its middle.
      if (Math.hypot(ax - bx, ay - by) < MIN_STRETCH_PX) {
        const [x, y] = project(view, ...pointAtDist(route, (a + b) / 2));
        return { x, y };
      }
      return { band: pathData(view, [sliceByDist(route, a, b)], false), ticks: tickPath(route, view, [a, b]) };
    }
    const [x, y] = project(view, ...pointAtDist(route, a));
    return { x, y };
  }, [route, focus, linked, view]);

  const lines = useMemo(() => {
    if (!route) return null;
    const total = route.cumDistM[route.cumDistM.length - 1] ?? 0;
    const line = (a: number, b: number) => pathData(view, [sliceByDist(route, a, b)], false);
    const sp = spans ?? [];
    return {
      casing: line(0, total),
      dark: darkRanges(sp).map((d) => line(d.fromM, d.toM)),
      pieces: routePieces(route, sp).map((p) => ({ d: line(p.fromM, p.toM), surface: p.surface, tone: p.tone })),
    };
  }, [route, spans, view]);

  // What to mark and name. Cheap: a projection and a text measure per mark.
  const marks = useMemo(() => {
    const out: Mark[] = [];
    const inView = (x: number, y: number) => x >= 0 && y >= 0 && x <= width && y <= height;
    const sz = (n: number) => (width < 340 ? n - 1 : width < 480 ? n : width < 900 ? n + 1 : n + 2);
    const add = (kind: MarkKind, id: string, x: number, y: number, r: number, text: string, size: number, weight: Weight, priority: number, must = kind === 'end') => {
      const w = text ? Math.ceil(textWidth(steadyText(text), size, weight)) + 2 : 0;
      const h = text ? Math.ceil(size * 1.25) : 0;
      out.push({ item: { id, x, y, r, w, h, priority, must, trip: kind !== 'place' }, kind, text, size, weight });
    };

    const ends = tripEnds(trip, from, to);
    const at = ends.map((e) => project(view, e.lon, e.lat));
    if (ends.length === 2 && Math.hypot(at[0][0] - at[1][0], at[0][1] - at[1][1]) < 2 * R_END) {
      // Both ends on one spot (the same place twice, or two places this close at this scale): one mark, one name.
      const [a, b] = ends;
      const label = a.label === b.label ? a.label : `${a.label} → ${b.label}`;
      add('end', 'end0', at[0][0], at[0][1], R_END, label, sz(13), 600, labelPriority('end', null, 0));
    } else {
      ends.forEach((e, i) => add('end', `end${i}`, at[i][0], at[i][1], R_END, e.label, sz(13), 600, labelPriority('end', null, i)));
      // With a route, each end's label grows towards the middle of the route, never past its end.
      if (route && at.length === 2) {
        const [x0, y0, x1, y1] = [Math.min(at[0][0], at[1][0]), Math.min(at[0][1], at[1][1]), Math.max(at[0][0], at[1][0]), Math.max(at[0][1], at[1][1])];
        const [cx, cy] = project(view, (route.bbox[0] + route.bbox[2]) / 2, (route.bbox[1] + route.bbox[3]) / 2);
        out.forEach((m, i) => {
          const [x, y] = at[i];
          const tx: -1 | 1 = x1 - x0 > 1 ? (x <= (x0 + x1) / 2 ? 1 : -1) : x <= cx ? 1 : -1;
          const ty: -1 | 1 = y1 - y0 > 1 ? (y <= (y0 + y1) / 2 ? 1 : -1) : y <= cy ? 1 : -1;
          m.item.toward = { x: tx, y: ty };
        });
      }
    }

    if (route && stops) {
      stops.forEach((s: TimelineStop, i) => {
        if (!isMainStop(s)) return;
        const [lon, lat] = pointAtDist(route, s.distM);
        const [x, y] = project(view, lon, lat);
        if (!inView(x, y)) return;
        add('stop', `stop${i}`, x, y, R_STOP, stopLabel(s, tripDeparture(stops)), sz(11), 500, labelPriority('stop', s.place, i), s.place?.kind === 'capital');
      });
    }

    const hide = hiddenPlaces(ends, stops ?? []);
    for (const p of places ?? []) {
      if ((p.kind !== 'aimag' && p.kind !== 'capital') || hide(p)) continue;
      const [x, y] = project(view, p.lon, p.lat);
      if (!inView(x, y)) continue;
      const capital = p.kind === 'capital';
      add('place', p.id, x, y, R_DOT, p.name, sz(capital ? 12 : 11), capital ? 600 : 500, labelPriority('place', p, 0), capital);
    }
    return out;
    // fontsReady: measure again once the page font has loaded.
  }, [trip, route, stops, from, to, places, view, width, height, fontsReady]);

  // The layout depends only on the labels' geometry: a new departure (new times) keeps it.
  const layoutKey = useMemo(() => {
    const r1 = (v: number) => Math.round(v * 10) / 10;
    const parts = marks.map(({ item: m }) => `${m.id}:${r1(m.x)},${r1(m.y)},${m.r},${m.w},${m.h},${m.priority}`);
    parts.push(obstacles.map((o) => `${r1(o.x0)},${r1(o.y0)},${r1(o.x1)},${r1(o.y1)}`).join(';'));
    parts.push(`${width}x${height}`);
    return parts.join('|');
  }, [marks, obstacles, width, height]);

  const placement: Placement = useMemo(
    () =>
      placeLabels(
        marks.map((m) => m.item),
        // No label nearer the map's edge than this: one that touches it reads as cut.
        { x0: EDGE_X, y0: EDGE_Y, x1: width - EDGE_X, y1: height - EDGE_Y },
        obstacles,
        routePx ? [routePx] : [],
      ),
    // routePx follows the route and the view, both already in the marks' positions.
    [layoutKey, routePx],
  );

  const byId = new Map(marks.map((m) => [m.item.id, m]));
  const shown = marks.filter((m) => !placement.hidden.has(m.item.id));

  return (
    <svg class="ov" width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true" focusable="false">
      <rect class="ov__outside" width={width} height={height} />
      <path class="ov__land" d={base.country} />
      <path class="ov__lakes" d={base.lakes} />
      <path class="ov__aimags" d={base.aimags} />
      <path class="ov__road ov__road--primary" d={base.primary} />
      <path class="ov__road ov__road--trunk" d={base.trunk} />
      <path class="ov__border" d={base.country} />

      {lines && (
        <g class="ov__trip">
          {lines.dark.map((d, i) => (
            <path key={`d${i}`} class="ov__dark" d={d} />
          ))}
          {focusMark && 'band' in focusMark && <path class="ov__focus-band" d={focusMark.band} />}
          <path class="ov__casing" d={lines.casing} />
          {lines.pieces.map((p, i) => (
            <path key={`p${i}`} class={`ov__route ov__route--${p.surface}${TONE_CLASS[p.tone]}`} d={p.d} />
          ))}
          {focusMark && 'ticks' in focusMark && <path class="ov__focus-tick" d={focusMark.ticks} />}
        </g>
      )}

      {shown.map(({ item: m, kind }) =>
        kind === 'place' ? (
          <circle key={m.id} class="ov__dot" cx={m.x} cy={m.y} r={2.5} />
        ) : (
          <circle key={m.id} class={kind === 'end' ? 'ov__ring ov__ring--end' : 'ov__ring'} cx={m.x} cy={m.y} r={kind === 'end' ? 5.5 : 3.5} />
        ),
      )}
      {focusMark && 'x' in focusMark && (
        <g class="ov__focus">
          <circle class="ov__focus-halo" cx={focusMark.x} cy={focusMark.y} r={11} />
          <circle class="ov__focus-ring" cx={focusMark.x} cy={focusMark.y} r={11} />
        </g>
      )}
      {placement.labels.map((l) => {
        const m = byId.get(l.id);
        if (!m) return null;
        return (
          <text
            key={l.id}
            class={m.kind === 'end' ? 'ov__label ov__label--end' : m.kind === 'place' ? 'ov__label ov__label--place' : 'ov__label'}
            x={l.tx}
            y={l.box.y0 + m.size * 0.98}
            text-anchor={l.anchor}
            style={{ fontSize: `${m.size}px`, fontWeight: m.weight }}
          >
            {m.text}
          </text>
        );
      })}
    </svg>
  );
}
