"""Fuel station names and brands as the app shows them (FuelStation.name / .brand).

OSM's amenity=fuel names in Mongolia mix a company name with generic words and notes:
«Петровис ШТС 2», «"Шунхлай" шатахуун түгээх газар», «Shunhlai Inc», «МТ ШТС», «МТШ»,
«Сод Монгол Групп ШТС», «Open - 2026», «Petrol». The app already says «ШТС», so:

- name: the canonical brand when the name is a brand (plus generic words and a branch
  number), else the remaining Cyrillic name («Бадрал ШТС» -> «Бадрал»), else nothing.
- brand: the canonical brand found in name, brand, operator or name:en, else nothing.

Canonical brands and how each alias was checked (OSM extract of 2026-12-05, 1 271 stations).
A Latin spelling maps to a Cyrillic brand only where mappers in Mongolia write that brand
in Cyrillic on other stations; Latin names with no such Cyrillic form are not shown.
Company names follow Mongolian spelling: first word capitalised, common nouns lower case
(«Магнай трейд», «Жаст ойл»), proper nouns and initialisms as written («Сод Монгол», «ТЭС»).

  Петровис       Петровис/ПЕТРОВИС/петровис on 90+ stations; Petrovis, Petrovic,
                 Petrovis Inc; typos Петровес, рэтровис.
  Шунхлай        Шунхлай on 40+ stations; Shunhlai, Shunkhlai, Shunhlai Inc, shunkhlai shts.
  Сод Монгол     Сод Монгол / Сод монгол / Сод Монгол Групп on 35+ stations; Sod Mongol,
                 Sod Mongol Group, SMG (its initials, name:en), CodMongol, «Cод монголгрупп».
  Магнай трейд   The company behind the «МТ» stations: МТ / MT / МТ ШТС on 60+ stations,
                 «МТ трейд», «MTрейд», «Магнай трейд/трэйд», МТШ (two stations in Эрдэнэт).
  ТЭС петролиум  ТЭС/Тэс on 20+ stations. Spelled «Петролиум» on 26 stations and
                 «Петролеум» on 4, so the majority spelling. Tes, TES, Tes Petroleum (LLC),
                 Tes petrilium, «T3C» (Latin), «Тес».
  НИК            НИК/Ник on 10 stations; NIC, Nic, NIK, nik.
  Жаст ойл       Жаст ойл / Жаст Ойл on 19 stations (operator too); Just Oil.
  Монсуль        Монсуль on 6 stations, «Монсуль ХХК».
  М-Ойл          М-Ойл / М-ойл on 4 stations; M-Oil, M-OIL, MOil.
  Синчи ойл      Синчи-Ойл / Синчи Оил / Синчи ойл on 4 stations; Sinchi oil.
  Шижир ойл      Шижир ойл on 2 stations; typo «шижиг оил».
  Хөрс           Хөрс on 5 stations (name, brand, operator).

Autogas-only companies (Дашваанжил, Юнигаз, Гор газ) and stations named АХЦС / АГЗС /
Автогаз / LPG sell only liquefied gas. A petrol or diesel car cannot fill up there, so they
are left out of fuel.json (the fuel-gap figure would otherwise be wrong); their fuel:* tags
are not trusted, because the same mapper tagged octane_92 and diesel on every station of a
batch, autogas ones included.

Brand tags that are known to be wrong in Mongolia are ignored: «Petrom» (a Romanian brand,
applied from the editor's brand list to 26 stations of all companies), «Роснефть»/«Mobil»
(no stations in Mongolia; the Роснефть one is named «Тес»), «petroleum oil diesel», «76».
"""

from __future__ import annotations

import re
from typing import Mapping, Optional

from .names import clean, first_value, fix_homoglyphs, has_cyrillic, has_latin, is_cyrillic_text, tidy_name

