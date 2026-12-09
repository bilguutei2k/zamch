/**
 * The last five plans the person made on this device («Сүүлд хайсан»).
 * Only inputs and labels are kept, in localStorage; every access is guarded
 * because storage can be missing, full, or blocked.
 */

import type { Profile } from '../../contracts';
import { formatCoord } from '../../lib/format';
import { parseRef } from './url';

export interface RecentPlan {
  a: string;
  b: string;
  p: Profile;
  aLabel: string;
  bLabel: string;
  /** When it was planned, unix seconds. */
  at: number;
}

export const RECENT_KEY = 'zamch.recent';
export const RECENT_MAX = 5;

function isRecent(v: unknown): v is RecentPlan {
  if (!v || typeof v !== 'object') return false;
  const r = v as Record<string, unknown>;
  return (
    typeof r.a === 'string' &&
    typeof r.b === 'string' &&
    (r.p === 'fastest' || r.p === 'paved') &&
    typeof r.aLabel === 'string' &&
    typeof r.bLabel === 'string' &&
    typeof r.at === 'number'
  );
}

export function loadRecent(storage: Storage | null = safeStorage()): RecentPlan[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(RECENT_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter(isRecent).slice(0, RECENT_MAX).map(withPlaceNames) : [];
  } catch {
    return [];
  }
}

/** Adds a plan to the front, removing an earlier copy of the same trip. Returns the new list. */
export function saveRecent(entry: RecentPlan, storage: Storage | null = safeStorage()): RecentPlan[] {
  const list = [entry, ...loadRecent(storage).filter((r) => !(r.a === entry.a && r.b === entry.b && r.p === entry.p))].slice(
    0,
    RECENT_MAX,
  );
  if (storage) {
    try {
      storage.setItem(RECENT_KEY, JSON.stringify(list));
    } catch {
      /* storage full or blocked: keep the list for this page only */
    }
  }
  return list;
}

const OWN = 'Миний байршил';
const OWN_SUFFIX = ` (${OWN.toLowerCase()})`;

/**
 * An end kept by an earlier version as «Улаанбаатар (миний байршил)» (or
 * «Миний байршил»): listed and opened by its place, since it is where the
 * person was then, not where they are now (qa-15).
 */
function placeName(label: string, param: string): string {
  if (label.endsWith(OWN_SUFFIX)) return label.slice(0, -OWN_SUFFIX.length);
  if (label !== OWN) return label;
  const ref = parseRef(param);
  return ref?.kind === 'point' ? formatCoord(ref.lat, ref.lon) : label;
}

function withPlaceNames(r: RecentPlan): RecentPlan {
  return { ...r, aLabel: placeName(r.aLabel, r.a), bLabel: placeName(r.bLabel, r.b) };
}

function safeStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}
