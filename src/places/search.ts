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

  constructor(places: readonly Place[]) {
    this.all = places;
    this.ids = new Map(places.map((p) => [p.id, p]));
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

  /** The nearest settlement (capital, aimag centre, town, village or city district) within maxM. */
  nearest(p: LatLon, maxM = 30_000): Place | undefined {
    const maxDLat = maxM / 111_000 + 0.01;
    let best: Place | undefined;
    let bestD = maxM;
    for (const place of this.all) {
      if (!SETTLEMENT_KINDS.has(place.kind)) continue;
      if (Math.abs(place.lat - p.lat) > maxDLat) continue;
      const d = haversineM(p.lat, p.lon, place.lat, place.lon);
      if (d <= bestD) {
        bestD = d;
        best = place;
      }
    }
    return best;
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
