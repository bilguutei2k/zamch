#!/usr/bin/env python3
"""Validate public/data/* and write pipeline/REPORT.md.

The graph is read back with a decoder written from docs/ARCHITECTURE.md
("graph.bin format v2") alone; nothing here imports the pipeline's writer.

Checks: header and section layout, value ranges, connectivity, shape
reconstruction (every delta, the step to node B, deviation from the
full-resolution OSM geometry kept in pipeline/.cache/graph_check.npz),
places/fuel/meta/outline consistency, built-up flags (edgeFlags bits 4-5)
against spot checks. Then shortest road distances from Улаанбаатар
to the 21 aimag centres against published figures, snapping coverage, sizes
and run time.

Exit status 1 when a structural check fails or a file is over budget.
Distance deviations are reported, not failed: OSM changes weekly.
"""

from __future__ import annotations

import gzip
import hashlib
import heapq
import json
import math
import re
import struct
import sys
import time
import zlib
from dataclasses import dataclass
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
DATA = ROOT / "public" / "data"
CACHE = HERE / ".cache"
REPORT = HERE / "REPORT.md"

# Hand-written investigation of the flagged rows, dated to the extract it was written for.
# The distance table itself is recomputed on every run; update these notes when it changes.
DEVIATION_NOTES = """### Notes on the deviations (written for the extract of 2026-12-05 and its rebuild of 2026-12-08; the table above is regenerated on every run)

- **Эрдэнэт, −15% against both lists: a real shortcut, not a missing link.** The shortest route (316 km) leaves Ulaanbaatar to the north on unpaved roads, runs «Jargalant – Bornuur» (36 km, unclassified, unpaved) and «Борнуур – Батсүмбэр» (17.5 km, tertiary, unpaved), crosses the Дархан highway, then takes about 75 km of tertiary roads with unpaved or untagged surface past Жаргалант (Төв) before joining the paved A1001 (Дархан – Эрдэнэт) at 49.11° N 105.38° E. Forcing a strong preference for paved roads (unpaved ×10, unknown ×6, below primary ×1.5) gives 382 km (69% paved, the rest untagged), +3% against the published 371/373 km. The published figures follow the highway through the Дархан road junction. The shortest path uses a rural shortcut that only someone choosing it on purpose would drive. Which of the two the app shows depends on the routing track's speed table.
- **The far west is 6–15% shorter than published for the same reason.** For Өлгий, Ховд, Улаангом, Алтай and Улиастай, 40–77% of the shortest route is unpaved or untagged track. The *main roads* route, which stays on paved highway, comes out 2–3% longer than list A and 1–4% shorter than list B for all five: Өлгий 1682 km (A 1636, B 1709), Ховд 1460 (1425, 1487), Улаангом 1367 (1336, 1417), Алтай 1024 (1001, 1037), Улиастай 1011 (984, 1023). So the paved network in OSM matches the published road lengths well.
- **Чойбалсан: shortest 646 km matches both lists (−1% / −2%); the main-roads proxy (755 km) does not.** Part of the direct road east of Чингис хот has no paved surface tag in OSM, so the proxy's surface penalty sends it on a 100 km longer all-paved detour. This shows how much `surface` tags drive the result. It says nothing about the graph's lengths.
- **Мөрөн: the two lists disagree (671 vs 779 km).** Our shortest is 619 km, of which 44% is unpaved tertiary road through Архангай («Khairkhan – Elziit», «Erdenemandal – Khairkhan»). The main-roads route is 712 km. The 671 km figure in list A is probably the older direct route and 779 km the paved route through Эрдэнэт and Булган.
- **Эрдэнэт, Булган, Мөрөн by the app's speed model (review finding truth-15).** The paved-preferring route avoids «Баянгол - Хөтөл», about 53 km of highway=tertiary in two ways, w819818764 (45.5 km) and w224934844 (7.7 km), both `surface=ground`, `source=bing`, and goes round by the Дархан junction, about 46 km longer. The pipeline keeps the tag as it is. If that road is paved now, the fix belongs in OSM (`surface=asphalt` on both ways); the next weekly build picks it up.
- **Unknown surface on major roads.** Before gap filling, 268 km of trunk and 225 km of primary road had no `surface` tag, including about half of the УБ – Дархан highway, tagged way by way. The pipeline now writes 154 km of it as paved (see "Surface gaps on main roads" above): УБ → Дархан by the app's speed model went from 107 km paved / 118 km unknown (4.0 h) to 197 / 29 km (3.8 h), and to 225 / 1 km (3.8 h) since trunk road fills up to 40 km and takes in unnumbered trunk (review finding qa-13). The last 29 km were the northbound carriageway between 48.70° N and 48.85° N: w1335068218 (A0401, 17.9 km, no surface) runs into w1334999344 (trunk, 10.4 km, no ref, no name, no surface) before paved A0401 again; the same 28 km close УБ → Мөрөн (747 → 775 km paved) and УБ → Сүхбаатар (292 → 320). Adding `ref=А0401` and `surface=asphalt` to both ways in OSM, if that is what is on the ground, would make the rule unnecessary there. 118 km of trunk, 221 km of primary and 480 km of secondary road remain untagged; treating `unknown` on trunk and primary like `unpaved` would push routes off the main highways."""

EARTH_RADIUS_M = 6371008.8
RAD = math.pi / 180
MONGOLIA_BBOX = (87.6, 41.5, 120.0, 52.2)  # src/lib/geo.ts
BUDGET = {"graph": 3_000_000, "places": 400_000, "fuel": 120_000, "outline": 150_000}
FLAG_BUILTUP = 1 << 4
FLAG_UB = 1 << 5
# Ulaanbaatar's six urban districts lie inside this box (lon/lat; their admin_level 6 boundaries
# span 106.36-107.41 E, 47.71-48.27 N); bit 5 outside it is a bug.
UB_BOX = (106.3, 47.65, 107.5, 48.33)
# Spot checks for the built-up bits: (label, lat, lon, expected bits on the nearest
# motorway..tertiary edge within 400 m). Report only: OSM landuse changes weekly.
BUILTUP_SPOTS = [
    ("Энхтайваны өргөн чөлөө, Сүхбаатарын талбайн өмнө", 47.9161, 106.9175, FLAG_BUILTUP | FLAG_UB),
    ("Зайсан", 47.8850, 106.9150, FLAG_BUILTUP | FLAG_UB),
    ("Улаанбаатар, Амгалан", 47.9050, 107.0000, FLAG_BUILTUP | FLAG_UB),
    ("Налайхын төв", 47.7700, 107.2550, FLAG_BUILTUP),
    ("Дарханы төв", 49.4870, 105.9500, FLAG_BUILTUP),
    ("Эрдэнэтийн төв", 49.0300, 104.0600, FLAG_BUILTUP),
    ("Мөрөнгийн төв", 49.6350, 100.1600, FLAG_BUILTUP),
    ("Хархорин", 47.1970, 102.8200, FLAG_BUILTUP),
    ("Замын-Үүд", 43.7200, 111.9000, FLAG_BUILTUP),
    ("Шинэ нисэх буудлын зам, Хөшигийн хөндий", 47.7400, 106.8400, 0),
    ("Улаанбаатар – Дархан зам, Сонгинохайрханы хойд хэсэг (хөдөө)", 48.1840, 106.3780, 0),
    ("Улаанбаатар – Лүн зам (A0301)", 47.9053, 105.5595, 0),
    ("Дархан – Эрдэнэт зам (A1001)", 49.1343, 105.3293, 0),
    ("Мандалговь – Даланзадгад зам", 45.5589, 105.8612, 0),
]
CLASS_NAMES = ["motorway", "trunk", "primary", "secondary", "tertiary", "unclassified", "track", "residential", "service", "living_street", "road"]
SURFACES = ["unknown", "paved", "unpaved"]
KIND_RANK = {
    "capital": 100,
    "aimag": 90,
    "town": 70,
    "airport": 60,
    "border": 55,
    "lake": 50,
    "park": 50,
    "village": 45,
    "district": 40,
    "sight": 35,
    "camp": 30,
    "pass": 25,
}
# An airport tagged aerodrome:type=international ranks above the others (places.RANK_INTERNATIONAL_AIRPORT).
RANK_INTERNATIONAL_AIRPORT = 65

# Sükhbaatar Square, Ulaanbaatar.
UB_SQUARE = (47.91885, 106.91758)

# Published road distances from Ulaanbaatar to the aimag centres, km. Both lists are
# approximate public figures from Mongolian news sites; neither states its method or
# source, and they disagree with each other by up to 16%.
#   A: «Аймгийн төвүүдийн хоорондын зай», LiveTV.mn, 2019-07-16, https://www.livetv.mn/p/10455/
#   B: «Аймгийн төвүүдийн хоорондын зай», Logic.mn (undated, ~2021-2024), https://www.logic.mn/news/223
PUBLISHED_KM: dict[str, tuple[int, int]] = {
    "Зуунмод": (43, 43),
    "Дархан": (219, 219),
    "Чойр": (240, 240),
    "Мандалговь": (260, 275),
    "Сүхбаатар": (311, 321),
    "Булган": (318, 336),
    "Чингис хот": (331, 338),
    "Эрдэнэт": (371, 373),
    "Арвайхээр": (430, 431),
    "Цэцэрлэг": (453, 477),
    "Сайншанд": (463, 450),
    "Даланзадгад": (553, 575),
    "Баруун-Урт": (560, 565),
    "Баянхонгор": (630, 693),
    "Чойбалсан": (655, 661),
    "Мөрөн": (671, 779),
    "Улиастай": (984, 1023),
    "Алтай": (1001, 1037),
    "Улаангом": (1336, 1417),
    "Ховд": (1425, 1487),
    "Өлгий": (1636, 1709),
}
DEVIATION_FLAG = 0.12
# Cost multipliers for the "main roads" comparison route (not the app's speed model).
SURFACE_COST = {0: 2.0, 1: 1.0, 2: 3.0}


