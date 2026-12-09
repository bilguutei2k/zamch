"""Places (PlacesFile in src/contracts.ts): settlements, UB districts and quarters, lakes, passes,
border crossings, camps, airports, protected areas and sights."""

from __future__ import annotations

import collections
import math
import re
from dataclasses import dataclass, field
from typing import Optional

import numpy as np
import shapely
import shapely.affinity
import shapely.ops
from shapely.geometry import MultiPolygon, Point, Polygon
from shapely.ops import polylabel

from .admin import UB_NAME, AdminIndex
from .geom import M_PER_DEG, RAD, GridIndex, haversine_m
from .names import (
    alt_names,
    fix_homoglyphs,
    fold,
    has_cyrillic,
    has_traditional,
    is_cyrillic_text,
    is_junk_name,
    latin_name,
    pick_name,
    tidy_name,
)
from .osm_read import CAMP_VALUES, PROTECTED_BOUNDARIES, SIGHT_HISTORIC, SIGHT_NATURAL, SIGHT_TOURISM, Feature
from .quarters import QUARTERS, SPREAD_M

RANK = {
    "capital": 100,
    "aimag": 90,
    "town": 70,
    "airport": 60,
    "border": 55,
    "park": 50,
    "lake": 50,
    "village": 45,
    "district": 40,
    "sight": 35,
    "camp": 30,
    "pass": 25,
}
# An airport tagged aerodrome:type=international (Чингис хаан) leads «нисэх буудал».
RANK_INTERNATIONAL_AIRPORT = 65
FAMILY = {
    "capital": "settlement",
    "aimag": "settlement",
    "town": "settlement",
    "village": "settlement",
    "district": "settlement",
    "lake": "lake",
    "pass": "pass",
    "border": "border",
    "camp": "camp",
    "airport": "airport",
    "park": "park",
    "sight": "sight",
}
NEW_KINDS = ("airport", "park", "sight")

# The 21 aimag centres, keyed by aimag (names as cleaned from OSM admin boundaries).
AIMAG_CENTRES: dict[str, str] = {
    "Архангай": "Цэцэрлэг",
    "Баян-Өлгий": "Өлгий",
    "Баянхонгор": "Баянхонгор",
    "Булган": "Булган",
    "Говь-Алтай": "Алтай",
    "Говьсүмбэр": "Чойр",
    "Дархан-Уул": "Дархан",
    "Дорноговь": "Сайншанд",
    "Дорнод": "Чойбалсан",
    "Дундговь": "Мандалговь",
    "Завхан": "Улиастай",
    "Орхон": "Эрдэнэт",
    "Өвөрхангай": "Арвайхээр",
    "Өмнөговь": "Даланзадгад",
    "Сүхбаатар": "Баруун-Урт",
    "Сэлэнгэ": "Сүхбаатар",
    "Төв": "Зуунмод",
    "Увс": "Улаангом",
    "Ховд": "Ховд",
    "Хөвсгөл": "Мөрөн",
    "Хэнтий": "Чингис хот",
}

MIN_LAKE_KM2 = 2.0
DEDUPE_M = 5000.0
# A settlement mapped as an area has its point at the polygon's centre, which can sit several
# km from the node of the same village when the polygon covers pasture too (Түнэл, Хөвсгөл:
# r7305528 is 6.4 km from n2001144813). Same kind, same name, same soum, one of them an area:
# one place up to this distance. A soum has one centre, so this cannot join two real villages.
DEDUPE_AREA_SAME_SOUM_M = 10000.0
CITY_DISTRICT_RADIUS_M = 6000.0

# Names that are garbled beyond what tidy_name() can see, keyed by OSM id with the exact name
# they had when checked; an entry stops applying as soon as the name changes in OSM.
# Value None = not shown.
NAME_OVERRIDES: dict[str, tuple[str, Optional[str]]] = {
    # «Сургуулийн төв» (school centre) typed with п for л and в for ө; a hamlet in Баян-Өлгий.
    "n725122490": ("Сургуупиин Твв", None),
    # A stray й in the genitive of Хужирт («Хужиртын»); a pass in Жаргалант, Архангай.
    "n4884768315": ("Цагаан Хужиртыйн даваа", "Цагаан Хужиртын даваа"),
    # The sanatorium's reception desk; the place is the sanatorium.
    "n7679423886": ("Бигэр элсэн сувилал хүлээн авах", "Бигэр элсэн сувилал"),
    # «Нижний» is Russian («lower»); a lake on the border in the far north-east of Дорнод.
    "w61561596": ("Нижний Мукэй", None),
}

# Other names people search a settlement by that OSM does not carry as alt_name, keyed by
# (display name, aimag); each entry cites the OSM tags it rests on. Cyrillic only (Place.alt);
# search folds Latin input onto them («karakorum», «kharkhorum»).
EXTRA_ALT: dict[tuple[str, str], tuple[str, ...]] = {
    # The town beside the ruins of the old capital. The town's own name:ru is «Каракорум»
    # (n690895589); the ruins are «Хар Хорум» (n295710117: alt_name Каракорум, name:en Karakorum)
    # and the archaeological site «Хархорум» (w245259484: name:en Karakorum).
    ("Хархорин", "Өвөрхангай"): ("Хархорум", "Каракорум"),
}
# --- Camps (review round 4, qa-6) ---------------------------------------------------------
# tourism=camp_site in Mongolia marks tourist ger camps, but also herders' seasonal camps («Бааяа
# ахын өвөлжөө»), a relative's household («Лхагва Ах»), mines, wells, bridges and notes about the
# road. The app calls every camp «Жуулчны бааз», which invites strangers to a family's winter camp.
# So a camp is kept only when it is a camp_site and either its name says it takes visitors
# (CAMP_WORDS) or it carries a business's contact tags (CAMP_CONTACT_TAGS), and nothing in its name
# says it is a household or a seasonal camp (CAMP_HOUSEHOLD) or something other than a camp
# (CAMP_OTHER). Mountain and wilderness huts are shelters, not tourist camps. A camp_site named
# after a mineral spring («Ононгийн халуун рашаан») is the spring: a sight.
CAMP_WORDS = re.compile(
    r"бааз|\bбаз\b|жуулчин|жуулчны|\bжб\b|кэмп|кемп|камп|амралт|резорт|ресорт|сувилал|\bотог\b|каравансерай|лодж", re.IGNORECASE
)
CAMP_CONTACT_TAGS = ("phone", "website", "email", "operator", "opening_hours", "internet_access", "contact:")
CAMP_HOUSEHOLD = re.compile(
    r"өвөлжөө|хаваржаа|намаржаа|зуслан|\b(?:ахын|эгчийн|ах|эгч|эмээ|айл)\b|(?:^|\s)гэр$|ийнх$", re.IGNORECASE
)
CAMP_OTHER = re.compile(
    r"уурхай|худаг|цооног|гүүр|\bпост\b|застав|кабел|судалгаа|\bххк\b|төхк|трейд|транс|салдаг|\bрүү\b|замд$|^зам$|аймаг|кэймп",
    re.IGNORECASE,
)
# Names that only say what the place is, without a name of its own.
CAMP_GENERIC = {"жуулчны бааз", "кемпинг", "кэмпинг", "майхантай буудаллах газар", "отоглох цэг", "амралтын газар", "бааз"}
_SPRING = re.compile(r"\bрашаан$", re.IGNORECASE)