PETROL_BRANDS: dict[str, list[str]] = {
    "Петровис": ["петровис", "petrovis", "petrovic", "петровес", "рэтровис"],
    "Шунхлай": ["шунхлай", "shunhlai", "shunkhlai", "shonhlai"],
    "Сод Монгол": ["содмонгол", "содмонголгрупп", "sodmongol", "sodmongolgroup", "codmongol", "smg"],
    "Магнай трейд": ["магнайтрейд", "магнайтрэйд", "magnaitrade", "мт", "mt", "мтш", "мттрейд", "мтрейд"],
    "ТЭС петролиум": ["тэс", "тес", "tes", "t3c", "тэспетролиум", "тэспетролеум", "tespetroleum", "tespetrilium", "tespetrolium"],
    "НИК": ["ник", "nic", "nik"],
    "Жаст ойл": ["жастойл", "жаст", "justoil"],
    "Монсуль": ["монсуль", "monsul"],
    "М-Ойл": ["мойл", "moil"],
    "Синчи ойл": ["синчиойл", "синчиоил", "sinchioil"],
    "Шижир ойл": ["шижиройл", "шижигоил"],
    "Хөрс": ["хөрс"],
}
LPG_BRANDS: dict[str, list[str]] = {
    "Дашваанжил": ["дашваанжил", "дашіваанжил", "dashvaanjil"],
    "Юнигаз": ["юнигаз", "unigas", "unigaz"],
    "Гор газ": ["горгаз", "gorgas"],
}
# Words that only say "an (autogas) station": АХЦС = авто хий цэнэглэх станц, АГЗС (Russian).
LPG_WORDS = {"ахцс", "агзс", "автогаз", "lpg", "ags"}
IGNORED_BRAND_TAGS = {"petrom", "роснефть", "rosneft", "mobil", "petroleumoildiesel", "76", "中国石油", "petrochina"}

_ALIASES: dict[str, tuple[str, bool]] = {}
for _canon, _keys in PETROL_BRANDS.items():
    for _k in _keys:
        _ALIASES[_k] = (_canon, False)
for _canon, _keys in LPG_BRANDS.items():
    for _k in _keys:
        _ALIASES[_k] = (_canon, True)

# Generic phrases removed from a name before anything else (longest first, case-insensitive).
_GENERIC_PHRASES = [
    r"шатахуун\s+түгээх\s+станц",
    r"шатахуун\s+түгээх\s+газар",
    r"шатхуун\s+түгээх\s+газар",
    r"бензин\s+түгээх\s+газар",
    r"шатахуун\s+түгээх",
    r"бензин\s+колонк",
    r"бинзен\s+колонк",
    r"бензин\s+клонк",
    r"shatguun\s+tvgegvvr",
    r"ахуйн\s+газ",
    r"(?:independent\s+)?(?:petroleum|petrol|gas|oil|fuel)\s+stations?",
    r"-\s*petroleum\s+station",
]
# Single words that carry no name (ШТС and its typos, legal forms, "fuel", "petrol"...).
_GENERIC_WORDS = {
    "штс", "шст", "шгс", "азс", "ахцс", "агзс", "хxк", "ххк", "llc", "inc", "co", "ltd",
    "колонк", "клонк", "шатахуун", "бензин", "газ", "станц", "хувийн", "fuel", "petrol", "gas",
    "station", "shts", "klonk", "автогаз", "lpg", "ags", "independent", "open", "visa", "card",
}  # fmt: skip
# Whole names that are notes, not names.
_JUNK_NAMES = {"нефтьхангамжбааз", "тзс"}

_QUOTES = re.compile(r"[\"'«»“”„`]")
_BRANCH = re.compile(r"№\s*\d+|(?<=[^\W\d_])\d+\b|\b\d+\b")
_SEP = re.compile(r"\s+[-–—]\s+|[/()\[\],;]")


def fold(text: str) -> str:
    s = fix_homoglyphs(text).casefold().replace("ё", "е")
    return re.sub(r"[\s\-‐-―'’`\".,«»№]", "", s)


def _words(text: str) -> list[str]:
    s = _QUOTES.sub(" ", text)
    for phrase in _GENERIC_PHRASES:
        s = re.sub(phrase, " ", s, flags=re.IGNORECASE)
    s = _SEP.sub(" ", s)
    s = _BRANCH.sub(" ", s)
    return [w for w in s.split() if w.strip("-–—.")]


