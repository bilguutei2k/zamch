/**
 * The last five plans the person made on this device («Сүүлд хайсан»).
 * Only inputs and labels are kept, in localStorage; every access is guarded
 * because storage can be missing, full, or blocked.
 */

import type { Profile } from '../../contracts';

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
    return Array.isArray(parsed) ? parsed.filter(isRecent).slice(0, RECENT_MAX) : [];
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

function safeStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}