def camp_verdict(tags: dict[str, str], name: str) -> Optional[str]:
    """None to keep a camp, "sight" for a spring, else the reason it is left out."""
    if tags.get("tourism") != "camp_site":
        return "camp: a mountain or wilderness hut, not a tourist camp"
    if _SPRING.search(name):
        return "sight"
    if name.strip().lower() in CAMP_GENERIC:
        return "camp: no name of its own"
    if CAMP_HOUSEHOLD.search(name):
        return "camp: a household or a seasonal camp"
    if CAMP_OTHER.search(name):
        return "camp: a mine, well, bridge, post or road note"
    if CAMP_WORDS.search(name) or any(k.startswith(CAMP_CONTACT_TAGS) for k in tags):
        return None
    return "camp: nothing says it takes visitors"


# A mountain pass farther than this from every road in the graph is not on a road anyone can
# route over (review finding qa-6); it is left out of places.json.
PASS_MAX_ROAD_M = 2000.0

_TRAILING_ADMIN = re.compile(r"\s+(сум|дүүрэг|аймаг)$", re.IGNORECASE)
_ELE = re.compile(r"-?\d+(?:[.,]\d+)?")


# --- Airports, protected areas, sights (review round 3, qa-6) --------------------------------

# Protected areas known by a shorter name than their official one, keyed by OSM id with the
# official name they had when checked (the entry stops applying when the name changes). The
# official name stays a search name (Place.alt), and the app reads its category from it.
PARK_NAMES: dict[str, tuple[str, str]] = {
    "r5973193": ("Хустайн Байгалийн Цогцолборт Газар", "Хустай"),
    "r19595781": ("Онон Балжийн байгалийн цогцолборт газар", "Онон-Балж"),
    "r21785019": ("Нөмрөгийн дархан цаазат газрын", "Нөмрөг"),
    "w1305423893": ("Богдхан уулын дархан цаазат газар", "Богдхан уул"),
    "r3126181": ("Алтай Таван богд байгалийн цогцолбор газар", "Алтай Таван Богд"),
    "w1014951105": ("Бурхан Халдун уул түүнийг тойрсон бүс нутаг", "Бурхан Халдун"),
    "w49186176": ("Уран-Тогоо Тулга уулын дурсгалт газар", "Уран-Тогоо Тулга уул"),
}
# A protected area mapped as a polygon smaller than this is a city park or a plot, not a destination.
MIN_PARK_KM2 = 1.0
# snap_area_sights() moves a sight to its edge only when that is this much closer to a road.
SNAP_AREA_GAIN_M = 1000.0
# Sights are features with a wikidata or wikipedia tag (tourism attraction/viewpoint, natural and
# historic features, Buddhist monasteries), plus named features of these natural kinds, which
# are destinations by nature even without one:
SIGHT_NATURAL_ANY = {"volcano", "sand", "gorge", "cave_entrance", "hot_spring"}
# Well-known destinations OSM tags only as tourism=attraction/viewpoint or as a monastery without
# wikidata, keyed by OSM id with the name they had when checked.
SIGHT_ALLOW: dict[str, str] = {
    "n4934871521": "Баянзаг",  # name:ru «Скалы Баянзаг (Пылающие скалы)»
    "n701857032": "Бага газрын чулуу",
    "n2360403032": "Улаан Цутгалан",  # the Orkhon waterfall (n2078132147 has only a Russian name)
    "n479940383": "Онгийн хийд",
    "n3887583330": "Хамрийн хийд",
    "n4006545682": "Шивэртийн халуун рашаан",
    "n4218403997": "Их тэнгэрийн ам",
    "n6366690490": "Өгөөдэй хааны ордон",
}
# Not shown although they qualify: the name is a Russian rendering.
SIGHT_EXCLUDE: dict[str, str] = {
    "n659656263": "Мунку-Сардык",  # Мөнх Сарьдаг; OSM has only the Russian spelling
}
# Words and endings that only occur in Russian names of these kinds («Орхонский водопад»,
# «Аэропорт Ховд», «Заповедник ...»).
RUSSIAN_DESTINATION_WORDS = {
    "аэропорт", "водопад", "заповедник", "заказник", "национальный", "парк", "хребет", "котловина",
    "горы", "долина", "скалы", "пещера", "вулкан", "монастырь", "зона", "покоя", "озеро",
}  # fmt: skip
_RUSSIAN_ADJ = re.compile(r"(ский|ская|ское|ские|ный|ная|ное)$")
# Generic words written lower case at the end of a sight's name («Ёлын ам», «Хонгорын элс»).
SIGHT_TERMS = {"ам", "элс", "хад", "чулуу", "агуй", "хүрхрээ", "хавцал", "суварга", "сүм", "туурь", "хөшөө", "оргил", "цутгалан", "хийд", "рашаан", "уул"}
# Official categories of protected areas, as they end an official name.
PARK_CATEGORY = re.compile(
    r"\s+(байгалийн\s+цогцолборт?\s+газар|дархан\s+цаазат\s+газр(?:ын)?|дархан\s+цаазат\s+газар|(?:байгалийн\s+)?дурсгалт\s+газар|байгалийн\s+нөөц\s+газар)$",
    re.IGNORECASE,
)
_AIRPORT_GENERIC = re.compile(r"\s*\bнисэх(?:\s+онгоцны)?\s+буудал\b", re.IGNORECASE)


