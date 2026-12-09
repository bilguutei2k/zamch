"""One pass over the PBF: drivable roads, point-like features, admin boundaries."""

from __future__ import annotations

import collections
import datetime as dt
from array import array
from dataclasses import dataclass, field
from pathlib import Path
from typing import Optional

import numpy as np
import osmium
import shapely
from shapely.geometry import LineString, Point, Polygon

from .quarters import EVIDENCE_NODE_IDS
from .roads import classify_way

PLACE_VALUES = {"city", "town", "village", "hamlet", "suburb", "quarter", "neighbourhood"}
CAMP_VALUES = {"camp_site", "alpine_hut", "wilderness_hut"}
ADMIN_LEVELS = {"2", "4", "6", "7", "8"}
# landuse values that count as built-up for edgeFlags bit 4 (docs/ARCHITECTURE.md).
BUILT_LANDUSE = {"residential", "commercial", "retail", "industrial"}
# Destinations other than settlements (places.py decides which of them become places).
PROTECTED_BOUNDARIES = {"national_park", "protected_area"}
SIGHT_TOURISM = {"attraction", "viewpoint"}
SIGHT_NATURAL = {"peak", "volcano", "sand", "gorge", "rock", "cave_entrance", "hot_spring", "glacier", "cliff", "valley"}
SIGHT_HISTORIC = {"monastery", "archaeological_site", "memorial", "monument", "ruins", "castle", "fort"}


def is_destination(tags: dict[str, str]) -> bool:
    """Airports (and their terminals), protected areas and sights (places.py keeps the named, notable ones)."""
    if tags.get("aeroway") in ("aerodrome", "terminal"):
        return True
    if tags.get("boundary") in PROTECTED_BOUNDARIES or tags.get("leisure") == "nature_reserve":
        return True
    if tags.get("tourism") in SIGHT_TOURISM or tags.get("natural") in SIGHT_NATURAL or tags.get("historic") in SIGHT_HISTORIC:
        return True
    return tags.get("amenity") == "place_of_worship" and tags.get("religion") == "buddhist"


def is_feature(tags: dict[str, str]) -> bool:
    """Objects that may become a place or a fuel station."""
    if tags.get("place") in PLACE_VALUES:
        return True
    if tags.get("natural") == "water" and "name" in tags:
        return True
    if tags.get("mountain_pass") == "yes" or tags.get("natural") == "saddle":
        return True
    if tags.get("barrier") == "border_control":
        return True
    if tags.get("tourism") in CAMP_VALUES:
        return True
    if is_destination(tags):
        return True
    return tags.get("amenity") == "fuel"


@dataclass
class Feature:
    osm_type: str  # "n" | "w" | "r"
    osm_id: int
    tags: dict[str, str]
    geom: shapely.Geometry  # Point, LineString, Polygon or MultiPolygon (lon/lat)

    @property
    def id(self) -> str:
        return f"{self.osm_type}{self.osm_id}"


@dataclass
class RoadWays:
    """Drivable road ways as flat arrays; way i spans offsets[i]:offsets[i+1]."""

    node_ids: np.ndarray  # int64
    lon: np.ndarray  # float64
    lat: np.ndarray  # float64
    offsets: np.ndarray  # int64, len W+1
    way_id: np.ndarray  # int64
    road_class: np.ndarray  # uint8
    surface: np.ndarray  # uint8
    oneway: np.ndarray  # int8
    name: np.ndarray  # int32 index into names (0 = none)
    names: list[str]  # names[0] is "" (unused)
    ref: Optional[np.ndarray] = None  # int32 index into refs (0 = none); normalised road numbers
    refs: list[str] = field(default_factory=lambda: [""])

    @property
    def count(self) -> int:
        return len(self.way_id)


@dataclass
class OsmData:
    roads: RoadWays
    road_stats: dict[str, int]
    features: list[Feature]
    admin: list[Feature]
    landuse: list[Feature]
    admin_members: dict[int, dict[str, int]]
    member_locations: dict[int, tuple[float, float]]
    osm_timestamp: str
    timestamp_source: str
    seconds: float = 0.0
    # Nodes cited by quarters.QUARTERS: id -> (name, lon, lat).
    evidence: dict[int, tuple[str, float, float]] = field(default_factory=dict)
    counters: dict[str, int] = field(default_factory=dict)


