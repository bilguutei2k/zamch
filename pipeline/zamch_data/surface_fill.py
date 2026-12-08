"""Fill surface gaps on main roads (review finding qa-7).

In the Mongolian OSM data the surface of a numbered highway is often tagged way by way, so a
paved trunk road can carry a stretch of ways with no `surface` tag between two paved ones
(УБ – Дархан had 118 km of it). Such a gap is filled as paved when all of these hold:

- every edge in it is trunk or primary (links included) with no surface tag;
- it carries the same road number (`ref`) as the paved road on both sides, or, when it has no
  number, the same name;
- every place where it ends joins a paved trunk/primary edge of that number, it touches paved
  edges of that number at two or more nodes, and it touches no unpaved edge of that number;
- it is at most MAX_RUN_M long in total.

Anything else keeps its unknown surface. The rule runs on the junction-split edges before
degree-2 merging, so a filled stretch merges with the paved road around it.
"""

from __future__ import annotations

import collections
from dataclasses import dataclass, field

import numpy as np

from .roads import SURFACE_PAVED, SURFACE_UNKNOWN, SURFACE_UNPAVED

MAIN_CLASSES = (1, 2)  # trunk, primary (src/contracts.ts ROAD_CLASS; links map to their parent)
# Longest untagged stretch filled. In the extract of 2026-12-05 every bounded gap is at most 15 km
# (the longest: A0402, 15.0 km; the УБ – Дархан A0401 gaps are 1–14 km, one or two untagged ways
# each). 25 km allows about two missing ways in a row; a longer untagged stretch between paved ends
# is more likely a section that is really not paved yet, so it is left unknown.
MAX_RUN_M = 25_000.0


@dataclass
class FillResult:
    filled: np.ndarray  # bool per edge: surface becomes paved
    runs: list[dict] = field(default_factory=list)  # every bounded candidate run, filled or not
    rejected: collections.Counter = field(default_factory=collections.Counter)


def edge_keys(ref_idx: np.ndarray, refs: list[str], name_idx: np.ndarray) -> list[tuple[str, ...]]:
    """Matching keys per edge: each road number it carries, else its name, else nothing."""
    out: list[tuple[str, ...]] = []
    for r, n in zip(ref_idx.tolist(), name_idx.tolist()):
        if r:
            out.append(tuple("ref:" + t for t in refs[r].split(";")))
        elif n:
            out.append((f"name:{n}",))
        else:
            out.append(())
    return out


def fill_main_road_gaps(
    n_nodes: int,
    edge_a: np.ndarray,
    edge_b: np.ndarray,
    edge_len: np.ndarray,
    road_class: np.ndarray,
    surface: np.ndarray,
    keys: list[tuple[str, ...]],
    max_run_m: float = MAX_RUN_M,
) -> FillResult:
    E = len(edge_a)
    main = np.isin(road_class, MAIN_CLASSES)
    filled = np.zeros(E, dtype=bool)
    result = FillResult(filled)
    by_key: dict[str, list[int]] = collections.defaultdict(list)
    for e in np.flatnonzero(main).tolist():
        for k in keys[e]:
            by_key[k].append(e)
    a_l = edge_a.tolist()
    b_l = edge_b.tolist()
    s_l = surface.tolist()
    len_l = edge_len.tolist()

    for key, edges in by_key.items():
        gap = [e for e in edges if s_l[e] == SURFACE_UNKNOWN]
        if not gap:
            continue
        # Nodes touched by paved / unpaved edges of this road.
        paved_nodes: set[int] = set()
        unpaved_nodes: set[int] = set()
        for e in edges:
            if s_l[e] == SURFACE_PAVED:
                paved_nodes.update((a_l[e], b_l[e]))
            elif s_l[e] == SURFACE_UNPAVED:
                unpaved_nodes.update((a_l[e], b_l[e]))
        # Connected runs of gap edges (union-find over their nodes).
        parent: dict[int, int] = {}

        def find(x: int) -> int:
            parent.setdefault(x, x)
            while parent[x] != x:
                parent[x] = parent[parent[x]]
                x = parent[x]
            return x

        for e in gap:
            ra, rb = find(a_l[e]), find(b_l[e])
            if ra != rb:
                parent[ra] = rb
        runs: dict[int, list[int]] = collections.defaultdict(list)
        for e in gap:
            runs[find(a_l[e])].append(e)
        for run in runs.values():
            deg: collections.Counter[int] = collections.Counter()
            for e in run:
                deg[a_l[e]] += 1
                deg[b_l[e]] += 1
            ends = [v for v, d in deg.items() if d == 1]
            touch_paved = [v for v in deg if v in paved_nodes]
            length = sum(len_l[e] for e in run)
            if len(touch_paved) < 2:
                result.rejected["not bounded by paved road at both ends"] += 1
                continue
            reason = None
            if any(v not in paved_nodes for v in ends):
                reason = "an end does not join paved road of the same number"
            elif any(v in unpaved_nodes for v in deg):
                reason = "touches unpaved road of the same number"
            elif length > max_run_m:
                reason = f"longer than {max_run_m / 1000:g} km"
            result.runs.append({"key": key, "edges": len(run), "km": round(length / 1000, 1), "filled": reason is None, "reason": reason, "first_edge": run[0]})
            if reason:
                result.rejected[reason] += 1
                continue
            filled[run] = True
    return result
