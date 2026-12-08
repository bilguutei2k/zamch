import type { LatLon, Place, PlaceKind, PlacesFile, PlaceSearch } from '../contracts';
import { haversineM } from '../lib/geo';
import { RoutingError } from '../routing/errors';
import { fetchJson } from '../routing/load';
import { fold, hasLatin, type Folded, withinOneEdit } from './fold';

export { RoutingError } from '../routing/errors';

/** Match quality, best first. */
export const MATCH = {
  exact: 0,
  prefix: 1,
  wordPrefix: 2,
  infix: 3,
  fuzzy: 4,
} as const;
const NO_MATCH = 99;

/** Queries shorter than this (letters, as typed) get no in-word or fuzzy matching. */
const MIN_INFIX = 3;
const MIN_FUZZY = 5;

/** Kinds that name a settlement, for labelling a position. */
const SETTLEMENT_KINDS: ReadonlySet<PlaceKind> = new Set<PlaceKind>(['capital', 'aimag', 'town', 'village', 'district']);

/**
 * A point within this distance of a settlement's point is in that settlement
 * (the label needs no «орчим»). Rough half-widths of the built-up areas:
 * Улаанбаатар's core spans about 30 km east to west, aimag centres 5–8 km,
 * soum centres 2–4 km, villages and city quarters a kilometre or two.
 */
export const INSIDE_RADIUS_M: Readonly<Record<'capital' | 'aimag' | 'town' | 'village' | 'district', number>> = {
  capital: 15_000,
  aimag: 4_000,
  town: 2_000,
  village: 1_000,
  district: 1_000,
};

/**
 * A city quarter («Зайсан», «Март», «3-р микрорайон») names the city it is part
 * of when that city's point is this close: 25 km for Улаанбаатар, 10 km for an
 * aimag centre (Чойбалсан's quarters reach 6 km from its centre).
 */
const CITY_REACH_M = { capital: 25_000, aimag: 10_000 } as const;

/** Where a position is, for labelling it. */
export interface Located {
  /** A settlement: capital, aimag centre, town, village, or (outside any city) a named quarter. */
  place: Place;
  /** Straight-line distance from the position to the place's point, metres. */
  distM: number;
  /**
   * The position lies within the settlement (see INSIDE_RADIUS_M): label it
   * with the name alone («Улаанбаатар», «Хужирт»). Otherwise it is only near
   * it: «Хужирт орчим».
   */
  inside: boolean;
}

/**
 * Common names for the capital that OSM does not always carry. They only add
 * search keys; nothing new is displayed.
 */
const CAPITAL_ALIASES = ['УБ', 'Ulaanbaatar', 'Ulan Bator'];

interface Key {
  /** о/ө and у/ү kept apart (for Cyrillic queries). */
  strict: Folded;
  /** All four merged (for Latin queries, and as a weaker fallback). */
  loose: Folded;
  /** Best quality this key may give (aimag names of aimag centres count as word-prefix at best). */
  cap: number;
}

interface Entry {
  place: Place;
  keys: Key[];
}

function quality(q: string, typed: number, k: Folded): number {
  const { key, starts } = k;
  let best = NO_MATCH;
  if (key === q) best = MATCH.exact;
  else if (key.startsWith(q)) best = MATCH.prefix;
  else {
    for (let i = 1; i < starts.length; i++) {
      if (key.startsWith(q, starts[i])) {
        best = MATCH.wordPrefix;
        break;
      }
    }
    if (best === NO_MATCH && typed >= MIN_INFIX && key.includes(q)) best = MATCH.infix;
    if (best === NO_MATCH && typed >= MIN_FUZZY && fuzzy(q, key, starts)) best = MATCH.fuzzy;
  }
  return best;
}

