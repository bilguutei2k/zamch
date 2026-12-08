"""public/data/outline.json (OutlineFile in src/contracts.ts): a small static picture of
Mongolia for the SVG overview map.

- country: the admin_level 2 boundary, Douglas-Peucker at COUNTRY_TOL_M.
- aimags: the 21 aimags and Улаанбаатар (admin_level 4), AIMAG_TOL_M.
- lakes: natural=water polygons of at least LAKE_MIN_KM2 with a Cyrillic name, clipped to
  the country (Буйр нуур crosses into China), LAKE_TOL_M.
- roads: trunk and primary edges of the written graph (so only the main component), joined
  into long strokes: first through every degree-2 node, then through junctions, pairing the
  two most nearly straight continuations (within STROKE_MAX_TURN_DEG). ROAD_TOL_M.

Simplification runs in an equirectangular metric frame around 47° N (scale error under 8%
anywhere in Mongolia). Coordinates are [lon, lat] rounded to 4 decimals (about 8 m by 11 m),
with points that repeat after rounding removed. Each polygon is written as its rings,
outer ring first, then its holes; an aimag in several parts (Улаанбаатар with its Багануур
and Багахангай exclaves) lists each part's outer ring followed by that part's holes, so the
map should draw all rings of one entry as one path with fill-rule evenodd.
"""

from __future__ import annotations

import collections
import math
from typing import Callable, Optional

import numpy as np
import shapely
from shapely import affinity
from shapely.geometry import LineString, MultiPolygon, Polygon

from .admin import AdminIndex
from .geom import M_PER_DEG
from .graph import FinalGraph
from .osm_read import Feature

# Tolerances fit the 150 KB budget with about 10% to spare (extract of 2026-12-05: country
# 31 KB, aimags 44 KB, lakes 19 KB, roads 40 KB). At the overview map's scale (Mongolia's
# 2 400 km across 360-1 440 px, 1.7-7 km per pixel) all of them are below one pixel.
COUNTRY_TOL_M = 500.0
AIMAG_TOL_M = 1200.0
LAKE_TOL_M = 600.0
ROAD_TOL_M = 400.0
# If OSM grows past the budget, build_data.py retries with every tolerance times this.
LOOSEN_FACTOR = 1.25
LAKE_MIN_KM2 = 50.0
STROKE_MAX_TURN_DEG = 50.0
# Strokes shorter than this after joining are slip roads and roundabout pieces.
ROAD_MIN_M = 500.0
DECIMALS = 4
BUDGET_BYTES = 150_000

_K = math.cos(math.radians(47.0))


def to_metric(g: shapely.Geometry) -> shapely.Geometry:
    return affinity.scale(g, xfact=M_PER_DEG * _K, yfact=M_PER_DEG, origin=(0, 0))


def to_degrees(g: shapely.Geometry) -> shapely.Geometry:
    return affinity.scale(g, xfact=1 / (M_PER_DEG * _K), yfact=1 / M_PER_DEG, origin=(0, 0))


def _round_coords(coords, closed: bool) -> list[list[float]]:
    out: list[list[float]] = []
    for x, y in coords:
        p = [round(float(x), DECIMALS), round(float(y), DECIMALS)]
        if out and out[-1] == p:
            continue
        out.append(p)
    if closed and len(out) > 1 and out[0] != out[-1]:
        out.append(list(out[0]))
    return out


def polygon_rings(geom: shapely.Geometry, tol_m: float, min_ring_m2: Optional[float] = None) -> list[list[list[float]]]:
    """Simplified rings: per part (largest first) its outer ring, then its holes."""
    if geom.is_empty:
        return []
    m = to_metric(geom)
    s = shapely.simplify(m, tol_m, preserve_topology=True)
    if min_ring_m2 is None:
        min_ring_m2 = (2 * tol_m) ** 2
    parts = [p for p in getattr(s, "geoms", [s]) if isinstance(p, Polygon) and not p.is_empty]
    parts.sort(key=lambda p: -p.area)
    rings: list[list[list[float]]] = []
    for p in parts:
        if p.area < min_ring_m2:
            continue
        for k, ring in enumerate([p.exterior, *p.interiors]):
            if k > 0 and Polygon(ring).area < min_ring_m2:
                continue
            coords = _round_coords(to_degrees(LineString(ring.coords)).coords, closed=True)
            if len(coords) >= 4:
                rings.append(coords)
    return rings


