/**
 * Label placement for the SVG overview, where 21 aimag centres, the capital
 * and the trip's marks share a 360 px wide picture of the country.
 *
 * One greedy pass in priority order, cheap enough to run on every layout:
 *
 * - A mark that would sit on a more important one is not drawn at all
 *   (Зуунмод is 3 px from Улаанбаатар on a phone): two touching dots read as
 *   one blob, not as two places.
 * - Each label tries twelve positions touching its own mark: east, west, the
 *   diagonals, and above or below (centred, or with one end at the mark). A
 *   trip end's label tries first the positions that grow towards the middle
 *   of the route (towardOrder), so it never needs room beyond the end.
 *   There are no leader lines: a label is read as belonging to the nearest
 *   dot, so it must touch its own.
 * - A position is taken only if the label stays inside the map, clear of the
 *   overlays, the route and every label already placed, and is clearly nearer
 *   its own mark than any other one (for a trip mark's label, any other trip
 *   mark; it only keeps off place dots). Of those, it takes the one that leaves
 *   the most room to the labels still to come (a one-step look-ahead). A
 *   label with no such position is dropped; its mark stays.
 * - Labels marked `must` (the trip's ends, the capital) never drop: when no
 *   clean position exists they may sit near a lesser dot, then over one (that
 *   dot is hidden), and as a last resort across the route.
 */

import { sortedCopy } from '../ui/sort';

export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface LabelItem {
  id: string;
  /** Mark centre, px. */
  x: number;
  y: number;
  /** Mark radius including its outline, px: labels keep clear of it. */
  r: number;
  /** Text box size, px; 0 × 0 for a mark without a label. */
  w: number;
  h: number;
  /** Higher is placed first and dropped last; ties keep input order. */
  priority: number;
  /** Always labelled (the trip's ends, the capital). */
  must?: boolean;
  /**
   * A trip mark (a ring on the route, its label with a time): it cannot be
   * taken for a plain place dot, so its label needs clear room only from
   * other trip marks; a place dot it merely must not cover.
   */
  trip?: boolean;
  /**
   * The way the label should grow (a trip end: towards the middle of the
   * route): positions on that side come first, those reaching the other way
   * last (towardOrder).
   */
  toward?: { x: -1 | 1; y: -1 | 1 };
}

export interface PlacedLabel {
  id: string;
  box: Box;
  /** Text anchor for SVG and the x it applies to. */
  anchor: 'start' | 'middle' | 'end';
  tx: number;
}

export interface Placement {
  labels: PlacedLabel[];
  /** Marks not to draw: they sit on, or under the label of, a more important mark. */
  hidden: Set<string>;
}

/** Gap between a mark's edge and its label's box, px. */
const GAP = 2;
/** Space kept between two label boxes, px. */
const MARGIN = 1.5;
/** Room between two marks' edges below which the lesser one is not drawn, px. */
const DOT_ROOM = 2;
/** How much nearer its own mark than any other a label must be, px (box to mark edge). */
const CLEAR = 3;
/** Room kept between a label and the route's centre line, px: half the casing and a little. */
const ROUTE_PAD = 4;
/** Cost of each step down the order of preferred directions. */
const DIR_COST = 0.04;
/** Cost of taking all of a later label's room without leaving it none (leaving none costs 1). */
const LOOKAHEAD = 0.25;

/**
 * A position around the mark: `ax`, `ay` the side (−1, 0, 1); `al` for a
 * label above or below, which end of it is at the mark (−1 its start, 1 its
 * end, 0 centred).
 */
export type Dir = { ax: -1 | 0 | 1; ay: -1 | 0 | 1; al?: -1 | 1 };
/** Preference order: beside, then the diagonals, then above and below. */
const DIRS: Dir[] = [
  { ax: 1, ay: 0 },
  { ax: -1, ay: 0 },
  { ax: 1, ay: -1 },
  { ax: 1, ay: 1 },
  { ax: -1, ay: -1 },
  { ax: -1, ay: 1 },
  { ax: 0, ay: -1 },
  { ax: 0, ay: 1 },
  { ax: 0, ay: -1, al: -1 },
  { ax: 0, ay: 1, al: -1 },
  { ax: 0, ay: -1, al: 1 },
  { ax: 0, ay: 1, al: 1 },
];
const DIAG = Math.SQRT1_2;

/**
 * The twelve positions for a label that should grow towards (x, y): beside
 * on that side, then above or below with the label's near end at the mark
 * (the text running that way), the diagonals on that side, centred above or
 * below, and only then the positions that reach the other way.
 */