/** One edit away from the whole key, or from the start of any word (a typo while still typing). */
function fuzzy(q: string, key: string, starts: number[]): boolean {
  if (withinOneEdit(q, key)) return true;
  const n = q.length;
  for (const s of starts) {
    for (let len = n - 1; len <= n + 1; len++) {
      if (s + len <= key.length && withinOneEdit(q, key, s, s + len)) return true;
    }
  }
  return false;
}

const collator = new Intl.Collator('mn');

/**
 * Place search over places.json, tolerant of how people actually type place
 * names in Mongolia (see fold.ts). Results are ranked by match quality
 * (exact > prefix > word prefix > in-word > one typo), then by the place's
 * rank, then by name.
 */
export class PlaceIndex implements PlaceSearch {
  readonly all: readonly Place[];
  private readonly entries: Entry[];
  private readonly ids: Map<string, Place>;
  private readonly settlements: readonly Place[];
  /** Aimag name (or «Улаанбаатар») → its centre (the capital), the highest-ranked if several. */
  private readonly cities = new Map<string, Place>();

  constructor(places: readonly Place[]) {
    this.all = places;
    this.ids = new Map(places.map((p) => [p.id, p]));
    this.settlements = places.filter((p) => SETTLEMENT_KINDS.has(p.kind));
    for (const p of places) {
      if (p.kind !== 'capital' && p.kind !== 'aimag') continue;
      const key = p.kind === 'capital' ? (p.aimag ?? p.name) : p.aimag;
      if (!key) continue;
      const had = this.cities.get(key);
      if (!had || (had.kind !== 'capital' && (p.kind === 'capital' || p.rank > had.rank))) this.cities.set(key, p);
    }
    this.entries = places.map((place) => {
      const keys: Key[] = [];
      const add = (text: string | undefined, cap: number) => {
        if (!text) return;
        const strict = fold(text, false);
        if (!strict.key || keys.some((k) => k.strict.key === strict.key && k.cap <= cap)) return;
        keys.push({ strict, loose: fold(text, true), cap });
      };
      add(place.name, MATCH.exact);
      for (const a of place.alt ?? []) add(a, MATCH.exact);
      add(place.latin, MATCH.exact);
      if (place.kind === 'capital') for (const a of CAPITAL_ALIASES) add(a, MATCH.exact);
      // «Хөвсгөл» also finds Мөрөн, the centre of Хөвсгөл aimag, below places actually named so.
      if (place.kind === 'aimag') add(place.aimag, MATCH.wordPrefix);
      return { place, keys };
    });
  }

