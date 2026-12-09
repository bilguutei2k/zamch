/**
 * GeoJSON for the detail map's own sources, and the same facts for the SVG
 * map: place labels, the route split by surface and condition, darkness,
 * stops with their times, fuel stations.
 */

import type { AlongItem, FuelStation, HazardKind, HazardSpan, Place, Route, Surface, TimelineStop } from '../contracts';
import { conditionsLine } from '../features/planner/results/summary-logic';
import { surfacesPresent } from '../features/planner/results/marks';
import { etaText } from '../features/planner/results/when';
import { formatTime, hazardTone, SNAP_NOTE_M } from '../lib/format';
import { haversineM } from '../lib/geo';
import { sortedCopy } from '../ui/sort';
import { pointAtDist, sliceByDist, type LonLat } from './geometry';
import { mercY } from './projection';

interface Feature<G, P> {
  type: 'Feature';
  geometry: G;
  properties: P;
}
interface Point {
  type: 'Point';
  coordinates: LonLat;
}
interface LineString {
  type: 'LineString';
  coordinates: LonLat[];
}
export interface FeatureCollection<G, P> {
  type: 'FeatureCollection';
  features: Feature<G, P>[];
}

const collection = <G, P>(features: Feature<G, P>[]): FeatureCollection<G, P> => ({
  type: 'FeatureCollection',
  features,
});

export const EMPTY_COLLECTION: FeatureCollection<never, never> = collection([]);

const LABEL_KINDS = new Set(['capital', 'aimag', 'town', 'village']);

/**
 * Aimag centres from the most to the least populous, by the `population`
 * tag OpenStreetMap carries on each centre (Geofabrik extract of 2026-12-05;
 * places.json gives them all the same rank). It only decides which label
 * gives way when two cannot both be shown. Өлгий has no tag there and comes
 * last. (The same order the overview uses.)
 */
export const AIMAG_CENTRES_BY_SIZE = [
  'Эрдэнэт',
  'Дархан',
  'Чойбалсан',
  'Мөрөн',
  'Баянхонгор',
  'Ховд',
  'Арвайхээр',
  'Улаангом',
  'Цэцэрлэг',
  'Сайншанд',
  'Сүхбаатар',
  'Даланзадгад',
  'Чингис хот',
  'Улиастай',
  'Алтай',
  'Баруун-Урт',
  'Зуунмод',
  'Булган',
  'Мандалговь',
  'Чойр',
  'Өлгий',
];

/** 0…20, larger for a more populous aimag centre; −1 for any other place. */
export function centreSize(p: { readonly kind: string; readonly name: string } | null | undefined): number {
  if (p?.kind !== 'aimag') return -1;
  const i = AIMAG_CENTRES_BY_SIZE.indexOf(p.name);
  return i < 0 ? -1 : AIMAG_CENTRES_BY_SIZE.length - 1 - i;
}

/** A place's weight for label placement: its rank, aimag centres split by size. */
function labelRank(p: Place): number {
  return p.rank + Math.max(0, centreSize(p)) / 25;
}

/** What the layout (layout.ts) says about a mark at the current view: its label's place and text, or to leave it out. */
export interface FeatureHint {
  pos?: string;
  text?: string;
  drop?: boolean;
}

type PlaceProps = { name: string; kind: string; rank: number; pos?: string; drop?: boolean };

/** Settlements for map labels: capital, aimag centres, towns, villages; with the layout's hints by place id. */
export function placeFeatures(
  places: readonly Place[],
  hide?: (p: Place) => boolean,
  hints?: ReadonlyMap<string, FeatureHint>,
): FeatureCollection<Point, PlaceProps> {
  const out: Feature<Point, PlaceProps>[] = [];
  for (const p of places) {
    if (!LABEL_KINDS.has(p.kind) || hide?.(p)) continue;
    const props: PlaceProps = { name: p.name, kind: p.kind, rank: labelRank(p) };
    const h = hints?.get(p.id);
    if (h?.pos) props.pos = h.pos;
    if (h?.drop) props.drop = true;
    out.push({ type: 'Feature', geometry: { type: 'Point', coordinates: [p.lon, p.lat] }, properties: props });
  }
  return collection(out);
}

