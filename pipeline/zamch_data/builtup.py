"""Built-up areas for edgeFlags bits 4 and 5 (docs/ARCHITECTURE.md, "graph.bin format v1").

bit 4  built-up: the point lies inside
         - a landuse=residential / commercial / retail / industrial polygon, or
         - the built-up extent of a city, town, village or hamlet: its place polygon where
           OSM maps one, otherwise a disc around the place node (NODE_RADIUS_M).
bit 5  inside Улаанбаатар's built-up area: bit 4 and inside one of the six urban districts
       (UB_URBAN_DISTRICTS). Налайх, Багануур and Багахангай are part of the capital but
       separate towns 35-130 km away; their built-up areas get bit 4 only.

The router reads the bits for urban speed caps, so a false "built-up" slows a rural road
down and a missed one makes a city drive too fast. Both directions are reported by
validate.py.
"""

from __future__ import annotations

import collections
import math
from dataclasses import dataclass, field

import numpy as np
import shapely
from shapely.geometry import MultiPolygon, Point, Polygon
from shapely.strtree import STRtree

from .admin import AdminIndex
from .geom import M_PER_DEG, RAD
from .osm_read import Feature

FLAG_BUILTUP = 1 << 4
FLAG_UB = 1 << 5

SETTLEMENT_PLACES = ("city", "town", "village", "hamlet")
# A settlement mapped only as a node is a disc of this radius (m). The values are the 75th
# percentile of the equivalent radius sqrt(area / pi) of the settlements that do have a place
# polygon in OSM (extract of 2026-12-05: city 2.4 km of 11, town 0.9 km of 100, village
# 0.8 km of 55, hamlet 0.4 km of 61), rounded. The 75th rather than the median because the
# node is rarely at the centre and the through road follows the long axis. validate.py prints
# the same percentiles for every new extract.
NODE_RADIUS_M = {"city": 2400.0, "town": 900.0, "village": 800.0, "hamlet": 400.0}
# Place polygons larger than this (km²) are a soum or district territory carrying a place tag
# (Багануур's 445 km² town polygon), not the settlement; their nodes fall back to a disc.
MAX_PLACE_KM2 = {"city": 700.0, "town": 30.0, "village": 30.0, "hamlet": 3.0}

UB_URBAN_DISTRICTS = ("Баянгол", "Баянзүрх", "Сонгинохайрхан", "Сүхбаатар", "Хан-Уул", "Чингэлтэй")


def area_km2(geom: shapely.Geometry) -> float:
    if geom.is_empty:
        return 0.0
    return geom.area * (M_PER_DEG**2) * math.cos(geom.centroid.y * RAD) / 1e6


def disc(lon: float, lat: float, radius_m: float, n: int = 32) -> Polygon:
    """A metric circle in lon/lat (an ellipse in degrees)."""
    t = np.linspace(0.0, 2 * math.pi, n, endpoint=False)
    dlat = radius_m / M_PER_DEG
    dlon = dlat / max(0.1, math.cos(lat * RAD))
    return Polygon(np.column_stack((lon + dlon * np.cos(t), lat + dlat * np.sin(t))))


@dataclass
class BuiltUp:
    areas: list[shapely.Geometry]
    sources: list[str]  # "landuse:residential", "place:town", "disc:village", ...
    ub_urban: shapely.Geometry
    report: dict = field(default_factory=dict)

    def __post_init__(self) -> None:
        self._tree = STRtree(self.areas)
        shapely.prepare(self.ub_urban)

    def inside(self, lon: np.ndarray, lat: np.ndarray) -> np.ndarray:
        lon = np.asarray(lon, dtype=np.float64)
        lat = np.asarray(lat, dtype=np.float64)
        out = np.zeros(len(lon), dtype=bool)
        if len(lon) == 0 or not self.areas:
            return out
        pts = shapely.points(lon, lat)
        hit = self._tree.query(pts, predicate="within")
        out[np.unique(hit[0])] = True
        return out

    def flags(self, lon: np.ndarray, lat: np.ndarray) -> np.ndarray:
        """Bits 4-5 for each point."""
        built = self.inside(lon, lat)
        out = np.where(built, FLAG_BUILTUP, 0).astype(np.uint8)
        if built.any():
            idx = np.flatnonzero(built)
            ub = shapely.contains_xy(self.ub_urban, np.asarray(lon)[idx], np.asarray(lat)[idx])
            out[idx[ub]] |= FLAG_UB
        return out


