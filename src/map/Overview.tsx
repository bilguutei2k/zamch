/**
 * The overview map: Mongolia drawn as SVG from data/outline.json, with no
 * tiles and no WebGL, so it costs one small precached file and works offline.
 * It is the map before a route exists (aimag centres, the trip's ends as soon
 * as they are chosen), and it carries the route itself whenever the detail
 * map is not available (offline, no WebGL, lost context, failed load) or not
 * loaded yet. Colours come from the --m-* custom properties (palette.ts).
 *
 * The view, the marks and their labels come from layout.ts, which the detail
 * map follows too: the same fit, the same rings, the same label positions,
 * sizes, weights and halos, so the swap to the detail map changes only the
 * picture under the route.
 *
 * Work is split by what it depends on, so that a new departure time (new
 * stop times, new conditions) only redraws the route's colours and the label
 * text: the outline follows the view; the label layout follows only the
 * labels' geometry (times are measured as «00:00»).
 */

import { useMemo } from 'preact/hooks';
import { LINKED_QUERY, useRouteFocus } from '../app/focus';
import type { OutlineFile, Place, Route } from '../contracts';
import { darkRanges, routePieces, snapLinks, type Tone } from './data';
import { FUEL_MINZOOM } from './fit';
import { pointAtDist, sliceByDist } from './geometry';
import type { Box } from './labels';
import { layoutMap, type LayoutMark } from './layout';
import { atZoom, CASING_WIDTH, DARK_WIDTH, FOCUS_WIDTH, MARK_SPECS, ROUTE_WIDTH } from './marks';
import { pathData, project, type View } from './projection';
import type { MapEnd, MapTrip } from './trip';

interface Props {
  outline: OutlineFile;
  places: readonly Place[] | null;
  from: MapEnd | null;
  to: MapEnd | null;
  /** Drawn when given. */
  trip: MapTrip | null;
  /** The view (layout.ts tripView or homeView), the same the detail map fits. */
  view: View;
  zoom: number;
  width: number;
  height: number;
  /** Overlays on the map (the note, the dock), in px: labels keep clear of them. */
  obstacles: readonly Box[];
  /** The zoom buttons' column at the top right, px: kept free for the detail map's buttons. */
  controls: number;
  fontsReady: boolean;
}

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

const TONE_CLASS: Record<Tone, string> = { none: '', cold: ' ov__route--cold', caution: ' ov__route--caution', severe: ' ov__route--severe' };

const LABEL_CLASS: Record<LayoutMark['kind'], string> = {
  end: 'ov__label ov__label--end',
  main: 'ov__label ov__label--main',
  stop: 'ov__label ov__label--stop',
  place: 'ov__label ov__label--place',
};

/** A ring as the detail map draws it: a paper disc with the ink stroke outside its radius. */
function Ring({ m }: { m: LayoutMark }) {
  const stroke = MARK_SPECS[m.kind === 'place' ? 'stop' : m.kind].stroke;
  return <circle class={`ov__ring ov__ring--${m.kind}`} cx={m.x} cy={m.y} r={m.r - stroke / 2} style={{ strokeWidth: stroke }} />;
}