def looks_russian(name: str) -> bool:
    words = [w.strip(",.«»\"()").lower() for w in re.split(r"[\s-]+", name)]
    return any(w in RUSSIAN_DESTINATION_WORDS or (len(w) > 4 and _RUSSIAN_ADJ.search(w)) for w in words)


def is_sight(f: Feature) -> bool:
    t = f.tags
    if f.id in SIGHT_EXCLUDE:
        return False
    if f.id in SIGHT_ALLOW:
        return True
    if t.get("natural") == "water" or t.get("tourism") == "museum":
        return False
    wiki = "wikidata" in t or "wikipedia" in t
    kind_ok = (
        t.get("tourism") in SIGHT_TOURISM
        or t.get("natural") in SIGHT_NATURAL
        or t.get("historic") in SIGHT_HISTORIC
        or (t.get("amenity") == "place_of_worship" and t.get("religion") == "buddhist")
    )
    return (wiki and kind_ok) or t.get("natural") in SIGHT_NATURAL_ANY


def lower_last_term(name: str, terms: set[str]) -> str:
    words = name.split(" ")
    if len(words) >= 2 and words[-1].lower() in terms:
        words[-1] = words[-1].lower()
    return " ".join(words)


def airport_name(name: str) -> Optional[str]:
    """«Мөрөн Нисэх Буудал», «Эрдэнэт Нисэх онгоцны буудал» -> «… нисэх буудал»; «Хатгал» ->
    «Хатгал нисэх буудал». None when nothing but the generic words is left («Онгоцны буудал»)."""
    proper = _AIRPORT_GENERIC.sub("", name).strip(" -,")
    proper = re.sub(r"\s+олон\s+улсын$", "", proper, flags=re.IGNORECASE).strip()
    if not proper or proper.lower() in {"онгоцны буудал", "буудал", "нисэх"}:
        return None
    intl = re.search(r"\bолон\s+улсын\b", name, re.IGNORECASE)
    return f"{proper} олон улсын нисэх буудал" if intl else f"{proper} нисэх буудал"


def park_name(f: Feature, name: str) -> tuple[str, list[str]]:
    """(display name, extra search names) of a protected area."""
    known = PARK_NAMES.get(f.id)
    if known and fold(known[0]) == fold(name):
        return known[1], [lower_park_category(name)]
    return lower_park_category(name), []


def lower_park_category(name: str) -> str:
    m = PARK_CATEGORY.search(name)
    return name[: m.start()] + m.group(0).lower() if m else name


@dataclass
class Candidate:
    id: str
    name: str
    kind: str
    lon: float
    lat: float
    source: int  # 0 node, 1 way, 2 relation, 3 admin boundary
    osm_place: Optional[str] = None
    osm_capital: Optional[str] = None  # OSM capital=* (aimag centres carry capital=4)
    population: int = 0
    latin: Optional[str] = None
    alt: list[str] = field(default_factory=list)
    ele: Optional[int] = None
    area_km2: float = 0.0
    aimag: Optional[str] = None
    soum: Optional[str] = None
    in_ub: bool = False
    soum_unit: Optional[int] = None  # relation id of the soum (level-6 unit) the place lies in
    soum_centre: bool = False  # the soum's admin_centre member is this node
    node: int = -1
    snap_m: float = math.inf
    rank_override: Optional[int] = None
    wikidata: Optional[str] = None
    # The polygon of an area feature, kept until anchor_destinations() has placed it.
    geom: Optional[shapely.Geometry] = None
    # A lake's polygon, kept until reach_lakes() has put the lake on its shore.
    shore: Optional[shapely.Geometry] = None

    @property
    def family(self) -> str:
        return FAMILY[self.kind]

    @property
    def rank(self) -> int:
        return self.rank_override if self.rank_override is not None else RANK[self.kind]


def raw_display_name(tags: dict[str, str]) -> Optional[str]:
    """The Cyrillic part of the OSM name, before tidy_name()."""
    name = pick_name(tags)
    if not name:
        return None
    name = fix_homoglyphs(name)
    if not is_cyrillic_text(name) and has_cyrillic(name):
        # "Хатгал / Khatgal", "Хатгал (Khatgal)": keep the Cyrillic part.
        for part in re.split(r"\s[-\u2013\u2014]\s|[/()|;,\[\]]", name):
            part = part.strip(" -")
            if part and is_cyrillic_text(part):
                name = part
                break
    if not has_cyrillic(name) or has_traditional(name):
        return None
    return name


def place_name(tags: dict[str, str], kind: str = "town", osm_id: Optional[str] = None) -> tuple[Optional[str], list[str]]:
    """(display name, extra alt names) or (None, []) when nothing presentable remains.
    See names.tidy_name for the rules."""
    raw = raw_display_name(tags)
    if not raw:
        return None, []
    if osm_id in NAME_OVERRIDES and NAME_OVERRIDES[osm_id][0] == raw:
        fixed = NAME_OVERRIDES[osm_id][1]
        return (fixed, [raw]) if fixed else (None, [])
    name, extra = tidy_name(raw, generic_lower=FAMILY.get(kind) != "settlement")
    if name and FAMILY.get(kind) == "settlement":
        name = settlement_name(name)
    return name, extra


def display_name(tags: dict[str, str]) -> Optional[str]:
    """A Cyrillic display name or None."""
    return place_name(tags)[0]


def lake_name(tags: dict[str, str]) -> Optional[str]:
    return place_name(tags, "lake")[0]


def settlement_name(name: str) -> str:
    stripped = _TRAILING_ADMIN.sub("", name).strip()
    return stripped or name


def parse_ele(value: Optional[str]) -> Optional[int]:
    if not value:
        return None
    m = _ELE.search(value)
    if not m:
        return None
    try:
        ele = float(m.group(0).replace(",", "."))
    except ValueError:
        return None
    if "ft" in value.lower():
        ele *= 0.3048
    if not -200 <= ele <= 5000:
        return None
    return int(round(ele))


def parse_population(value: Optional[str]) -> int:
    if not value:
        return 0
    digits = re.sub(r"[\s,.]", "", value.split(";")[0])
    return int(digits) if digits.isdigit() else 0