/** A place label this close to a trip end gives way to the end's own label. */
export const NEAR_END_M = 3000;

/**
 * Places whose ordinary label would repeat a trip label: anything within
 * 3 km of either end («Мөрөн» next to «Мөрөн орчим»), and every place the
 * trip passes as a stop (the stop is labelled with its time instead).
 */
export function hiddenPlaces(
  ends: readonly { lat: number; lon: number }[],
  stops: readonly TimelineStop[] = [],
): (p: Place) => boolean {
  const ids = new Set<string>();
  for (const s of stops) if (s.place) ids.add(s.place.id);
  return (p) => ids.has(p.id) || ends.some((e) => haversineM(p.lat, p.lon, e.lat, e.lon) <= NEAR_END_M);
}

export function routeEnds(route: Route): { lat: number; lon: number }[] {
  const n = route.coords.length / 2;
  if (n === 0) return [];
  return [
    { lon: route.coords[0], lat: route.coords[1] },
    { lon: route.coords[2 * n - 2], lat: route.coords[2 * n - 1] },
  ];
}

export interface SurfaceRun {
  fromM: number;
  toM: number;
  surface: Surface;
}

/** The route as runs of one surface, in order. */
export function surfaceRuns(route: Route): SurfaceRun[] {
  const total = route.cumDistM[route.cumDistM.length - 1] ?? 0;
  if (route.segments.length === 0) return total > 0 ? [{ fromM: 0, toM: total, surface: 'unknown' }] : [];
  const out: SurfaceRun[] = [];
  for (const s of route.segments) {
    const fromM = route.cumDistM[s.startIdx];
    const toM = route.cumDistM[s.endIdx];
    const last = out[out.length - 1];
    if (last && last.surface === s.surface) last.toM = toM;
    else out.push({ fromM, toM, surface: s.surface });
  }
  return out;
}

export type Tone = 'none' | 'cold' | 'caution' | 'severe';
const TONE_RANK: Record<Tone, number> = { none: 0, cold: 1, caution: 2, severe: 3 };

export interface RoutePiece {
  fromM: number;
  toM: number;
  surface: Surface;
  /** The most serious weather condition on this stretch (darkness is drawn separately). */
  tone: Tone;
}

/**
 * The route cut wherever the surface or the worst weather condition changes,
 * so each stretch is drawn once: its line style from the surface, its colour
 * from the condition (ink where there is none).
 */
export function routePieces(route: Route, spans: readonly HazardSpan[]): RoutePiece[] {
  const runs = surfaceRuns(route);
  if (runs.length === 0) return [];
  const total = runs[runs.length - 1].toM;
  const weather = spans.filter((s) => s.kind !== 'dark' && s.toDistM > s.fromDistM);
  const cuts = new Set<number>([0, total]);
  for (const r of runs) cuts.add(r.fromM).add(r.toM);
  for (const s of weather) {
    cuts.add(Math.max(0, Math.min(total, s.fromDistM)));
    cuts.add(Math.max(0, Math.min(total, s.toDistM)));
  }
  const at = sortedCopy([...cuts], (a, b) => a - b);
  const out: RoutePiece[] = [];
  let ri = 0;
  for (let i = 0; i + 1 < at.length; i++) {
    const a = at[i];
    const b = at[i + 1];
    if (!(b - a > 0.5)) continue;
    const mid = (a + b) / 2;
    while (ri + 1 < runs.length && runs[ri].toM <= mid) ri++;
    const surface = runs[ri].surface;
    let tone: Tone = 'none';
    for (const s of weather) {
      if (s.fromDistM <= mid && mid <= s.toDistM) {
        const t = hazardTone(s.kind, s.severe) as Tone;
        if (TONE_RANK[t] > TONE_RANK[tone]) tone = t;
      }
    }
    const last = out[out.length - 1];
    if (last && last.surface === surface && last.tone === tone && Math.abs(last.toM - a) < 1) last.toM = b;
    else out.push({ fromM: a, toM: b, surface, tone });
  }
  return out;
}

