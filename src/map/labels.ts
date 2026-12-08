/**
 * Label placement for the SVG overview, where 21 aimag centres, the capital
 * and the trip's ends have to share a 360 px wide picture of the country.
 *
 * Each label gets candidate positions around its marker (east first, then
 * west, the diagonals, north and south), close by and then further out with a
 * thin leader line. A greedy pass in priority order is followed by a short,
 * deterministic annealing search that trades positions to remove overlaps;
 * whatever still overlaps is dropped, least important first.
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
  /** Marker centre, px. */
  x: number;
  y: number;
  /** Marker radius, px: the label keeps clear of it. */
  r: number;
  /** Text box size, px. */
  w: number;
  h: number;
  /** Higher is placed first and dropped last. */
  priority: number;
  /** Only the close positions (no leader line). */
  near?: boolean;
}

export interface PlacedLabel {
  id: string;
  box: Box;
  /** Text anchor for SVG and the x it applies to. */
  anchor: 'start' | 'middle' | 'end';
  tx: number;
  /** Leader line from the marker to the label, when the label sits further out. */
  leader: [number, number, number, number] | null;
}

interface Candidate {
  box: Box;
  anchor: PlacedLabel['anchor'];
  tx: number;
  leader: PlacedLabel['leader'];
  cost: number;
}

/**
 * Sixteen directions around the marker, cheapest first: east, west, then
 * further round. The cost grows with the angle from the horizontal, and a
 * little on the west side.
 */
const DIRS: { dx: number; dy: number; cost: number }[] = sortedCopy(
  Array.from({ length: 16 }, (_, i) => {
    const a = (i * Math.PI) / 8;
    const dx = Math.cos(a);
    const dy = -Math.sin(a);
    const fromHorizontal = Math.min(Math.abs(Math.sin(a)), 1);
    return { dx, dy, cost: fromHorizontal * 0.6 + (dx < -0.1 ? 0.2 : 0) };
  }),
  (p, q) => p.cost - q.cost,
);


/** Gaps between marker and label, px; beyond the first, a leader line is drawn. */
const GAPS = [2, 8, 15, 24, 36, 50];
const GAP_COST = [0, 1.4, 2.2, 3, 4, 5];
const CONFLICT = 12;
const MARGIN = 1;

export function overlaps(a: Box, b: Box, m = 0): boolean {
  return a.x0 < b.x1 + m && b.x0 < a.x1 + m && a.y0 < b.y1 + m && b.y0 < a.y1 + m;
}