  /**
   * Latin queries match the loose keys at full strength. Cyrillic queries
   * match the strict keys at full strength, and the loose keys only at the
   * lowest tier (so «хо» lists Ховд and Хөвсгөл before Хужирт, but «улгий»
   * still finds Өлгий).
   */
  search(query: string, limit = 8): Place[] {
    const latin = hasLatin(query);
    const qLoose = fold(query, true).key;
    const qStrict = latin ? qLoose : fold(query, false).key;
    if (!qLoose || limit <= 0) return [];
    const typed = query.replace(/[\s\-‐-―.,'"’()]/g, '').length;
    const hits: Array<{ place: Place; q: number }> = [];
    for (const e of this.entries) {
      let best = NO_MATCH;
      for (const k of e.keys) {
        let m: number;
        if (latin) m = quality(qLoose, typed, k.loose);
        else {
          m = quality(qStrict, typed, k.strict);
          if (m > MATCH.fuzzy) m = Math.max(MATCH.fuzzy, quality(qLoose, typed, k.loose));
        }
        if (m !== NO_MATCH) m = Math.max(m, k.cap);
        if (m < best) best = m;
        if (best === MATCH.exact) break;
      }
      if (best !== NO_MATCH) hits.push({ place: e.place, q: best });
    }
    hits.sort((a, b) => a.q - b.q || b.place.rank - a.place.rank || collator.compare(a.place.name, b.place.name));
    return hits.slice(0, limit).map((h) => h.place);
  }

  byId(id: string): Place | undefined {
    return this.ids.get(id);
  }

  /** The settlement that labels a position (see locate()), within maxM unless the position is inside it. */
  nearest(p: LatLon, maxM = 30_000): Place | undefined {
    return this.locate(p, maxM)?.place;
  }

  /**
   * The settlement a position belongs to, or the nearest one within maxM:
   *
   * 1. Settlements the position is inside (INSIDE_RADIUS_M, city quarters
   *    excluded), the one it is relatively closest to: a point in a summer-
   *    house village at the edge of Улаанбаатар is that village, a point in
   *    the city is Улаанбаатар.
   * 2. Otherwise the nearest settlement within maxM (inside: false), unless
   *    that is a city quarter:
   * 3. A city quarter stands for its city (Улаанбаатар for a quarter in the
   *    capital, the aimag centre for one in Чойбалсан or Эрдэнэт) when the
   *    city is within CITY_REACH_M; the position then counts as inside it.
   *    A quarter beyond that (an outlying suburb) is kept.
   *
   * Returns undefined when nothing is within maxM (or p is not a valid point).
   */
  locate(p: LatLon, maxM = 30_000): Located | undefined {
    if (!Number.isFinite(p.lat) || !Number.isFinite(p.lon)) return undefined;
    const reach = Math.max(maxM, INSIDE_RADIUS_M.capital, CITY_REACH_M.capital);
    const maxDLat = reach / 111_000 + 0.01;
    let inside: Place | undefined;
    let insideD = 0;
    let insideRel = Infinity;
    let near: Place | undefined;
    let nearD = Infinity;
    for (const place of this.settlements) {
      if (Math.abs(place.lat - p.lat) > maxDLat) continue;
      const d = haversineM(p.lat, p.lon, place.lat, place.lon);
      const kind = place.kind as keyof typeof INSIDE_RADIUS_M;
      if (kind !== 'district' && d <= INSIDE_RADIUS_M[kind]) {
        const rel = d / INSIDE_RADIUS_M[kind];
        if (rel < insideRel) {
          insideRel = rel;
          inside = place;
          insideD = d;
        }
      }
      if (d <= maxM && d < nearD) {
        nearD = d;
        near = place;
      }
    }
    if (inside) return { place: inside, distM: insideD, inside: true };
    if (!near) return undefined;
    if (near.kind === 'district') {
      const city = this.cityOf(near);
      if (city) {
        const d = haversineM(p.lat, p.lon, city.lat, city.lon);
        if (d <= CITY_REACH_M[city.kind as keyof typeof CITY_REACH_M]) return { place: city, distM: d, inside: true };
      }
    }
    return { place: near, distM: nearD, inside: nearD <= INSIDE_RADIUS_M[near.kind as keyof typeof INSIDE_RADIUS_M] };
  }

  /** The capital for a quarter of Улаанбаатар, else the centre of the quarter's aimag. */
  private cityOf(quarter: Place): Place | undefined {
    if (!quarter.aimag) return undefined;
    return this.cities.get(quarter.aimag);
  }
}

/**
 * Loads places.json from the data directory (URL ending with '/').
 * Rejects with RoutingError: 'network' (download failed), 'corrupt' (not the
 * expected JSON) or 'unsupported' (newer file version).
 */
export async function loadPlaces(dataBaseUrl: string): Promise<PlaceIndex> {
  const base = dataBaseUrl.endsWith('/') ? dataBaseUrl : dataBaseUrl + '/';
  const file = (await fetchJson(base + 'places.json')) as PlacesFile | null;
  if (!file || typeof file !== 'object') throw new RoutingError('corrupt', 'places.json is not an object');
  if (file.version !== 1) throw new RoutingError('unsupported', `places.json version ${String(file.version)}`);
  if (!Array.isArray(file.places)) throw new RoutingError('corrupt', 'places.json has no places');
  return new PlaceIndex(file.places);
}