def area_km2(geom: shapely.Geometry) -> float:
    """Area of a lon/lat polygon in km² (local equal-area scaling; fine for lakes)."""
    if geom.is_empty:
        return 0.0
    lat0 = geom.centroid.y
    return geom.area * (M_PER_DEG**2) * math.cos(lat0 * RAD) / 1e6


def inside_point(geom: shapely.Geometry) -> Point:
    """Centroid when it lies inside the polygon, else the pole of inaccessibility of the largest part."""
    if isinstance(geom, Point):
        return geom
    if geom.geom_type in ("LineString", "MultiLineString"):
        return geom.interpolate(0.5, normalized=True)
    c = geom.centroid
    if geom.contains(c):
        return c
    polys = [g for g in getattr(geom, "geoms", [geom]) if isinstance(g, Polygon)]
    if not polys:
        return geom.representative_point()
    largest = max(polys, key=lambda p: p.area)
    try:
        p = polylabel(largest, tolerance=0.0005)
        if largest.contains(p):
            return p
    except Exception:
        pass
    return largest.representative_point()


def _base(f: Feature, name: str, kind: str, pt: Point, osm_place: Optional[str] = None, extra_alt: Optional[list[str]] = None) -> Candidate:
    alt = alt_names(f.tags, name)
    seen = {fold(name)} | {fold(a) for a in alt}
    for a in extra_alt or []:
        if fold(a) not in seen:
            alt.append(a)
            seen.add(fold(a))
    return Candidate(
        id=f.id,
        name=name,
        kind=kind,
        lon=float(pt.x),
        lat=float(pt.y),
        source={"n": 0, "w": 1, "r": 2}[f.osm_type],
        osm_place=osm_place,
        osm_capital=f.tags.get("capital"),
        population=parse_population(f.tags.get("population")),
        latin=latin_name(f.tags),
        alt=alt,
        ele=parse_ele(f.tags.get("ele")),
    )


def feature_kind(f: Feature) -> Optional[str]:
    """Preliminary place kind of an OSM feature, or None if it is not a place source."""
    t = f.tags
    place = t.get("place")
    if place in ("city", "town"):
        return "town"
    if place in ("village", "hamlet"):
        return "village"
    if place in ("suburb", "quarter", "neighbourhood"):
        return "district"  # refined in refine_kinds()
    named = "name" in t or "name:mn" in t
    if t.get("natural") == "water":
        ok = t.get("water") in (None, "lake") and isinstance(f.geom, (Polygon, MultiPolygon))
        return "lake" if ok and named else None
    if t.get("mountain_pass") == "yes" or t.get("natural") == "saddle":
        return "pass" if named else None
    if t.get("barrier") == "border_control":
        return "border" if named else None
    if t.get("tourism") in CAMP_VALUES:
        return "camp" if named else None
    if t.get("aeroway") == "aerodrome":
        military = "military" in t or t.get("landuse") == "military"
        return "airport" if not military and (named or "iata" in t or "icao" in t) else None
    if t.get("boundary") in PROTECTED_BOUNDARIES or t.get("leisure") == "nature_reserve":
        return "park" if named else None
    if is_sight(f):
        return "sight" if named else None
    return None


def collect_candidates(
    features: list[Feature], country: shapely.Geometry, drops: collections.Counter, name_report: Optional[dict] = None
) -> list[Candidate]:
    """Place candidates strictly inside Mongolia with a Cyrillic name.

    Border posts on the line belong to whichever side they stand on: the Russian and
    Chinese checkpoints just outside are not Mongolian places."""
    out: list[Candidate] = []
    if name_report is None:
        name_report = {}
    for f in features:
        kind = feature_kind(f)
        if kind is None:
            continue
        family = "settlement" if kind in ("town", "village", "district") else kind
        km2 = 0.0
        if kind == "lake":
            km2 = area_km2(f.geom)
            if km2 < MIN_LAKE_KM2:
                continue
        if kind == "park" and not isinstance(f.geom, Point):
            km2 = area_km2(f.geom)
            if km2 < MIN_PARK_KM2:
                drops["park: smaller than 1 km²"] += 1
                continue
        pt = inside_point(f.geom)
        if not country.contains(pt):
            drops[f"{family}: outside Mongolia"] += 1
            continue
        raw = raw_display_name(f.tags)
        if not raw:
            unnamed = not (f.tags.get("name") or f.tags.get("name:mn"))
            drops[f"{family}: {'unnamed' if unnamed else 'no Cyrillic name'}"] += 1
            continue
        if kind == "camp" and not raw[0].isupper() and not raw[0].isdigit():
            # Proper names are capitalised; «гуанз», «дугуй хагарсан» are mappers' notes.
            drops["camp: lowercase note, not a name"] += 1
            continue
        name, extra_alt = place_name(f.tags, kind, f.id)
        if name and kind == "camp":
            verdict = camp_verdict(f.tags, name)
            if verdict == "sight":
                kind = "sight"
            elif verdict:
                drops[verdict] += 1
                camps = name_report.setdefault("camps_dropped", [])
                camps.append(f"{name} ({f.id}): {verdict.removeprefix('camp: ')}")
                continue
        if not name:
            reason = "name dropped by hand (garbled or Russian)" if f.id in NAME_OVERRIDES else "Latin letters mixed in, or a Russian name"
            drops[f"{family}: {reason}"] += 1
            examples = name_report.setdefault("dropped_examples", [])
            if len(examples) < 40:
                examples.append(f"{pick_name(f.tags)} ({f.id})")
            continue
        if is_junk_name(name):
            drops[f"{family}: a note, not a name (year or number in a word)"] += 1
            examples = name_report.setdefault("dropped_examples", [])
            if len(examples) < 40:
                examples.append(f"{pick_name(f.tags)} ({f.id})")
            continue
        if kind in NEW_KINDS:
            if looks_russian(name) or looks_russian(raw):
                drops[f"{family}: a Russian name"] += 1
                continue
            if kind == "airport":
                if "цэргийн" in name.lower():
                    drops["airport: military"] += 1
                    continue
                fixed = airport_name(name)
                if not fixed:
                    drops["airport: no name but the generic words"] += 1
                    continue
                # «… нисэх онгоцны буудал» stays a search name; a bare «Хатгал» does not (the village is).
                if _AIRPORT_GENERIC.search(name) and fold(fixed) != fold(name):
                    extra_alt = [*extra_alt, name]
                name = fixed
            elif kind == "park":
                name, more = park_name(f, name)
                name = lower_last_term(name, SIGHT_TERMS)
                extra_alt = [*extra_alt, *more]
            else:
                name = lower_last_term(name, SIGHT_TERMS)
        if name != (settlement_name(raw) if family == "settlement" else raw):
            changed = name_report.setdefault("changed", [])
            changed.append(f"{pick_name(f.tags)} -> {name}")
        c = _base(f, name, kind, pt, osm_place=f.tags.get("place"), extra_alt=extra_alt)
        c.area_km2 = km2
        if kind == "lake":
            c.shore = f.geom
        if kind in NEW_KINDS:
            c.wikidata = f.tags.get("wikidata")
            if not isinstance(f.geom, Point):
                c.geom = f.geom
            if kind == "airport":
                if f.tags.get("aerodrome:type") == "international":
                    c.rank_override = RANK_INTERNATIONAL_AIRPORT
                # IATA and ICAO codes are search names («ULN», «ZMUB»).
                seen = {fold(c.name)} | {fold(a) for a in c.alt}
                for code in (f.tags.get("iata"), f.tags.get("icao")):
                    code = (code or "").strip().upper()
                    if re.fullmatch(r"[A-Z]{3,4}", code) and fold(code) not in seen:
                        c.alt.append(code)
                        seen.add(fold(code))
        out.append(c)
    return out