class _RoadCollector:
    def __init__(self) -> None:
        self.node_ids = array("q")
        self.lon = array("d")
        self.lat = array("d")
        self.offsets = array("q", [0])
        self.way_id = array("q")
        self.road_class = array("B")
        self.surface = array("B")
        self.oneway = array("b")
        self.name = array("i")
        self.names: list[str] = [""]
        self.name_index: dict[str, int] = {}
        self.ref = array("i")
        self.refs: list[str] = [""]
        self.ref_index: dict[str, int] = {}
        self.stats: collections.Counter[str] = collections.Counter()

    def add(self, way, tags: dict[str, str]) -> None:
        attrs, reason = classify_way(tags)
        if attrs is None:
            if reason:
                self.stats[f"excluded:{reason}"] += 1
            return
        self.stats["included_ways"] += 1
        name_idx = 0
        if attrs.name:
            name_idx = self.name_index.get(attrs.name, 0)
            if not name_idx:
                name_idx = len(self.names)
                self.names.append(attrs.name)
                self.name_index[attrs.name] = name_idx
        ref_idx = 0
        if attrs.ref:
            ref_idx = self.ref_index.get(attrs.ref, 0)
            if not ref_idx:
                ref_idx = len(self.refs)
                self.refs.append(attrs.ref)
                self.ref_index[attrs.ref] = ref_idx
        # Split the way where node locations are missing (nodes outside the extract).
        run_ids: list[int] = []
        run_lon: list[float] = []
        run_lat: list[float] = []
        pieces = 0
        for n in way.nodes:
            loc = n.location
            if loc.valid():
                run_ids.append(n.ref)
                run_lon.append(loc.lon)
                run_lat.append(loc.lat)
                continue
            self.stats["missing_locations"] += 1
            pieces += self._emit(way.id, run_ids, run_lon, run_lat, attrs.road_class, attrs.surface, attrs.oneway, name_idx, ref_idx)
            run_ids, run_lon, run_lat = [], [], []
        pieces += self._emit(way.id, run_ids, run_lon, run_lat, attrs.road_class, attrs.surface, attrs.oneway, name_idx, ref_idx)
        if pieces == 0:
            self.stats["ways_without_geometry"] += 1

    def _emit(self, way_id, ids, lon, lat, road_class, surface, oneway, name_idx, ref_idx) -> int:
        if len(ids) < 2:
            return 0
        self.node_ids.extend(ids)
        self.lon.extend(lon)
        self.lat.extend(lat)
        self.offsets.append(len(self.node_ids))
        self.way_id.append(way_id)
        self.road_class.append(road_class)
        self.surface.append(surface)
        self.oneway.append(oneway)
        self.name.append(name_idx)
        self.ref.append(ref_idx)
        return 1

    def build(self) -> RoadWays:
        return RoadWays(
            node_ids=np.frombuffer(self.node_ids, dtype=np.int64).copy(),
            lon=np.frombuffer(self.lon, dtype=np.float64).copy(),
            lat=np.frombuffer(self.lat, dtype=np.float64).copy(),
            offsets=np.frombuffer(self.offsets, dtype=np.int64).copy(),
            way_id=np.frombuffer(self.way_id, dtype=np.int64).copy(),
            road_class=np.frombuffer(self.road_class, dtype=np.uint8).copy(),
            surface=np.frombuffer(self.surface, dtype=np.uint8).copy(),
            oneway=np.frombuffer(self.oneway, dtype=np.int8).copy(),
            name=np.frombuffer(self.name, dtype=np.int32).copy(),
            names=self.names,
            ref=np.frombuffer(self.ref, dtype=np.int32).copy(),
            refs=self.refs,
        )


def _way_geometry(way) -> Optional[shapely.Geometry]:
    coords = [(n.location.lon, n.location.lat) for n in way.nodes if n.location.valid()]
    if not coords:
        return None
    if len(coords) == 1:
        return Point(coords[0])
    closed = way.nodes[0].ref == way.nodes[-1].ref
    if closed and len(coords) >= 4:
        poly = Polygon(coords)
        if not poly.is_valid:
            poly = shapely.make_valid(poly)
        if not poly.is_empty and poly.area > 0:
            return poly
    return LineString(coords)


def read_header_timestamp(pbf: Path) -> Optional[str]:
    reader = osmium.io.Reader(str(pbf), osmium.osm.osm_entity_bits.NOTHING)
    try:
        header = reader.header()
        for key in ("osmosis_replication_timestamp", "timestamp"):
            value = header.get(key)
            if value:
                return value
    finally:
        reader.close()
    return None


