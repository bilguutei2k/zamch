"""Fuel stations (FuelFile in src/contracts.ts). Names and brands: fuel_names.py."""

from __future__ import annotations

import collections
from dataclasses import dataclass
from typing import Optional

import numpy as np
from shapely.geometry import MultiPolygon, Point, Polygon

from .admin import AdminIndex
from .fuel_names import PETROL_BRANDS, normalize_station
from .geom import GridIndex, haversine_m
from .osm_read import Feature
from .places import inside_point

# A station mapped twice (forecourt polygon + node) collapses to one.
SAME_STATION_M = 60.0


@dataclass
class Station:
    id: str
    lon: float
    lat: float
    name: Optional[str]
    brand: Optional[str]
    geom: object
    source: int  # 0 node, 1 way, 2 relation
    lpg_only: bool = False
    closed: bool = False

    def info(self) -> int:
        return int(self.name is not None) + int(self.brand is not None)


def build_stations(features: list[Feature], admin: AdminIndex, report: dict) -> list[dict]:
    raw: list[Station] = []
    names_in: collections.Counter = collections.Counter()
    names_out: collections.Counter = collections.Counter()
    for f in features:
        if f.tags.get("amenity") != "fuel":
            continue
        pt = inside_point(f.geom)
        norm = normalize_station(f.tags)
        raw_name = (f.tags.get("name") or "").strip()
        if raw_name:
            names_in[raw_name] += 1
            names_out[norm["name"] or "—"] += 1
        raw.append(
            Station(
                id=f.id,
                lon=float(pt.x),
                lat=float(pt.y),
                name=norm["name"],
                brand=norm["brand"],
                geom=f.geom,
                source={"n": 0, "w": 1, "r": 2}[f.osm_type],
                lpg_only=norm["lpg_only"],
                closed=norm["closed"],
            )
        )
    counts = collections.Counter()
    counts["osm_objects"] = len(raw)
    if raw:
        inside = admin.in_country(np.array([s.lon for s in raw]), np.array([s.lat for s in raw]))
        counts["outside_mongolia"] = int((~inside).sum())
        raw = [s for s, ok in zip(raw, inside.tolist()) if ok]

    # Collapse a node lying inside (or next to) a fuel polygon with that polygon.
    nodes = [s for s in raw if s.source == 0]
    areas = [s for s in raw if s.source != 0]
    removed_areas: set[str] = set()
    if nodes and areas:
        grid = GridIndex(np.array([n.lat for n in nodes]), np.array([n.lon for n in nodes]), cell_deg=0.01)
        for a in areas:
            near = grid.within(a.lat, a.lon, 400.0)
            for i in near.tolist():
                n = nodes[i]
                inside = isinstance(a.geom, (Polygon, MultiPolygon)) and a.geom.buffer(0.0005).contains(Point(n.lon, n.lat))
                close = haversine_m(a.lat, a.lon, n.lat, n.lon) <= SAME_STATION_M
                if not (inside or close):
                    continue
                # Keep the node's position (the pumps), take names from whichever has them.
                n.name = n.name or a.name
                n.brand = n.brand or a.brand
                n.lpg_only = (n.lpg_only or a.lpg_only) and n.brand not in PETROL_BRANDS
                n.closed = n.closed or a.closed
                removed_areas.add(a.id)
                break
    stations = [s for s in raw if s.id not in removed_areas]
    counts["merged_node_and_area"] = len(removed_areas)
    counts["autogas_only_dropped"] = sum(1 for s in stations if s.lpg_only)
    counts["closed_dropped"] = sum(1 for s in stations if s.closed and not s.lpg_only)
    report["autogas_only_examples"] = sorted({s.brand or s.name or "named Автогаз / АХЦС / LPG" for s in stations if s.lpg_only})
    stations = [s for s in stations if not s.lpg_only and not s.closed]
    counts["stations"] = len(stations)
    counts["with_name"] = sum(1 for s in stations if s.name)
    counts["with_brand"] = sum(1 for s in stations if s.brand)
    report.update(counts)
    report["brands"] = dict(collections.Counter(s.brand for s in stations if s.brand).most_common())
    report["names"] = dict(collections.Counter(s.name for s in stations if s.name).most_common())
    report["osm_names_distinct"] = len(names_in)
    report["shown_names_distinct"] = len([k for k in names_out if k != "—"])
    report["osm_names_dropped"] = sum(v for k, v in names_out.items() if k == "—")

    stations.sort(key=lambda s: (round(s.lat, 3), round(s.lon, 3), s.id))
    out = []
    for s in stations:
        d: dict = {"id": s.id, "lat": round(s.lat, 5), "lon": round(s.lon, 5)}
        if s.name:
            d["name"] = s.name
        if s.brand:
            d["brand"] = s.brand
        out.append(d)
    return out