/** Stretches driven in darkness. */
export function darkRanges(spans: readonly HazardSpan[]): { fromM: number; toM: number }[] {
  return spans.filter((s) => s.kind === 'dark' && s.toDistM > s.fromDistM).map((s) => ({ fromM: s.fromDistM, toM: s.toDistM }));
}

export function routeFeatures(
  route: Route,
  spans: readonly HazardSpan[],
): FeatureCollection<LineString, { surface: Surface; tone: Tone }> {
  return collection(
    routePieces(route, spans).map((p) => ({
      type: 'Feature' as const,
      geometry: { type: 'LineString' as const, coordinates: sliceByDist(route, p.fromM, p.toM) },
      properties: { surface: p.surface, tone: p.tone },
    })),
  );
}

export function darkFeatures(route: Route, spans: readonly HazardSpan[]): FeatureCollection<LineString, object> {
  return collection(
    darkRanges(spans).map((r) => ({
      type: 'Feature' as const,
      geometry: { type: 'LineString' as const, coordinates: sliceByDist(route, r.fromM, r.toM) },
      properties: {},
    })),
  );
}

/**
 * Stops named at any zoom: the capital and aimag centres. Towns and passes
 * are named from zoom 7, so the whole-route view carries the ends and the
 * aimag centres only.
 */
export function isMainStop(s: TimelineStop): boolean {
  return s.kind === 'place' && (s.place?.kind === 'capital' || s.place?.kind === 'aimag');
}

/** When the trip leaves: the start stop's time. */
export function tripDeparture(stops: readonly TimelineStop[]): number | undefined {
  return stops.find((s) => s.kind === 'start')?.eta;
}

/**
 * «Булган 11:20»: a stop's name and when the trip passes it (Ulaanbaatar
 * time); on another day than the departure, with its day, as everywhere in
 * the results: «Өлгий маргааш 04:30».
 */
export function stopLabel(s: TimelineStop, departure?: number): string {
  const when = departure === undefined ? formatTime(s.eta) : etaText(s.eta, departure, Math.floor(Date.now() / 1000));
  return `${s.label} ${when}`;
}

export type StopRole = 'end' | 'main' | 'stop';

/**
 * Where a mark's label should go first: `h`/`v` is the route's direction
 * there (horizontal or vertical on the map), `e`/`w` the side of the route
 * it is on. Labels go across the route (above or below a horizontal stretch,
 * beside a vertical one), towards the middle of the route rather than out of
 * the map. A trip end's label grows towards the middle of the route:
 * `end-<x><y>` names that direction (east or west, north or south), see
 * endPlace and style.ts tripAnchorOffsets.
 */
export type LabelPlace = 'he' | 'hw' | 've' | 'vw' | 'end-en' | 'end-es' | 'end-wn' | 'end-ws';

export interface StopMark {
  role: StopRole;
  lon: number;
  lat: number;
  label: string;
  /** Lower is more important (MapLibre symbol-sort-key). */
  sort: number;
  place: LabelPlace;
  /** Index of the stop in the trip's stops; −1 for an end without one. */
  stop: number;
}

/** Half the stretch of route, m, whose direction decides whether a label goes above or beside it. */
const ORIENT_HALF_M = 3000;

