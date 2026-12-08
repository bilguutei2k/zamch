"""Name cleaning.

OSM names in Mongolia usually carry the traditional script after the Cyrillic
("Галуут ᠭᠠᠯᠠᠭᠲᠤ"). Neither the app's typeface nor the map glyph server can
render it, so every emitted name is Cyrillic (or, for road refs, Latin/digits)
with the traditional script removed.
"""

from __future__ import annotations

import re
import unicodedata
from typing import Iterable, Mapping, Optional

# Traditional Mongolian script (U+1800-U+18AF, includes the free variation
# selectors U+180B-U+180F), the Mongolian supplement block, the narrow no-break
# space used inside traditional words, and invisible joiners that only make
# sense next to them.
_TRAD = re.compile("[᠀-᢯\U00011660-\U0001167F ​-‍⁠﻿]")
_WS = re.compile(r"\s+")
_EMPTY_BRACKETS = re.compile(r"\(\s*\)|\[\s*\]|«\s*»|“\s*”|\"\s*\"")
_EDGE_PUNCT = " ,;:/|-–—·"
_ADMIN_WORDS = re.compile(r"(?<!\w)(аймаг|сум|дүүрэг)(?!\w)", re.IGNORECASE)


def _is_cyrillic_char(ch: str) -> bool:
    return "Ѐ" <= ch <= "ԯ"


def has_cyrillic(text: str) -> bool:
    return any(_is_cyrillic_char(ch) and ch.isalpha() for ch in text)


def has_traditional(text: str) -> bool:
    """Any character of the traditional Mongolian script blocks."""
    return any("᠀" <= ch <= "᢯" or "\U00011660" <= ch <= "\U0001167f" for ch in text)


def is_cyrillic_text(text: str) -> bool:
    """True when the text has Cyrillic letters and no letters of any other script."""
    seen = False
    for ch in text:
        if not ch.isalpha():
            continue
        if _is_cyrillic_char(ch):
            seen = True
        else:
            return False
    return seen


def is_latin_text(text: str) -> bool:
    """True when every letter is Latin (incl. accented Latin) and there is at least one."""
    seen = False
    for ch in text:
        if not ch.isalpha():
            continue
        if ch.isascii() or unicodedata.name(ch, "").startswith("LATIN"):
            seen = True
        else:
            return False
    return seen


def clean(text: Optional[str]) -> str:
    """Strip traditional script and invisible joiners, tidy whitespace and stray punctuation."""
    if not text:
        return ""
    s = unicodedata.normalize("NFC", text)
    s = _TRAD.sub(" ", s)
    s = _WS.sub(" ", s).strip()
    # Removing the script can leave "Хатгал ()" or "Name -".
    prev = None
    while prev != s:
        prev = s
        s = _EMPTY_BRACKETS.sub("", s)
        s = _WS.sub(" ", s).strip().strip(_EDGE_PUNCT).strip()
    return s


def split_values(text: Optional[str]) -> list[str]:
    """OSM multi-values are separated by ';'."""
    if not text:
        return []
    return [v for v in (part.strip() for part in text.split(";")) if v]


def first_value(text: Optional[str]) -> str:
    values = split_values(text)
    return values[0] if values else ""


def pick_name(tags: Mapping[str, str], key: str = "name") -> Optional[str]:
    """name:mn when it is Cyrillic, else the plain tag with the traditional script removed."""
    mn = clean(first_value(tags.get(f"{key}:mn")))
    if mn and is_cyrillic_text(mn):
        return mn
    plain = clean(first_value(tags.get(key)))
    if plain:
        return plain
    # name:mn that is not purely Cyrillic is still better than nothing.
    return mn or None


def strip_admin_words(name: str) -> str:
    """'Өвөрхангай аймаг' -> 'Өвөрхангай', 'Хужирт сум' -> 'Хужирт', 'Баянзүрх дүүрэг' -> 'Баянзүрх'."""
    return _WS.sub(" ", _ADMIN_WORDS.sub(" ", name)).strip().strip(_EDGE_PUNCT).strip()


