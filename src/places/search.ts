import type { LatLon, Place, PlaceKind, PlaceSearch } from '../contracts';
import { formatKm, kindNoun, parkNoun, placeSubtitle } from '../lib/format';
import { haversineM } from '../lib/geo';
import { fold, foldKey, hasLatin, numbersIn, type Folded, withinOneEdit } from './fold';
import { loadPlacesFile } from './file';

export { RoutingError } from '../routing/errors';

/** Match quality, best first. */
export const MATCH = {
  exact: 0,
  prefix: 1,
  wordPrefix: 2,
  infix: 3,
  /** A Cyrillic query that matches only with о/ө and у/ү merged («хо» → Хужирт, «улгий» → Өлгий). */
  loose: 4,
  /** One letter off. */
  fuzzy: 5,
} as const;
const NO_MATCH = 99;

/**
 * Letters a query needs, as typed and after folding, for in-word matching
 * (MIN_INFIX) and for one-typo matching (MIN_FUZZY: four of five letters
 * right, in order). Shorter queries match too much to be useful.
 */
const MIN_INFIX = 3;
const MIN_FUZZY = 5;

/**
 * A query of this many letters may miss one vowel of a well-known name
 * («мөрн» for Мөрөн, «ховд» is spelled out): places of at least this rank
 * (soum centres and up).
 */
const VOWEL_DROP_LETTERS = [4, 5] as const;
const VOWEL_DROP_RANK = 70;
const VOWELS = new Set(['a', 'e', 'i', 'o', 'u']);

/**
 * A lake within this distance of a settlement is reached from it: the pipeline
 * puts each lake on its shore, beside a settlement on the water when there is
 * one (pipeline/zamch_data/places.py, reach_lakes, 3 km), and routes go there.
 */
const LAKE_ACCESS_M = 3_500;
/** Settlements a lake can be reached from (city quarters are not). */
const ACCESS_KINDS: ReadonlySet<PlaceKind> = new Set<PlaceKind>(['capital', 'aimag', 'town', 'village']);
/** The best-known places of an aimag, after its centre, when the query is the aimag's name. */
const NAMESAKE_SIGHTS: ReadonlySet<PlaceKind> = new Set<PlaceKind>(['lake', 'park', 'sight']);

/**
 * Words people write after a name to say what kind of place it is: «Мөрөн сум», «УБ хот»,
 * «Баянзүрх дүүрэг», «Хөвсгөл аймаг». The query is also matched without them, and places
 * of the kinds they name come first. Longest first, so «сумын төв» is not read as «төв».
 */
const KIND_WORDS: ReadonlyArray<{ re: RegExp; kinds: ReadonlySet<PlaceKind>; aimag?: true }> = [
  { re: /(?:^|[\s-])аймгийн\s+төв$/iu, kinds: new Set<PlaceKind>(['aimag', 'capital']) },
  { re: /(?:^|[\s-])сумын\s+төв$/iu, kinds: new Set<PlaceKind>(['town', 'aimag']) },
  { re: /(?:^|[\s-])аймаг$/iu, kinds: new Set<PlaceKind>(['aimag']), aimag: true },
  { re: /(?:^|[\s-])(?:хот|город|city)$/iu, kinds: new Set<PlaceKind>(['capital', 'aimag', 'town']) },
  { re: /(?:^|[\s-])сум$/iu, kinds: new Set<PlaceKind>(['town', 'aimag']) },
  { re: /(?:^|[\s-])дүүрэг$/iu, kinds: new Set<PlaceKind>(['district']) },
  { re: /(?:^|[\s-])хороолол$/iu, kinds: new Set<PlaceKind>(['district']) },
  { re: /(?:^|[\s-])(?:баг|тосгон)$/iu, kinds: new Set<PlaceKind>(['village', 'district']) },
];