export function labelPlace(route: Route, distM: number, pointAt: (d: number) => LonLat): LabelPlace {
  const total = route.cumDistM[route.cumDistM.length - 1] ?? 0;
  const [ax, ay] = pointAt(Math.max(0, distM - ORIENT_HALF_M));
  const [bx, by] = pointAt(Math.min(total, distM + ORIENT_HALF_M));
  const [x, y] = pointAt(distM);
  const k = Math.cos((y * Math.PI) / 180);
  const horizontal = Math.abs((bx - ax) * k) >= Math.abs(by - ay);
  const mid = (route.bbox[0] + route.bbox[2]) / 2;
  return `${horizontal ? 'h' : 'v'}${x >= mid ? 'e' : 'w'}` as LabelPlace;
}

/** The direction from a trip end towards the middle of its route's box. */
export function endPlace(route: Route, lon: number, lat: number): LabelPlace {
  const [w, s, e, n] = route.bbox;
  const x = lon <= (w + e) / 2 ? 'e' : 'w';
  const y = lat >= (s + n) / 2 ? 's' : 'n';
  return `end-${x}${y}`;
}

/**
 * The trip's stops as marks on the route: both ends, then settlements and
 * passes on the way. The position is the place itself when it is on the
 * route's line, else the closest point of the route (the ETA's point).
 */
export function stopMarks(route: Route, stops: readonly TimelineStop[], pointAt: (d: number) => LonLat): StopMark[] {
  const n = route.coords.length / 2;
  if (n === 0) return [];
  const out: StopMark[] = [];
  const startAt = stops.findIndex((s) => s.kind === 'start');
  const endAt = stops.findIndex((s) => s.kind === 'end');
  const dep = tripDeparture(stops);
  out.push({
    role: 'end',
    lon: route.coords[0],
    lat: route.coords[1],
    label: startAt >= 0 ? stopLabel(stops[startAt], dep) : '',
    sort: 0,
    place: endPlace(route, route.coords[0], route.coords[1]),
    stop: startAt,
  });
  out.push({
    role: 'end',
    lon: route.coords[2 * n - 2],
    lat: route.coords[2 * n - 1],
    label: endAt >= 0 ? stopLabel(stops[endAt], dep) : '',
    sort: 0,
    place: endPlace(route, route.coords[2 * n - 2], route.coords[2 * n - 1]),
    stop: endAt,
  });
  for (const [i, s] of stops.entries()) {
    if (s.kind !== 'place' && s.kind !== 'pass') continue;
    const [lon, lat] = pointAt(s.distM);
    const main = isMainStop(s);
    out.push({
      role: main ? 'main' : 'stop',
      lon,
      lat,
      label: stopLabel(s, dep),
      // The more prominent place is placed first: the capital, aimag centres, towns, villages, passes.
      sort: 200 - Math.min(150, s.place ? labelRank(s.place) : 25),
      place: labelPlace(route, s.distM, pointAt),
      stop: i,
    });
  }
  return out;
}

/** The layout's key for a mark: 'end0' and 'end1' for the ends in order, else `stop${i}`. */
export function markKeys(marks: readonly StopMark[]): string[] {
  let ends = 0;
  return marks.map((m) => (m.role === 'end' ? `end${ends++}` : `stop${m.stop}`));
}

export function stopFeatures(
  marks: readonly StopMark[],
  hints?: ReadonlyMap<string, FeatureHint>,
): FeatureCollection<Point, Omit<StopMark, 'lon' | 'lat'> & { pos?: string; drop?: boolean }> {
  const keys = markKeys(marks);
  return collection(
    marks.map(({ lon, lat, ...props }, i) => {
      const h = hints?.get(keys[i]);
      const out: Omit<StopMark, 'lon' | 'lat'> & { pos?: string; drop?: boolean } = { ...props };
      if (h?.text !== undefined) out.label = h.text;
      if (h?.pos) out.pos = h.pos;
      if (h?.drop) out.drop = true;
      return { type: 'Feature' as const, geometry: { type: 'Point' as const, coordinates: [lon, lat] as LonLat }, properties: out };
    }),
  );
}