export function towardOrder(x: -1 | 1, y: -1 | 1): Dir[] {
  const al: -1 | 1 = x > 0 ? -1 : 1;
  return [
    { ax: x, ay: 0 },
    { ax: 0, ay: y, al },
    { ax: 0, ay: -y as -1 | 1, al },
    { ax: x, ay: y },
    { ax: x, ay: -y as -1 | 1 },
    { ax: 0, ay: y },
    { ax: 0, ay: -y as -1 | 1 },
    { ax: -x as -1 | 1, ay: 0 },
    { ax: -x as -1 | 1, ay: y },
    { ax: -x as -1 | 1, ay: -y as -1 | 1 },
    { ax: 0, ay: y, al: -al as -1 | 1 },
    { ax: 0, ay: -y as -1 | 1, al: -al as -1 | 1 },
  ];
}

export function overlaps(a: Box, b: Box, m = 0): boolean {
  return a.x0 < b.x1 + m && b.x0 < a.x1 + m && a.y0 < b.y1 + m && b.y0 < a.y1 + m;
}

function inside(a: Box, area: Box): boolean {
  return a.x0 >= area.x0 && a.y0 >= area.y0 && a.x1 <= area.x1 && a.y1 <= area.y1;
}

/** Distance from a point to a box (0 inside it). */
export function distToBox(x: number, y: number, b: Box): number {
  const dx = Math.max(b.x0 - x, 0, x - b.x1);
  const dy = Math.max(b.y0 - y, 0, y - b.y1);
  return Math.hypot(dx, dy);
}

/** Whether segment p→q passes through box b (Liang–Barsky). */
export function segmentHitsBox(px: number, py: number, qx: number, qy: number, b: Box): boolean {
  let t0 = 0;
  let t1 = 1;
  const dx = qx - px;
  const dy = qy - py;
  const clip = (p: number, q: number) => {
    if (p === 0) return q >= 0;
    const t = q / p;
    if (p < 0) {
      if (t > t1) return false;
      if (t > t0) t0 = t;
    } else {
      if (t < t0) return false;
      if (t < t1) t1 = t;
    }
    return true;
  };
  return clip(-dx, px - b.x0) && clip(dx, b.x1 - px) && clip(-dy, py - b.y0) && clip(dy, b.y1 - py) && t0 < t1;
}

/** Whether a polyline ([x0, y0, x1, y1, …], px) passes through box b. */
export function polylineHitsBox(line: ArrayLike<number>, b: Box): boolean {
  for (let k = 0; k + 3 < line.length; k += 2) {
    const px = line[k];
    const py = line[k + 1];
    const qx = line[k + 2];
    const qy = line[k + 3];
    if (Math.max(px, qx) < b.x0 || Math.min(px, qx) > b.x1 || Math.max(py, qy) < b.y0 || Math.min(py, qy) > b.y1) continue;
    if (segmentHitsBox(px, py, qx, qy, b)) return true;
  }
  return false;
}

/** The label's box in direction d, touching the mark. */
function candidate(it: LabelItem, d: Dir): PlacedLabel {
  const reach = it.r + GAP;
  const diag = d.ax !== 0 && d.ay !== 0;
  const ox = it.x + d.ax * (diag ? reach * DIAG : reach);
  const oy = it.y + d.ay * (diag ? reach * DIAG : reach);
  // Above or below with one end at the mark: that end lines up with the mark's edge.
  const x0 =
    d.ax > 0 ? ox : d.ax < 0 ? ox - it.w : d.al === -1 ? it.x - it.r : d.al === 1 ? it.x + it.r - it.w : ox - it.w / 2;
  const y0 = d.ay > 0 ? oy : d.ay < 0 ? oy - it.h : oy - it.h / 2;
  const box = { x0, y0, x1: x0 + it.w, y1: y0 + it.h };
  const anchor = d.ax > 0 || d.al === -1 ? 'start' : d.ax < 0 || d.al === 1 ? 'end' : 'middle';
  const tx = anchor === 'start' ? box.x0 : anchor === 'end' ? box.x1 : (box.x0 + box.x1) / 2;
  return { id: it.id, box, anchor, tx };
}

/**
 * Places labels inside `area`, clear of `obstacles` (overlays), of the
 * `avoid` lines (the route) and of every mark. Labels come back in priority
 * order; `hidden` lists the marks not to draw.
 */