def haversine(lat1, lon1, lat2, lon2):
    lat1 = np.asarray(lat1, dtype=np.float64) * RAD
    lat2 = np.asarray(lat2, dtype=np.float64) * RAD
    dlon = (np.asarray(lon2, dtype=np.float64) - np.asarray(lon1, dtype=np.float64)) * RAD
    s = np.sin((lat2 - lat1) / 2) ** 2 + np.cos(lat1) * np.cos(lat2) * np.sin(dlon / 2) ** 2
    return 2 * EARTH_RADIUS_M * np.arcsin(np.minimum(1.0, np.sqrt(s)))


# ---------------------------------------------------------------------------
# Independent decoder of graph.bin format v2
# ---------------------------------------------------------------------------


class FormatError(Exception):
    pass


@dataclass
class Graph:
    N: int
    E: int
    G: int
    K: int
    scale: int
    main_nodes: int
    node_lat: np.ndarray
    node_lon: np.ndarray
    edge_a: np.ndarray
    edge_b: np.ndarray
    edge_len: np.ndarray
    edge_name: np.ndarray
    edge_geom: np.ndarray
    dlat: np.ndarray
    dlon: np.ndarray
    edge_class: np.ndarray
    edge_flags: np.ndarray
    names: list[str]
    section_offsets: dict[str, int]
    padding_ok: bool


def _planes(raw: bytes, width: int, count: int) -> np.ndarray:
    """Undo the byte shuffle: `width` planes of `count` bytes -> little-endian unsigned values."""
    planes = np.frombuffer(raw, dtype=np.uint8).reshape(width, count).astype(np.uint64)
    out = np.zeros(count, dtype=np.uint64)
    for k in range(width):
        out |= planes[k] << np.uint64(8 * k)
    return out


def _unzigzag(z: np.ndarray) -> np.ndarray:
    z = z.astype(np.int64)
    return (z >> 1) ^ -(z & 1)


def decode(buf: bytes) -> Graph:
    if len(buf) < 64:
        raise FormatError("shorter than the 64-byte header")
    if buf[0:4] != b"ZMCH":
        raise FormatError(f"bad magic {buf[0:4]!r}")
    version, N, E, G, K, blob_len, scale, main_nodes, L = struct.unpack_from("<9I", buf, 4)
    if version != 2:
        raise FormatError(f"version {version}")
    if any(buf[40:64]):
        raise FormatError("reserved header bytes are not zero")
    pos = 64
    offsets: dict[str, int] = {}
    padding_ok = True

    def section(name: str, size: int) -> bytes:
        nonlocal pos, padding_ok
        aligned = (pos + 3) & ~3
        if any(buf[pos:aligned]):
            padding_ok = False
        pos = aligned
        if pos + size > len(buf):
            raise FormatError(f"section {name} runs past the end of the file")
        offsets[name] = pos
        out = buf[pos : pos + size]
        pos += size
        return out

    # Node coordinates: zigzag differences from the previous node (the first from 0).
    node_lat = np.cumsum(_unzigzag(_planes(section("nodeLat", 4 * N), 4, N)))
    node_lon = np.cumsum(_unzigzag(_planes(section("nodeLon", 4 * N), 4, N)))
    if N and (np.abs(node_lat).max() >= 2**31 or np.abs(node_lon).max() >= 2**31):
        raise FormatError("node coordinate outside i32")
    # Endpoints: A as differences from the previous edge's A, B as B - A, both mod 2^32.
    edge_a = np.cumsum(_planes(section("edgeA", 4 * E), 4, E)) & np.uint64(0xFFFFFFFF)
    edge_b = (edge_a + _planes(section("edgeB", 4 * E), 4, E)) & np.uint64(0xFFFFFFFF)
    len16 = _planes(section("edgeLen", 2 * E), 2, E)
    overflow = _planes(section("edgeLenOverflow", 4 * L), 4, L)
    escaped = np.flatnonzero(len16 == 0xFFFF)
    if len(escaped) != L:
        raise FormatError(f"{len(escaped)} edges point to the length overflow table, header says {L}")
    edge_len = len16.astype(np.float64)
    edge_len[escaped] = overflow.astype(np.float64)
    edge_name = np.frombuffer(section("edgeName", 2 * E), dtype="<u2")
    counts = _planes(section("edgeShapeCount", 4 * E), 4, E).astype(np.int64)
    edge_geom = np.concatenate(([0], np.cumsum(counts))).astype(np.int64)
    if edge_geom[-1] != G:
        raise FormatError(f"shape counts add up to {edge_geom[-1]}, header says {G}")
    dlat = _unzigzag(_planes(section("shapeDLat", 2 * G), 2, G))
    dlon = _unzigzag(_planes(section("shapeDLon", 2 * G), 2, G))
    if G and (np.abs(dlat).max() > 32767 or np.abs(dlon).max() > 32767):
        raise FormatError("shape delta outside i16")
    edge_class = np.frombuffer(section("edgeClass", E), dtype="u1")
    edge_flags = np.frombuffer(section("edgeFlags", E), dtype="u1")
    name_len = _planes(section("nameLength", 4 * K), 4, K).astype(np.int64)
    blob = section("names", blob_len)
    if pos != len(buf):
        raise FormatError(f"{len(buf) - pos} unexpected bytes after the name blob")
    if np.any(name_len <= 0) or int(name_len.sum()) != blob_len:
        raise FormatError("name lengths are not all positive or do not add up to the blob length")
    name_off = np.concatenate(([0], np.cumsum(name_len))).tolist()
    names = [blob[name_off[i] : name_off[i + 1]].decode("utf-8") for i in range(K)]
    return Graph(
        N, E, G, K, scale, main_nodes,
        node_lat.astype(np.int32), node_lon.astype(np.int32), edge_a.astype(np.uint32), edge_b.astype(np.uint32),
        edge_len.astype(np.float32), edge_name.astype(np.uint32), edge_geom.astype(np.uint32), dlat.astype(np.int16), dlon.astype(np.int16),
        edge_class, edge_flags, names, offsets, padding_ok,
    )


# ---------------------------------------------------------------------------
# Checks
# ---------------------------------------------------------------------------


class Checks:
    def __init__(self) -> None:
        self.rows: list[tuple[str, bool, str]] = []

    def add(self, name: str, ok: bool, detail: str = "") -> bool:
        self.rows.append((name, bool(ok), detail))
        return ok

    @property
    def failed(self) -> list[tuple[str, bool, str]]:
        return [r for r in self.rows if not r[1]]


def has_traditional(s: str) -> bool:
    return any("᠀" <= ch <= "᢯" or "\U00011660" <= ch <= "\U0001167f" for ch in s)


def has_cyrillic(s: str) -> bool:
    return any("Ѐ" <= ch <= "ԯ" for ch in s)


def has_latin(s: str) -> bool:
    return any(ch.isalpha() and (ch.isascii() or "À" <= ch <= "ɏ") for ch in s)