/** The query without a trailing kind word, and the kinds it names; null when it has none. */
function splitKindWord(query: string): { rest: string; kinds: ReadonlySet<PlaceKind>; aimag: boolean } | null {
  const q = query.trim().replace(/[.,]+$/u, '');
  for (const k of KIND_WORDS) {
    const m = k.re.exec(q);
    if (!m) continue;
    const rest = q.slice(0, m.index).trim();
    if (!rest) return null;
    return { rest, kinds: k.kinds, aimag: !!k.aimag };
  }
  return null;
}

/**
 * Numbers must match exactly: «13-р хороолол» never finds «1-р хороолол». A number at the
 * very end of the query may still be being typed, so it only has to start one of the name's
 * numbers («1» finds «13-р хороолол» too).
 */
function numbersAgree(query: string, qNums: readonly string[], keyNums: readonly string[]): boolean {
  if (qNums.length === 0) return true;
  const open = /\d$/u.test(query.trim());
  return qNums.every((n, i) =>
    open && i === qNums.length - 1 ? keyNums.some((k) => k.startsWith(n)) : keyNums.includes(n),
  );
}

/** Kinds that name a settlement, for labelling a position. */
const SETTLEMENT_KINDS: ReadonlySet<PlaceKind> = new Set<PlaceKind>(['capital', 'aimag', 'town', 'village', 'district']);
/** Settlements finer than a city: offered as «X орчим» to tell two trip ends apart. */
const FINE_KINDS: ReadonlySet<PlaceKind> = new Set<PlaceKind>(['town', 'village', 'district']);

/**
 * A position this close to a settlement's point is named after it, the
 * nearest one first: a quarter of the capital («1-р хороолол»), a village, a
 * soum centre, an aimag centre. Farther out it takes the settlement it lies in
 * (locate()).
 */
export const NAME_RADIUS_M = 2_000;
/** Finer places this close are offered as «X орчим» when two trip ends would otherwise share a name. */
const ALT_NAME_RADIUS_M = 6_000;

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

/** A name for a position, best first (PlaceIndex.pointNames). */
export interface PointName {
  place: Place;
  /** Straight-line distance from the position to the place's point, metres. */
  distM: number;
  /** Named after the place alone («Зайсан», «Хужирт»); otherwise «Хужирт орчим». */
  inside: boolean;
}

/**
 * Common names for the capital that OSM does not always carry. They only add
 * search keys; nothing new is displayed.
 */
const CAPITAL_ALIASES = ['УБ', 'Ulaanbaatar', 'Ulan Bator'];

/**
 * Names that guidebooks and foreign maps use and OSM does not carry, by
 * «name|aimag». Search keys only, like CAPITAL_ALIASES.
 */
const EXTRA_ALIASES: Readonly<Record<string, readonly string[]>> = {
  'Хархорин|Өвөрхангай': ['Хархорум', 'Хар Хорум', 'Каракорум', 'Karakorum', 'Kharkhorum', 'Qaraqorum'],
};

/**
 * The kind of a settlement, for telling apart two places that share a name and
 * a subtitle (a soum centre and a village of the same name in that soum).
 */
function kindWord(place: Place): string | null {
  switch (place.kind) {
    case 'town':
      return place.soum === place.name ? 'сумын төв' : 'Суурин';
    case 'village':
      return 'Тосгон';
    case 'district':
      return 'Хороолол';
    case 'airport':
      return 'Нисэх буудал';
    case 'park':
      return parkNoun(place);
    default:
      return null;
  }
}

/** «хойш», «зүүн урагш»: the direction from a to b, to eight points. */
function heading(a: LatLon, b: LatLon): string {
  const y = b.lat - a.lat;
  const x = (b.lon - a.lon) * Math.cos((((a.lat + b.lat) / 2) * Math.PI) / 180);
  const sector = Math.round(((Math.atan2(x, y) * 180) / Math.PI + 360) / 45) % 8;
  return ['хойш', 'зүүн хойш', 'зүүн тийш', 'зүүн урагш', 'урагш', 'баруун урагш', 'баруун тийш', 'баруун хойш'][sector];
}

