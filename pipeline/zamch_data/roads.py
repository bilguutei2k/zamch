"""Which OSM ways are drivable roads, and their class, surface, direction and name.

Mirrors `ROAD_CLASS` and `Surface` in src/contracts.ts.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Mapping, Optional

from .names import first_value, has_cyrillic, pick_name, split_values

# src/contracts.ts ROAD_CLASS
ROAD_CLASS: dict[str, int] = {
    "motorway": 0,
    "trunk": 1,
    "primary": 2,
    "secondary": 3,
    "tertiary": 4,
    "unclassified": 5,
    "track": 6,
    "residential": 7,
    "service": 8,
    "living_street": 9,
    "road": 10,
}
CLASS_NAMES = {v: k for k, v in ROAD_CLASS.items()}
LINKS = {f"{c}_link": c for c in ("motorway", "trunk", "primary", "secondary", "tertiary")}

SURFACE_UNKNOWN = 0
SURFACE_PAVED = 1
SURFACE_UNPAVED = 2
SURFACE_NAMES = {SURFACE_UNKNOWN: "unknown", SURFACE_PAVED: "paved", SURFACE_UNPAVED: "unpaved"}

PAVED = {
    "asphalt",
    "paved",
    "concrete",
    "paving_stones",
    "sett",
    "chipseal",
    "metal",
    # Not in the brief's list but unambiguously paved in OSM's surface scheme.
    "cobblestone",
    "unhewn_cobblestone",
}
PAVED_PREFIXES = ("concrete:", "paving_stones:")
UNPAVED = {
    "unpaved",
    "dirt",
    "earth",
    "ground",
    "gravel",
    "fine_gravel",
    "compacted",
    "sand",
    "grass",
    "mud",
    "pebblestone",
    "salt",
    "ice",
    "snow",
    "rock",
}

ONEWAY_NONE = 0
ONEWAY_FORWARD = 1
ONEWAY_BACKWARD = -1

# Values of access-type tags that close a road to ordinary cars.
DENY = {"no", "private", "agricultural", "forestry", "military", "emergency", "psv", "bus", "delivery"}
# Most specific first: the first of these present on the way decides.
ACCESS_KEYS = ("motorcar", "motor_vehicle", "vehicle", "access")
EXCLUDED_SERVICE = {"parking_aisle", "driveway", "drive-through"}


@dataclass(frozen=True)
class RoadAttrs:
    road_class: int
    surface: int
    oneway: int
    name: Optional[str]
    ref: Optional[str] = None  # normalised road number (normalize_ref), for surface gap filling


# Cyrillic capitals typed in road numbers for the Latin letters they look like («А0401», «АН3»).
_REF_HOMOGLYPHS = str.maketrans("АВЕКМНОРСТХ", "ABEKMHOPCTX")


def normalize_ref(value: Optional[str]) -> Optional[str]:
    """Road number as a comparison key: upper case, Cyrillic look-alikes to Latin, no spaces or
    hyphens; several numbers («AH3;A0401») are sorted so the order they were typed in does not matter."""
    parts = []
    for v in split_values(value):
        key = re.sub(r"[\s\-‐-―_.]", "", v.upper().translate(_REF_HOMOGLYPHS))
        key = re.sub(r"(?<=[A-Z])O(?=\d)", "0", key)  # «AO303»: letter O typed for zero
        if key:
            parts.append(key)
    return ";".join(sorted(set(parts))) or None


def _surface_token(token: str) -> Optional[int]:
    if token in PAVED or token.startswith(PAVED_PREFIXES):
        return SURFACE_PAVED
    if token in UNPAVED:
        return SURFACE_UNPAVED
    return None


def classify_surface(value: Optional[str]) -> int:
    """Map an OSM surface value; composite values ("unpaved;_dirt") count when their known parts agree."""
    if not value:
        return SURFACE_UNKNOWN
    v = value.strip().lower()
    direct = _surface_token(v)
    if direct is not None:
        return direct
    tokens = [t.strip(" _") for t in re.split(r"[;,/]", v)]
    known = {s for s in (_surface_token(t) for t in tokens if t) if s is not None}
    if len(known) == 1:
        return known.pop()
    return SURFACE_UNKNOWN


def car_allowed(tags: Mapping[str, str]) -> bool:
    """The most specific access tag present decides (motorcar > motor_vehicle > vehicle > access)."""
    for key in ACCESS_KEYS:
        value = tags.get(key)
        if value is None:
            continue
        v = first_value(value).lower()
        return v not in DENY
    return True


def classify_oneway(tags: Mapping[str, str], highway: str) -> int:
    v = (tags.get("oneway") or "").strip().lower()
    if v in ("yes", "true", "1"):
        return ONEWAY_FORWARD
    if v in ("-1", "reverse"):
        return ONEWAY_BACKWARD
    if v in ("reversible", "alternating"):
        # Tidal streets in Ulaanbaatar carry e.g. "yes @ (06:00-23:00); -1 @ (23:01-05:59)":
        # use the first (daytime) rule; without one the street is usable both ways at some time.
        cond = (tags.get("oneway:conditional") or "").strip().lower()
        if cond.startswith("yes"):
            return ONEWAY_FORWARD
        if cond.startswith("-1"):
            return ONEWAY_BACKWARD
        return ONEWAY_NONE
    if v in ("no", "false", "0"):
        return ONEWAY_NONE
    if (tags.get("junction") or "") in ("roundabout", "circular"):
        return ONEWAY_FORWARD
    if highway in ("motorway", "motorway_link"):
        # OSM convention: motorways are implicitly one-way.
        return ONEWAY_FORWARD
    return ONEWAY_NONE


def road_name(tags: Mapping[str, str]) -> Optional[str]:
    """Cleaned name, else ref. A Latin-only name loses to a ref (the app is Cyrillic)."""
    name = pick_name(tags)
    ref = first_value(tags.get("ref")) or None
    if ref:
        ref = ref.strip()
    if name and (has_cyrillic(name) or not ref):
        return name
    return ref or name


def exclusion_reason(tags: Mapping[str, str]) -> Optional[str]:
    """Why a way with an included highway value is still not a drivable road (None = keep)."""
    if tags.get("area") == "yes":
        return "area"
    construction = tags.get("construction")
    highway = tags.get("highway", "")
    if construction is not None and construction in ("yes", highway):
        return "construction"
    if "proposed" in tags:
        return "proposed"
    if tags.get("disused") == "yes" or tags.get("abandoned") == "yes":
        return "disused"
    if tags.get("service") in EXCLUDED_SERVICE:
        return "service"
    if tags.get("smoothness") == "impassable":
        return "impassable"
    if not car_allowed(tags):
        return "access"
    return None


def classify_way(tags: Mapping[str, str]) -> tuple[Optional[RoadAttrs], Optional[str]]:
    """(attrs, None) for a drivable road; (None, reason) otherwise. reason None = not a road at all."""
    highway = tags.get("highway")
    if not highway:
        return None, None
    parent = LINKS.get(highway, highway)
    road_class = ROAD_CLASS.get(parent)
    if road_class is None:
        return None, None
    reason = exclusion_reason(tags)
    if reason:
        return None, reason
    return (
        RoadAttrs(
            road_class=road_class,
            surface=classify_surface(tags.get("surface")),
            oneway=classify_oneway(tags, highway),
            name=road_name(tags),
            ref=normalize_ref(tags.get("ref")),
        ),
        None,
    )
