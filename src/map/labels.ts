/**
 * Label placement for the SVG overview, where 21 aimag centres, the capital
 * and the trip's marks share a 360 px wide picture of the country.
 *
 * One greedy pass in priority order, cheap enough to run on every layout:
 *
 * - A mark that would sit on a more important one is not drawn at all
 *   (Зуунмод is 3 px from Улаанбаатар on a phone): two touching dots read as
 *   one blob, not as two places.
 * - Each label tries the positions around its own mark that the detail map
 *   tries (marks.ts PosKey, at the same offsets): east, west, the diagonals,
 *   and above or below (centred, or with one end at the mark). A trip end's
 *   label tries first the positions that grow towards the middle of the
 *   route (towardOrder), so it never needs room beyond the end. There are no
 *   leader lines: a label is read as belonging to the nearest dot, so it
 *   must sit by its own.
 * - A label with no clean position tries its shorter texts (a stop's name
 *   without its time). A mark that goes with its label (`dropMark`: a stop
 *   on the route, a place dot) is not drawn when no text fits: a ring or dot
 *   without a name would be read as someone else's.
 * - A position is taken only if the label stays inside the map, clear of the
 *   overlays, the route and every label already placed, and is clearly nearer
 *   its own mark than any other one (for a trip mark's label, any other trip
 *   mark; it only keeps off place dots). Of those, it takes the one that leaves
 *   the most room to the labels still to come (a one-step look-ahead). A
 *   label with no such position is dropped; its mark stays unless it goes
 *   with its label.
 * - Labels marked `must` (the trip's ends, the capital) never drop: when no
 *   clean position exists they may sit near a lesser dot, then over one (that
 *   dot is hidden), and as a last resort across the route.
 */

import { sortedCopy } from '../ui/sort';
import type { PosKey } from './marks';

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
  /** Shorter texts to try, in order, when the label finds no clean position. */
  alts?: readonly { w: number; h: number }[];
  /** Higher is placed first and dropped last; ties keep input order. */
  priority: number;
  /** Always labelled (the trip's ends, the capital). */
  must?: boolean;
  /** The mark is not drawn when its label is not (a stop on the route, a place dot). */
  dropMark?: boolean;
  /** The label must lie inside the placement's region (the country, for place names). */
  keepIn?: boolean;
  /** Room kept around the label's box, px (MapLibre's text-padding; default half of MARGIN). */
  pad?: number;
  /**
   * Half the side of the square the mark blocks for labels and other marks,
   * px (MapLibre collides a ring or a dot icon as a square; default `r`).
   */
  square?: number;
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
  /** The positions to try, in order (instead of the default or `toward` order). */
  order?: readonly PosKey[];
  /** The label's distance from the mark's centre, px (default: the mark's edge and a small gap). */
  offsets?: { beside: number; across: number; diag: number; align: number };
}

export interface PlacedLabel {
  id: string;
  box: Box;
  /** Text anchor for SVG and the x it applies to. */
  anchor: 'start' | 'middle' | 'end';
  tx: number;
  /** The position taken, as the detail map names it. */
  pos: PosKey;
  /** Which text: 0 the label itself, 1… its `alts`. */
  variant: number;
}