def absolute_shapes(g: Graph) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Absolute shape coordinates (1/scale degrees) and the owning edge of every shape point."""
    counts = np.diff(g.edge_geom.astype(np.int64))
    owner = np.repeat(np.arange(g.E, dtype=np.int64), counts)
    cl = np.cumsum(g.dlat.astype(np.int64))
    co = np.cumsum(g.dlon.astype(np.int64))
    start = g.edge_geom[:-1].astype(np.int64)
    # cumulative sum before each edge's first shape point
    base_lat = np.where(start > 0, np.concatenate(([0], cl))[start], 0)
    base_lon = np.where(start > 0, np.concatenate(([0], co))[start], 0)
    lat = g.node_lat[g.edge_a].astype(np.int64)[owner] + cl - base_lat[owner]
    lon = g.node_lon[g.edge_a].astype(np.int64)[owner] + co - base_lon[owner]
    return lat, lon, owner


def structural_checks(g: Graph, checks: Checks) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    checks.add("coordScale is 100000", g.scale == 100000, str(g.scale))
    checks.add("header main-component count equals N", g.main_nodes == g.N, f"{g.main_nodes} vs {g.N}")
    checks.add("every section 4-byte aligned, zero padding", all(o % 4 == 0 for o in g.section_offsets.values()) and g.padding_ok)
    checks.add("edge endpoints < N", bool(np.all(g.edge_a < g.N) and np.all(g.edge_b < g.N)))
    checks.add("no self-loop edges", bool(np.all(g.edge_a != g.edge_b)), f"{int(np.sum(g.edge_a == g.edge_b))} loops")
    checks.add(
        "edges sorted by A with A < B (keeps the v2 differences small)",
        bool(np.all(np.diff(g.edge_a.astype(np.int64)) >= 0) and np.all(g.edge_a < g.edge_b)),
    )
    eg = g.edge_geom.astype(np.int64)
    checks.add("edgeGeom starts at 0, ends at G, never decreases", eg[0] == 0 and eg[-1] == g.G and bool(np.all(np.diff(eg) >= 0)))
    checks.add("edge lengths finite and >= 0", bool(np.all(np.isfinite(g.edge_len)) and np.all(g.edge_len >= 0)))
    checks.add("edgeName <= K", bool(np.all(g.edge_name <= g.K)))
    checks.add("edgeClass is a RoadClassId (0..10)", bool(np.all(g.edge_class <= 10)))
    surf = g.edge_flags & 3
    both = (g.edge_flags & 12) == 12
    checks.add(
        "edgeFlags: surface 0..2, bits 6-7 clear, not both one-way bits",
        bool(np.all(surf <= 2) and np.all((g.edge_flags & 0xC0) == 0) and not np.any(both)),
    )
    ub_only = (g.edge_flags & FLAG_UB) != 0
    checks.add("edgeFlags: bit 5 (Улаанбаатар) implies bit 4 (built-up)", bool(np.all((g.edge_flags[ub_only] & FLAG_BUILTUP) != 0)), f"{int(ub_only.sum())} edges with bit 5")
    w0, s0, e0, n0 = UB_BOX
    ua, ub_ = g.edge_a[ub_only], g.edge_b[ub_only]
    lat_ub = np.concatenate((g.node_lat[ua], g.node_lat[ub_])) / g.scale
    lon_ub = np.concatenate((g.node_lon[ua], g.node_lon[ub_])) / g.scale
    checks.add(
        "edgeFlags: every bit-5 edge inside the Улаанбаатар box",
        bool(np.all((lat_ub >= s0) & (lat_ub <= n0) & (lon_ub >= w0) & (lon_ub <= e0))),
    )
    checks.add("names non-empty, unique", all(g.names) and len(set(g.names)) == len(g.names))
    checks.add("no traditional script in road names", not any(has_traditional(n) for n in g.names))
    w, s, e, n = MONGOLIA_BBOX
    lat = g.node_lat / g.scale
    lon = g.node_lon / g.scale
    checks.add("nodes inside the Mongolia bbox", bool(np.all((lat >= s) & (lat <= n) & (lon >= w) & (lon <= e))))

    # Connectivity (undirected): one component.
    adj_order = np.argsort(np.concatenate((g.edge_a, g.edge_b)), kind="stable")
    other = np.concatenate((g.edge_b, g.edge_a)).astype(np.int64)[adj_order]
    starts = np.searchsorted(np.concatenate((g.edge_a, g.edge_b))[adj_order], np.arange(g.N + 1))
    seen = np.zeros(g.N, dtype=bool)
    if g.N:
        stack = [0]
        seen[0] = True
        while stack:
            v = stack.pop()
            for u in other[starts[v] : starts[v + 1]].tolist():
                if not seen[u]:
                    seen[u] = True
                    stack.append(u)
    checks.add("graph is one connected component", bool(seen.all()), f"{int(seen.sum())} of {g.N} reachable from node 0")
    deg = np.bincount(g.edge_a, minlength=g.N) + np.bincount(g.edge_b, minlength=g.N)
    checks.add("every node has an edge", bool(np.all(deg > 0)))

    # Shape reconstruction.
    slat, slon, owner = absolute_shapes(g)
    in_bbox = (slat >= s * g.scale) & (slat <= n * g.scale) & (slon >= w * g.scale) & (slon <= e * g.scale)
    checks.add("all shape points inside the Mongolia bbox", bool(np.all(in_bbox)), f"{int((~in_bbox).sum())} outside")
    counts = np.diff(eg)
    has_shape = counts > 0
    last_idx = eg[1:][has_shape] - 1
    end_lat = np.where(has_shape, 0, g.node_lat[g.edge_a].astype(np.int64))
    end_lon = np.where(has_shape, 0, g.node_lon[g.edge_a].astype(np.int64))
    end_lat[has_shape] = slat[last_idx]
    end_lon[has_shape] = slon[last_idx]
    step_lat = g.node_lat[g.edge_b].astype(np.int64) - end_lat
    step_lon = g.node_lon[g.edge_b].astype(np.int64) - end_lon
    checks.add(
        "step from the last shape point to node B fits i16 (decoded endpoint reaches B)",
        bool(np.all(np.abs(step_lat) <= 32767) and np.all(np.abs(step_lon) <= 32767)),
        f"max |step| {int(max(np.abs(step_lat).max(initial=0), np.abs(step_lon).max(initial=0)))}",
    )
    first_idx = eg[:-1][has_shape]
    dup_first = (slat[first_idx] == g.node_lat[g.edge_a[has_shape]]) & (slon[first_idx] == g.node_lon[g.edge_a[has_shape]])
    consecutive_dup = np.zeros(len(slat), dtype=bool)
    if len(slat) > 1:
        same_edge = owner[1:] == owner[:-1]
        consecutive_dup[1:] = same_edge & (slat[1:] == slat[:-1]) & (slon[1:] == slon[:-1])
    checks.add(
        "no repeated shape points (incl. a first point equal to A or a last point equal to B)",
        not dup_first.any() and not consecutive_dup.any() and not np.any((step_lat == 0) & (step_lon == 0) & has_shape),
    )
    return slat, slon, owner


def polyline_lengths(g: Graph, slat: np.ndarray, slon: np.ndarray, owner: np.ndarray) -> np.ndarray:
    """Length of every decoded edge polyline A -> shape -> B, metres."""
    eg = g.edge_geom.astype(np.int64)
    out = np.zeros(g.E)
    a_lat = g.node_lat[g.edge_a] / g.scale
    a_lon = g.node_lon[g.edge_a] / g.scale
    b_lat = g.node_lat[g.edge_b] / g.scale
    b_lon = g.node_lon[g.edge_b] / g.scale
    counts = np.diff(eg)
    plat = slat / g.scale
    plon = slon / g.scale
    no_shape = counts == 0
    out[no_shape] = haversine(a_lat[no_shape], a_lon[no_shape], b_lat[no_shape], b_lon[no_shape])
    has = ~no_shape
    first = eg[:-1][has]
    last = eg[1:][has] - 1
    out[has] = haversine(a_lat[has], a_lon[has], plat[first], plon[first]) + haversine(plat[last], plon[last], b_lat[has], b_lon[has])
    if len(plat) > 1:
        seg = haversine(plat[:-1], plon[:-1], plat[1:], plon[1:])
        seg[owner[1:] != owner[:-1]] = 0.0
        out += np.bincount(owner[1:], weights=seg, minlength=g.E)
    return out


def geometry_checks(g: Graph, slat, slon, owner, checks: Checks) -> dict:
    """Compare decoded edges with the full-resolution OSM geometry kept by the build."""
    info: dict = {}
    decoded_len = polyline_lengths(g, slat, slon, owner)
    counts = np.diff(g.edge_geom.astype(np.int64))
    # Simplification never lengthens a polyline; quantisation moves each vertex by <= 0.8 m.
    slack = 0.5 + 1.6 * (counts + 1)
    too_long = decoded_len > g.edge_len + slack
    checks.add("decoded polyline never longer than edgeLen (+ rounding and quantisation)", not too_long.any(), f"{int(too_long.sum())} edges")
    ratio = decoded_len[g.edge_len > 50] / g.edge_len[g.edge_len > 50]
    info["decoded_over_edgelen"] = {
        "p1": float(np.percentile(ratio, 1)),
        "median": float(np.median(ratio)),
        "total_decoded_km": float(decoded_len.sum() / 1000),
        "total_edgelen_km": float(g.edge_len.astype(np.float64).sum() / 1000),
    }
    path = CACHE / "graph_check.npz"
    if not path.exists():
        checks.add("full-resolution geometry sidecar present", False, str(path))
        return info
    ref = np.load(path)
    off = ref["full_offsets"]
    flon = ref["full_lon"]
    flat_ = ref["full_lat"]
    ftol = ref["full_tol"].astype(np.float64)
    if len(off) != g.E + 1:
        checks.add("sidecar matches the graph", False, f"{len(off) - 1} edges in sidecar, {g.E} in graph")
        return info
    first = off[:-1]
    last = off[1:] - 1
    a_ok = (np.round(flat_[first] * g.scale) == g.node_lat[g.edge_a]) & (np.round(flon[first] * g.scale) == g.node_lon[g.edge_a])
    b_ok = (np.round(flat_[last] * g.scale) == g.node_lat[g.edge_b]) & (np.round(flon[last] * g.scale) == g.node_lon[g.edge_b])
    checks.add("node A of every edge = first OSM vertex (quantised)", bool(a_ok.all()), f"{int((~a_ok).sum())} mismatches")
    checks.add("node B of every edge = last OSM vertex (quantised)", bool(b_ok.all()), f"{int((~b_ok).sum())} mismatches")
    # Independent length: haversine along the full-resolution geometry.
    seg = haversine(flat_[:-1], flon[:-1], flat_[1:], flon[1:])
    cum = np.concatenate(([0.0], np.cumsum(seg)))
    full_len = cum[last] - cum[first]
    len_err = np.abs(full_len - g.edge_len.astype(np.float64))
    len_ok = len_err <= 0.5 + 1e-6 * full_len + np.where(full_len < 1.0, 1.0, 0.0)
    checks.add("edgeLen = haversine length of the full OSM geometry (1 m rounding)", bool(len_ok.all()), f"max error {len_err.max():.2f} m")

    # Every full-resolution vertex lies within its tolerance (+ quantisation) of the decoded line.
    eg = g.edge_geom.astype(np.int64)
    worst_excess = 0.0
    bad = 0
    max_dev = 0.0
    dev_by_tol: dict[float, float] = {}
    for e in range(g.E):
        f0, f1 = int(off[e]), int(off[e + 1])
        if f1 - f0 <= 2:
            continue
        s0, s1 = int(eg[e]), int(eg[e + 1])
        la = np.concatenate(([g.node_lat[g.edge_a[e]]], slat[s0:s1], [g.node_lat[g.edge_b[e]]])) / g.scale
        lo = np.concatenate(([g.node_lon[g.edge_a[e]]], slon[s0:s1], [g.node_lon[g.edge_b[e]]])) / g.scale
        px_lat = flat_[f0 + 1 : f1 - 1]
        px_lon = flon[f0 + 1 : f1 - 1]
        lat0 = float(np.mean(px_lat))
        kx = EARTH_RADIUS_M * RAD * math.cos(lat0 * RAD)
        ky = EARTH_RADIUS_M * RAD
        x = (lo - lo[0]) * kx
        y = (la - la[0]) * ky
        px = (px_lon - lo[0]) * kx
        py = (px_lat - la[0]) * ky
        ax, ay, bx, by = x[:-1], y[:-1], x[1:], y[1:]
        dx, dy = bx - ax, by - ay
        l2 = np.where(dx * dx + dy * dy > 0, dx * dx + dy * dy, 1.0)
        best = np.full(len(px), np.inf)
        chunk = max(1, int(2_000_000 // max(1, len(ax))))
        for c0 in range(0, len(px), chunk):
            qx = px[c0 : c0 + chunk, None]
            qy = py[c0 : c0 + chunk, None]
            t = np.clip(((qx - ax) * dx + (qy - ay) * dy) / l2, 0.0, 1.0)
            d = np.hypot(qx - (ax + t * dx), qy - (ay + t * dy)).min(axis=1)
            best[c0 : c0 + chunk] = d
        tol = ftol[f0 + 1 : f1 - 1]
        excess = best - (tol + 1.0)
        if excess.max() > 0:
            bad += 1
            worst_excess = max(worst_excess, float(excess.max()))
        max_dev = max(max_dev, float(best.max()))
        for tv in np.unique(tol):
            sel = tol == tv
            dev_by_tol[float(tv)] = max(dev_by_tol.get(float(tv), 0.0), float(best[sel].max()))
    checks.add(
        "every OSM vertex within tolerance + 1 m of the decoded edge",
        bad == 0,
        f"{bad} edges exceed, worst by {worst_excess:.2f} m",
    )
    info["max_deviation_by_tolerance_m"] = {f"{k:g}": round(v, 2) for k, v in sorted(dev_by_tol.items())}
    info["max_deviation_m"] = round(max_dev, 2)
    return info


# ---------------------------------------------------------------------------
# Routing (Dijkstra) for distance checks
# ---------------------------------------------------------------------------


class Router:
    def __init__(self, g: Graph):
        self.g = g
        fwd_ok = (g.edge_flags & 8) == 0  # A->B allowed unless B->A only
        bwd_ok = (g.edge_flags & 4) == 0
        e_idx = np.arange(g.E)
        src = np.concatenate((g.edge_a[fwd_ok], g.edge_b[bwd_ok])).astype(np.int64)
        dst = np.concatenate((g.edge_b[fwd_ok], g.edge_a[bwd_ok])).astype(np.int64)
        eid = np.concatenate((e_idx[fwd_ok], e_idx[bwd_ok]))
        order = np.argsort(src, kind="stable")
        self.dst = dst[order]
        self.eid = eid[order]
        self.start = np.searchsorted(src[order], np.arange(g.N + 1))
        self.length = g.edge_len.astype(np.float64)

    def run(self, source: int, weight: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        N = self.g.N
        dist = [math.inf] * N
        pred = [-1] * N
        dist[source] = 0.0
        heap = [(0.0, source)]
        start = self.start.tolist()
        dst = self.dst.tolist()
        eid = self.eid.tolist()
        w = weight.tolist()
        while heap:
            d, v = heapq.heappop(heap)
            if d > dist[v]:
                continue
            for i in range(start[v], start[v + 1]):
                u = dst[i]
                nd = d + w[eid[i]]
                if nd < dist[u]:
                    dist[u] = nd
                    pred[u] = eid[i]
                    heapq.heappush(heap, (nd, u))
        return np.array(dist), np.array(pred)

    def path_edges(self, pred: np.ndarray, source: int, target: int) -> list[int]:
        g = self.g
        out = []
        v = target
        guard = 0
        while v != source and pred[v] >= 0 and guard <= g.N:
            e = int(pred[v])
            out.append(e)
            v = int(g.edge_a[e]) if int(g.edge_b[e]) == v else int(g.edge_b[e])
            guard += 1
        return out[::-1]


def builtup_checks(g: Graph, slat: np.ndarray, slon: np.ndarray, owner: np.ndarray, checks: Checks) -> dict:
    """Built-up bits: totals by class, share inside Ulaanbaatar, and spot checks (report only)."""
    km = g.edge_len.astype(np.float64) / 1000
    built = (g.edge_flags & FLAG_BUILTUP) != 0
    ub = (g.edge_flags & FLAG_UB) != 0
    by_class = []
    for k in range(11):
        sel = g.edge_class == k
        if km[sel].sum() > 0:
            by_class.append([CLASS_NAMES[k], fmt_int(km[sel].sum()), fmt_int(km[sel & built].sum()), f"{km[sel & built].sum() / km[sel].sum() * 100:.0f}%", fmt_int(km[sel & ub].sum())])
    res = g.edge_class == 7
    share_res = float(km[res & built].sum() / max(1e-9, km[res].sum()))
    checks.add("built-up: most residential streets are flagged (> 50% of km)", share_res > 0.5, f"{share_res * 100:.0f}%")
    major = g.edge_class <= 2
    share_major = float(km[major & built].sum() / max(1e-9, km[major].sum()))
    checks.add("built-up: most motorway/trunk/primary km are not (< 25%)", share_major < 0.25, f"{share_major * 100:.0f}%")

    # Spot checks: nearest motorway..tertiary edge (any decoded vertex) to each point.
    vlat = np.concatenate((g.node_lat[g.edge_a].astype(np.int64), g.node_lat[g.edge_b].astype(np.int64), slat)) / g.scale
    vlon = np.concatenate((g.node_lon[g.edge_a].astype(np.int64), g.node_lon[g.edge_b].astype(np.int64), slon)) / g.scale
    vown = np.concatenate((np.arange(g.E), np.arange(g.E), owner))
    keep = g.edge_class[vown] <= 4
    vlat, vlon, vown = vlat[keep], vlon[keep], vown[keep]
    spots = []
    agree = 0
    for label, lat, lon, want in BUILTUP_SPOTS:
        box = (np.abs(vlat - lat) < 0.01) & (np.abs(vlon - lon) < 0.015)
        idx = np.flatnonzero(box)
        if len(idx) == 0:
            spots.append([label, f"{lat:.4f}, {lon:.4f}", bits_label(want), "no road within 1 km", ""])
            continue
        d = haversine(lat, lon, vlat[idx], vlon[idx])
        j = idx[int(np.argmin(d))]
        e = int(vown[j])
        got = int(g.edge_flags[e]) & (FLAG_BUILTUP | FLAG_UB)
        ok = got == want
        agree += ok
        spots.append([label, f"{lat:.4f}, {lon:.4f}", bits_label(want), f"{bits_label(got)} ({CLASS_NAMES[g.edge_class[e]]}, {float(d.min()):.0f} m)", "ok" if ok else "**differs**"])
    return {
        "by_class": by_class,
        "builtup_km": float(km[built].sum()),
        "ub_km": float(km[ub].sum()),
        "builtup_edges": int(built.sum()),
        "ub_edges": int(ub.sum()),
        "residential_share": share_res,
        "major_share": share_major,
        "spots": spots,
        "spots_agree": agree,
    }


def bits_label(bits: int) -> str:
    if bits & FLAG_UB:
        return "built-up, УБ"
    if bits & FLAG_BUILTUP:
        return "built-up"
    return "rural"


def _decimals_ok(v: float) -> bool:
    return abs(round(v, 4) - v) < 1e-9


def outline_checks(o: dict, checks: Checks) -> dict:
    w, s, e, n = MONGOLIA_BBOX
    checks.add("outline.json version 1", o.get("version") == 1)
    pts_bad = 0
    pts_total = 0
    rings_bad = 0

    def check_ring(r, closed: bool) -> None:
        nonlocal pts_bad, pts_total, rings_bad
        if closed and (len(r) < 4 or r[0] != r[-1]):
            rings_bad += 1
        if not closed and len(r) < 2:
            rings_bad += 1
        for p in r:
            pts_total += 1
            if len(p) != 2 or not (w - 0.1 <= p[0] <= e + 0.1 and s - 0.1 <= p[1] <= n + 0.1) or not (_decimals_ok(p[0]) and _decimals_ok(p[1])):
                pts_bad += 1

    for r in o.get("country", []):
        check_ring(r, True)
    for a in o.get("aimags", []):
        for r in a["rings"]:
            check_ring(r, True)
    for lake in o.get("lakes", []):
        for r in lake["rings"]:
            check_ring(r, True)
    for road in o.get("roads", []):
        check_ring(road["coords"], False)
    names = [a["name"] for a in o.get("aimags", [])]
    lake_names = [x["name"] for x in o.get("lakes", [])]

    def cyr(name: str) -> bool:
        return bool(name) and has_cyrillic(name) and not any(ch.isascii() and ch.isalpha() for ch in name) and not has_traditional(name)

    checks.add("outline: a country outline", len(o.get("country", [])) >= 1)
    checks.add("outline: 22 aimags incl. Улаанбаатар, unique Cyrillic names", len(names) == 22 and "Улаанбаатар" in names and len(set(names)) == 22 and all(cyr(x) for x in names), f"{len(names)}")
    checks.add("outline: lakes have Cyrillic names", bool(lake_names) and all(cyr(x) for x in lake_names), f"{len(lake_names)} lakes")
    checks.add("outline: roads are class 1 or 2", all(r.get("cls") in (1, 2) for r in o.get("roads", [])) and bool(o.get("roads")))
    checks.add("outline: rings closed (>= 4 points), lines >= 2 points", rings_bad == 0, f"{rings_bad} bad")
    checks.add("outline: coordinates [lon, lat], 4 decimals, inside the Mongolia bbox", pts_bad == 0, f"{pts_bad} of {pts_total} bad")
    roads_by_cls = {c: sum(1 for r in o.get("roads", []) if r["cls"] == c) for c in (1, 2)}
    return {
        "summary": f"{len(names)} aimags, {len(lake_names)} lakes, {len(o.get('roads', []))} road lines, {fmt_int(pts_total)} points",
        "points": pts_total,
        "roads_by_cls": roads_by_cls,
        "lakes": lake_names,
    }


def nearest_node(g: Graph, lat: float, lon: float) -> tuple[int, float]:
    d = haversine(lat, lon, g.node_lat / g.scale, g.node_lon / g.scale)
    i = int(np.argmin(d))
    return i, float(d[i])


# ---------------------------------------------------------------------------
# Report
# ---------------------------------------------------------------------------


def fmt_int(n) -> str:
    return f"{int(round(n)):,}".replace(",", " ")


def table(header: list[str], rows: list[list[str]]) -> str:
    out = ["| " + " | ".join(header) + " |", "| " + " | ".join("---" for _ in header) + " |"]
    out += ["| " + " | ".join(str(c) for c in r) + " |" for r in rows]
    return "\n".join(out)


def main() -> int:
    t0 = time.time()
    checks = Checks()
    files = {
        "graph": DATA / "graph2.bin.gz",
        "places": DATA / "places.json",
        "fuel": DATA / "fuel.json",
        "outline": DATA / "outline.json",
        "meta": DATA / "meta.json",
    }
    missing = [str(p) for p in files.values() if not p.exists()]
    if missing:
        print("missing: " + ", ".join(missing), file=sys.stderr)
        return 1
    raw_gz = files["graph"].read_bytes()
    buf = gzip.decompress(raw_gz)
    try:
        g = decode(buf)
        checks.add("graph2.bin.gz decodes (magic, version 2, sections, exact length)", True, f"{len(buf)} bytes")
    except (FormatError, UnicodeDecodeError) as err:
        checks.add("graph2.bin.gz decodes", False, str(err))
        write_report(checks, {}, t0)
        return 1
    bounds = sorted(g.section_offsets.items(), key=lambda kv: kv[1]) + [("end", len(buf))]
    sections = []
    for (name, start), (_, nxt) in zip(bounds[:-1], bounds[1:]):
        part = buf[start:nxt]
        sections.append((name, len(part), len(zlib.compress(part, 9))))
    slat, slon, owner = structural_checks(g, checks)
    geo_info = geometry_checks(g, slat, slon, owner, checks)
    builtup_info = builtup_checks(g, slat, slon, owner, checks)

    places = json.loads(files["places"].read_text(encoding="utf-8"))
    fuel = json.loads(files["fuel"].read_text(encoding="utf-8"))
    meta = json.loads(files["meta"].read_text(encoding="utf-8"))
    stats_path = CACHE / "build_stats.json"
    stats = json.loads(stats_path.read_text(encoding="utf-8")) if stats_path.exists() else {}

    # ---- places / fuel / meta consistency ----
    P = places.get("places", [])
    checks.add("places.json version 1", places.get("version") == 1)
    ids = [p["id"] for p in P]
    checks.add("place ids unique", len(ids) == len(set(ids)))
    bad_names = [p["id"] for p in P if not p.get("name") or has_traditional(p["name"]) or not has_cyrillic(p["name"])]
    checks.add("place names Cyrillic, non-empty, no traditional script", not bad_names, ", ".join(bad_names[:5]))
    bad_extra = [p["id"] for p in P if any(has_traditional(x) for x in [p.get("aimag", ""), p.get("soum", ""), p.get("latin", "")] + p.get("alt", []))]
    checks.add("no traditional script in aimag/soum/latin/alt", not bad_extra, ", ".join(bad_extra[:5]))
    checks.add(
        "place kinds and ranks follow the table",
        all(KIND_RANK.get(p["kind"]) == p["rank"] or (p["kind"] == "airport" and p["rank"] == RANK_INTERNATIONAL_AIRPORT) for p in P),
    )
    checks.add("place nodes index into the graph", all(0 <= p["node"] < g.N for p in P))
    checks.add("every place is within 25 km of its node (the app routes to it)", all(p["snapM"] <= 25_000 for p in P), f"max {max((p['snapM'] for p in P), default=0) / 1000:.1f} km")
    if P:
        plat = np.array([p["lat"] for p in P])
        plon = np.array([p["lon"] for p in P])
        nodes = np.array([p["node"] for p in P])
        d = haversine(plat, plon, g.node_lat[nodes] / g.scale, g.node_lon[nodes] / g.scale)
        snap = np.array([p["snapM"] for p in P])
        checks.add("snapM = distance from the place to its node (±3 m)", bool(np.all(np.abs(d - snap) <= 3)), f"max diff {np.abs(d - snap).max():.1f} m")
        # nearest-node check on a sample (exhaustive search)
        rng = np.random.default_rng(1)
        sample = rng.choice(len(P), size=min(200, len(P)), replace=False)
        wrong = 0
        for i in sample.tolist():
            j, dj = nearest_node(g, P[i]["lat"], P[i]["lon"])
            if dj + 1.0 < P[i]["snapM"]:
                wrong += 1
        checks.add("place node is the nearest graph node (200-place exhaustive sample)", wrong == 0, f"{wrong} not nearest")
    capital = [p for p in P if p["kind"] == "capital"]
    aimags = [p for p in P if p["kind"] == "aimag"]
    checks.add("exactly one capital", len(capital) == 1, ", ".join(p["name"] for p in capital))
    checks.add("21 aimag centres", len(aimags) == 21, f"{len(aimags)} found")
    checks.add("fuel.json version 1, ids unique", fuel.get("version") == 1 and len({s["id"] for s in fuel["stations"]}) == len(fuel["stations"]))
    w, s, e, n = MONGOLIA_BBOX
    checks.add("fuel stations inside the Mongolia bbox", all(s <= x["lat"] <= n and w <= x["lon"] <= e for x in fuel["stations"]))
    checks.add("no traditional script in fuel names/brands", not any(has_traditional(x.get("name", "") + x.get("brand", "")) for x in fuel["stations"]))
    bad_fuel = [
        v
        for x in fuel["stations"]
        for v in (x.get("name"), x.get("brand"))
        if v is not None and (not has_cyrillic(v) or has_latin(v) or any(q in v for q in "\"'«»“”") or re.search(r"(?i)\bштс\b|шатахуун түгээх|\bххк\b", v))
    ]
    checks.add("fuel names/brands: Cyrillic, no Latin letters, quotes, «ШТС» or «ХХК»", not bad_fuel, ", ".join(sorted(set(bad_fuel))[:6]))
    latin_places = [p["name"] for p in P if has_latin(p["name"])]
    checks.add("place names: no Latin letters", not latin_places, ", ".join(latin_places[:6]))
    lower_places = [p["name"] for p in P if p["name"][:1].islower()]
    checks.add("place names start with a capital or a digit", not lower_places, ", ".join(lower_places[:6]))
    outline = json.loads(files["outline"].read_text(encoding="utf-8"))
    outline_info = outline_checks(outline, checks)
    meta_ok = True
    for key in ("graph", "places", "fuel", "outline"):
        body = files[key].read_bytes()
        entry = meta["files"][key]
        meta_ok &= entry["bytes"] == len(body) and entry["sha256"] == hashlib.sha256(body).hexdigest() and entry["path"] == f"data/{files[key].name}"
    checks.add("meta.json sizes and sha256 match the files", meta_ok)
    counts = meta["counts"]
    checks.add(
        "meta.json counts match the files",
        counts["nodes"] == g.N and counts["edges"] == g.E and counts["shapePoints"] == g.G and counts["places"] == len(P) and counts["fuel"] == len(fuel["stations"]),
    )
    checks.add("meta.json roadKm = sum of edge lengths", abs(counts["roadKm"] - g.edge_len.astype(np.float64).sum() / 1000) < 0.2)
    sizes = {k: files[k].stat().st_size for k in ("graph", "places", "fuel", "outline")}
    for k, b in sizes.items():
        checks.add(f"{files[k].name} within budget ({fmt_int(BUDGET[k])} bytes)", b <= BUDGET[k], f"{fmt_int(b)} bytes")

    # ---- distances ----
    t_route = time.time()
    router = Router(g)
    src, src_snap = nearest_node(g, *UB_SQUARE)
    dist, pred = router.run(src, router.length)
    surf = (g.edge_flags & 3).astype(np.int64)
    main_cost = router.length * np.array([SURFACE_COST[k] for k in range(3)])[surf]
    _, pred_main = router.run(src, main_cost)
    by_name = {p["name"]: p for p in aimags}
    dist_rows = []
    flagged = []
    for centre, (pa, pb) in sorted(PUBLISHED_KM.items(), key=lambda kv: kv[1][0]):
        p = by_name.get(centre)
        if p is None:
            dist_rows.append([centre, "—", "not found", "", "", "", "", "", ""])
            continue
        tgt = p["node"]
        km = dist[tgt] / 1000
        path = router.path_edges(pred, src, tgt)
        path_main = router.path_edges(pred_main, src, tgt)
        km_main = float(router.length[path_main].sum()) / 1000 if path_main else math.nan
        paved_share = float(router.length[path_main][surf[path_main] == 1].sum()) / max(1.0, km_main * 1000) if path_main else 0.0
        straight = float(haversine(UB_SQUARE[0], UB_SQUARE[1], p["lat"], p["lon"])) / 1000
        dev_a = km / pa - 1
        dev_b = km / pb - 1
        dev_main = min(abs(km_main / pa - 1), abs(km_main / pb - 1))
        flag = min(abs(dev_a), abs(dev_b)) > DEVIATION_FLAG
        if flag:
            flagged.append(centre)
        unpaved_short = float(router.length[path][surf[path] != 1].sum()) / max(1.0, km * 1000) if path else 0.0
        dist_rows.append(
            [
                f"{centre} ({p.get('aimag', '')})",
                f"{km:.0f}",
                f"{pa} / {pb}",
                f"{dev_a * 100:+.0f}% / {dev_b * 100:+.0f}%",
                f"{unpaved_short * 100:.0f}%",
                f"{km_main:.0f}",
                f"{paved_share * 100:.0f}%",
                f"{straight:.0f}",
                "**check**" if flag else ("ok" if dev_main <= DEVIATION_FLAG or min(abs(dev_a), abs(dev_b)) <= DEVIATION_FLAG else ""),
            ]
        )
    route_s = time.time() - t_route

    # ---- coverage ----
    settle = [p for p in P if p["kind"] in ("town", "village")]
    within = [p for p in settle if p["snapM"] <= 2000]
    worst = sorted(settle, key=lambda p: -p["snapM"])[:20]

    write_report(
        checks,
        {
            "g": g,
            "meta": meta,
            "stats": stats,
            "sizes": sizes,
            "geo": geo_info,
            "builtup": builtup_info,
            "outline": outline_info,
            "places": P,
            "fuel": fuel["stations"],
            "dist_rows": dist_rows,
            "flagged": flagged,
            "src_snap": src_snap,
            "settle": settle,
            "within": within,
            "worst": worst,
            "route_s": route_s,
            "gz": len(raw_gz),
            "sections": sections,
            "raw": len(buf),
        },
        t0,
    )
    for name, ok, detail in checks.rows:
        print(f"{'ok  ' if ok else 'FAIL'} {name}" + (f" — {detail}" if detail else ""))
    print(f"report: {REPORT}")
    return 1 if checks.failed else 0


def write_report(checks: Checks, ctx: dict, t0: float) -> None:
    L: list[str] = []
    meta = ctx.get("meta", {})
    stats = ctx.get("stats", {})
    L.append("# Замч data report")
    L.append("")
    L.append(
        "Generated by `pipeline/validate.py`"
        + (f" for data built {meta.get('builtAt')} from OpenStreetMap data as of {meta.get('osmTimestamp')} (Geofabrik Mongolia extract)." if meta else ".")
    )
    L.append("")
    passed = sum(1 for r in checks.rows if r[1])
    L.append(f"**Checks: {passed} passed, {len(checks.failed)} failed.**")
    L.append("")
    if not ctx:
        L += [f"- {'ok' if ok else 'FAIL'}: {name} {detail}" for name, ok, detail in checks.rows]
        REPORT.write_text("\n".join(L) + "\n", encoding="utf-8")
        return
    g: Graph = ctx["g"]
    sizes = ctx["sizes"]
    params = stats.get("params", {})
    timings = stats.get("timings_s", {})
    gstats = stats.get("graph", {})

    L.append("## Files and budget")
    L.append("")
    rows = [
        ["graph2.bin.gz", fmt_int(sizes["graph"]), fmt_int(BUDGET["graph"]), f"{sizes['graph'] / BUDGET['graph'] * 100:.0f}%", f"{fmt_int(ctx['raw'])} bytes uncompressed"],
        ["places.json", fmt_int(sizes["places"]), fmt_int(BUDGET["places"]), f"{sizes['places'] / BUDGET['places'] * 100:.0f}%", f"{len(ctx['places'])} places"],
        ["fuel.json", fmt_int(sizes["fuel"]), fmt_int(BUDGET["fuel"]), f"{sizes['fuel'] / BUDGET['fuel'] * 100:.0f}%", f"{len(ctx['fuel'])} stations"],
        ["outline.json", fmt_int(sizes["outline"]), fmt_int(BUDGET["outline"]), f"{sizes['outline'] / BUDGET['outline'] * 100:.0f}%", ctx["outline"].get("summary", "")],
    ]
    L.append(table(["File", "Bytes", "Budget", "Used", "Notes"], rows))
    L.append("")
    if timings:
        L.append(
            f"Build time {timings.get('total', 0):.0f} s (reading the PBF {timings.get('read_osm', 0):.0f} s, graph {timings.get('graph', 0):.0f} s); "
            f"validation {time.time() - t0:.0f} s (two Dijkstra runs {ctx['route_s']:.1f} s)."
        )
        L.append("")

    L.append("## Road graph")
    L.append("")
    c = stats.get("components", {})
    L.append(
        f"- {fmt_int(g.N)} nodes, {fmt_int(g.E)} edges, {fmt_int(g.G)} shape points, {fmt_int(g.K)} road names; "
        f"{fmt_int(g.edge_len.astype(np.float64).sum() / 1000)} km of road."
    )
    if gstats:
        fl = gstats.get("flags", {})
        L.append(
            f"- Surface: paved {fmt_int(fl.get('paved_km', 0))} km, unpaved {fmt_int(fl.get('unpaved_km', 0))} km, unknown {fmt_int(fl.get('unknown_km', 0))} km; "
            f"{fmt_int(fl.get('oneway_edges', 0))} one-way edges."
        )
        ck = gstats.get("class_km", {})
        L.append("- By class (km): " + ", ".join(f"{CLASS_NAMES[int(k)]} {fmt_int(v)}" for k, v in ck.items() if v))
        L.append(
            f"- From OSM: {fmt_int(stats.get('osm', {}).get('included_ways', 0))} drivable ways; excluded "
            + ", ".join(f"{k.split(':', 1)[1]} {v}" for k, v in stats.get("osm", {}).items() if k.startswith("excluded:"))
            + f". Clipped to Mongolia + {params.get('road_buffer_deg', 0)}° ({fmt_int(stats.get('clip', {}).get('vertices_outside', 0))} vertices outside dropped)."
        )
        L.append(
            f"- Split at junctions: {fmt_int(gstats.get('raw_nodes', 0))} nodes, {fmt_int(gstats.get('raw_edges', 0))} edges "
            f"({gstats.get('loops_split', 0)} closed loops split in two). Main component kept: {fmt_int(gstats.get('nodes_before_merge', 0))} nodes; "
            f"merging degree-2 nodes with identical class, surface, name, direction and built-up bits removed "
            f"{fmt_int(gstats.get('nodes_before_merge', 0) - gstats.get('nodes', 0))} nodes "
            f"({fmt_int(gstats.get('edges_before_merge', 0))} -> {fmt_int(gstats.get('edges', 0))} edges)."
        )
        L.append(
            f"- Shapes: Douglas–Peucker with {params.get('tol_town_m', '?'):g} m in settlements (aimag centres 5 km, towns 3 km, villages and districts 1.5 km, all of the Ulaanbaatar boundary), "
            f"{params.get('tol_major_m', '?'):g} m on other motorway–tertiary roads, {params.get('tol_minor_m', '?'):g} m on other roads and tracks; "
            f"{fmt_int(gstats.get('full_res_inner_points', 0))} OSM inner vertices -> {fmt_int(gstats.get('kept_inner_points', 0))} kept "
            f"({gstats.get('interpolated_points', 0)} interpolated to keep deltas in i16). Lengths stored to the metre."
        )
        sf = stats.get("surface_fill", {})
        if sf:
            before, after = sf.get("trunk_primary_km_before", {}), sf.get("trunk_primary_km_after", {})
            L.append(
                f"- Surface gaps on main roads: {fmt_int(sf.get('filled_km', 0))} km of trunk and primary road without a surface tag, in "
                f"{sf.get('filled_runs', 0)} stretches, written as paved: each lies between paved trunk/primary road of the same number "
                f"(or name, when it has no number) at both ends, touches no unpaved road of that number and is at most {sf.get('max_run_km', 0):g} km long, "
                f"{sf.get('trunk_max_run_km', 40):g} km when it is all trunk road (the longest filled: {sf.get('longest_filled_km', 0):g} km). "
                + (
                    "On trunk road, untagged trunk with no number and no name that carries a numbered run on to paved road of its number joins that run: "
                    + "; ".join(f"{r['ref']} {r['km']:g} km, {r['unnumbered_km']:g} km of it unnumbered" for r in sf.get("trunk_joined", []))
                    + ". "
                    if sf.get("trunk_joined")
                    else ""
                )
                + f"Trunk and primary in the main component, before → after: "
                f"paved {fmt_int(before.get('paved', 0))} → {fmt_int(after.get('paved', 0))} km, unknown {fmt_int(before.get('unknown', 0))} → {fmt_int(after.get('unknown', 0))} km, "
                f"unpaved {fmt_int(before.get('unpaved', 0))} km unchanged. Untagged stretches left unknown: "
                + ", ".join(f"{k} {v}" for k, v in sf.get("rejected", {}).items())
                + (
                    "; the longest of those that touch paved road at both ends: "
                    + ", ".join(f"{r['ref']} {r['km']:g} km ({r['reason']})" for r in sf.get("longest_rejected", [])[:5])
                    if sf.get("longest_rejected")
                    else ""
                )
                + "."
            )
        attempts = params.get("tolerance_attempts", [])
        if len(attempts) > 1:
            L.append("- Tolerance had to be loosened to fit the budget: " + "; ".join(f"{a['tol_major_m']:g}/{a['tol_minor_m']:g} m -> {fmt_int(a['gz_bytes'])} bytes" for a in attempts))
    # km by class x surface, from the decoded graph
    surf = (g.edge_flags & 3).astype(np.int64)
    km = np.zeros((11, 3))
    np.add.at(km, (g.edge_class.astype(np.int64), surf), g.edge_len.astype(np.float64) / 1000)
    L.append("")
    L.append(table(["Class", "paved km", "unpaved km", "unknown km"], [[CLASS_NAMES[k], fmt_int(km[k, 1]), fmt_int(km[k, 2]), fmt_int(km[k, 0])] for k in range(11) if km[k].sum() > 0]))
    L.append("")
    geo = ctx["geo"]
    if "max_deviation_by_tolerance_m" in geo:
        L.append(
            "- Largest distance from any OSM vertex to the decoded line, by tolerance class: "
            + ", ".join(f"{k} m tolerance: {v} m" for k, v in geo["max_deviation_by_tolerance_m"].items())
            + "."
        )
    if "decoded_over_edgelen" in geo:
        r = geo["decoded_over_edgelen"]
        L.append(
            f"- Decoded (simplified) line length vs stored edge length, edges > 50 m: median {r['median']:.4f}, 1st percentile {r['p1']:.3f}; "
            f"in total {fmt_int(r['total_decoded_km'])} of {fmt_int(r['total_edgelen_km'])} km."
        )
    L.append("")

    sec = ctx.get("sections") or []
    if sec:
        L.append("### graph2.bin sections (format v2)")
        L.append("")
        L.append(
            "Each section compressed on its own with gzip -9, to show where the bytes go; the file is one gzip stream, so its size differs slightly from the sum."
        )
        L.append("")
        L.append(table(["Section", "Raw bytes", "gzip -9 alone"], [[name, fmt_int(raw), fmt_int(gzb)] for name, raw, gzb in sec]))
        L.append("")

    L.append("### Connected components")
    L.append("")
    if c:
        L.append(
            f"{fmt_int(c.get('components', 0))} components before filtering. The largest ({fmt_int(c.get('main_nodes', 0))} nodes, {fmt_int(c.get('main_km', 0))} km) is written; "
            f"the other {fmt_int(c.get('components', 1) - 1)} hold {fmt_int(c.get('other_km', 0))} km ({c.get('other_km', 0) / max(1, c.get('total_km', 1)) * 100:.1f}%) and are dropped. "
            f"{c.get('places_served_only_by_islands', 0)} settlements are closer to a dropped island than to the main network (listed below). Largest dropped components by length:"
        )
        L.append("")
        rows = []
        for comp in c.get("largest_others", [])[:20]:
            gap = comp.get("gap_m")
            rows.append(
                [
                    f"{comp['km']:.1f}",
                    comp["nodes"],
                    f"{comp['lat']:.3f}, {comp['lon']:.3f}",
                    "" if gap is None else (f"{gap} m" if gap < 1000 else f"{gap / 1000:.1f} km"),
                    "; ".join(comp["places_near"]) or "",
                ]
            )
        L.append(table(["km", "nodes", "around (lat, lon)", "closest approach to the main network", "settlements served only by it"], rows))
        L.append("")
        L.append(
            "A closest approach of a few metres is an OSM mapping error (ways that touch on the map without sharing a node); "
            "kilometres mean a separately traced track with no connecting road in OSM. The pipeline does not invent connections, "
            "so these stay out until they are joined in OSM."
        )
        L.append("")

    bu = ctx.get("builtup") or {}
    bst = stats.get("builtup", {})
    if bu:
        L.append("### Built-up flags (edgeFlags bits 4–5)")
        L.append("")
        L.append(
            f"{fmt_int(bu['builtup_km'])} km of road ({fmt_int(bu['builtup_edges'])} edges) carry bit 4 (built-up); "
            f"{fmt_int(bu['ub_km'])} km ({fmt_int(bu['ub_edges'])} edges) also carry bit 5 (Улаанбаатар's six urban districts). "
            "An edge is built-up when the point halfway along its OSM geometry lies inside landuse=residential/commercial/retail/industrial "
            "or inside a settlement's extent: its place polygon where OSM has one, else a disc around the place node. "
            "Each junction-to-junction piece is classified on its own and degree-2 merging never joins pieces with different bits, "
            "so a highway entering a town changes flag at the first junction inside it."
        )
        L.append("")
        if bst:
            radius = bst.get("node_radius_m", {})
            eq = bst.get("place_polygon_eq_radius_m", {})
            L.append(
                "- Disc radius for settlements mapped only as a node: "
                + ", ".join(f"{k} {v / 1000:g} km" for k, v in radius.items())
                + ". Chosen as the 75th percentile of the equivalent radius √(area/π) of the settlements that do have a place polygon; "
                + "in this extract: "
                + ", ".join(f"{k} p50 {v['p50']} m / p75 {v['p75']} m / p90 {v['p90']} m (n = {v['n']})" for k, v in eq.items())
                + "."
            )
            c = bst.get("counts", {})
            L.append("- Sources: " + ", ".join(f"{k} {v}" for k, v in c.items()) + ".")
            L.append(
                "- Landuse area: " + ", ".join(f"{k} {fmt_int(v)} km²" for k, v in bst.get("landuse_km2", {}).items())
                + f". Urban districts for bit 5: {', '.join(bst.get('ub_urban_districts', []))} ({fmt_int(bst.get('ub_urban_km2', 0))} km², most of it countryside; "
                "only the built-up part gets the bit). Налайх, Багануур and Багахангай get bit 4 only."
            )
        L.append(f"- Residential streets flagged: {bu['residential_share'] * 100:.0f}%; motorway/trunk/primary km flagged: {bu['major_share'] * 100:.0f}%.")
        L.append("")
        L.append(table(["Class", "km", "built-up km", "share", "УБ km"], bu["by_class"]))
        L.append("")
        L.append(f"Spot checks, nearest motorway–tertiary edge ({bu['spots_agree']} of {len(bu['spots'])} as expected):")
        L.append("")
        L.append(table(["Place", "lat, lon", "expected", "found", ""], bu["spots"]))
        L.append("")

    L.append("## Round-trip and consistency checks")
    L.append("")
    for name, ok, detail in checks.rows:
        L.append(f"- {'ok' if ok else '**FAIL**'} — {name}" + (f" ({detail})" if detail else ""))
    L.append("")

    L.append("## Distances from Улаанбаатар to the aimag centres")
    L.append("")
    L.append(
        f"Shortest road distance over the written graph (one-way rules respected) from the node nearest Сүхбаатарын талбай "
        f"({ctx['src_snap']:.0f} m away) to each aimag centre's node. *Main roads* is the route minimising length × "
        f"(1 paved, 2 unknown surface, 3 unpaved): a stand-in for the road people actually drive, not the app's speed model."
    )
    L.append("")
    L.append(
        "Published figures A / B are approximate public numbers; neither source states how they were measured, and they differ "
        "from each other by up to 16%. A: «Аймгийн төвүүдийн хоорондын зай», LiveTV.mn, 16 July 2019 "
        "(https://www.livetv.mn/p/10455/), the widely repeated table. B: the same title on Logic.mn, undated "
        "(https://www.logic.mn/news/223). Rows are flagged when the shortest distance is more than 12% from both."
    )
    L.append("")
    L.append(
        table(
            ["Centre (aimag)", "Shortest km", "Published A / B km", "Deviation A / B", "Shortest: not paved", "Main roads km", "Main roads: paved", "Straight km", ""],
            ctx["dist_rows"],
        )
    )
    L.append("")
    L.append(DEVIATION_NOTES)
    L.append("")

    L.append("## Places")
    L.append("")
    pst = stats.get("places", {})
    kinds: dict[str, int] = {}
    for p in ctx["places"]:
        kinds[p["kind"]] = kinds.get(p["kind"], 0) + 1
    L.append("- By kind: " + ", ".join(f"{k} {v}" for k, v in sorted(kinds.items(), key=lambda kv: -KIND_RANK[kv[0]])) + ".")
    L.append(f"- Ranks: " + ", ".join(f"{k} {v}" for k, v in KIND_RANK.items()) + f" (as briefed); an airport tagged aerodrome:type=international {RANK_INTERNATIONAL_AIRPORT}.")
    if pst:
        miss = pst.get("aimag_centres_missing", [])
        L.append(f"- Aimag centres matched by name and aimag polygon: {21 - len(miss)} of 21" + (f"; missing: {', '.join(miss)}" if miss else "") + ".")
        L.append(f"- Same name within 5 km in the same family (settlement / lake / pass / border / camp / airport / park / sight), or a settlement area and a settlement of the same kind in the same soum within 10 km (the area's centre can lie off the village: Түнэл), merged: {pst.get('deduplicated', 0)}; e.g. " + "; ".join(pst.get("dedupe_examples", [])[:6]) + ".")
        L.append(f"- Suburbs/neighbourhoods more than 6 km from any city or town, kept as villages: {pst.get('suburbs_outside_towns_as_village', 0)}.")
        if "soum_centres_promoted_to_town" in pst:
            ex = pst.get("soum_centres_promoted_examples", [])
            L.append(
                f"- Soum centres tagged place=village or hamlet in OSM, written as towns (the soum's admin_centre node, else the settlement named like its soum; "
                f"one per soum, none where a town already qualifies): {pst.get('soum_centres_promoted_soums', '?')} soums, "
                f"{pst['soum_centres_promoted_to_town']} OSM objects before node and area copies are merged "
                f"({pst.get('soum_centres_promoted_via_admin_centre', 0)} of them the admin_centre): " + "; ".join(ex) + "."
            )
        if "passes_off_road_dropped" in pst:
            L.append(
                f"- Passes more than 2 km from every road of the graph (measured to the road line, not to a node) are left out: "
                f"{pst['passes_off_road_dropped']} dropped, {pst.get('passes_kept', 0)} kept "
                f"({pst.get('passes_kept_far_from_node', 0)} of the kept ones are on a road more than 2 km from a junction node); dropped, nearest first: "
                + "; ".join(pst.get("passes_off_road_examples", [])[:8])
                + "."
            )
        if pst.get("extra_alt"):
            L.append("- Search names added by hand (`EXTRA_ALT`, each backed by OSM tags): " + "; ".join(pst["extra_alt"]) + ".")
        if pst.get("ub_quarters_from_names") is not None:
            left = pst.get("ub_quarters_left_out", [])
            L.append(
                "- UB quarters OSM names only in the bus stops, shops and pharmacies inside them (`zamch_data/quarters.py`, each citing its nodes; "
                "the point is their mean): " + ", ".join(pst["ub_quarters_from_names"]) + "." + (f" Left out: {'; '.join(left)}." if left else "")
            )
        if "destinations_anchored" in pst:
            L.append(
                "- Airports (aeroway=aerodrome with a Cyrillic name, not military), protected areas (boundary=national_park/protected_area, "
                "leisure=nature_reserve; polygons of 1 km² or more) and sights (attractions, viewpoints, natural and historic features and "
                "Buddhist monasteries with wikidata or wikipedia; named volcanoes, dunes, gorges, caves and hot springs; `SIGHT_ALLOW` by hand). "
                "An airport is reached at its terminal, an area sight at the attraction or viewpoint of its name: "
                + "; ".join(pst["destinations_anchored"])
                + ". Area sights with no such point, at their edge nearest the road network: "
                + "; ".join(pst.get("sights_reached_at_their_edge", []))
                + ". One place per wikidata item: "
                + "; ".join(pst.get("same_wikidata_merged", []))
                + "."
            )
        if "lakes_on_their_shore" in pst:
            L.append(
                "- Lakes are reached on their shore: at the shore point nearest a settlement within 3 km of the water (the higher-ranked one, "
                "then the one nearer its aimag centre), else at the shore point nearest a road of the graph; the app names the first kind "
                f"«Нуур, Хатгал орчмоос». {len(pst['lakes_on_their_shore'])} lakes: " + "; ".join(pst["lakes_on_their_shore"]) + "."
            )
        if "dropped_far_from_road" in pst:
            far_dropped = pst["dropped_far_from_road"]
            L.append(
                f"- Places more than 25 km from the road network, which the app cannot route to, are left out ({len(far_dropped)})"
                + (": " + "; ".join(far_dropped) if far_dropped else "")
                + "."
            )
        if "camps_dropped" in pst:
            L.append(
                "- Camps (tourism=camp_site) are kept only when the name says they take visitors (бааз, жуулчны, кэмп, амралт, сувилал, отог, …) or "
                "they carry a business's contact tags, and nothing in the name says household, seasonal camp (өвөлжөө, хаваржаа, намаржаа, зуслан, "
                "«… ахын …»), mine, well, bridge, post or road note; mountain and wilderness huts are not camps; a camp_site named «… рашаан» is "
                f"the spring, kept as a sight. Left out ({len(pst['camps_dropped'])}): " + "; ".join(pst["camps_dropped"]) + "."
            )
        if pst.get("ub_districts_from_boundaries"):
            L.append(f"- UB districts added from admin_level 6 boundaries (no place node of that name): {', '.join(pst['ub_districts_from_boundaries'])}.")
        drops = pst.get("dropped", {})
        if drops:
            L.append("- Not emitted: " + ", ".join(f"{k} {v}" for k, v in drops.items()) + ". Latin-only names are dropped because `Place.name` is Cyrillic; nothing is transliterated.")
        L.append(f"- Without a soum: {pst.get('without_soum', 0)}; without an aimag: {len(pst.get('without_aimag', []))}.")
    lv = stats.get("admin_levels", {})
    if lv:
        L.append(
            "- Admin levels inside Mongolia: "
            + "; ".join(f"level {k}: {v['count']} ({', '.join(v['examples'][:4])}…)" for k, v in lv.items())
            + ". Level 4 (the 21 aimags and Улаанбаатар) gives `aimag`, level 6 (soums and the 9 UB districts) gives `soum`; other levels are not used."
        )
    L.append("")
    far = pst.get("snap_over_5km", []) if pst else []
    L.append(f"### Places more than 5 km from the road network ({len(far)})")
    L.append("")
    if far:
        by_kind: dict[str, list[dict]] = {}
        for p in far:
            by_kind.setdefault(p["kind"], []).append(p)
        for kind in sorted(by_kind, key=lambda k: -KIND_RANK[k]):
            items = by_kind[kind]
            shown = items if kind in ("capital", "aimag", "town", "village", "district", "border") else items[:12]
            more = f", and {len(items) - len(shown)} more" if len(items) > len(shown) else ""
            L.append(f"- {kind} ({len(items)}): " + ", ".join(f"{p['name']} {p['snapKm']} km" for p in shown) + more + ".")
        L.append("")
        L.append(
            "Lakes are put on their shore (below), and camps and bag centres in the steppe are reached on tracks that are not in OSM. "
            "Distances here are to the nearest graph node (a junction); the router snaps to the nearest point of a road, which can be much closer: "
            "every pass listed lies within 2 km of a road. The app says so when a route ends more than 2 km short of the chosen place."
        )
    L.append("")
    L.append("### Coverage")
    L.append("")
    settle, within = ctx["settle"], ctx["within"]
    L.append(f"{len(within)} of {len(settle)} towns and villages ({len(within) / max(1, len(settle)) * 100:.1f}%) snap to a road node within 2 km. Worst:")
    L.append("")
    L.append(table(["Place", "Kind", "Aimag / soum", "Snap"], [[p["name"], p["kind"], f"{p.get('aimag', '')} / {p.get('soum', '')}", f"{p['snapM'] / 1000:.1f} km"] for p in ctx["worst"]]))
    L.append("")
    ost = stats.get("outline", {})
    oi = ctx.get("outline") or {}
    if ost:
        L.append("## Overview outline (outline.json)")
        L.append("")
        tol = ost.get("tolerance_m", {})
        pts = ost.get("points", {})
        L.append(
            f"Douglas–Peucker in metres: country {tol.get('country')} m, aimags {tol.get('aimags')} m, lakes {tol.get('lakes')} m, roads {tol.get('roads')} m; "
            f"coordinates rounded to 4 decimals. Points: country {fmt_int(pts.get('country', 0))}, aimags {fmt_int(pts.get('aimags', 0))}, "
            f"lakes {fmt_int(pts.get('lakes', 0))}, roads {fmt_int(pts.get('roads', 0))}."
        )
        L.append("")
        rd = ost.get("roads", {})
        for k, label in (("1", "Trunk"), ("2", "Primary")):
            r = rd.get(k)
            if r:
                L.append(
                    f"- {label}: {r['strokes']} lines, {fmt_int(r['km'])} km (joined through junctions where the road runs on within 50°); "
                    f"{r['dropped_short']} pieces under 500 m left out ({r['dropped_km']} km: slip roads, roundabouts)."
                )
        L.append(f"- Lakes of 50 km² or more with a Cyrillic name ({ost.get('lake_count', 0)}): " + ", ".join(ost.get("lakes", [])) + ".")
        L.append("")
    pn = stats.get("places", {})
    if pn.get("changed") or pn.get("dropped_examples"):
        L.append("## Place names")
        L.append("")
        ch = pn.get("changed", [])
        L.append(
            f"{len(ch)} names were tidied (look-alike Latin letters, generic terms, Soviet-map «-Даба» and «-Нур», a known typo, case, notes in brackets): "
            + "; ".join(ch[:40])
            + ("; …" if len(ch) > 40 else "")
            + ". The original spelling stays searchable in `alt`."
        )
        L.append("")
        dx = pn.get("dropped_examples", [])
        if dx:
            L.append("Names not shown (the place is left out, nothing is guessed): " + "; ".join(dx) + ".")
            L.append("")
    fst = stats.get("fuel", {})
    if fst:
        L.append("## Fuel")
        L.append("")
        L.append(
            f"{fst.get('osm_objects', 0)} amenity=fuel objects; {fst.get('outside_mongolia', 0)} outside Mongolia dropped; "
            f"{fst.get('merged_node_and_area', 0)} forecourt polygons merged with a node inside them; "
            f"{fst.get('autogas_only_dropped', 0)} autogas-only stations left out ({', '.join(fst.get('autogas_only_examples', []))}: a petrol or diesel car cannot fill up there); "
            f"{fst.get('closed_dropped', 0)} marked closed left out; "
            f"{fst.get('stations', 0)} stations, {fst.get('with_name', 0)} with a name, {fst.get('with_brand', 0)} with a brand."
        )
        L.append("")
        if fst.get("brands"):
            L.append(
                f"Names and brands are normalised by `zamch_data/fuel_names.py` (alias table and evidence there): {fst.get('osm_names_distinct', 0)} distinct OSM names "
                f"become {fst.get('shown_names_distinct', 0)} distinct shown names; {fst.get('osm_names_dropped', 0)} named objects show no name "
                "(generic words such as «ШТС», «шатахуун түгээх газар», «Petrol»; notes such as «Open - 2026»; Latin names with no Cyrillic form in use), "
                "and the app falls back to the brand or «ШТС»."
            )
            L.append("")
            L.append("- Brands: " + ", ".join(f"{k} {v}" for k, v in fst["brands"].items()) + ".")
            other = {k: v for k, v in fst.get("names", {}).items() if k not in fst["brands"]}
            if other:
                L.append("- Other names shown: " + ", ".join(f"{k} {v}" for k, v in other.items()) + ".")
            L.append("")
    REPORT.write_text("\n".join(L) + "\n", encoding="utf-8")


if __name__ == "__main__":
    sys.exit(main())