def anchor_destinations(cands: list[Candidate], features: list[Feature], report: dict) -> None:
    """Where an airport or a sight mapped as an area is reached: an airport at its terminal
    building when OSM has one inside it; a sight at the attraction or viewpoint of the same name
    in or within about 3 km of it (the visitors' end of «Хонгорын элс», a dune belt 100 km long;
    the car park of «Ёлын ам»). A sight without one keeps its area until snap_area_sights();
    protected areas keep their label point, and the route goes to the road nearest to it."""
    terminals = [f for f in features if f.tags.get("aeroway") == "terminal"]
    named = [f for f in features if isinstance(f.geom, Point) and f.tags.get("tourism") in ("attraction", "viewpoint")]
    moved: list[str] = []
    for c in cands:
        if c.geom is None:
            continue
        at: Optional[Point] = None
        if c.kind == "airport":
            area = c.geom.buffer(0.005)
            inside = [f for f in terminals if area.contains(inside_point(f.geom))]
            if inside:
                at = inside_point(max(inside, key=lambda f: f.geom.area).geom)
        elif c.kind == "sight":
            area = c.geom.buffer(0.03)
            key = fold(c.name)
            for f in named:
                if f.id != c.id and fold(display_name(f.tags) or "") == key and area.contains(f.geom):
                    at = f.geom
                    break
        if at is not None:
            moved.append(f"{c.name} ({c.id}): {haversine_m(c.lat, c.lon, at.y, at.x) / 1000:.1f} km")
            c.lon, c.lat = float(at.x), float(at.y)
        if at is not None or c.kind != "sight":
            c.geom = None
    report["destinations_anchored"] = moved