def _bearing(a: tuple[float, float], b: tuple[float, float]) -> float:
    return math.atan2(b[1] - a[1], b[0] - a[0])


def strokes(lines: list[np.ndarray], max_turn_deg: float = STROKE_MAX_TURN_DEG, probe_m: float = 300.0) -> list[np.ndarray]:
    """Join polylines (metric xy arrays) that meet end to end into long strokes.

    At every shared endpoint, ends are paired greedily by how straight the continuation is;
    a pair turning by more than max_turn_deg is not joined."""
    if not lines:
        return []

    def key(p) -> tuple[float, float]:
        return (round(float(p[0]), 3), round(float(p[1]), 3))

    def end_dir(line: np.ndarray, at_start: bool) -> float:
        """Direction pointing out of the line at that end (towards the node)."""
        pts = line if at_start else line[::-1]
        d = np.hypot(*(pts - pts[0]).T)
        j = int(np.searchsorted(d, probe_m))
        j = min(max(j, 1), len(pts) - 1)
        return _bearing(tuple(pts[j]), tuple(pts[0]))

    ends: dict[tuple[float, float], list[tuple[int, bool]]] = collections.defaultdict(list)
    for i, ln in enumerate(lines):
        ends[key(ln[0])].append((i, True))
        ends[key(ln[-1])].append((i, False))
    # link[(i, at_start)] = (j, j_at_start)
    link: dict[tuple[int, bool], tuple[int, bool]] = {}
    max_turn = math.radians(max_turn_deg)
    for items in ends.values():
        if len(items) < 2:
            continue
        dirs = {it: end_dir(lines[it[0]], it[1]) for it in items}
        pairs = []
        for x in range(len(items)):
            for y in range(x + 1, len(items)):
                a, b = items[x], items[y]
                if a[0] == b[0]:
                    continue  # a closed loop: leave it
                # Going in along a and out along b: straight when the two outward directions are opposite.
                turn = abs((dirs[a] - dirs[b] + math.pi) % (2 * math.pi) - math.pi)
                deviation = math.pi - turn
                pairs.append((deviation, a, b))
        pairs.sort(key=lambda t: t[0])
        used: set = set()
        for deviation, a, b in pairs:
            if deviation > max_turn:
                break
            if a in used or b in used:
                continue
            used.add(a)
            used.add(b)
            link[a] = b
            link[b] = a

    seen = [False] * len(lines)
    out: list[np.ndarray] = []

    def walk(i: int, from_start: bool) -> list[np.ndarray]:
        """Follow the chain starting at line i entered at `from_start` end."""
        parts = []
        cur, entered_start = i, from_start
        while True:
            seen[cur] = True
            ln = lines[cur] if entered_start else lines[cur][::-1]
            parts.append(ln if not parts else ln[1:])
            exit_end = (cur, not entered_start)
            nxt = link.get(exit_end)
            if nxt is None or seen[nxt[0]]:
                break
            cur, entered_start = nxt
        return parts

    for i in range(len(lines)):
        if seen[i]:
            continue
        # Start from a free end so the stroke is not cut in the middle.
        start, start_at = i, True
        visited = {i}
        while (start, start_at) in link:
            j, j_at = link[(start, start_at)]
            if j in visited:
                break
            visited.add(j)
            start, start_at = j, not j_at
        out.append(np.concatenate(walk(start, start_at)))
    return out