def _polygons(geom: shapely.Geometry) -> list[Polygon]:
    if isinstance(geom, Polygon):
        return [geom]
    if isinstance(geom, MultiPolygon):
        return list(geom.geoms)
    return [g for g in getattr(geom, "geoms", []) if isinstance(g, Polygon)]


def build_builtup(features: list[Feature], landuse: list[Feature], admin: AdminIndex) -> BuiltUp:
    country = admin.country_buffered(0.02)
    areas: list[shapely.Geometry] = []
    sources: list[str] = []
    counts: collections.Counter = collections.Counter()
    landuse_km2: collections.Counter = collections.Counter()

    for f in landuse:
        if not country.intersects(f.geom):
            continue
        kind = f.tags.get("landuse", "")
        for p in _polygons(f.geom):
            if p.is_empty or p.area <= 0:
                continue
            areas.append(p)
            sources.append(f"landuse:{kind}")
        counts[f"landuse:{kind}"] += 1
        landuse_km2[kind] += area_km2(f.geom)

    # Settlement polygons (place=* on a closed way or multipolygon), unless they are an
    # administrative boundary or implausibly large for their place value.
    place_polys: list[tuple[str, shapely.Geometry]] = []
    eq_radius: dict[str, list[float]] = collections.defaultdict(list)
    for f in features:
        place = f.tags.get("place")
        if place not in SETTLEMENT_PLACES or not isinstance(f.geom, (Polygon, MultiPolygon)):
            continue
        if not country.contains(f.geom.representative_point()):
            continue
        if f.tags.get("boundary"):
            counts["place polygon: administrative boundary, not used"] += 1
            continue
        a = area_km2(f.geom)
        if a > MAX_PLACE_KM2[place]:
            counts[f"place polygon: larger than {MAX_PLACE_KM2[place]:g} km² for place={place}, not used"] += 1
            continue
        eq_radius[place].append(math.sqrt(a / math.pi) * 1000.0)
        place_polys.append((place, f.geom))
        for p in _polygons(f.geom):
            areas.append(p)
            sources.append(f"place:{place}")
        counts[f"place polygon: {place}"] += 1

    poly_tree = STRtree([g for _, g in place_polys]) if place_polys else None
    for f in features:
        place = f.tags.get("place")
        if place not in SETTLEMENT_PLACES or not isinstance(f.geom, Point):
            continue
        if not country.contains(f.geom):
            continue
        if poly_tree is not None and len(poly_tree.query(f.geom, predicate="within")):
            counts[f"place node inside its polygon: {place}"] += 1
            continue
        areas.append(disc(f.geom.x, f.geom.y, NODE_RADIUS_M[place]))
        sources.append(f"disc:{place}")
        counts[f"place node as disc: {place}"] += 1

    districts = [u for u in admin.soums if u.name in UB_URBAN_DISTRICTS and admin.ub.geom.contains(u.geom.representative_point())]
    found = sorted({u.name for u in districts})
    missing = [d for d in UB_URBAN_DISTRICTS if d not in found]
    if missing:
        raise RuntimeError(f"Ulaanbaatar urban districts missing from the admin_level 6 boundaries: {', '.join(missing)}")
    ub_urban = shapely.union_all([u.geom for u in districts])

    report = {
        "counts": dict(sorted(counts.items())),
        "landuse_km2": {k: round(v, 1) for k, v in sorted(landuse_km2.items())},
        "node_radius_m": NODE_RADIUS_M,
        "max_place_km2": MAX_PLACE_KM2,
        "place_polygon_eq_radius_m": {
            k: {
                "n": len(v),
                "p50": round(float(np.percentile(v, 50))),
                "p75": round(float(np.percentile(v, 75))),
                "p90": round(float(np.percentile(v, 90))),
            }
            for k, v in sorted(eq_radius.items())
        },
        "ub_urban_districts": found,
        "ub_urban_km2": round(area_km2(ub_urban), 1),
    }
    return BuiltUp(areas=areas, sources=sources, ub_urban=ub_urban, report=report)