export function placeLabels(
  items: readonly LabelItem[],
  area: Box,
  obstacles: readonly Box[] = [],
  avoid: readonly ArrayLike<number>[] = [],
  avoidPad = ROUTE_PAD,
): Placement {
  const order = sortedCopy([...items.keys()], (a, b) => items[b].priority - items[a].priority || a - b).map((i) => items[i]);
  const hidden = new Set<string>();

  // Marks first: one that touches a more important mark is not drawn.
  const kept: LabelItem[] = [];
  for (const it of order) {
    if (kept.some((k) => Math.hypot(k.x - it.x, k.y - it.y) < k.r + it.r + DOT_ROOM)) hidden.add(it.id);
    else kept.push(it);
  }
  const labelled = kept.filter((it) => it.w > 0 && it.h > 0);

  const onRoute = (b: Box) => {
    if (!avoid.length) return false;
    const pad = { x0: b.x0 - avoidPad, y0: b.y0 - avoidPad, x1: b.x1 + avoidPad, y1: b.y1 + avoidPad };
    return avoid.some((line) => polylineHitsBox(line, pad));
  };
  /** Marks that stop this box: too near it to leave no doubt whose label it is. */
  const blockers = (it: LabelItem, b: Box) => {
    const clear = distToBox(it.x, it.y, b) - it.r + CLEAR;
    return kept.filter((k) => {
      if (k === it || hidden.has(k.id)) return false;
      const d = distToBox(k.x, k.y, b) - k.r;
      return d < MARGIN || (d < clear && (!it.trip || k.trip));
    });
  };
  /** Each label's positions inside the map and off the overlays, in order of preference. */
  const all = new Map<LabelItem, PlacedLabel[]>();
  for (const it of labelled) {
    all.set(
      it,
      (it.toward ? towardOrder(it.toward.x, it.toward.y) : DIRS)
        .map((d) => candidate(it, d))
        .filter((c) => inside(c.box, area) && !obstacles.some((o) => overlaps(c.box, o))),
    );
  }
  /** …and of those, the clean ones: off the route, unmistakably its own mark's. Again after a mark is hidden. */
  let clean = new Map<LabelItem, PlacedLabel[]>();
  const findClean = () => {
    clean = new Map(labelled.map((it) => [it, all.get(it)!.filter((c) => !onRoute(c.box) && blockers(it, c.box).length === 0)]));
  };
  findClean();

  const placed: PlacedLabel[] = [];
  const free = (c: PlacedLabel) => !placed.some((p) => overlaps(c.box, p.box, MARGIN));

  labelled.forEach((it, n) => {
    if (hidden.has(it.id)) return;
    const options = clean.get(it)!.filter(free);
    let pick: PlacedLabel | undefined;
    if (options.length > 1) {
      // Look ahead: of the clean positions, the one that takes least room from the labels still to come.
      const later = labelled.slice(n + 1).filter((j) => !hidden.has(j.id)).map((j) => clean.get(j)!.filter(free));
      let best = Infinity;
      options.forEach((c, k) => {
        let cost = k * DIR_COST;
        for (const opts of later) {
          if (!opts.length) continue;
          const taken = opts.reduce((t, o) => t + (overlaps(c.box, o.box, MARGIN) ? 1 : 0), 0);
          cost += taken === opts.length ? 1 : (LOOKAHEAD * taken) / opts.length;
        }
        if (cost < best - 1e-9) {
          best = cost;
          pick = c;
        }
      });
    } else {
      pick = options[0];
    }
    if (!pick && it.must) {
      // Always named. A must label is set apart by its type (a ring, bold), so a
      // lesser dot near it is tolerated; one under it is hidden. The route comes last.
      const cands = all.get(it)!.filter(free);
      const lesser = (k: LabelItem) => k.priority < it.priority && !k.must;
      const under = (c: PlacedLabel) => blockers(it, c.box).filter((k) => distToBox(k.x, k.y, c.box) - k.r < MARGIN);
      const near = (c: PlacedLabel) => blockers(it, c.box).every(lesser) && under(c).length === 0;
      const over = (c: PlacedLabel) => blockers(it, c.box).every(lesser);
      /** Of the positions that cover lesser dots, the one that covers the fewest and least important. */
      const leastOver = (cs: PlacedLabel[]) => {
        let best: PlacedLabel | undefined;
        let bestCost = Infinity;
        for (const c of cs) {
          if (!over(c)) continue;
          const cost = under(c).reduce((t, k) => t + 1000 + k.priority, 0);
          if (cost < bestCost) {
            bestCost = cost;
            best = c;
          }
        }
        return best;
      };
      pick =
        cands.find((c) => !onRoute(c.box) && near(c)) ??
        leastOver(cands.filter((c) => !onRoute(c.box))) ??
        cands.find(near) ??
        leastOver(cands) ??
        cands[0];
      const gone = pick ? under(pick).filter(lesser) : [];
      for (const k of gone) hidden.add(k.id);
      if (gone.length) findClean();
    }
    if (pick) placed.push(pick);
  });
  return { labels: placed, hidden };
}
