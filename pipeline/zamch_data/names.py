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