def snap_area_sights(cands: list[Candidate], node_lat: np.ndarray, node_lon: np.ndarray, report: dict) -> None:
    """A sight mapped as an area with no named point (Элсэн тасархай, a dune strip 80 km long
    beside the road to Хархорин) is reached where its edge comes closest to the road network,
    when that is more than SNAP_AREA_GAIN_M closer than from its middle."""
    grid = GridIndex(node_lat, node_lon, cell_deg=0.05)
    moved: list[str] = []
    for c in cands:
        geom, c.geom = c.geom, None
        if geom is None or c.snap_m <= 2000:
            continue
        polys = [g for g in getattr(geom, "geoms", [geom]) if isinstance(g, Polygon)]
        if not polys:
            continue
        ring = np.asarray(max(polys, key=lambda g: g.area).exterior.coords)
        step = max(1, len(ring) // 600)
        best = (c.snap_m, -1, c.lat, c.lon)
        for lon, lat in ring[::step].tolist():
            lat, lon = round(lat, 5), round(lon, 5)
            i, d = grid.nearest(lat, lon)
            if i >= 0 and d < best[0]:
                best = (d, i, lat, lon)
        if best[1] >= 0 and best[0] + SNAP_AREA_GAIN_M < c.snap_m:
            moved.append(f"{c.name} ({c.id}): {c.snap_m / 1000:.1f} -> {best[0] / 1000:.1f} km")
            c.snap_m, c.node, c.lat, c.lon = best
    report["sights_reached_at_their_edge"] = moved


# --- Lakes (review round 4, qa-5) -----------------------------------------------------------
# A lake is a destination people drive to on its shore, not at its middle: a route to the
# centroid of Хөвсгөл нуур ended 70 km up the track along the west shore, and Увс нуур's middle is
# 33 km from any road. reach_lakes() puts each lake on its shore:
# - beside a settlement on the shore (within LAKE_SETTLEMENT_M of it): at the shore point nearest
#   that settlement. With several, the higher-ranked, then the one nearer its aimag centre, where
#   people come from (Хөвсгөл нуур: Хатгал at the south end, not Ханх at the north end);
# - otherwise at the shore point nearest a road of the graph.
# The app names such a lake «Нуур, Хатгал орчмоос» (src/places/search.ts).
LAKE_SETTLEMENT_M = 3000.0
# The app cannot route to a place farther than this from its nearest road node (src/routing,
# too-far-from-road); such a place is left out of the index.
MAX_SNAP_M = 25_000.0


def _local(geom: shapely.Geometry, lat0: float) -> shapely.Geometry:
    """Lon/lat geometry in metres on a local flat projection around lat0."""
    return shapely.affinity.scale(geom, xfact=M_PER_DEG * math.cos(lat0 * RAD), yfact=M_PER_DEG, origin=(0, 0))


def reach_lakes(cands: list[Candidate], node_lat: np.ndarray, node_lon: np.ndarray, report: dict) -> list[Candidate]:
    """Puts each lake on its shore (see LAKE_SETTLEMENT_M) and re-snaps it. Returns the lakes moved,
    so their aimag and soum can be assigned again."""
    grid = GridIndex(node_lat, node_lon, cell_deg=0.05)
    settlements = [c for c in cands if c.kind in ("capital", "aimag", "town", "village")]
    centres = {c.aimag: c for c in cands if c.kind == "aimag" and c.aimag}
    moved: list[Candidate] = []
    lines: list[str] = []
    for c in cands:
        shore, c.shore = c.shore, None
        if c.kind != "lake" or shore is None:
            continue
        lat0 = shore.centroid.y
        k_lon = math.cos(lat0 * RAD)
        polys = [g for g in getattr(shore, "geoms", [shore]) if isinstance(g, Polygon)]
        if not polys:
            continue
        rings = shapely.MultiLineString([p.exterior for p in polys])
        local = _local(rings, lat0)
        minx, miny, maxx, maxy = shore.bounds
        pad = LAKE_SETTLEMENT_M / M_PER_DEG
        near: list[tuple[int, float, float, Candidate]] = []
        for st in settlements:
            if not (miny - pad <= st.lat <= maxy + pad and minx - pad / k_lon <= st.lon <= maxx + pad / k_lon):
                continue
            pt = _local(Point(st.lon, st.lat), lat0)
            d = local.distance(pt)
            if d <= LAKE_SETTLEMENT_M:
                centre = centres.get(st.aimag or "")
                to_centre = haversine_m(st.lat, st.lon, centre.lat, centre.lon) if centre else 0.0
                near.append((-st.rank, to_centre, d, st))
        if near:
            st = min(near, key=lambda t: t[:3])[3]
            p = shapely.ops.nearest_points(rings, Point(st.lon, st.lat))[0]
            lat, lon = round(p.y, 5), round(p.x, 5)
            i, d = grid.nearest(lat, lon)
            how = f"shore at {st.name}"
        else:
            best = (math.inf, -1, c.lat, c.lon)
            for poly in polys:
                # Vertices about 500 m apart at most, so a long straight shore is sampled too.
                ring = np.asarray(shapely.segmentize(poly.exterior, 0.005).coords)
                step = max(1, len(ring) // 3000)
                for lon, lat in ring[::step].tolist():
                    lat, lon = round(lat, 5), round(lon, 5)
                    j, dj = grid.nearest(lat, lon)
                    if j >= 0 and dj < best[0]:
                        best = (dj, j, lat, lon)
            d, i, lat, lon = best
            how = "shore nearest a road"
        if i < 0:
            continue
        lines.append(f"{c.name} ({c.id}): {how}, {haversine_m(c.lat, c.lon, lat, lon) / 1000:.1f} km from its middle; road {c.snap_m / 1000:.1f} -> {d / 1000:.1f} km")
        c.lat, c.lon, c.node, c.snap_m = lat, lon, i, d
        moved.append(c)
    report["lakes_on_their_shore"] = lines
    return moved


def drop_unreachable(cands: list[Candidate], report: dict) -> list[Candidate]:
    """Leaves out places farther than MAX_SNAP_M from the road network: the app cannot route to them."""
    far = [c for c in cands if c.snap_m > MAX_SNAP_M]
    report["dropped_far_from_road"] = [f"{c.name} ({c.kind} {c.id}, {c.aimag}): {c.snap_m / 1000:.1f} km" for c in sorted(far, key=lambda c: -c.snap_m)]
    gone = {id(c) for c in far}
    return [c for c in cands if id(c) not in gone]


def dedupe_wikidata(cands: list[Candidate], report: dict) -> list[Candidate]:
    """One place per wikidata item among airports, protected areas and sights («Бурхан Халдун»
    is both a protected landscape and its peak): a protected area first, then a node."""
    order = {"park": 0, "airport": 1, "sight": 2}
    best: dict[str, Candidate] = {}
    for c in cands:
        if c.kind in NEW_KINDS and c.wikidata:
            b = best.get(c.wikidata)
            if b is None or (order[c.kind], c.source, c.id) < (order[b.kind], b.source, b.id):
                best[c.wikidata] = c
    dropped = [c for c in cands if c.kind in NEW_KINDS and c.wikidata and best[c.wikidata] is not c]
    report["same_wikidata_merged"] = [f"{c.name} ({c.kind} {c.id} -> {best[c.wikidata].kind} {best[c.wikidata].id})" for c in dropped]
    gone = {id(c) for c in dropped}
    return [c for c in cands if id(c) not in gone]


def ub_quarters(evidence: dict[int, tuple[str, float, float]], report: dict) -> list[Candidate]:
    """The quarters of quarters.QUARTERS whose cited nodes still name them and agree on where they are."""
    out: list[Candidate] = []
    missing: list[str] = []
    for q in QUARTERS:
        pts = []
        why = ""
        for n in q.nodes:
            got = evidence.get(n)
            if got is None:
                why = f"n{n} is gone"
                break
            if q.token not in got[0].lower():
                why = f"n{n} is now «{got[0]}»"
                break
            pts.append((got[1], got[2]))
        if not why:
            lon = sum(p[0] for p in pts) / len(pts)
            lat = sum(p[1] for p in pts) / len(pts)
            far = max(haversine_m(lat, lon, p[1], p[0]) for p in pts)
            if far > SPREAD_M:
                why = f"cited nodes {far:.0f} m apart from their mean"
        if why:
            missing.append(f"{q.name}: {why}")
            continue
        out.append(
            Candidate(
                id=f"n{q.nodes[0]}",
                name=q.name,
                kind="district",
                lon=lon,
                lat=lat,
                source=0,
                osm_place="quarter",
                alt=list(q.alt),
            )
        )
    report["ub_quarters_from_names"] = [c.name for c in out]
    report["ub_quarters_left_out"] = missing
    return out


def assign_admin(cands: list[Candidate], admin: AdminIndex) -> None:
    if not cands:
        return
    lon = np.array([c.lon for c in cands])
    lat = np.array([c.lat for c in cands])
    aimags = admin.aimag_units(lon, lat)
    soums = admin.soum_units(lon, lat)
    in_ub = admin.in_ub(lon, lat)
    for c, a, s, u in zip(cands, aimags, soums, in_ub.tolist()):
        c.in_ub = bool(u)
        c.aimag = UB_NAME if u else (a.name if a else None)
        c.soum = s.name if s else None
        c.soum_unit = s.rel_id if s else None
        c.soum_centre = bool(s and s.admin_centre is not None and c.id == f"n{s.admin_centre}")


def ub_districts(admin: AdminIndex, settlements: list[Candidate]) -> list[Candidate]:
    """UB districts (admin_level 6 inside the capital) that no settlement already represents."""
    out = []
    for unit in admin.soums:
        rp = unit.geom.representative_point()
        if not admin.ub.geom.contains(rp):
            continue
        key = fold(unit.name)
        poly = unit.geom
        shapely.prepare(poly)
        if any(fold(s.name) == key and poly.contains(Point(s.lon, s.lat)) for s in settlements):
            continue
        pt = None
        if unit.label is not None:
            p = Point(unit.label)
            if poly.contains(p):
                pt = p
        if pt is None:
            pt = inside_point(poly)
        out.append(
            Candidate(
                id=f"r{unit.rel_id}",
                name=unit.name,
                kind="district",
                lon=float(pt.x),
                lat=float(pt.y),
                source=3,
            )
        )
    return out


def refine_kinds(cands: list[Candidate], report: dict) -> None:
    """capital, the 21 aimag centres, and districts only inside cities."""
    # Capital
    capital = [c for c in cands if c.osm_place in ("city", "town") and c.in_ub and fold(c.name) == fold(UB_NAME)]
    for c in capital:
        c.kind = "capital"
    report["capital"] = [c.id for c in capital]

    # Aimag centres: name AND aimag polygon. Several aimags also have a soum centre with the
    # centre's name (Ховд soum in Ховд aimag, Цэцэрлэг soum in Архангай, ...): the centre is
    # the city / capital=4 / most populous one. Its node and area duplicates merge in dedupe().
    found: dict[str, list[str]] = {}
    namesakes: list[str] = []
    for aimag, centre in AIMAG_CENTRES.items():
        key = fold(centre)
        hits = [
            c
            for c in cands
            if c.osm_place in ("city", "town", "village")
            and c.aimag == aimag
            and (fold(c.name) == key or key in {fold(a) for a in c.alt})
        ]
        if not hits:
            found[aimag] = []
            continue

        def score(c: Candidate) -> tuple:
            return (
                c.osm_place == "city",
                c.osm_capital in ("4", "yes"),
                c.population,
                c.source == 0,
            )

        best = max(hits, key=score)
        chosen = [c for c in hits if c is best or (haversine_m(c.lat, c.lon, best.lat, best.lon) <= DEDUPE_M)]
        for c in chosen:
            c.kind = "aimag"
        namesakes += [f"{c.name} ({c.id}, {c.soum or '?'} soum)" for c in hits if c not in chosen]
        found[aimag] = [c.id for c in chosen]
    report["aimag_centres"] = found
    report["aimag_centres_missing"] = [a for a, ids in found.items() if not ids]
    report["aimag_centre_namesakes_kept_as_town"] = namesakes

    # suburb / quarter / neighbourhood: a district inside a city or town, otherwise a village.
    towns = [c for c in cands if c.kind in ("capital", "aimag", "town")]
    grid = GridIndex(np.array([c.lat for c in towns]), np.array([c.lon for c in towns]), cell_deg=0.1) if towns else None
    demoted = 0
    for c in cands:
        if c.kind != "district" or c.source == 3:
            continue
        if c.in_ub:
            continue
        near = grid.within(c.lat, c.lon, CITY_DISTRICT_RADIUS_M) if grid is not None else []
        if len(near) == 0:
            c.kind = "village"
            demoted += 1
    report["suburbs_outside_towns_as_village"] = demoted


def promote_soum_centres(cands: list[Candidate], report: dict) -> None:
    """The centre of a soum is a town (a full timeline row with its weather), even when OSM tags it
    place=village: the soum's admin_centre node, else a settlement named like its soum.

    A soum has one centre. When a town or aimag centre already qualifies, nothing is promoted (Эрдэнэ,
    Төв keeps the town Эрдэнэ and the village Эрдэнэ 8 km from it). Among villages the admin_centre
    wins, then place=village over hamlet, population, a node over an area. Copies of the chosen one
    (same name, same soum, within DEDUPE_AREA_SAME_SOUM_M; dedupe() merges them) follow it."""
    by_soum: dict[int, list[Candidate]] = collections.defaultdict(list)
    for c in cands:
        if c.kind in ("aimag", "town", "village") and c.soum_unit is not None and c.soum and not c.in_ub:
            by_soum[c.soum_unit].append(c)
    promoted: list[str] = []
    via_admin_centre = 0
    soums = 0
    for members in by_soum.values():
        soum_key = fold(members[0].soum or "")
        hits = [c for c in members if c.soum_centre or fold(c.name) == soum_key]
        if not hits or any(c.kind != "village" for c in hits):
            continue
        others = [c.name for c in members if c.kind != "village"]
        best = max(
            hits,
            key=lambda c: (c.soum_centre, c.osm_place == "village", c.population, c.source == 0, c.id),
        )
        soums += 1
        for c in hits:
            same = c is best or (
                fold(c.name) == fold(best.name) and haversine_m(c.lat, c.lon, best.lat, best.lon) <= DEDUPE_AREA_SAME_SOUM_M
            )
            if same:
                c.kind = "town"
                promoted.append(f"{c.name} ({c.id}, {c.soum} soum, {c.aimag}" + (f"; soum also has {', '.join(others)}" if others else "") + ")")
                via_admin_centre += int(c.soum_centre)
    report["soum_centres_promoted_soums"] = soums
    report["soum_centres_promoted_to_town"] = len(promoted)
    report["soum_centres_promoted_via_admin_centre"] = via_admin_centre
    report["soum_centres_promoted_examples"] = promoted


def _same_settlement_area(a: Candidate, b: Candidate) -> bool:
    return (
        a.family == "settlement"
        and a.kind == b.kind
        and bool(a.soum)
        and a.soum == b.soum
        and a.aimag == b.aimag
        and (a.source in (1, 2) or b.source in (1, 2))
    )


def dedupe(cands: list[Candidate], report: dict) -> list[Candidate]:
    """Same family + same folded name within DEDUPE_M -> one place (best kind, node over area)."""
    groups: dict[tuple[str, str], list[Candidate]] = collections.defaultdict(list)
    for c in cands:
        groups[(c.family, fold(c.name))].append(c)
    out: list[Candidate] = []
    merged = 0
    examples: list[str] = []
    for items in groups.values():
        items.sort(key=lambda c: (-c.rank, c.source, -c.area_km2, -len(c.alt), c.id))
        kept: list[Candidate] = []
        for c in items:
            dup = None
            for k in kept:
                dist = haversine_m(k.lat, k.lon, c.lat, c.lon)
                if dist <= DEDUPE_M or (dist <= DEDUPE_AREA_SAME_SOUM_M and _same_settlement_area(k, c)):
                    dup = k
                    break
            if dup is None:
                kept.append(c)
                continue
            merged += 1
            if len(examples) < 15:
                examples.append(f"{c.name} ({c.kind} {c.id} -> {dup.kind} {dup.id})")
            if dup.latin is None and c.latin:
                dup.latin = c.latin
            if dup.ele is None and c.ele is not None:
                dup.ele = c.ele
            seen = {fold(dup.name)} | {fold(a) for a in dup.alt}
            for a in c.alt:
                if fold(a) not in seen:
                    dup.alt.append(a)
                    seen.add(fold(a))
        out.extend(kept)
    report["deduplicated"] = merged
    report["dedupe_examples"] = examples
    return out


def add_extra_alt(cands: list[Candidate]) -> list[str]:
    """Apply EXTRA_ALT; returns the names it applied to."""
    applied = []
    for c in cands:
        extra = EXTRA_ALT.get((c.name, c.aimag or ""))
        if not extra or c.family != "settlement":
            continue
        seen = {fold(c.name)} | {fold(a) for a in c.alt}
        for a in extra:
            if fold(a) not in seen:
                c.alt.append(a)
                seen.add(fold(a))
        applied.append(f"{c.name} ({c.id}): {', '.join(extra)}")
    return applied


def road_distance_m(lat: np.ndarray, lon: np.ndarray, seg: tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray], window_deg: float = 0.1) -> np.ndarray:
    """Distance from each point to the nearest road segment (lat1, lon1, lat2, lon2 in degrees),
    on a local flat projection; inf when no segment comes within window_deg."""
    lat1, lon1, lat2, lon2 = seg
    lo_lat = np.minimum(lat1, lat2)
    hi_lat = np.maximum(lat1, lat2)
    lo_lon = np.minimum(lon1, lon2)
    hi_lon = np.maximum(lon1, lon2)
    out = np.full(len(lat), np.inf)
    for i, (la, lo) in enumerate(zip(np.asarray(lat).tolist(), np.asarray(lon).tolist())):
        w_lon = window_deg / max(0.2, math.cos(la * RAD))
        sel = np.flatnonzero((hi_lat >= la - window_deg) & (lo_lat <= la + window_deg) & (hi_lon >= lo - w_lon) & (lo_lon <= lo + w_lon))
        if len(sel) == 0:
            continue
        kx = M_PER_DEG * math.cos(la * RAD)
        ax = (lon1[sel] - lo) * kx
        ay = (lat1[sel] - la) * M_PER_DEG
        bx = (lon2[sel] - lo) * kx
        by = (lat2[sel] - la) * M_PER_DEG
        dx = bx - ax
        dy = by - ay
        len2 = dx * dx + dy * dy
        t = np.where(len2 > 0, np.clip(-(ax * dx + ay * dy) / np.where(len2 > 0, len2, 1.0), 0.0, 1.0), 0.0)
        px = ax + t * dx
        py = ay + t * dy
        out[i] = float(np.sqrt(px * px + py * py).min())
    return out


def drop_passes_off_road(cands: list[Candidate], seg, report: dict) -> list[Candidate]:
    """Leave out passes farther than PASS_MAX_ROAD_M from every road of the graph."""
    passes = [c for c in cands if c.kind == "pass"]
    if not passes:
        return cands
    d = road_distance_m(np.array([c.lat for c in passes]), np.array([c.lon for c in passes]), seg)
    off = {id(c): float(x) for c, x in zip(passes, d.tolist()) if x > PASS_MAX_ROAD_M}
    dropped = sorted((c for c in passes if id(c) in off), key=lambda c: off[id(c)])
    report["passes_off_road_dropped"] = len(dropped)
    report["passes_kept"] = len(passes) - len(dropped)
    report["passes_off_road_examples"] = [f"{c.name} ({c.id}, {c.aimag}, {off[id(c)] / 1000:.1f} km from a road)" for c in dropped[:12]]
    report["passes_kept_far_from_node"] = sum(1 for c in passes if id(c) not in off and c.snap_m > PASS_MAX_ROAD_M)
    return [c for c in cands if id(c) not in off]


def finish_capital(cands: list[Candidate]) -> None:
    """«УБ» is universal usage; the capital's subtitle is the city itself, not the district its node is in."""
    for c in cands:
        if c.kind == "capital":
            if "УБ" not in c.alt:
                c.alt.append("УБ")
            c.soum = None


def snap(cands: list[Candidate], node_lat: np.ndarray, node_lon: np.ndarray) -> None:
    """Nearest node; coordinates are rounded first exactly as written, so snapM is reproducible."""
    grid = GridIndex(node_lat, node_lon, cell_deg=0.05)
    for c in cands:
        c.lat = round(c.lat, 5)
        c.lon = round(c.lon, 5)
        i, d = grid.nearest(c.lat, c.lon)
        c.node = i
        c.snap_m = d


def to_json(c: Candidate) -> dict:
    d: dict = {
        "id": c.id,
        "name": c.name,
        "kind": c.kind,
        "lat": round(c.lat, 5),
        "lon": round(c.lon, 5),
    }
    if c.aimag:
        d["aimag"] = c.aimag
    if c.soum:
        d["soum"] = c.soum
    if c.latin:
        d["latin"] = c.latin
    if c.alt:
        d["alt"] = c.alt
    if c.ele is not None:
        d["ele"] = c.ele
    d["rank"] = c.rank
    d["node"] = int(c.node)
    d["snapM"] = int(round(c.snap_m))
    return d


def sort_key(c: Candidate) -> tuple:
    return (-c.rank, c.name, c.id)