function inside(a: Box, area: Box): boolean {
  return a.x0 >= area.x0 && a.y0 >= area.y0 && a.x1 <= area.x1 && a.y1 <= area.y1;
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

function candidatesFor(item: LabelItem): Candidate[] {
  const out: Candidate[] = [];
  const gaps = item.near ? GAPS.slice(0, 1) : GAPS;
  gaps.forEach((gap, gi) => {
    for (const d of DIRS) {
      const reach = item.r + gap;
      const ax = item.x + d.dx * reach;
      const ay = item.y + d.dy * reach;
      let x0: number;
      let anchor: PlacedLabel['anchor'];
      if (d.dx > 0.45) {
        x0 = ax;
        anchor = 'start';
      } else if (d.dx < -0.45) {
        x0 = ax - item.w;
        anchor = 'end';
      } else {
        x0 = ax - item.w / 2;
        anchor = 'middle';
      }
      let y0: number;
      if (d.dy > 0.45) y0 = ay;
      else if (d.dy < -0.45) y0 = ay - item.h;
      else y0 = ay - item.h / 2;
      const box = { x0, y0, x1: x0 + item.w, y1: y0 + item.h };
      const tx = anchor === 'start' ? box.x0 : anchor === 'end' ? box.x1 : (box.x0 + box.x1) / 2;
      let leader: PlacedLabel['leader'] = null;
      if (gi > 0) {
        const from = item.r + 1.5;
        leader = [item.x + d.dx * from, item.y + d.dy * from, ax - d.dx * 1.5, ay - d.dy * 1.5];
      }
      out.push({ box, anchor, tx, leader, cost: d.cost + GAP_COST[gi] });
    }
  });
  return out;
}

function orient(ax: number, ay: number, bx: number, by: number, cx: number, cy: number): number {
  return Math.sign((bx - ax) * (cy - ay) - (by - ay) * (cx - ax));
}

/** Whether segments p and q, each [x0, y0, x1, y1], cross (touching ends do not count). */
export function segmentsCross(p: readonly number[], q: readonly number[]): boolean {
  const [ax, ay, bx, by] = p;
  const [cx, cy, dx, dy] = q;
  const o1 = orient(ax, ay, bx, by, cx, cy);
  const o2 = orient(ax, ay, bx, by, dx, dy);
  const o3 = orient(cx, cy, dx, dy, ax, ay);
  const o4 = orient(cx, cy, dx, dy, bx, by);
  return o1 * o2 < 0 && o3 * o4 < 0;
}

function conflict(a: Candidate, b: Candidate): boolean {
  if (overlaps(a.box, b.box, MARGIN)) return true;
  if (a.leader && segmentHitsBox(a.leader[0], a.leader[1], a.leader[2], a.leader[3], b.box)) return true;
  if (b.leader && segmentHitsBox(b.leader[0], b.leader[1], b.leader[2], b.leader[3], a.box)) return true;
  // Two leader lines crossing read as a wrong pairing of names and dots.
  if (a.leader && b.leader && segmentsCross(a.leader, b.leader)) return true;
  return false;
}

/** Small deterministic PRNG (mulberry32), so a layout is the same on every render. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Places labels inside `area`, clear of `obstacles` and of every marker.
 * Returns only the labels that found room, in input order.
 */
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

/** Extra cost of a label lying across one of the `avoid` lines (the route): allowed, but only when nothing else fits. */
const LINE_COST = 3.5;

export function placeLabels(
  items: readonly LabelItem[],
  area: Box,
  obstacles: readonly Box[] = [],
  avoid: readonly ArrayLike<number>[] = [],
): PlacedLabel[] {
  const markers = items.map((it) => ({ x0: it.x - it.r, y0: it.y - it.r, x1: it.x + it.r, y1: it.y + it.r }));
  const options: Candidate[][] = items.map((it, i) =>
    candidatesFor(it).filter((c) => {
      if (!inside(c.box, area)) return false;
      if (obstacles.some((o) => overlaps(c.box, o))) return false;
      if (c.leader && obstacles.some((o) => segmentHitsBox(c.leader![0], c.leader![1], c.leader![2], c.leader![3], o))) {
        return false;
      }
      for (let j = 0; j < markers.length; j++) {
        if (j === i) continue;
        if (overlaps(c.box, markers[j], MARGIN)) return false;
        if (c.leader && segmentHitsBox(c.leader[0], c.leader[1], c.leader[2], c.leader[3], markers[j])) return false;
      }
      if (avoid.length) {
        const pad = { x0: c.box.x0 - 1.5, y0: c.box.y0 - 1.5, x1: c.box.x1 + 1.5, y1: c.box.y1 + 1.5 };
        if (avoid.some((line) => polylineHitsBox(line, pad))) c.cost += LINE_COST;
      }
      return true;
    }),
  ).map((opts) => (avoid.length ? sortedCopy(opts, (a, b) => a.cost - b.cost) : opts));

  const n = items.length;
  const order = sortedCopy(
    [...items.keys()].filter((i) => options[i].length > 0),
    (a, b) => items[b].priority - items[a].priority,
  );

  /** One search from a seed: the chosen candidate per label and which labels stay. */
  const solve = (seed: number) => {
    const choice: number[] = Array.from({ length: n }, () => -1);
    const chosen = (i: number) => options[i][choice[i]];
    const free = (i: number, cand: Candidate, among: Iterable<number>) => {
      for (const j of among) if (j !== i && choice[j] >= 0 && conflict(cand, chosen(j))) return false;
      return true;
    };

    // Greedy: best candidate that clears what is already placed.
    for (const i of order) {
      const c = options[i].findIndex((cand) => free(i, cand, order));
      choice[i] = Math.max(0, c);
    }

    const energyOf = (i: number, cand: Candidate) => {
      let e = cand.cost;
      for (const j of order) if (j !== i && conflict(cand, chosen(j))) e += CONFLICT;
      return e;
    };
    const clash = () => order.some((i) => order.some((j) => j > i && conflict(chosen(i), chosen(j))));

    // Annealing: move one label at a time; accept improvements, and some worsening early on.
    // Skipped when the greedy pass already fits everything (the usual case on a wide map).
    const rand = rng(seed);
    const steps = clash() ? 400 * order.length : 0;
    for (let s = 0; s < steps && order.length > 1; s++) {
      const temp = 2.5 * (1 - s / steps) + 0.02;
      const i = order[Math.floor(rand() * order.length)];
      const opts = options[i];
      if (opts.length < 2) continue;
      const c = Math.floor(rand() * opts.length);
      if (c === choice[i]) continue;
      const delta = energyOf(i, opts[c]) - energyOf(i, chosen(i));
      if (delta < 0 || rand() < Math.exp(-delta / temp)) choice[i] = c;
    }
    // Settle: each label takes its best position given the others.
    for (let pass = 0; pass < 3; pass++) {
      for (const i of order) {
        let best = choice[i];
        let bestE = energyOf(i, chosen(i));
        options[i].forEach((cand, c) => {
          const e = energyOf(i, cand);
          if (e < bestE - 1e-9) {
            bestE = e;
            best = c;
          }
        });
        choice[i] = best;
      }
    }

    // Drop the least important label in each remaining conflict…
    const kept = new Set(order);
    for (;;) {
      let worst = -1;
      for (const i of kept) {
        for (const j of kept) {
          if (j <= i || !conflict(chosen(i), chosen(j))) continue;
          const loser = items[i].priority < items[j].priority ? i : j;
          if (worst < 0 || items[loser].priority < items[worst].priority) worst = loser;
        }
      }
      if (worst < 0) break;
      kept.delete(worst);
    }
    // …then give each dropped label another chance in the room that is left.
    for (const i of order) {
      if (kept.has(i)) continue;
      const c = options[i].findIndex((cand) => free(i, cand, kept));
      if (c >= 0) {
        choice[i] = c;
        kept.add(i);
      }
    }
    let cost = 0;
    for (const i of kept) cost += chosen(i).cost;
    return { choice, kept, cost };
  };

  // A few seeds when the first search has to drop labels; the best result wins.
  let best = solve(0x5eed);
  for (const seed of [0xbeef, 0xc0de, 0xfeed]) {
    if (best.kept.size === order.length) break;
    const next = solve(seed);
    if (next.kept.size > best.kept.size || (next.kept.size === best.kept.size && next.cost < best.cost)) best = next;
  }
  const { choice, kept } = best;
  const chosen = (i: number) => options[i][choice[i]];

  const out: PlacedLabel[] = [];
  for (let i = 0; i < n; i++) {
    if (!kept.has(i)) continue;
    const c = chosen(i);
    out.push({ id: items[i].id, box: c.box, anchor: c.anchor, tx: c.tx, leader: c.leader });
  }
  return out;
}