export interface Placement {
  labels: PlacedLabel[];
  /** Marks not to draw: they sit on, or under the label of, a more important mark, or went with their label. */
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
/** Up to this many labels (a map of places only), each place for the first label is tried and the fullest map kept. */
const RETRY_MAX = 40;

/** Preference order: beside, then the diagonals, then above and below. */
const DIRS: readonly PosKey[] = ['east', 'west', 'ne', 'se', 'nw', 'sw', 'above', 'below', 'aboveE', 'belowE', 'aboveW', 'belowW'];
const DIAG = Math.SQRT1_2;

/** The diagonal position on the (dx, dy) side. */
const diag = (dx: number, dy: number) => `${dy > 0 ? 's' : 'n'}${dx > 0 ? 'e' : 'w'}` as PosKey;

/**
 * The twelve positions for a label that should grow towards (x, y): beside
 * on that side, then above or below with the label's near end at the mark
 * (the text running that way), the diagonals on that side, centred above or
 * below, and only then the positions that reach the other way.
 */
export function towardOrder(x: -1 | 1, y: -1 | 1): PosKey[] {
  const E = x > 0;
  const near = y > 0 ? 'below' : 'above';
  const far = y > 0 ? 'above' : 'below';
  const into = E ? 'E' : 'W';
  const out = E ? 'W' : 'E';
  return [
    E ? 'east' : 'west',
    `${near}${into}` as PosKey,
    `${far}${into}` as PosKey,
    diag(x, y),
    diag(x, -y),
    near,
    far,
    E ? 'west' : 'east',
    diag(-x, y),
    diag(-x, -y),
    `${near}${out}` as PosKey,
    `${far}${out}` as PosKey,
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

/** Whether a polyline ([x0, y0, x1, y1, …], px; a NaN pair breaks it) passes through box b. */
export function polylineHitsBox(line: ArrayLike<number>, b: Box): boolean {
  for (let k = 0; k + 3 < line.length; k += 2) {
    const px = line[k];
    const py = line[k + 1];
    const qx = line[k + 2];
    const qy = line[k + 3];
    if (Number.isNaN(px) || Number.isNaN(qx)) continue;
    if (Math.max(px, qx) < b.x0 || Math.min(px, qx) > b.x1 || Math.max(py, qy) < b.y0 || Math.min(py, qy) > b.y1) continue;
    if (segmentHitsBox(px, py, qx, qy, b)) return true;
  }
  return false;
}

type Size = { w: number; h: number };

/** A position's label box, beside its mark at the item's offsets. */
function candidate(it: LabelItem, pos: PosKey, { w, h }: Size, variant: number): PlacedLabel & { hit?: boolean } {
  const reach = it.r + GAP;
  const o = it.offsets ?? { beside: reach, across: reach, diag: reach * DIAG, align: it.r };
  const { x, y } = it;
  let x0: number;
  let y0: number;
  switch (pos) {
    case 'east':
      [x0, y0] = [x + o.beside, y - h / 2];
      break;
    case 'west':
      [x0, y0] = [x - o.beside - w, y - h / 2];
      break;
    case 'above':
      [x0, y0] = [x - w / 2, y - o.across - h];
      break;
    case 'below':
      [x0, y0] = [x - w / 2, y + o.across];
      break;
    // Above or below with one end at the mark: that end lines up with the mark's edge.
    case 'aboveE':
      [x0, y0] = [x - o.align, y - o.across - h];
      break;
    case 'belowE':
      [x0, y0] = [x - o.align, y + o.across];
      break;
    case 'aboveW':
      [x0, y0] = [x + o.align - w, y - o.across - h];
      break;
    case 'belowW':
      [x0, y0] = [x + o.align - w, y + o.across];
      break;
    case 'ne':
      [x0, y0] = [x + o.diag, y - o.diag - h];
      break;
    case 'se':
      [x0, y0] = [x + o.diag, y + o.diag];
      break;
    case 'nw':
      [x0, y0] = [x - o.diag - w, y - o.diag - h];
      break;
    case 'sw':
      [x0, y0] = [x - o.diag - w, y + o.diag];
      break;
  }
  const box = { x0, y0, x1: x0 + w, y1: y0 + h };
  const anchor = pos === 'above' || pos === 'below' ? 'middle' : /^(east|ne|se)$|E$/.test(pos) ? 'start' : 'end';
  const tx = anchor === 'start' ? box.x0 : anchor === 'end' ? box.x1 : (box.x0 + box.x1) / 2;
  return { id: it.id, box, anchor, tx, pos, variant };
}

/**
 * Places labels inside `area`, clear of `obstacles` (overlays), of the
 * `avoid` lines (the route) and of every mark; a label marked `keepIn` also
 * inside `region` (the country). Labels come back in priority order;
 * `hidden` lists the marks not to draw.
 */
export function placeLabels(
  items: readonly LabelItem[],
  area: Box,
  obstacles: readonly Box[] = [],
  avoid: readonly ArrayLike<number>[] = [],
  avoidPad = ROUTE_PAD,
  region?: (b: Box) => boolean,
): Placement {
  const order = sortedCopy([...items.keys()], (a, b) => items[b].priority - items[a].priority || a - b).map((i) => items[i]);
  const rank = new Map(order.map((it, i) => [it, i]));
  const dropped = new Set<string>();
  const padOf = (it: LabelItem) => it.pad ?? MARGIN / 2;
  const sq = (k: LabelItem): Box => {
    const s = k.square ?? k.r;
    return { x0: k.x - s, y0: k.y - s, x1: k.x + s, y1: k.y + s };
  };

  // Marks first. A trip's ring is always drawn; a place dot that touches a more important mark is not.
  const kept: LabelItem[] = [];
  for (const it of order) {
    const sit = sq(it);
    if (!it.trip && kept.some((k) => overlaps(sq(k), sit, DOT_ROOM) || Math.hypot(k.x - it.x, k.y - it.y) < k.r + it.r + DOT_ROOM)) dropped.add(it.id);
    else kept.push(it);
  }
  const labelled = kept.filter((it) => it.w > 0 && it.h > 0);

  const onRoute = (b: Box, pad: number) => {
    if (!avoid.length) return false;
    const p = avoidPad + pad;
    const grown = { x0: b.x0 - p, y0: b.y0 - p, x1: b.x1 + p, y1: b.y1 + p };
    return avoid.some((line) => polylineHitsBox(line, grown));
  };
  /**
   * Marks whose square this box covers (as MapLibre would find it): every
   * ring, its own included, and the dots placed before this label. A dot
   * placed after it that may go gives way instead (it is not drawn). Hidden
   * marks are left out by the caller.
   */
  const underAll = (it: LabelItem, b: Box) => {
    const p = padOf(it);
    return kept.filter((k) => {
      if (k === it && !it.trip) return false;
      if (k !== it && !k.trip && k.dropMark && rank.get(k)! > rank.get(it)!) return false;
      return overlaps(sq(k), b, p);
    });
  };
  /** Marks that stop this box: under it, or too near it to leave no doubt whose label it is. */
  const blockersAll = (it: LabelItem, b: Box) => {
    const clear = distToBox(it.x, it.y, b) - it.r + CLEAR;
    const out = underAll(it, b);
    for (const k of kept) {
      if (k === it || out.includes(k) || (it.trip && !k.trip)) continue;
      // A dot placed after this label gives way to it instead (dotBlocked).
      if (!k.trip && k.dropMark && rank.get(k)! > rank.get(it)!) continue;
      if (distToBox(k.x, k.y, b) - k.r < clear) out.push(k);
    }
    return out;
  };
  type Cand = PlacedLabel & { hit?: boolean; pad: number; blk?: LabelItem[] };
  /** Each label's positions inside the map and off the overlays, in order of preference, for each of its texts. */
  const all = new Map<LabelItem, Cand[][]>();
  for (const it of labelled) {
    const dirs = it.order ?? (it.toward ? towardOrder(it.toward.x, it.toward.y) : DIRS);
    const sizes: Size[] = [{ w: it.w, h: it.h }, ...(it.alts ?? [])];
    const pad = padOf(it);
    all.set(
      it,
      sizes.map((size, v) =>
        dirs
          .map((d): Cand => ({ ...candidate(it, d, size, v), pad }))
          .filter(
            (c) => inside(c.box, area) && !obstacles.some((o) => overlaps(c.box, o)) && (!it.keepIn || !region || region(c.box)),
          )
          .map((c) => ((c.hit = onRoute(c.box, pad)), c.hit || (c.blk = blockersAll(it, c.box)), c)),
      ),
    );
  }
  const byId = new Map(items.map((it) => [it.id, it]));
  /** One pass, the first label at its `first`-th clean place if given; undefined when there is no such place. */
  const attempt = (first?: number): { placed: Cand[]; hidden: Set<string> } | undefined => {
    const hidden = new Set(dropped);
    const shown = (k: LabelItem) => !hidden.has(k.id);
    const under = (it: LabelItem, b: Box) => underAll(it, b).filter(shown);
    const blockers = (it: LabelItem, b: Box) => blockersAll(it, b).filter(shown);
    /** …and of those, the clean ones: off the route, unmistakably its own mark's. Again after a mark is hidden. */
    let clean = new Map<LabelItem, Cand[][]>();
    const findClean = () => {
      clean = new Map(labelled.map((it) => [it, all.get(it)!.map((cs) => cs.filter((c) => !c.hit && !c.blk!.some(shown)))]));
    };
    findClean();

    const placed: Cand[] = [];
    const free = (c: Cand) => !placed.some((p) => overlaps(c.box, p.box, c.pad + p.pad));
    /**
     * A dot placed after a label it would touch, or on the route, is not drawn
     * (MapLibre's icon collision); nor is one so near a label that the label
     * could be read as its name.
     */
    const dotBlocked = (it: LabelItem) => {
      const b = sq(it);
      return (
        onRoute(b, 0) ||
        placed.some((p) => {
          if (overlaps(b, p.box, p.pad)) return true;
          const own = byId.get(p.id)!;
          return distToBox(it.x, it.y, p.box) - it.r < distToBox(own.x, own.y, p.box) - own.r + CLEAR;
        })
      );
    };

    for (const [n, it] of labelled.entries()) {
      if (hidden.has(it.id)) continue;
      if (!it.trip && it.dropMark && dotBlocked(it)) {
        hidden.add(it.id);
        findClean();
        continue;
      }
      let pick: Cand | undefined;
      if (n === 0 && first !== undefined) {
        pick = clean.get(it)![0].filter(free)[first];
        if (!pick) return undefined;
      }
      const variants = clean.get(it)!;
      for (let v = 0; v < variants.length && !pick; v++) {
        const options = variants[v].filter(free);
        if (options.length > 1) {
          // Look ahead: of the clean positions, the one that takes least room from the labels still to come.
          const later = labelled
            .slice(n + 1)
            .filter((j) => !hidden.has(j.id))
            .map((j) => clean.get(j)![0].filter(free));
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
      }
      if (!pick && it.must) {
        // Always named. A must label is set apart by its type (a ring, bold), so a
        // lesser dot near it is tolerated; one under it is hidden. The route comes last.
        const lesser = (k: LabelItem) => k.priority < it.priority && !k.must && !k.trip;
        const covered = (c: PlacedLabel) => under(it, c.box);
        const near = (c: PlacedLabel) => blockers(it, c.box).every(lesser) && covered(c).length === 0;
        const over = (c: PlacedLabel) => blockers(it, c.box).every(lesser);
        /** Of the positions that cover lesser dots, the one that covers the fewest and least important. */
        const leastOver = (cs: Cand[]) => {
          let best: Cand | undefined;
          let bestCost = Infinity;
          for (const c of cs) {
            if (!over(c)) continue;
            const cost = covered(c).reduce((t, k) => t + 1000 + k.priority, 0);
            if (cost < bestCost) {
              bestCost = cost;
              best = c;
            }
          }
          return best;
        };
        // Off the route first, the full text before a shorter one; across the route only as a last resort.
        const texts = all.get(it)!.map((cs) => cs.filter(free));
        for (const cands of texts) {
          pick ??= cands.find((c) => !c.hit && near(c)) ?? leastOver(cands.filter((c) => !c.hit));
        }
        const cands = texts.find((cs) => cs.length > 0) ?? [];
        pick ??= cands.find(near) ?? leastOver(cands) ?? cands[0];
        const gone = pick ? covered(pick).filter(lesser) : [];
        for (const k of gone) hidden.add(k.id);
        if (gone.length) findClean();
      }
      if (pick) {
        placed.push(pick);
      } else if (it.dropMark) {
        // A ring or dot without its name is not drawn; the room it kept is free again.
        hidden.add(it.id);
        findClean();
      }
    }
    return { placed, hidden };
  };
  let chosen = attempt()!;
  // A map of places only: try each place for the first label, keep the one naming the most (the more important first).
  const lead = labelled[0];
  if (lead && labelled.length <= RETRY_MAX && !labelled.some((it) => it.trip)) {
    const score = (r: { placed: Cand[] }) => r.placed.reduce((t, c) => t + 1000 + byId.get(c.id)!.priority, 0);
    for (let k = 1; k < all.get(lead)![0].length; k++) {
      const r = attempt(k);
      if (r && score(r) > score(chosen)) chosen = r;
    }
  }
  return { labels: chosen.placed.map(({ hit: _hit, pad: _pad, blk: _blk, ...l }) => l), hidden: chosen.hidden };
}
