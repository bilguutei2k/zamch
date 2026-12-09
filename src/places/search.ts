import type { LatLon, Place, PlaceKind, PlaceSearch } from '../contracts';
import { formatKm, kindNoun, parkNoun, placeSubtitle } from '../lib/format';
import { haversineM } from '../lib/geo';
import { fold, hasLatin, numbersIn, type Folded, withinOneEdit } from './fold';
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
    this.entries = places.map((place) => {
      const keys: Key[] = [];
      const add = (text: string | undefined, cap: number, aimag?: true) => {
        if (!text) return;
        const strict = fold(text, false);
        if (!strict.key || keys.some((k) => k.strict.key === strict.key && k.cap <= cap)) return;
        keys.push({ strict, loose: fold(text, true), cap, nums: numbersIn(text), ...(aimag ? { aimag } : {}) });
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
   * A kind word at the end («Мөрөн сум», «УБ хот», «Баянзүрх дүүрэг») is also
   * matched without it, and places of that kind come first among equal
   * matches. Numbers must agree («13-р хороолол» is not «1-р хороолол»). Once
   * a name matches exactly or from the start of a word, one-typo matches are
   * left out: «murun» lists the three Мөрөн, not «Бор-Өндөр».
   */
  search(query: string, limit = 8): Place[] {
    return this.hits(query, limit).map((h) => h.place);
  }

  /**
   * The place Enter may choose without the list: the first result, when it
   * matches the whole query exactly or from the start of its name (after
   * folding, and without a kind word). A weaker first result is a guess.
   */
  bestMatch(query: string): Place | undefined {
    const top = this.hits(query, 1)[0];
    return top && top.match <= MATCH.prefix ? top.place : undefined;
  }

  /** Results with their match quality, best first (see search()). */
  hits(query: string, limit = 8): SearchHit[] {
    if (limit <= 0) return [];
    const best = new Map<Place, { match: number; kind: boolean }>();
    const take = (q: string, kinds: ReadonlySet<PlaceKind> | null, aimag: boolean) => {
      for (const h of this.match(q, aimag)) {
        const kind = !!kinds?.has(h.place.kind);
        const had = best.get(h.place);
        if (!had || h.match < had.match || (h.match === had.match && kind && !had.kind)) best.set(h.place, { match: h.match, kind });
      }
    };
    take(query, null, false);
    const split = splitKindWord(query);
    if (split) take(split.rest, split.kinds, split.aimag);
    let hits = [...best].map(([place, b]) => ({ place, match: b.match, kind: b.kind }));
    if (hits.some((h) => h.match <= MATCH.wordPrefix)) hits = hits.filter((h) => h.match < MATCH.fuzzy);
    hits.sort(
      (a, b) =>
        a.match - b.match ||
        Number(b.kind) - Number(a.kind) ||
        b.place.rank - a.place.rank ||
        collator.compare(a.place.name, b.place.name),
    );
    return hits.slice(0, limit).map(({ place, match }) => ({ place, match }));
  }

  /** Every place the query matches, with its best match quality. */
  private match(query: string, aimagExact: boolean): SearchHit[] {
    const latin = hasLatin(query);
    const qLoose = fold(query, true).key;
    const qStrict = latin ? qLoose : fold(query, false).key;
    if (!qLoose) return [];
    const typed = query.replace(/[\s\-‐-―.,'"’()]/g, '').length;
    // A held key («zzzz», «аааа») folds to a letter or two; no name is spelled so.
    if (qLoose.length * 2 < typed) return [];
    const qNums = numbersIn(query);
    const out: SearchHit[] = [];
    for (const e of this.entries) {
      let best = NO_MATCH;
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
        if (m !== NO_MATCH) m = Math.max(m, k.aimag && aimagExact ? MATCH.exact : k.cap);
        if (m < best) best = m;
        if (best === MATCH.exact) break;
      }
      if (best !== NO_MATCH) out.push({ place: e.place, match: best });
    }
    return out;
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
   */
  subtitle(place: Place): string {
    const cached = this.subtitles.get(place.id);
    if (cached !== undefined) return cached;
    let base = placeSubtitle(place);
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
