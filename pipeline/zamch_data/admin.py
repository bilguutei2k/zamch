"""Administrative boundaries: the country outline, aimags (level 4) and soums / UB districts (level 6)."""

from __future__ import annotations

import collections
from dataclasses import dataclass
from typing import Optional

import numpy as np
import shapely
from shapely.strtree import STRtree

from .names import is_cyrillic_text, pick_name, strip_admin_words
from .osm_read import Feature

UB_ISO = "MN-1"
UB_NAME = "Улаанбаатар"


@dataclass
class AdminUnit:
    rel_id: int
    level: str
    name: str
    iso: Optional[str]
    geom: shapely.Geometry
    label: Optional[tuple[float, float]]  # (lon, lat) of the label or admin_centre member
    admin_centre: Optional[int] = None  # OSM node id of the admin_centre member


def admin_name(tags: dict[str, str]) -> Optional[str]:
    name = pick_name(tags)
    if not name:
        return None
    name = strip_admin_words(name)
    return name if name and is_cyrillic_text(name) else None


def _is_mongolia(tags: dict[str, str]) -> bool:
    return tags.get("ISO3166-1") == "MN" or tags.get("ISO3166-1:alpha2") == "MN" or tags.get("name:en") == "Mongolia"


class AdminIndex:
    def __init__(self, admin: list[Feature], members: dict[int, dict[str, int]], member_locations: dict[int, tuple[float, float]]):
        country = [f for f in admin if f.tags.get("admin_level") == "2" and _is_mongolia(f.tags)]
        if not country:
            raise RuntimeError("Mongolia country boundary (admin_level=2) not found in the extract")
        self.country = country[0].geom
        shapely.prepare(self.country)
        self._buffered: dict[float, shapely.Geometry] = {}
        self.level_report: dict[str, dict[str, object]] = {}

        def label_of(rel_id: int) -> Optional[tuple[float, float]]:
            roles = members.get(rel_id, {})
            for role in ("label", "admin_centre"):
                node = roles.get(role)
                if node is not None and node in member_locations:
                    return member_locations[node]
            return None

        units: dict[str, list[AdminUnit]] = collections.defaultdict(list)
        for f in admin:
            level = f.tags.get("admin_level", "")
            if level == "2":
                continue
            rp = f.geom.representative_point()
            if not self.country.contains(rp):
                continue
            name = admin_name(f.tags)
            if not name:
                continue
            centre = members.get(f.osm_id, {}).get("admin_centre")
            units[level].append(AdminUnit(f.osm_id, level, name, f.tags.get("ISO3166-2"), f.geom, label_of(f.osm_id), centre))

        self.aimags = units.get("4", [])
        self.soums = units.get("6", [])
        for level, items in sorted(units.items()):
            self.level_report[level] = {"count": len(items), "examples": [u.name for u in items[:8]]}
        ub = [u for u in self.aimags if u.iso == UB_ISO or u.name == UB_NAME]
        if not ub:
            raise RuntimeError("Ulaanbaatar boundary (admin_level=4, ISO3166-2=MN-1) not found")
        self.ub = ub[0]
        self.ub.name = UB_NAME
        shapely.prepare(self.ub.geom)
        self._aimag_tree = STRtree([u.geom for u in self.aimags])
        self._soum_tree = STRtree([u.geom for u in self.soums])

    def country_buffered(self, buffer_deg: float) -> shapely.Geometry:
        if buffer_deg <= 0:
            return self.country
        geom = self._buffered.get(buffer_deg)
        if geom is None:
            geom = self.country.buffer(buffer_deg)
            shapely.prepare(geom)
            self._buffered[buffer_deg] = geom
        return geom

    def in_country(self, lon: np.ndarray, lat: np.ndarray, buffer_deg: float = 0.0) -> np.ndarray:
        return shapely.contains_xy(self.country_buffered(buffer_deg), np.asarray(lon), np.asarray(lat))

    def in_ub(self, lon: np.ndarray, lat: np.ndarray) -> np.ndarray:
        return shapely.contains_xy(self.ub.geom, np.asarray(lon), np.asarray(lat))

    def _locate(self, tree: STRtree, units: list[AdminUnit], lon: np.ndarray, lat: np.ndarray) -> list[Optional[AdminUnit]]:
        pts = shapely.points(np.asarray(lon), np.asarray(lat))
        out: list[Optional[AdminUnit]] = [None] * len(pts)
        if len(pts) == 0 or not units:
            return out
        pairs = tree.query(pts, predicate="within")
        for i, j in zip(pairs[0], pairs[1]):
            if out[i] is None:
                out[i] = units[j]
        return out

    def aimag_units(self, lon: np.ndarray, lat: np.ndarray) -> list[Optional[AdminUnit]]:
        return self._locate(self._aimag_tree, self.aimags, lon, lat)

    def soum_units(self, lon: np.ndarray, lat: np.ndarray) -> list[Optional[AdminUnit]]:
        return self._locate(self._soum_tree, self.soums, lon, lat)