interface Key {
  /** о/ө and у/ү kept apart (for Cyrillic queries). */
  strict: Folded;
  /** All four merged (for Latin queries, and as a weaker fallback). */
  loose: Folded;
  /** ө and ү kept apart from о and у; only for names that have ө or ү. */
  sharp?: Folded;
  /** Best quality this key may give (aimag names of aimag centres count as word-prefix at best). */
  cap: number;
  /** The numbers written in the name («13», «3» and «4»). */
  nums: string[];
  /** The aimag name of an aimag centre: exact when the query says «аймаг». */
  aimag?: true;
}

/** One search result with how well it matched (MATCH). */
export interface SearchHit {
  place: Place;
  match: number;
}

/** A hit while ranking: also whether its kind is the one a kind word names, and whether ө/ү agree. */
interface Ranked extends SearchHit {
  kind: boolean;
  /** The query's ө and ү are in the name as typed (only for queries that have them). */
  letters: boolean;
}

/** All hits in order, and what the query named when it named an aimag or a district of the capital. */
interface Ranking {
  hits: Ranked[];
  /** The query is an aimag's name: the aimag. */
  aimag?: string;
  /** …followed by «аймаг» or «аймгийн төв». */
  aimagSaid?: boolean;
  /** The query is the name of a district of the capital: that district. */
  district?: Place;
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
    if (best === NO_MATCH && q.length >= MIN_INFIX && inWord(q, key, starts)) best = MATCH.infix;
    if (best === NO_MATCH && typed >= MIN_FUZZY && q.length >= MIN_FUZZY && fuzzy(q, key, starts)) best = MATCH.fuzzy;
  }
  return best;
}

/**
 * The query inside one word of the key («хорин» in Хархорин), not across two:
 * «ULN» is not in «Хөвсгөл нуур» (khovsgo·l·nuur).
 */