/** A no-break space before each «·», so a wrapped list never starts a line with the dot. */
export const keepDots = (text: string): string => text.replace(/ · /g, '\u00a0· ');

/**
 * What a tapped stop says on the map: «Хөтөл 09:39» and, when the forecast
 * reaches that moment, the timeline's own weather line
 * («−26° · үүлэрхэг · мэдрэгдэх нь −30° · салхигүй»), wrapping only after a dot.
 */
export function stopSummary(s: TimelineStop, departure?: number): { title: string; weather: string | null } {
  const c = s.conditions;
  return { title: stopLabel(s, departure), weather: c ? keepDots(conditionsLine(c)) : null };
}

/**
 * What the small rings on the detail map stand for (towns, villages and
 * passes on the way; the capital and aimag centres have larger, named
 * rings), for the legend: nothing when the trip has none.
 */
export function smallRings(stops: readonly TimelineStop[]): { settlement: boolean; pass: boolean } | null {
  let settlement = false;
  let pass = false;
  for (const s of stops) {
    if (s.kind === 'pass') pass = true;
    else if (s.kind === 'place' && !isMainStop(s)) settlement = true;
  }
  return settlement || pass ? { settlement, pass } : null;
}

export function fuelFeatures(fuel: readonly AlongItem<FuelStation>[]): FeatureCollection<Point, { name: string }> {
  return collection(
    fuel.map((f) => ({
      type: 'Feature' as const,
      geometry: { type: 'Point' as const, coordinates: [f.item.lon, f.item.lat] as LonLat },
      properties: { name: f.item.name ?? f.item.brand ?? '' },
    })),
  );
}

/* ------------------------------------------------------------------ */
/* What the map shows, for its legend                                  */
/* ------------------------------------------------------------------ */

export interface LegendFacts {
  surfaces: Surface[];
  dark: boolean;
  /** Weather kinds on the trip with whether any of their stretches is severe, in the trip strip's order. */
  hazards: { kind: HazardKind; severe: boolean }[];
}

const SURFACE_ORDER: Surface[] = ['paved', 'unpaved', 'unknown'];

/** The legend lists the surfaces the summary and the trip strip list (the same SURFACE_MIN_M rule). */
export function legendFacts(
  route: Pick<Route, 'surfaceM'>,
  spans: readonly HazardSpan[],
  order: readonly HazardKind[],
): LegendFacts {
  const present = new Set(surfacesPresent(route));
  const hazards: LegendFacts['hazards'] = [];
  for (const kind of order) {
    if (kind === 'dark') continue;
    const of = spans.filter((s) => s.kind === kind && s.toDistM > s.fromDistM);
    if (of.length) hazards.push({ kind, severe: of.some((s) => s.severe) });
  }
  return {
    surfaces: SURFACE_ORDER.filter((s) => present.has(s)),
    dark: spans.some((s) => s.kind === 'dark' && s.toDistM > s.fromDistM),
    hazards,
  };
}

/* ------------------------------------------------------------------ */
/* Where the road ends short of the chosen place                       */
/* ------------------------------------------------------------------ */

/** A chosen end of the trip (the planner's endpoint), as the map knows it. */
export interface PlaceAt {
  lat: number;
  lon: number;
}

/**
 * Dashed connectors from a route end to the chosen place, where the road
 * network ends more than SNAP_NOTE_M short of it (the summary says so in
 * words, src/lib/format.ts snapNote). An end is only joined when the place
 * given is the one this route was planned for: its distance from the route
 * end matches the route's own snap distance (it can lag while a new route is
 * on its way). Each connector is a line plus a point at the place.
 */