def find_brands(text: Optional[str]) -> list[tuple[str, bool]]:
    """Canonical brands in a tag value, in order of appearance: [(brand, is_lpg)]."""
    if not text:
        return []
    # Hyphens split too: «НИК-ПЕТРОВИС», «Тэс-петролиум», «М-Ойл» (re-joined by the n-grams).
    words = [part for w in _words(text) for part in re.split(r"[-–—.]+", w) if part]
    found: list[tuple[str, bool]] = []
    i = 0
    while i < len(words):
        hit = None
        for n in (3, 2, 1):
            if i + n > len(words):
                continue
            key = fold("".join(words[i : i + n]))
            if key in _ALIASES:
                hit = (_ALIASES[key], n)
                break
        if hit:
            if hit[0] not in found:
                found.append(hit[0])
            i += hit[1]
        else:
            i += 1
    return found


def has_lpg_word(text: Optional[str]) -> bool:
    if not text:
        return False
    return any(fold(w) in LPG_WORDS for w in re.split(r"[\s\-/()]+", text))


def plain_name(text: Optional[str]) -> Optional[str]:
    """A non-brand station name in Cyrillic with generic words removed, or None."""
    if not text:
        return None
    s = clean(fix_homoglyphs(text))
    words = [w for w in _words(s) if fold(w) not in _GENERIC_WORDS]
    if not words:
        return None
    s = " ".join(words).strip(" -–—.")
    if not s or fold(s) in _JUNK_NAMES:
        return None
    if not is_cyrillic_text(s):
        # «Risjan - Автогаз»: keep a Cyrillic part only when it is not generic (handled above).
        return None
    letters = [ch for ch in s if ch.isalpha()]
    if len(letters) < 2:
        return None
    if re.search(r"\s(баг|сум)$", s, re.IGNORECASE):
        return None  # «Хулж баг»: where it is, not what it is called
    name, _ = tidy_name(s, generic_lower=False)
    return name


def normalize_station(tags: Mapping[str, str]) -> dict:
    """{"name", "brand", "lpg_only", "closed"} for one amenity=fuel object."""
    name_mn = clean(first_value(tags.get("name:mn")))
    name = clean(first_value(tags.get("name")))
    names = [n for n in (name_mn, name) if n]
    brand_tag = clean(first_value(tags.get("brand")))
    if fold(brand_tag) in IGNORED_BRAND_TAGS:
        brand_tag = ""
    operator = clean(first_value(tags.get("operator")))
    name_en = clean(first_value(tags.get("name:en")))

    name_brands: list[tuple[str, bool]] = []
    for n in names:
        for b in find_brands(n):
            if b not in name_brands:
                name_brands.append(b)
    other_brands: list[tuple[str, bool]] = []
    for v in (brand_tag, operator, name_en):
        for b in find_brands(v):
            if b not in other_brands and b not in name_brands:
                other_brands.append(b)
    brands = name_brands + other_brands
    petrol = [b for b, lpg in brands if not lpg]
    lpg_brands = [b for b, lpg in brands if lpg]
    lpg_word = any(has_lpg_word(v) for v in (*names, brand_tag, operator, name_en))
    lpg_only = bool(lpg_brands or lpg_word) and not petrol and tags.get("fuel:lpg") != "no"

    out_brand = petrol[0] if petrol else (lpg_brands[0] if lpg_brands else None)
    out_name: Optional[str] = None
    if name_brands:
        out_name = name_brands[0][0]
    else:
        for n in names:
            out_name = plain_name(n)
            if out_name:
                break
    desc = " ".join(tags.get(k, "") for k in ("description", "note", "disused", "opening_hours")).lower()
    closed = bool(re.search(r"geschlossen|\bclosed\b|хаагдсан|ажиллахгүй", desc)) or tags.get("opening_hours", "").strip().lower() == "off"
    return {"name": out_name, "brand": out_brand, "lpg_only": lpg_only, "closed": closed}


def is_latin_only(text: str) -> bool:
    return bool(text) and has_latin(text) and not has_cyrillic(text)