function inWord(q: string, key: string, starts: number[]): boolean {
  for (let i = key.indexOf(q, 1); i >= 0; i = key.indexOf(q, i + 1)) {
    if (!starts.some((s) => s > i && s < i + q.length)) return true;
  }
  return false;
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

/**
 * True when q is one word of the key with one vowel left out («morn» in
 * «moron»): a vowel skipped while typing a short name.
 */
function missesOneVowel(q: string, k: Folded): boolean {
  const { key, starts } = k;
  for (let w = 0; w < starts.length; w++) {
    const s = starts[w];
    const e = w + 1 < starts.length ? starts[w + 1] : key.length;
    if (e - s !== q.length + 1) continue;
    for (let i = s; i < e; i++) {
      if (VOWELS.has(key[i]) && key.slice(s, i) + key.slice(i + 1, e) === q) return true;
    }
  }
  return false;
}

/** An aimag centre or the capital. */
function isCity(p: Place): boolean {
  return p.kind === 'aimag' || p.kind === 'capital';
}

/**
 * How a settlement outranks a namesake when the name alone is typed: the
 * capital, an aimag centre, a district of the capital, a soum centre, then
 * anything else.
 */
function settlementClass(p: Place): number {
  if (p.kind === 'capital') return 4;
  if (p.kind === 'aimag') return 3;
  if (p.kind === 'district' && p.aimag === 'Улаанбаатар' && p.soum === p.name) return 2;
  if (p.kind === 'town') return 1;
  return 0;
}

/**
 * The value whose key is `key`, or the only one whose key begins with it
 * (four letters at least): «хөвсгөл» and «хөвс» both name Хөвсгөл.
 */
function oneNamed<T>(map: ReadonlyMap<string, T>, key: string): T | undefined {
  const exact = map.get(key);
  if (exact !== undefined || key.length < 4) return exact;
  let found: T | undefined;
  for (const [k, v] of map) {
    if (!k.startsWith(key) || v === found) continue;
    if (found !== undefined) return undefined;
    found = v;
  }
  return found;
}

/** Names in Mongolian order, numbers by value: «1-р», «11-р», «100 айл». */
const collator = new Intl.Collator('mn', { numeric: true });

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
  /** Places that share their name and subtitle with another place, by id → the whole group. */
  private readonly twins = new Map<string, readonly Place[]>();
  private readonly subtitles = new Map<string, string>();
  /** Aimag names by their strict and their loose key («хөвсгөл», «hovsgol») → the aimag. */
  private readonly aimagStrict = new Map<string, string>();
  private readonly aimagLoose = new Map<string, string>();
  /** Districts of the capital («Баянзүрх дүүрэг») by their strict and loose key. */
  private readonly districtStrict = new Map<string, Place>();
  private readonly districtLoose = new Map<string, Place>();
  private readonly access = new Map<string, Place | null>();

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
    const groups = new Map<string, Place[]>();
    for (const p of places) {
      const k = `${p.name}\u0000${placeSubtitle(p)}`;
      const g = groups.get(k);
      if (g) g.push(p);
      else groups.set(k, [p]);
    }
    for (const g of groups.values()) if (g.length > 1) for (const p of g) this.twins.set(p.id, g);
    for (const name of this.cities.keys()) {
      this.aimagStrict.set(fold(name, false).key, name);
      this.aimagLoose.set(fold(name, true).key, name);
    }
    for (const p of places) {
      if (p.kind !== 'district' || p.aimag !== 'Улаанбаатар' || p.soum !== p.name) continue;
      this.districtStrict.set(fold(p.name, false).key, p);
      this.districtLoose.set(fold(p.name, true).key, p);
    }
    this.entries = places.map((place) => {
      const keys: Key[] = [];
      const add = (text: string | undefined, cap: number, aimag?: true) => {
        if (!text) return;
        const strict = fold(text, false);
        if (!strict.key || keys.some((k) => k.strict.key === strict.key && k.cap <= cap)) return;
        const sharp = /[өүӨҮ]/u.test(text) ? { sharp: fold(text, false, true) } : {};
        keys.push({ strict, loose: fold(text, true), ...sharp, cap, nums: numbersIn(text), ...(aimag ? { aimag } : {}) });
      };
      add(place.name, MATCH.exact);
      for (const a of place.alt ?? []) add(a, MATCH.exact);
      add(place.latin, MATCH.exact);
      if (place.kind === 'capital') for (const a of CAPITAL_ALIASES) add(a, MATCH.exact);
      for (const a of EXTRA_ALIASES[`${place.name}|${place.aimag ?? ''}`] ?? []) add(a, MATCH.exact);
      // «Хөвсгөл» also finds Мөрөн, the centre of Хөвсгөл aimag, below places actually named so.
      if (place.kind === 'aimag') add(place.aimag, MATCH.wordPrefix, true);
      return { place, keys };
    });
  }

  /**
   * Latin queries match the loose keys at full strength. Cyrillic queries
   * match the strict keys at full strength, and the loose keys only at the
   * lowest tier (so «хо» lists Ховд and Хөвсгөл before Хужирт, but «улгий»
   * still finds Өлгий).
   *
   * A query typed with ө or ү lists the names that have those very letters
   * first, then the names it finds only with ө read as о and ү as у: «мөр»
   * lists Бөхмөрөн before «Морингийн даваа». A query with only о and у says
   * nothing either way (people type them for ө and ү), so it is ranked as one.
   *
   * A kind word at the end («Мөрөн сум», «УБ хот», «Баянзүрх дүүрэг») is also
   * matched without it, and places of that kind come first among equal
   * matches. Numbers must agree («13-р хороолол» is not «1-р хороолол»). Once
   * a name matches exactly or from the start of a word, one-typo matches are
   * left out: «murun» lists the three Мөрөн, not «Бор-Өндөр».
   *
   * The name of an aimag or of a district of the capital leads with what
   * people mean by it (see front()).
   */
  search(query: string, limit = 8): Place[] {
    return this.hits(query, limit).map((h) => h.place);
  }

  /**
   * The place Enter may choose without the list, or undefined to open the
   * list. Only a place the query names without doubt:
   * - the only result, when the query spells its name out or begins it;
   * - the only place whose whole name the query is (after folding, and among
   *   places of the kind a kind word names);
   * - of several such, the one that outranks the rest as a settlement: the
   *   capital, then an aimag centre, then a district of the capital, then a
   *   soum centre («Мөрөн» is the aimag centre, not the soum in Хэнтий;
   *   «Баянзүрх» is the district, not the soum in Хөвсгөл);
   * - an aimag's name means the aimag: only its centre when it has the same
   *   name («Ховд») or the query says «аймаг» («Хөвсгөл аймаг» → Мөрөн).
   *   «Хөвсгөл» alone may be Мөрөн, the lake or Хатгал, so the list opens.
   */
  bestMatch(query: string): Place | undefined {
    const r = this.ranking(query);
    const top = r.hits[0];
    if (!top) return undefined;
    if (r.hits.length === 1) return top.match <= MATCH.prefix ? top.place : undefined;
    if (r.aimag) {
      const centre = this.cities.get(r.aimag);
      return top.place === centre && (top.match === MATCH.exact || r.aimagSaid) ? centre : undefined;
    }
    if (top.match !== MATCH.exact) return undefined;
    let exact = r.hits.filter((h) => h.match === MATCH.exact);
    if (exact.some((h) => h.kind)) exact = exact.filter((h) => h.kind);
    if (!exact.includes(top)) return undefined;
    const others = exact.filter((h) => h !== top);
    return others.every((h) => settlementClass(h.place) < settlementClass(top.place)) ? top.place : undefined;
  }

  /** Results with their match quality, best first (see search()). */
  hits(query: string, limit = 8): SearchHit[] {
    if (limit <= 0) return [];
    return this.ranking(query)
      .hits.slice(0, limit)
      .map(({ place, match }) => ({ place, match }));
  }

  /** Every result in order, and what the query named (see search() and front()). */
  private ranking(query: string): Ranking {
    const best = new Map<Place, Ranked>();
    const take = (q: string, kinds: ReadonlySet<PlaceKind> | null, aimag: boolean) => {
      for (const h of this.match(q, aimag)) {
        const kind = !!kinds?.has(h.place.kind);
        const had = best.get(h.place);
        if (!had) best.set(h.place, { ...h, kind });
        else {
          if (h.match < had.match || (h.match === had.match && kind && !had.kind)) {
            had.match = h.match;
            had.kind = kind;
          }
          had.letters ||= h.letters;
        }
      }
    };
    take(query, null, false);
    const split = splitKindWord(query);
    if (split) take(split.rest, split.kinds, split.aimag);
    let hits = [...best.values()];
    if (hits.some((h) => h.match <= MATCH.wordPrefix)) hits = hits.filter((h) => h.match < MATCH.fuzzy);

    // What the query names: an aimag (bare, or with «аймаг», «аймгийн төв») or a district of the capital (bare, or with «дүүрэг»).
    const latin = hasLatin(query);
    const said = split ? (split.kinds.has('aimag') && !split.kinds.has('town') ? 'aimag' : split.kinds.has('district') ? 'district' : 'other') : null;
    const named = said === 'other' ? '' : fold(said === null ? query : split!.rest, latin).key;
    const aimag = said === 'district' ? undefined : named && oneNamed(latin ? this.aimagLoose : this.aimagStrict, named);
    const district = said === 'aimag' ? undefined : named && oneNamed(latin ? this.districtLoose : this.districtStrict, named);
    const front = this.front(hits, aimag || undefined, district || undefined, said);
    for (const p of front) {
      // The settlement a namesake lake is reached from matches no letter of the query.
      if (!best.has(p)) hits.push({ place: p, match: MATCH.infix, kind: false, letters: false });
    }
    const lead = new Map(front.map((p, i) => [p, i]));
    const sharp = !latin && /[өүӨҮ]/u.test(query);
    hits.sort(
      (a, b) =>
        (lead.get(a.place) ?? front.length) - (lead.get(b.place) ?? front.length) ||
        (sharp ? Number(b.letters) - Number(a.letters) : 0) ||
        a.match - b.match ||
        Number(b.kind) - Number(a.kind) ||
        b.place.rank - a.place.rank ||
        collator.compare(a.place.name, b.place.name),
    );
    return { hits, ...(aimag ? { aimag, aimagSaid: said === 'aimag' } : {}), ...(district ? { district } : {}) };
  }

  /**
   * The places that lead the list, in order, when the query names an aimag or
   * a district of the capital, or begins the name of only one (four letters
   * at least), so the order holds while the name is typed (qa-4). For an
   * aimag («хөвсгөл», «khovsgol»):
   * 1. a city of that very name that is itself an aimag centre («Сүхбаатар»,
   *    the centre of Сэлэнгэ, for the aimag Сүхбаатар), unless the query
   *    says «аймаг»;
   * 2. the aimag's centre (Мөрөн);
   * 3. its lakes, protected areas and sights named after it (Хөвсгөл нуур),
   *    each lake followed by the settlement it is reached from (Хатгал);
   * 4. the district of the capital of that name («Сүхбаатар дүүрэг»);
   * 5. soum centres of that name elsewhere (Хөвсгөл сум, Дорноговь).
   * For a district of the capital alone: a city of that name (unless the
   * query says «дүүрэг»), then the district, before the soums and villages
   * named like it. Everything else follows in the usual order.
   */
  private front(hits: readonly Ranked[], aimag: string | undefined, district: Place | undefined, said: string | null): Place[] {
    const out: Place[] = [];
    const push = (p: Place | undefined | null) => {
      if (p && !out.includes(p)) out.push(p);
    };
    // oxlint-disable-next-line unicorn/no-array-sort -- a copy
    const ranked = [...hits].sort((a, b) => b.place.rank - a.place.rank || collator.compare(a.place.name, b.place.name));
    if (!aimag) {
      // A city of the same name still comes first: «Сүхбаатар» is the centre of Сэлэнгэ, then the district.
      if (district && said !== 'district') for (const h of ranked) if (isCity(h.place) && foldKey(h.place.name, false) === foldKey(district.name, false)) push(h.place);
      push(district);
      return out;
    }
    const key = foldKey(aimag, false);
    const named = (p: Place) => foldKey(p.name, false) === key;
    if (said !== 'aimag') for (const h of ranked) if (isCity(h.place) && named(h.place)) push(h.place);
    push(this.cities.get(aimag));
    for (const h of ranked) {
      if (h.place.aimag !== aimag || !NAMESAKE_SIGHTS.has(h.place.kind) || !foldKey(h.place.name, false).startsWith(key)) continue;
      push(h.place);
      if (h.place.kind === 'lake') push(this.lakeAccess(h.place));
    }
    if (district && named(district)) push(district);
    for (const h of ranked) if (h.place.kind === 'town' && named(h.place)) push(h.place);
    return out;
  }

  /** Every place the query matches, with its best match quality. */
  private match(query: string, aimagExact: boolean): Array<Omit<Ranked, 'kind'>> {
    const latin = hasLatin(query);
    const qLoose = fold(query, true).key;
    const qStrict = latin ? qLoose : fold(query, false).key;
    const qSharp = !latin && /[өүӨҮ]/u.test(query) ? fold(query, false, true).key : null;
    if (!qLoose) return [];
    const typed = query.replace(/[\s\-‐-―.,'"’()]/g, '').length;
    // A held key («zzzz», «аааа») folds to a letter or two; no name is spelled so.
    if (qLoose.length * 2 < typed) return [];
    const qNums = numbersIn(query);
    const q = latin ? qLoose : qStrict;
    const dropVowel = qNums.length === 0 && VOWEL_DROP_LETTERS.some((n) => n === typed) && VOWEL_DROP_LETTERS.some((n) => n === q.length);
    const out: Array<Omit<Ranked, 'kind'>> = [];
    for (const e of this.entries) {
      let best = NO_MATCH;
      let letters = false;
      for (const k of e.keys) {
        if (!numbersAgree(query, qNums, k.nums)) continue;
        let m: number;
        if (latin) m = quality(qLoose, typed, k.loose);
        else {
          m = quality(qStrict, typed, k.strict);
          if (m >= MATCH.fuzzy) {
            // «улгий» is one letter off Өлгий strictly, but the same name with у/ү and о/ө merged.
            const l = quality(qLoose, typed, k.loose);
            if (l !== NO_MATCH && l !== MATCH.fuzzy) m = MATCH.loose;
            else if (m === NO_MATCH) m = l;
          }
        }
        // «мөрн»: Мөрөн with one vowel left out.
        if (m === NO_MATCH && dropVowel && e.place.rank >= VOWEL_DROP_RANK && missesOneVowel(q, latin ? k.loose : k.strict)) m = MATCH.fuzzy;
        if (m !== NO_MATCH) m = Math.max(m, k.aimag && aimagExact ? MATCH.exact : k.cap);
        if (qSharp && k.sharp && m < MATCH.loose && quality(qSharp, typed, k.sharp) <= MATCH.infix) letters = true;
        if (m < best) best = m;
      }
      if (best !== NO_MATCH) out.push({ place: e.place, match: best, letters });
    }
    return out;
  }

  /**
   * The settlement a lake is reached from: the nearest within LAKE_ACCESS_M
   * of the lake's point, which the pipeline puts on the shore beside it.
   */
  lakeAccess(lake: Place): Place | undefined {
    if (lake.kind !== 'lake') return undefined;
    const had = this.access.get(lake.id);
    if (had !== undefined) return had ?? undefined;
    let best: Place | null = null;
    let bestD = LAKE_ACCESS_M;
    const maxDLat = LAKE_ACCESS_M / 111_000 + 0.01;
    for (const p of this.settlements) {
      if (!ACCESS_KINDS.has(p.kind) || Math.abs(p.lat - lake.lat) > maxDLat) continue;
      const d = haversineM(lake.lat, lake.lon, p.lat, p.lon);
      if (d <= bestD) {
        bestD = d;
        best = p;
      }
    }
    this.access.set(lake.id, best);
    return best ?? undefined;
  }

  byId(id: string): Place | undefined {
    return this.ids.get(id);
  }

  /**
   * The line under a place's name (placeSubtitle), with what tells it apart
   * when another place has the same name and the same line:
   *
   *   Эрдэнэ — Эрдэнэ сумын төв, Төв аймаг
   *   Эрдэнэ — Тосгон, Эрдэнэ сум, Төв аймаг
   *   Төвшний даваа — Дэлүүн сумын төвөөс урагш 52 км, Баян-Өлгий аймаг
   *
   * A lake reached from a settlement on its shore (lakeAccess) says so:
   *
   *   Хөвсгөл нуур — Нуур, Хатгал орчмоос, Хөвсгөл аймаг
   */
  subtitle(place: Place): string {
    const cached = this.subtitles.get(place.id);
    if (cached !== undefined) return cached;
    let base = placeSubtitle(place);
    const access = this.lakeAccess(place);
    if (access) {
      const where = place.aimag === 'Улаанбаатар' ? place.aimag : place.aimag ? `${place.aimag} аймаг` : '';
      base = [`Нуур, ${access.name} орчмоос`, where].filter(Boolean).join(', ');
    }
    const noun = kindNoun(place);
    if (noun && !base.startsWith(noun)) base = base ? `${noun}, ${base}` : noun;
    const group = this.twins.get(place.id);
    let out = base;
    if (group) {
      const words = group.map(kindWord);
      const word = kindWord(place);
      const soum = place.soum ? `${place.soum} сум` : '';
      if (word && new Set(words).size === group.length) {
        // A soum centre reads like an aimag centre («Хөвсгөл аймгийн төв»).
        if (word === 'сумын төв' && soum && base.includes(soum)) out = base.replace(soum, `${soum}ын төв`);
        else out = `${word[0].toUpperCase()}${word.slice(1)}, ${base}`;
      } else {
        const centre = this.soumCentre(place);
        if (centre && centre.id !== place.id && soum && base.includes(soum)) {
          const km = formatKm(Math.max(1000, haversineM(place.lat, place.lon, centre.lat, centre.lon)));
          out = base.replace(soum, `${place.soum} сумын төвөөс ${heading(centre, place)} ${km}`);
        }
      }
    }
    this.subtitles.set(place.id, out);
    return out;
  }

  /** The centre of the soum a place is in, when the index has it. */
  private soumCentre(place: Place): Place | undefined {
    if (!place.soum || !place.aimag || place.aimag === 'Улаанбаатар') return undefined;
    let best: Place | undefined;
    for (const p of this.settlements) {
      if (p.aimag !== place.aimag || p.soum !== place.soum) continue;
      if (p.kind === 'aimag' || (p.kind === 'town' && p.name === p.soum)) {
        if (!best || p.rank > best.rank) best = p;
      }
    }
    return best;
  }

  /**
   * Names a position could go by, best first:
   *
   * 1. The settlement it lies in (locate()): «Улаанбаатар» for any point in
   *    the capital, «Хужирт» for one in that soum centre. A trip across the
   *    country reads «Улаанбаатар — Өлгий», not «Бага Тойрог — Өлгий».
   * 2. Then settlements it is in or right next to, by their name alone:
   *    quarters of a city («1-р хороолол») and villages within a kilometre
   *    (INSIDE_RADIUS_M), soum centres within NAME_RADIUS_M, nearest first,
   *    then an aimag centre or the capital. These are for when the other end
   *    of the trip is in the same city.
   * 3. Otherwise (in no settlement) the nearest one within maxM as «X орчим».
   * 4. Then quarters, villages and soum centres within ALT_NAME_RADIUS_M as
   *    «X орчим».
   *
   * Empty when nothing is within maxM (the position is then its coordinates).
   */
  pointNames(p: LatLon, maxM = 30_000): PointName[] {
    if (!Number.isFinite(p.lat) || !Number.isFinite(p.lon)) return [];
    const maxDLat = ALT_NAME_RADIUS_M / 111_000 + 0.01;
    const close: Array<{ place: Place; d: number }> = [];
    for (const place of this.settlements) {
      if (Math.abs(place.lat - p.lat) > maxDLat) continue;
      const d = haversineM(p.lat, p.lon, place.lat, place.lon);
      if (d <= ALT_NAME_RADIUS_M) close.push({ place, d });
    }
    close.sort((a, b) => a.d - b.d || b.place.rank - a.place.rank);
    const out: PointName[] = [];
    const seen = new Set<string>();
    const push = (place: Place, distM: number, inside: boolean) => {
      if (seen.has(place.id)) return;
      seen.add(place.id);
      out.push({ place, distM, inside });
    };
    // A name alone only for a place the position is in or right next to: a quarter
    // or a village within a kilometre, a soum centre within two («Гандан» is not
    // the name of a point 1.7 km from it; that is «Гандан орчим»).
    const bare = (c: { place: Place; d: number }) =>
      c.d <= Math.min(NAME_RADIUS_M, maxM, INSIDE_RADIUS_M[c.place.kind as keyof typeof INSIDE_RADIUS_M]);
    const at = this.locate(p, maxM);
    if (at?.inside) push(at.place, at.distM, true);
    // Then the finer names: a quarter or a village before the city whose point is nearer.
    for (const c of close) if (bare(c) && FINE_KINDS.has(c.place.kind)) push(c.place, c.d, true);
    for (const c of close) if (bare(c)) push(c.place, c.d, true);
    if (at) push(at.place, at.distM, at.inside);
    for (const c of close) if (c.d <= maxM && FINE_KINDS.has(c.place.kind)) push(c.place, c.d, false);
    return out;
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
 * Loads places.json from the data directory (URL ending with '/'), once for
 * the page: the routing worker is handed the same copy (file.ts).
 * Rejects with RoutingError: 'network' (download failed), 'corrupt' (not the
 * expected JSON) or 'unsupported' (newer file version).
 */
export async function loadPlaces(dataBaseUrl: string): Promise<PlaceIndex> {
  return new PlaceIndex(await loadPlacesFile(dataBaseUrl));
}