export function snapLinks(route: Route, from: PlaceAt | null, to: PlaceAt | null): FeatureCollection<LineString | Point, { end: 'from' | 'to' }> {
  const ends = routeEnds(route);
  const out: Feature<LineString | Point, { end: 'from' | 'to' }>[] = [];
  if (ends.length < 2) return collection(out);
  const pairs = [
    { end: 'from' as const, place: from, at: ends[0], snapM: route.snap.fromM },
    { end: 'to' as const, place: to, at: ends[1], snapM: route.snap.toM },
  ];
  for (const { end, place, at, snapM } of pairs) {
    if (!place || !(snapM > SNAP_NOTE_M)) continue;
    const d = haversineM(place.lat, place.lon, at.lat, at.lon);
    if (Math.abs(d - snapM) > Math.max(250, snapM * 0.1)) continue;
    const a: LonLat = end === 'from' ? [place.lon, place.lat] : [at.lon, at.lat];
    const b: LonLat = end === 'from' ? [at.lon, at.lat] : [place.lon, place.lat];
    out.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: [a, b] }, properties: { end } });
    out.push({ type: 'Feature', geometry: { type: 'Point', coordinates: [place.lon, place.lat] }, properties: { end } });
  }
  return collection(out);
}

/** The route's box grown to take in the points given (the places at the end of connectors). */
export function boxWith(bbox: Route['bbox'], points: readonly LonLat[]): Route['bbox'] {
  let [w, s, e, n] = bbox;
  for (const [lon, lat] of points) {
    w = Math.min(w, lon);
    e = Math.max(e, lon);
    s = Math.min(s, lat);
    n = Math.max(n, lat);
  }
  return [w, s, e, n];
}

/* ------------------------------------------------------------------ */
/* What the results column points at (desktop)                         */
/* ------------------------------------------------------------------ */

/** A point (fromM only) or a stretch of the route, in metres from its start. */
export interface Along {
  fromM: number;
  toM?: number;
}

/** Half the stretch of route, m, whose direction sets a focus tick's angle. */
const TICK_HALF_M = 400;

/**
 * The route's bearing at a distance along it, degrees clockwise from north
 * on the map (Web Mercator), from the points TICK_HALF_M either side.
 */
export function bearingAt(route: Route, distM: number): number {
  const total = route.cumDistM[route.cumDistM.length - 1] ?? 0;
  const [x0, y0] = pointAtDist(route, Math.max(0, distM - TICK_HALF_M));
  const [x1, y1] = pointAtDist(route, Math.min(total, distM + TICK_HALF_M));
  const dy = mercY(y1) - mercY(y0);
  const dx = x1 - x0;
  if (dx === 0 && dy === 0) return 0;
  return (Math.atan2(dx, dy) * 180) / Math.PI;
}

/**
 * The point or stretch as GeoJSON: a Point for a point (or a stretch too
 * short to see), a LineString for a stretch, with a Point at each end that
 * carries `tick`, the route's bearing there (a bar across the route).
 * Distances are clamped to the route.
 */
export function focusFeatures(route: Route, focus: Along | null): FeatureCollection<LineString | Point, { tick?: number }> {
  if (!focus || route.cumDistM.length === 0) return collection([]);
  const total = route.cumDistM[route.cumDistM.length - 1];
  const a = Math.max(0, Math.min(total, focus.fromM));
  const b = focus.toM === undefined ? a : Math.max(0, Math.min(total, focus.toM));
  if (Math.abs(b - a) < 50) {
    return collection([{ type: 'Feature', geometry: { type: 'Point', coordinates: pointAtDist(route, (a + b) / 2) }, properties: {} }]);
  }
  const [lo, hi] = a < b ? [a, b] : [b, a];
  const tick = (d: number): Feature<Point, { tick: number }> => ({
    type: 'Feature',
    geometry: { type: 'Point', coordinates: pointAtDist(route, d) },
    properties: { tick: Math.round(bearingAt(route, d) * 10) / 10 },
  });
  return collection<LineString | Point, { tick?: number }>([
    { type: 'Feature', geometry: { type: 'LineString', coordinates: sliceByDist(route, lo, hi) }, properties: {} },
    tick(lo),
    tick(hi),
  ]);
}
