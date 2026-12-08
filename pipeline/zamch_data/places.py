"""Places (PlacesFile in src/contracts.ts): settlements, UB districts, lakes, passes, border crossings, camps."""

from __future__ import annotations

import collections
import math
import re
from dataclasses import dataclass, field
from typing import Optional

import numpy as np
import shapely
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
from .osm_read import CAMP_VALUES, Feature

RANK = {
    "capital": 100,
    "aimag": 90,
    "town": 70,
    "border": 55,
    "lake": 50,
    "village": 45,
    "district": 40,
    "camp": 30,
    "pass": 25,
}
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
}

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
}

_TRAILING_ADMIN = re.compile(r"\s+(сум|дүүрэг|аймаг)$", re.IGNORECASE)
_ELE = re.compile(r"-?\d+(?:[.,]\d+)?")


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
    node: int = -1
    snap_m: float = math.inf

    @property
    def family(self) -> str:
        return FAMILY[self.kind]

    @property
    def rank(self) -> int:
        return RANK[self.kind]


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
        if not name:
            reason = "name dropped by hand (garbled)" if f.id in NAME_OVERRIDES else "Latin letters mixed in, or a Russian name"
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
        if name != (settlement_name(raw) if family == "settlement" else raw):
            changed = name_report.setdefault("changed", [])
            changed.append(f"{pick_name(f.tags)} -> {name}")
        c = _base(f, name, kind, pt, osm_place=f.tags.get("place"), extra_alt=extra_alt)
        c.area_km2 = km2
        out.append(c)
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