export function Overview(props: Props) {
  const { outline, places, from, to, trip, view, zoom, width, height, obstacles, controls, fontsReady } = props;
  const route = trip?.route ?? null;
  const spans = trip?.spans;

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

  // A chosen place the road does not reach: a dashed connector to the route's end and a small ring.
  const snap = useMemo(() => {
    if (!route) return [];
    return snapLinks(route, from, to).features.map((f) =>
      f.geometry.type === 'LineString'
        ? { d: pathData(view, [f.geometry.coordinates], false) }
        : { at: project(view, f.geometry.coordinates[0], f.geometry.coordinates[1]) },
    );
  }, [route, from, to, view]);

  // Fuel stations from the zoom the detail map draws them at.
  const fuel = useMemo(
    () =>
      trip && zoom >= FUEL_MINZOOM
        ? trip.fuel
            .map((f) => project(view, f.item.lon, f.item.lat))
            .filter(([x, y]) => x >= -8 && y >= -8 && x <= width + 8 && y <= height + 8)
        : [],
    [trip, zoom, view, width, height],
  );

  // The marks and their labels. Times are measured as «00:00», so a new departure (new times)
  // gives the same boxes and the same placement.
  const layout = useMemo(
    () => layoutMap({ view, width, height, outline, places, trip, from, to, obstacles, controls }),
    // fontsReady: measure again once the page font has loaded.
    [view, width, height, outline, places, trip, from, to, obstacles, controls, fontsReady],
  );

  const shown = layout.marks.filter((m) => !m.hidden);
  const casingW = atZoom(CASING_WIDTH, zoom);
  const routeW = atZoom(ROUTE_WIDTH, zoom);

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
            <path key={`d${i}`} class="ov__dark" d={d} style={{ strokeWidth: atZoom(DARK_WIDTH, zoom) }} />
          ))}
          {focusMark && 'band' in focusMark && (
            <path class="ov__focus-band" d={focusMark.band} style={{ strokeWidth: atZoom(FOCUS_WIDTH, zoom) }} />
          )}
          <path class="ov__casing" d={lines.casing} style={{ strokeWidth: casingW }} />
          {snap.map((s, i) => (s.d ? <path key={`sc${i}`} class="ov__snap-casing" d={s.d} /> : null))}
          {snap.map((s, i) => (s.d ? <path key={`s${i}`} class="ov__snap" d={s.d} /> : null))}
          {fuel.map(([x, y], i) => (
            <g key={`f${i}`} class="ov__fuel">
              <rect class="ov__fuel-halo" x={x - 6} y={y - 6} width={12} height={12} />
              <rect class="ov__fuel-box" x={x - 3.25} y={y - 3.25} width={6.5} height={6.5} />
            </g>
          ))}
          {lines.pieces.map((p, i) => (
            <path
              key={`p${i}`}
              class={`ov__route ov__route--${p.surface}${TONE_CLASS[p.tone]}`}
              d={p.d}
              style={{
                strokeWidth: routeW,
                strokeDasharray: p.surface === 'unpaved' ? `${2.2 * routeW} ${1.4 * routeW}` : p.surface === 'unknown' ? `0 ${1.8 * routeW}` : undefined,
              }}
            />
          ))}
          {focusMark && 'ticks' in focusMark && <path class="ov__focus-tick" d={focusMark.ticks} />}
          {snap.map((s, i) => (s.at ? <circle key={`sp${i}`} class="ov__snap-place" cx={s.at[0]} cy={s.at[1]} r={3.75} /> : null))}
        </g>
      )}

      {shown.map((m) =>
        m.kind === 'place' ? (
          <circle key={m.id} class="ov__dot" cx={m.x} cy={m.y} r={m.placeKind === 'village' ? 2.4 : 3} />
        ) : (
          <Ring key={m.id} m={m} />
        ),
      )}
      {focusMark && 'x' in focusMark && (
        <g class="ov__focus">
          <circle class="ov__focus-halo" cx={focusMark.x} cy={focusMark.y} r={11} />
          <circle class="ov__focus-ring" cx={focusMark.x} cy={focusMark.y} r={11} />
        </g>
      )}
      {shown.map((m) => {
        const l = m.label;
        if (!l) return null;
        const text = m.texts[l.variant];
        return (
          <text
            key={m.id}
            class={`${LABEL_CLASS[m.kind]}${m.placeKind === 'town' || m.placeKind === 'village' ? ' ov__label--minor' : ''}`}
            x={l.tx}
            y={l.box.y0 + m.size * 0.95}
            text-anchor={l.anchor}
            style={{ fontSize: `${m.size}px`, fontWeight: m.weight }}
          >
            {text}
          </text>
        );
      })}
    </svg>
  );
}
