/**
 * Timeline stops (start, settlements, passes, fuel stations, end) and the
 * longest stretch without a known fuel station.
 */
import type { AlongItem, FuelGap, FuelStation, Place, PlaceKind, StopKind, TimelineStop } from '../contracts';

/** How far from the route (lateral offset) something may be to count as passed. */
export const STOP_MAX_OFFSET_M = {
  /** capital, aimag centre, town, village */
  settlement: 2000,
  pass: 1500,
  fuel: 1000,
} as const;

const SETTLEMENT_KINDS: ReadonlySet<PlaceKind> = new Set<PlaceKind>(['capital', 'aimag', 'town', 'village']);

/** Stops of the same kind and label closer than this are one stop. */
export const STOP_DEDUPE_M = 300;
/**
 * A settlement or pass named like the trip's start (end) and within this
 * distance of it is the start (end) itself: it is folded into that stop
 * instead of being listed again a few kilometres on.
 */
export const ENDPOINT_MERGE_M = 5000;

/** Label used for a fuel station with neither name nor brand in OSM. */
export const FUEL_FALLBACK_LABEL = 'ШТС';

export function fuelLabel(f: FuelStation): string {
  return f.name?.trim() || f.brand?.trim() || FUEL_FALLBACK_LABEL;
}

/** A stop without eta/conditions yet. */
export type StopDraft = Omit<TimelineStop, 'eta' | 'conditions'>;

const KIND_ORDER: Record<StopKind, number> = { start: 0, place: 1, pass: 2, fuel: 3, end: 4 };

function clamp(d: number, total: number): number {
  return d < 0 ? 0 : d > total ? total : d;
}

/**
 * Distances along the route of the passes that become stops (within
 * STOP_MAX_OFFSET_M.pass), for samplePoints' `include`: a pass then gets a
 * forecast of its own instead of the nearest point's.
 */
export function passDistances(places: readonly AlongItem<Place>[]): number[] {
  return places.filter((a) => a.item.kind === 'pass' && a.offsetM <= STOP_MAX_OFFSET_M.pass).map((a) => a.distM);
}

export function fuelOnRoute(fuel: readonly AlongItem<FuelStation>[]): AlongItem<FuelStation>[] {
  return fuel.filter((f) => f.offsetM <= STOP_MAX_OFFSET_M.fuel);
}

export function buildStops(input: {
  totalM: number;
  startLabel: string;
  endLabel: string;
  places: readonly AlongItem<Place>[];
  fuel: readonly AlongItem<FuelStation>[];
}): StopDraft[] {
  const { totalM } = input;
  const start: StopDraft = { kind: 'start', distM: 0, label: input.startLabel };
  const end: StopDraft = { kind: 'end', distM: totalM, label: input.endLabel };
  const startKey = input.startLabel.trim();
  const endKey = input.endLabel.trim();
  const middle: StopDraft[] = [];

  for (const a of input.places) {
    const p = a.item;
    let kind: StopKind;
    if (SETTLEMENT_KINDS.has(p.kind) && a.offsetM <= STOP_MAX_OFFSET_M.settlement) kind = 'place';
    else if (p.kind === 'pass' && a.offsetM <= STOP_MAX_OFFSET_M.pass) kind = 'pass';
    else continue;
    const distM = clamp(a.distM, totalM);
    const label = p.name.trim();
    if (!label) continue;
    if (label === startKey && distM <= ENDPOINT_MERGE_M) {
      start.place ??= p;
      continue;
    }
    if (label === endKey && totalM - distM <= ENDPOINT_MERGE_M) {
      end.place ??= p;
      continue;
    }
    middle.push({ kind, distM, label, place: p });
  }
  for (const a of fuelOnRoute(input.fuel)) {
    middle.push({ kind: 'fuel', distM: clamp(a.distM, totalM), label: fuelLabel(a.item), fuel: a.item });
  }

  middle.sort((x, y) => x.distM - y.distM || KIND_ORDER[x.kind] - KIND_ORDER[y.kind]);
  const kept: StopDraft[] = [];
  for (const s of middle) {
    const dup = kept.some((k) => k.kind === s.kind && k.label === s.label && s.distM - k.distM < STOP_DEDUPE_M);
    if (!dup) kept.push(s);
  }
  return [start, ...kept, end];
}

/**
 * The longest stretch between consecutive known stations within
 * STOP_MAX_OFFSET_M.fuel of the route, counting the stretch from the start to
 * the first station and from the last station to the end. With no stations
 * the whole route is the gap. Null only for a zero-length route.
 */
export function longestFuelGap(fuel: readonly AlongItem<FuelStation>[], totalM: number): FuelGap | null {
  if (!(totalM > 0)) return null;
  const stations = fuelOnRoute(fuel).map((f) => ({ d: clamp(f.distM, totalM), item: f.item }));
  // Sorting a fresh array; toSorted() needs Chrome 110+.
  // oxlint-disable-next-line unicorn/no-array-sort
  stations.sort((a, b) => a.d - b.d);
  let best: FuelGap | null = null;
  let prevD = 0;
  let prev: FuelStation | undefined;
  const consider = (toD: number, to: FuelStation | undefined) => {
    const lengthM = toD - prevD;
    if (best === null || lengthM > best.lengthM) {
      best = { fromDistM: prevD, toDistM: toD, lengthM };
      if (prev) best.from = prev;
      if (to) best.to = to;
    }
  };
  for (const s of stations) {
    consider(s.d, s.item);
    prevD = s.d;
    prev = s.item;
  }
  consider(totalM, undefined);
  return best;
}