def road_strokes(g: FinalGraph, road_class: int) -> list[np.ndarray]:
    """Metric polylines of one class, merged through degree-2 nodes, then joined into strokes."""
    sel = np.flatnonzero(g.edge_class == road_class)
    if len(sel) == 0:
        return []
    lines = []
    for e in sel.tolist():
        s, t = int(g.full_offsets[e]), int(g.full_offsets[e + 1])
        lines.append(LineString(np.column_stack((g.full_lon[s:t], g.full_lat[s:t]))))
    merged = shapely.line_merge(shapely.MultiLineString(lines))
    parts = [to_metric(p) for p in getattr(merged, "geoms", [merged])]
    return strokes([np.asarray(p.coords) for p in parts])


def lake_features(features: list[Feature], admin: AdminIndex, name_fn: Callable[[dict], Optional[str]], area_fn) -> list[tuple[str, shapely.Geometry, float]]:
    out = []
    for f in features:
        t = f.tags
        if t.get("natural") != "water" or t.get("water") not in (None, "lake"):
            continue
        if not isinstance(f.geom, (Polygon, MultiPolygon)):
            continue
        a = area_fn(f.geom)
        if a < LAKE_MIN_KM2:
            continue
        if not admin.country.contains(f.geom.representative_point()):
            continue
        name = name_fn(t)
        if not name:
            continue
        geom = f.geom.intersection(admin.country) if not admin.country.contains(f.geom) else f.geom
        out.append((name, geom, a))
    out.sort(key=lambda x: -x[2])
    return out


def build_outline(
    admin: AdminIndex,
    lakes: list[tuple[str, shapely.Geometry, float]],
    g: FinalGraph,
    road_classes: tuple[int, ...] = (1, 2),
    scale: float = 1.0,
) -> tuple[dict, dict]:
    tol = {"country": COUNTRY_TOL_M * scale, "aimags": AIMAG_TOL_M * scale, "lakes": LAKE_TOL_M * scale, "roads": ROAD_TOL_M * scale}
    report: dict = {"tolerance_m": {k: round(v) for k, v in tol.items()}}
    country = polygon_rings(admin.country, tol["country"])
    aimags = []
    for unit in sorted(admin.aimags, key=lambda u: u.name):
        rings = polygon_rings(unit.geom, tol["aimags"])
        if rings:
            aimags.append({"name": unit.name, "rings": rings})
    lake_items = []
    for name, geom, a in lakes:
        rings = polygon_rings(geom, tol["lakes"], min_ring_m2=(tol["lakes"] * 3) ** 2)
        if rings:
            lake_items.append({"name": name, "rings": rings})
    report["lakes"] = [f"{name} {a:.0f} km²" for name, _, a in lakes]

    roads = []
    road_report = {}
    for cls in road_classes:
        st = road_strokes(g, cls)
        kept = dropped = 0
        kept_m = dropped_m = 0.0
        for line in st:
            length = float(np.hypot(*np.diff(line, axis=0).T).sum()) if len(line) > 1 else 0.0
            if length < ROAD_MIN_M:
                dropped += 1
                dropped_m += length
                continue
            simp = shapely.simplify(LineString(line), tol["roads"])
            coords = _round_coords(to_degrees(simp).coords, closed=False)
            if len(coords) < 2:
                continue
            roads.append({"cls": cls, "coords": coords})
            kept += 1
            kept_m += length
        road_report[str(cls)] = {
            "strokes": kept,
            "km": round(kept_m / 1000),
            "dropped_short": dropped,
            "dropped_km": round(dropped_m / 1000, 1),
            "points": sum(len(r["coords"]) for r in roads if r["cls"] == cls),
        }
    report["roads"] = road_report
    out = {"version": 1, "country": country, "aimags": aimags, "lakes": lake_items, "roads": roads}
    report["points"] = {
        "country": sum(len(r) for r in country),
        "aimags": sum(len(r) for a in aimags for r in a["rings"]),
        "lakes": sum(len(r) for x in lake_items for r in x["rings"]),
        "roads": sum(len(r["coords"]) for r in roads),
    }
    report["aimag_count"] = len(aimags)
    report["lake_count"] = len(lake_items)
    return out, report