def read_osm(pbf: Path) -> OsmData:
    import time

    t0 = time.time()
    roads = _RoadCollector()
    features: list[Feature] = []
    admin: list[Feature] = []
    landuse: list[Feature] = []
    admin_members: dict[int, dict[str, int]] = {}
    evidence: dict[int, tuple[str, float, float]] = {}
    counters: collections.Counter[str] = collections.Counter()
    wkb = osmium.geom.WKBFactory()
    max_ts: Optional[dt.datetime] = None

    fp = (
        osmium.FileProcessor(str(pbf))
        .with_areas(osmium.filter.KeyFilter("boundary", "natural", "place", "landuse", "aeroway", "leisure", "tourism", "historic"))
        .with_filter(
            osmium.filter.KeyFilter(
                "highway",
                "place",
                "natural",
                "amenity",
                "tourism",
                "barrier",
                "mountain_pass",
                "boundary",
                "landuse",
                "aeroway",
                "leisure",
                "historic",
                "shop",
            )
        )
    )
    for obj in fp:
        ts = obj.timestamp
        if ts is not None and (max_ts is None or ts > max_ts):
            max_ts = ts
        if obj.is_area():
            tags = {t.k: t.v for t in obj.tags}
            if tags.get("landuse") in BUILT_LANDUSE:
                # Built-up landuse from closed ways and multipolygons alike.
                try:
                    lu = shapely.from_wkb(wkb.create_multipolygon(obj))
                except Exception:
                    counters["broken_landuse"] += 1
                    lu = None
                if lu is not None and not lu.is_empty:
                    if not lu.is_valid:
                        lu = shapely.make_valid(lu)
                    landuse.append(Feature("w" if obj.from_way() else "r", obj.orig_id(), {"landuse": tags["landuse"]}, lu))
            if obj.from_way():
                continue  # closed ways are handled from their way object
            is_admin = tags.get("boundary") == "administrative" and tags.get("admin_level") in ADMIN_LEVELS
            if not is_admin and not is_feature(tags):
                continue
            try:
                geom = shapely.from_wkb(wkb.create_multipolygon(obj))
            except Exception:  # broken multipolygon in OSM
                counters["broken_areas"] += 1
                continue
            if not geom.is_valid:
                geom = shapely.make_valid(geom)
            feature = Feature("r", obj.orig_id(), tags, geom)
            if is_admin:
                admin.append(feature)
            if is_feature(tags):
                features.append(feature)
            continue
        if obj.is_node():
            tags = {t.k: t.v for t in obj.tags}
            if is_feature(tags) and obj.location.valid():
                features.append(Feature("n", obj.id, tags, Point(obj.location.lon, obj.location.lat)))
            if obj.id in EVIDENCE_NODE_IDS and obj.location.valid():
                evidence[obj.id] = (tags.get("name") or tags.get("name:mn") or "", obj.location.lon, obj.location.lat)
            continue
        if obj.is_way():
            tags = {t.k: t.v for t in obj.tags}
            if "highway" in tags:
                roads.add(obj, tags)
            if is_feature(tags):
                geom = _way_geometry(obj)
                if geom is not None:
                    features.append(Feature("w", obj.id, tags, geom))
            continue
        if obj.is_relation():
            tags = obj.tags
            if tags.get("boundary") == "administrative" and tags.get("admin_level") in ADMIN_LEVELS:
                roles: dict[str, int] = {}
                for m in obj.members:
                    if m.type == "n" and m.role in ("label", "admin_centre") and m.role not in roles:
                        roles[m.role] = m.ref
                if roles:
                    admin_members[obj.id] = roles

    # Locations of label / admin_centre nodes (they may be untagged).
    member_locations: dict[int, tuple[float, float]] = {}
    storage = fp.node_location_storage
    for roles in admin_members.values():
        for node_id in roles.values():
            try:
                loc = storage.get(node_id)
            except Exception:
                continue
            if loc.valid():
                member_locations[node_id] = (loc.lon, loc.lat)

    stamp = read_header_timestamp(pbf)
    source = "pbf header"
    if not stamp:
        source = "max object timestamp"
        stamp = max_ts.astimezone(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ") if max_ts else ""

    return OsmData(
        roads=roads.build(),
        road_stats=dict(roads.stats),
        features=features,
        admin=admin,
        landuse=landuse,
        admin_members=admin_members,
        member_locations=member_locations,
        evidence=evidence,
        osm_timestamp=stamp,
        timestamp_source=source,
        seconds=time.time() - t0,
        counters=dict(counters),
    )