def latin_name(tags: Mapping[str, str], keys: Iterable[str] = ("name:en", "int_name", "name:latin")) -> Optional[str]:
    for key in keys:
        value = clean(first_value(tags.get(key)))
        if value and is_latin_text(value):
            return value
    return None


ALT_KEYS = (
    "old_name",
    "old_name:mn",
    "alt_name",
    "alt_name:mn",
    "short_name",
    "short_name:mn",
    "official_name",
    "official_name:mn",
)


def alt_names(tags: Mapping[str, str], name: str, keys: Iterable[str] = ALT_KEYS) -> list[str]:
    """Other Cyrillic names people search by, cleaned, without the display name, deduplicated."""
    out: list[str] = []
    seen = {fold(name)}
    for key in keys:
        for raw in split_values(tags.get(key)):
            value = clean(raw)
            if not value or not is_cyrillic_text(value):
                continue
            folded = fold(value)
            if folded in seen:
                continue
            seen.add(folded)
            out.append(value)
    return out


def fold(text: str) -> str:
    """Comparison key: case-insensitive, ё=е, spaces and hyphens ignored."""
    s = text.casefold().replace("ё", "е")
    return re.sub(r"[\s\-‐-―'’`\"«».,]", "", s)


# ---------------------------------------------------------------------------
# Display-name tidying (places, lakes; fuel uses fix_homoglyphs too)
# ---------------------------------------------------------------------------

# Latin letters typed inside Cyrillic words that look exactly like one Cyrillic letter.
# «y» is left out on purpose: it is used both for «у» and for «ү» («Гyн Нуур» is Гүн,
# «Мöнх тyr» could be туг or түг), so a name that still has Latin letters after this map is
# not guessed at.
HOMOGLYPHS = {
    "a": "а", "e": "е", "o": "о", "p": "р", "c": "с", "x": "х", "ö": "ө", "ü": "ү",
    "A": "А", "B": "В", "E": "Е", "K": "К", "M": "М", "H": "Н", "O": "О", "P": "Р",
    "C": "С", "T": "Т", "X": "Х", "Ö": "Ө", "Ü": "Ү",
}  # fmt: skip


def has_latin(text: str) -> bool:
    return any(ch.isalpha() and (ch.isascii() or unicodedata.name(ch, "").startswith("LATIN")) for ch in text)


def fix_homoglyphs(text: str) -> str:
    """Replace look-alike Latin letters inside a name that is otherwise Cyrillic («Туяa» -> «Туяа»).
    Text without Cyrillic letters is returned unchanged: «Xorc» is a Latin word, not a typo."""
    if not text or not has_cyrillic(text) or not has_latin(text):
        return text
    return "".join(HOMOGLYPHS.get(ch, ch) for ch in text)


# Words that only occur in Russian names (Soviet-era map imports such as «озеро Дзун-Хол-Нур»,
# «65 лет победы при Халкин-Голе»). A name containing one is not shown.
RUSSIAN_WORDS = {"озеро", "перевал", "лет", "победы", "при", "гора", "река", "посёлок", "поселок", "село"}
# Soviet topographic maps write «даваа» (pass) as «-Даба» / «-Дава» / «-Дабан»: «Байрмын-Даба».
_SOVIET_PASS = re.compile(r"^(.+?)[\s-]+(?:Даба|Дава|Дабан)$")
# ... and «нуур» (lake) as «-Нур»: «Бага-Нур», «Их Хаг Нур». Only for non-settlements: a village
# name is a proper name whole and is not rewritten.
_SOVIET_LAKE = re.compile(r"^(.+?)[\s-]+Нур$")
# Generic geographic terms are lower case in Mongolian names («Хөвсгөл нуур», «Хадат даваа»).
GENERIC_TERMS = {"нуур", "даваа", "гол", "уул", "хөтөл", "рашаан", "амралт", "зуслан", "бааз", "баг", "сум", "булаг", "хийд"}
# Known misspellings of a generic term at the end of a name (OSM n11221911023 «Дуутын даваө»).
GENERIC_TYPOS = {"даваө": "даваа"}
# Trailing parenthetical, slash or comma part: «Пургон даваа (Турагийн даваа)», «Ойгур /Согог»,
# «Хорьдолын даваа, 2238.0м», «7-р микрорайон (барилга байгууламж)».
_SUFFIX = re.compile(r"^(?P<main>[^(/,]+?)\s*(?:\((?P<paren>[^)]*)\)?|/(?P<slash>[^/]*)/?|,(?P<comma>.*))\s*$")
_YEAR = re.compile(r"(?<!\d)(19|20)\d\d(?!\d)")


