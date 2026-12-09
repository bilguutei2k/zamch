/**
 * Search folding: one "skeleton" transliteration applied to place names and to
 * what people type, so that the many ways a Mongolian place name is written
 * land on the same key:
 *
 *   Мөрөн, Морон, Moron, Mörön, Murun        → moron
 *   Хөвсгөл, Khövsgöl, Khuvsgul, Hovsgol     → hovsgol
 *   Өлгий, Ölgii, Ulgii, Olgiy               → olgi
 *   Арвайхээр, Arvaikheer, Arvaiheer         → arvaiher
 *   Цэцэрлэг, Tsetserleg                     → cecerleg
 *   Чойбалсан, Choibalsan                    → Coibalsan
 *
 * Rules (both scripts end up in one lowercase Latin-like alphabet):
 * - о and ө are one letter, and so are у and ү: Mongolian keyboards make the
 *   plain letter easier to type, so people often do.
 * - In the loose form (the default) all four, and Latin o u ö ü, are one
 *   letter: Latin spellings use o/u/ö/ü for any of them (Murun, Ulgii,
 *   Khuvsgul). The strict form keeps о/ө apart from у/ү, for Cyrillic queries.
 *   The sharp form keeps all four apart: a query typed with ө or ү ranks the
 *   names that have those very letters first (search.ts).
 * - е э → e; и й ы ь → i (ь is written "i" in Latin: Говь → Govi); Latin y → i.
 * - х, Latin kh, h, x → h; ц, Latin ts, tz, c → c; ч, ch → C; ш щ, sh → S;
 *   ж, zh, j → j; Latin dz → z; w → v.
 * - Doubled letters collapse (long vowels are often typed single: Zunmod);
 *   digits never do («11-р хороолол» stays apart from «1-р хороолол»).
 * - Diacritics are dropped; hyphens, spaces and punctuation only separate words.
 */

const CYRILLIC: Record<string, string> = {
  а: 'a',
  б: 'b',
  в: 'v',
  г: 'g',
  д: 'd',
  е: 'e',
  ж: 'j',
  з: 'z',
  и: 'i',
  й: 'i',
  к: 'k',
  л: 'l',
  м: 'm',
  н: 'n',
  о: 'o',
  ө: 'o',
  п: 'p',
  р: 'r',
  с: 's',
  т: 't',
  у: 'u',
  ү: 'u',
  ф: 'f',
  х: 'h',
  ц: 'c',
  ч: 'C',
  ш: 'S',
  щ: 'S',
  ъ: '',
  ы: 'i',
  ь: 'i',
  э: 'e',
  ю: 'io',
  я: 'ia',
  ё: 'io',
  // Kazakh letters, for names in Баян-Өлгий.
  ә: 'a',
  ғ: 'g',
  қ: 'k',
  ң: 'n',
  ұ: 'u',
  һ: 'h',
  і: 'i',
};

/** Latin letters that fold to another letter on their own. */
const LATIN: Record<string, string> = { x: 'h', y: 'i', w: 'v', q: 'k' };

export interface Folded {
  /** All words joined, doubled letters collapsed. */
  key: string;
  /** Offset in `key` where each word starts (first is 0). */
  starts: number[];
}

function transliterate(input: string, sharp: boolean): string {
  // NFD splits ö/ü/й/ё into base letter + combining mark; marks are dropped below.
  const s = input.toLowerCase().normalize('NFD');
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    const code = c.charCodeAt(0);
    if (code >= 0x300 && code <= 0x36f) continue;
    const n = s[i + 1];
    if (code >= 97 && code <= 122) {
      // Latin digraphs first.
      if (n === 'h' && (c === 'k' || c === 's' || c === 'c' || c === 'z')) {
        out += c === 'k' ? 'h' : c === 's' ? 'S' : c === 'c' ? 'C' : 'j';
        i++;
      } else if (c === 't' && ((n === 's' && s[i + 2] !== 'h') || n === 'z')) {
        out += 'c';
        i++;
      } else if (c === 'd' && n === 'z') {
        out += 'z';
        i++;
      } else {
        out += LATIN[c] ?? c;
      }
    } else if (code >= 48 && code <= 57) {
      out += c;
    } else if (sharp && (c === 'ө' || c === 'ү')) {
      out += c === 'ө' ? 'O' : 'U';
    } else {
      const m = CYRILLIC[c];
      out += m === undefined ? ' ' : m;
    }
  }
  return out;
}

/**
 * Folds a name or a query to its skeleton key and word starts. `loose` (the
 * default) also merges the о/ө and у/ү groups, as Latin spellings require;
 * `sharp` keeps ө and ү apart from о and у (and overrides `loose`).
 */
export function fold(input: string, loose = true, sharp = false): Folded {
  const t = transliterate(input, sharp);
  const merge = loose && !sharp;
  let key = '';
  const starts: number[] = [];
  let inWord = false;
  for (let i = 0; i < t.length; i++) {
    const c = merge && t[i] === 'u' ? 'o' : t[i];
    if (c === ' ') {
      inWord = false;
      continue;
    }
    const last = key.length > 0 ? key[key.length - 1] : '';
    // Doubled letters collapse; doubled digits do not («11-р» is not «1-р», «100» not «10»).
    const collapses = c === last && !isDigit(c);
    if (!inWord) {
      inWord = true;
      // A word whose first letter collapses into the previous word's last starts on that letter.
      starts.push(collapses ? key.length - 1 : key.length);
    }
    if (!collapses) key += c;
  }
  return { key, starts };
}

function isDigit(c: string): boolean {
  return c >= '0' && c <= '9';
}

/** The numbers written in a name or a query, in order: «3, 4-р хороолол» → ['3', '4']. */
export function numbersIn(input: string): string[] {
  return input.match(/\d+/g) ?? [];
}

/** Just the key. */
export function foldKey(input: string, loose = true): string {
  return fold(input, loose).key;
}

/** True when the text contains Latin letters (the query is then matched loosely). */
export function hasLatin(input: string): boolean {
  return /[a-z]/i.test(input);
}

/** True when a and b[bStart, bEnd) differ by at most one insertion, deletion or substitution. */
export function withinOneEdit(a: string, b: string, bStart = 0, bEnd = b.length): boolean {
  const la = a.length;
  const lb = bEnd - bStart;
  if (Math.abs(la - lb) > 1) return false;
  let i = 0;
  let j = bStart;
  while (i < la && j < bEnd && a[i] === b[j]) {
    i++;
    j++;
  }
  if (i === la || j === bEnd) return true;
  if (la === lb) {
    // One substitution.
    return a.slice(i + 1) === b.slice(j + 1, bEnd);
  }
  if (la > lb) return a.slice(i + 1) === b.slice(j, bEnd);
  return a.slice(i) === b.slice(j + 1, bEnd);
}