def _sentence_case(text: str) -> str:
    """«ОНОНГИЙН ХАЛУУН РАШААН» -> «Ононгийн халуун рашаан»; «ХАН-УУЛ» -> «Хан-Уул»."""
    words = text.lower().split(" ")
    first = "-".join(part[:1].upper() + part[1:] for part in words[0].split("-"))
    return " ".join([first, *words[1:]])


def tidy_name(name: str, generic_lower: bool = True) -> tuple[Optional[str], list[str]]:
    """A display name in Mongolian Cyrillic, or None when there is none to show.

    Returns (name, extra_alt): extra_alt holds Cyrillic names split off the main one
    («Ойгур /Согог» -> «Ойгур», ["Согог"]) and the original spelling when it was rewritten
    («Байрмын-Даба» -> «Байрмын даваа», ["Байрмын-Даба"]), so search still finds it.
    generic_lower=False keeps «Баян Нуур» as written (settlement names are proper names whole)."""
    alts: list[str] = []
    s = clean(fix_homoglyphs(name))
    if not s:
        return None, []
    m = _SUFFIX.match(s)
    if m and m.group("main").strip():
        extra = next((m.group(k) for k in ("paren", "slash", "comma") if m.group(k) is not None), "")
        s = m.group("main").strip()
        extra = clean(extra)
        if extra and is_cyrillic_text(extra) and extra[0].isupper() and not re.search(r"\d", extra):
            alts.append(extra)
    if not is_cyrillic_text(s):
        return None, []
    words = s.split()
    if any(w.lower().strip(",.") in RUSSIAN_WORDS for w in words):
        return None, []
    original = s
    pm = _SOVIET_PASS.match(s)
    if pm:
        s = f"{pm.group(1)} даваа"
    lm = _SOVIET_LAKE.match(s) if generic_lower else None
    if lm:
        s = f"{lm.group(1)} нуур"
    words = s.split(" ")
    last = words[-1]
    if last.lower() in GENERIC_TYPOS:
        words[-1] = GENERIC_TYPOS[last.lower()]
    letters = [ch for ch in s if ch.isalpha()]
    if len(letters) > 4 and all(ch.isupper() for ch in letters):
        words = _sentence_case(" ".join(words)).split(" ")
    if generic_lower and len(words) >= 2 and words[-1].lower() in GENERIC_TERMS and words[-1][:1].isupper():
        words[-1] = words[-1].lower()
    s = " ".join(words)
    if s[:1].islower():
        s = s[:1].upper() + s[1:]
    if s != original and fold(s) != fold(original):
        alts.append(original)
    return s, alts


def is_junk_name(name: str) -> bool:
    """Mapper notes rather than names: a year («Элстэй манхантай гол Яг 2020»), digits glued to
    letters («Сарьдагийн хийд-360жил», «19р талбай»)."""
    if _YEAR.search(name):
        return True
    return bool(re.search(r"\d[^\W\d_]|[^\W\d_]\d", name.replace("-р ", " ").replace("-н ", " ")))
