"""Road ways -> routing graph: split at junctions, keep the main component,
merge degree-2 chains, order spatially, simplify and quantise shapes."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Callable, Optional

import numpy as np

from .geom import haversine_m, hilbert_index, local_xy, simplify_dp
from .osm_read import RoadWays

COORD_SCALE = 100_000
I16_MAX = 32767

FLAG_ONEWAY_AB = 1 << 2
FLAG_ONEWAY_BA = 1 << 3
# Bits 4-5 (built-up, inside Улаанбаатар) come from zamch_data.builtup, per raw edge.
AREA_FLAGS = 0b110000


def gather_ranges(starts: np.ndarray, ends: np.ndarray) -> np.ndarray:
    """Concatenation of arange(starts[i], ends[i]) for all i, vectorised."""
    lengths = (ends - starts).astype(np.int64)
    total = int(lengths.sum())
    if total == 0:
        return np.empty(0, dtype=np.int64)
    offs = np.cumsum(lengths) - lengths
    return np.arange(total, dtype=np.int64) - np.repeat(offs, lengths) + np.repeat(starts.astype(np.int64), lengths)


def subset_ways(ways: RoadWays, keep_vertex: np.ndarray) -> tuple[RoadWays, int]:
    """Cut every way into runs of kept vertices (runs shorter than 2 vertices vanish).

    Returns the new ways and how many ways were cut or dropped."""
    offsets = ways.offsets
    W = ways.count
    starts_l: list[int] = []
    ends_l: list[int] = []
    src_l: list[int] = []
    if W == 0:
        return ways, 0
    all_kept = np.minimum.reduceat(keep_vertex.astype(np.int8), offsets[:-1]).astype(bool)
    touched = 0
    for w in range(W):
        s, e = int(offsets[w]), int(offsets[w + 1])
        if all_kept[w]:
            starts_l.append(s)
            ends_l.append(e)
            src_l.append(w)
            continue
        touched += 1
        k = keep_vertex[s:e]
        # run boundaries
        padded = np.concatenate(([False], k, [False]))
        d = np.diff(padded.astype(np.int8))
        run_s = np.flatnonzero(d == 1)
        run_e = np.flatnonzero(d == -1)
        for rs, re_ in zip(run_s, run_e):
            if re_ - rs >= 2:
                starts_l.append(s + int(rs))
                ends_l.append(s + int(re_))
                src_l.append(w)
    starts = np.asarray(starts_l, dtype=np.int64)
    ends = np.asarray(ends_l, dtype=np.int64)
    src = np.asarray(src_l, dtype=np.int64)
    idx = gather_ranges(starts, ends)
    new_offsets = np.concatenate(([0], np.cumsum(ends - starts))).astype(np.int64)
    out = RoadWays(
        node_ids=ways.node_ids[idx],
        lon=ways.lon[idx],
        lat=ways.lat[idx],
        offsets=new_offsets,
        way_id=ways.way_id[src],
        road_class=ways.road_class[src],
        surface=ways.surface[src],
        oneway=ways.oneway[src],
        name=ways.name[src],
        names=ways.names,
        ref=None if ways.ref is None else ways.ref[src],
        refs=ways.refs,
    )
    return out, touched


@dataclass
class RawGraph:
    """Junction-to-junction edges referencing vertex ranges of `ways` (inclusive [s, e])."""

    ways: RoadWays
    edge_s: np.ndarray
    edge_e: np.ndarray
    edge_way: np.ndarray
    edge_len: np.ndarray  # metres, float64
    edge_a: np.ndarray  # node index
    edge_b: np.ndarray
    node_osm: np.ndarray  # OSM node id per node
    node_lon: np.ndarray
    node_lat: np.ndarray
    loops_split: int = 0
    loops_dropped: int = 0

    @property
    def n_nodes(self) -> int:
        return len(self.node_osm)

    @property
    def n_edges(self) -> int:
        return len(self.edge_s)


def split_at_junctions(ways: RoadWays) -> RawGraph:
    """Split ways at nodes shared by 2+ ways (or used twice by one way) and at way ends."""
    n_v = len(ways.node_ids)
    W = ways.count
    _, inv, counts = np.unique(ways.node_ids, return_inverse=True, return_counts=True)
    junction = counts[inv] >= 2
    junction[ways.offsets[:-1]] = True
    junction[ways.offsets[1:] - 1] = True
    J = np.flatnonzero(junction)
    way_of_vertex = np.repeat(np.arange(W, dtype=np.int64), np.diff(ways.offsets))
    same = way_of_vertex[J[:-1]] == way_of_vertex[J[1:]]
    s = J[:-1][same]
    e = J[1:][same]

    # Self-loops (closed ways touching the network at one node): split in the middle so the
    # geometry stays usable for snapping. Two-vertex loops are duplicate nodes: drop them.
    loop = ways.node_ids[s] == ways.node_ids[e]
    degenerate = loop & (e - s < 2)
    splittable = loop & ~degenerate
    m = (s[splittable] + e[splittable]) // 2
    keep = ~loop
    s = np.concatenate((s[keep], s[splittable], m))
    e = np.concatenate((e[keep], m, e[splittable]))
    order = np.argsort(s, kind="stable")
    s, e = s[order], e[order]
    w = way_of_vertex[s]

    seg = np.zeros(n_v, dtype=np.float64)
    if n_v > 1:
        seg[:-1] = haversine_m(ways.lat[:-1], ways.lon[:-1], ways.lat[1:], ways.lon[1:])
    cum = np.concatenate(([0.0], np.cumsum(seg)))
    length = cum[e] - cum[s]

    end_ids = np.concatenate((ways.node_ids[s], ways.node_ids[e]))
    node_osm = np.unique(end_ids)
    a = np.searchsorted(node_osm, ways.node_ids[s])
    b = np.searchsorted(node_osm, ways.node_ids[e])
    node_lon = np.empty(len(node_osm))
    node_lat = np.empty(len(node_osm))
    node_lon[a] = ways.lon[s]
    node_lat[a] = ways.lat[s]
    node_lon[b] = ways.lon[e]
    node_lat[b] = ways.lat[e]
    return RawGraph(
        ways=ways,
        edge_s=s,
        edge_e=e,
        edge_way=w,
        edge_len=length,
        edge_a=a,
        edge_b=b,
        node_osm=node_osm,
        node_lon=node_lon,
        node_lat=node_lat,
        loops_split=int(splittable.sum()),
        loops_dropped=int(degenerate.sum()),
    )


def edge_midpoints(g: RawGraph) -> tuple[np.ndarray, np.ndarray]:
    """(lon, lat) of the point halfway along each raw edge's full-resolution geometry."""
    ways = g.ways
    n_v = len(ways.lon)
    seg = np.zeros(n_v, dtype=np.float64)
    if n_v > 1:
        seg[1:] = haversine_m(ways.lat[:-1], ways.lon[:-1], ways.lat[1:], ways.lon[1:])
    cum = np.cumsum(seg)  # cum[i] = length from vertex 0 to vertex i (across ways; only differences within an edge are used)
    s, e = g.edge_s, g.edge_e
    target = cum[s] + (cum[e] - cum[s]) / 2.0
    j = np.searchsorted(cum, target, side="left")
    j = np.clip(j, s + 1, e)
    i = j - 1
    span = cum[j] - cum[i]
    t = np.where(span > 0, (target - cum[i]) / np.where(span > 0, span, 1.0), 0.0)
    t = np.clip(t, 0.0, 1.0)
    lon = ways.lon[i] + (ways.lon[j] - ways.lon[i]) * t
    lat = ways.lat[i] + (ways.lat[j] - ways.lat[i]) * t
    return lon, lat


def connected_components(n: int, a: np.ndarray, b: np.ndarray) -> np.ndarray:
    """Component label per node (undirected), labels ordered by component size, 0 = largest."""
    parent = list(range(n))

    def find(x: int) -> int:
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    for u, v in zip(a.tolist(), b.tolist()):
        ru, rv = find(u), find(v)
        if ru != rv:
            parent[ru] = rv
    roots = np.fromiter((find(i) for i in range(n)), dtype=np.int64, count=n)
    uniq, inv, counts = np.unique(roots, return_inverse=True, return_counts=True)
    # relabel by descending size (ties by root id for determinism)
    rank = np.lexsort((uniq, -counts))
    relabel = np.empty(len(uniq), dtype=np.int64)
    relabel[rank] = np.arange(len(uniq))
    return relabel[inv]


@dataclass
class ComponentInfo:
    label: int
    nodes: int
    edges: int
    length_m: float
    lon: float
    lat: float
    bbox: tuple[float, float, float, float]


def describe_components(g: RawGraph, labels: np.ndarray, limit: int = 30) -> tuple[list[ComponentInfo], dict[str, float]]:
    n_comp = int(labels.max()) + 1 if len(labels) else 0
    edge_label = labels[g.edge_a]
    nodes_per = np.bincount(labels, minlength=n_comp)
    edges_per = np.bincount(edge_label, minlength=n_comp)
    len_per = np.bincount(edge_label, weights=g.edge_len, minlength=n_comp)
    order = np.argsort(-len_per, kind="stable")
    out: list[ComponentInfo] = []
    for c in order:
        if c == 0:
            continue
        if len(out) >= limit:
            break
        idx = np.flatnonzero(labels == c)
        lon = g.node_lon[idx]
        lat = g.node_lat[idx]
        out.append(
            ComponentInfo(
                label=int(c),
                nodes=int(nodes_per[c]),
                edges=int(edges_per[c]),
                length_m=float(len_per[c]),
                lon=float(np.median(lon)),
                lat=float(np.median(lat)),
                bbox=(float(lon.min()), float(lat.min()), float(lon.max()), float(lat.max())),
            )
        )
    summary = {
        "components": n_comp,
        "main_nodes": int(nodes_per[0]) if n_comp else 0,
        "main_km": float(len_per[0] / 1000) if n_comp else 0.0,
        "other_nodes": int(nodes_per[1:].sum()),
        "other_km": float(len_per[1:].sum() / 1000),
        "total_km": float(len_per.sum() / 1000),
    }
    return out, summary


@dataclass
class Chain:
    a: int
    b: int
    parts: list[tuple[int, bool]]  # (raw edge, reversed)
    oneway: int  # in A->B direction: 1 forward only, -1 backward only, 0 both


def merge_degree2(
    n: int,
    a: np.ndarray,
    b: np.ndarray,
    key: np.ndarray,
    oneway: np.ndarray,
    enabled: bool = True,
    protected: Optional[np.ndarray] = None,
) -> list[Chain]:
    """Merge runs of edges through degree-2 nodes whose two edges share attributes (`key`)
    and one-way direction. With enabled=False every edge becomes its own chain."""
    E = len(a)
    if not enabled:
        return [Chain(int(a[e]), int(b[e]), [(e, False)], int(oneway[e])) for e in range(E)]
    deg = np.bincount(a, minlength=n) + np.bincount(b, minlength=n)
    ends = np.concatenate((a, b))
    edge_of_end = np.concatenate((np.arange(E), np.arange(E)))
    order = np.argsort(ends, kind="stable")
    starts = np.searchsorted(ends[order], np.arange(n + 1))
    inc = edge_of_end[order]

    a_l = a.tolist()
    b_l = b.tolist()
    ow = oneway.tolist()
    key_l = key.tolist()

    def ow_out(e: int, v: int) -> int:
        return ow[e] if a_l[e] == v else -ow[e]

    mergeable = np.zeros(n, dtype=bool)
    for v in np.flatnonzero(deg == 2).tolist():
        if protected is not None and protected[v]:
            continue
        e1, e2 = int(inc[starts[v]]), int(inc[starts[v] + 1])
        if e1 == e2 or key_l[e1] != key_l[e2]:
            continue
        # direction entering v along e1 must equal direction leaving v along e2
        if -ow_out(e1, v) != ow_out(e2, v):
            continue
        mergeable[v] = True
    merge_l = mergeable.tolist()

    visited = [False] * E
    chains: list[Chain] = []

    def other_edge(v: int, e: int) -> int:
        e1, e2 = int(inc[starts[v]]), int(inc[starts[v] + 1])
        return e2 if e1 == e else e1

    def walk(start: int, first: int) -> None:
        parts: list[tuple[int, bool]] = []
        v, e = start, first
        while True:
            rev = a_l[e] != v
            parts.append((e, rev))
            visited[e] = True
            w = a_l[e] if rev else b_l[e]
            if not merge_l[w] or w == start:
                break
            nxt = other_edge(w, e)
            if visited[nxt]:
                break
            v, e = w, nxt
        end = w
        chain_ow = ow_out(parts[0][0], start)
        if end == start and len(parts) >= 2:
            # A ring through degree-2 nodes: keep a middle node so no edge is a self-loop.
            k = len(parts) // 2
            e_mid, rev_mid = parts[k]
            mid = b_l[e_mid] if rev_mid else a_l[e_mid]
            chains.append(Chain(start, mid, parts[:k], chain_ow))
            chains.append(Chain(mid, end, parts[k:], chain_ow))
        else:
            chains.append(Chain(start, end, parts, chain_ow))

    for v in range(n):
        if merge_l[v]:
            continue
        for i in range(starts[v], starts[v + 1]):
            e = int(inc[i])
            if not visited[e]:
                walk(v, e)
    # Remaining edges form closed rings where every node is mergeable.
    for e in range(E):
        if not visited[e]:
            walk(a_l[e], e)
    return chains


@dataclass
class FinalGraph:
    node_lat_q: np.ndarray  # int32
    node_lon_q: np.ndarray  # int32
    edge_a: np.ndarray  # uint32
    edge_b: np.ndarray  # uint32
    edge_len: np.ndarray  # float32
    edge_name: np.ndarray  # uint32, 0 = none
    edge_geom: np.ndarray  # uint32, E+1
    shape_dlat: np.ndarray  # int16
    shape_dlon: np.ndarray  # int16
    edge_class: np.ndarray  # uint8
    edge_flags: np.ndarray  # uint8
    names: list[str]
    # Not written to graph.bin; kept for snapping, reports and validation.
    node_lon: np.ndarray
    node_lat: np.ndarray
    full_offsets: np.ndarray  # per edge into full_lon/full_lat (full-resolution geometry, A..B)
    full_lon: np.ndarray
    full_lat: np.ndarray
    full_tol: np.ndarray  # tolerance used per full-resolution vertex, metres
    node_osm: np.ndarray
    stats: dict[str, float] = field(default_factory=dict)

    @property
    def n_nodes(self) -> int:
        return len(self.node_lat_q)

    @property
    def n_edges(self) -> int:
        return len(self.edge_a)

    @property
    def n_shape(self) -> int:
        return len(self.shape_dlat)


def _quantise(x: np.ndarray) -> np.ndarray:
    return np.round(x * COORD_SCALE).astype(np.int64)


def encode_shape(a_q: tuple[int, int], b_q: tuple[int, int], inner_lat_q: np.ndarray, inner_lon_q: np.ndarray) -> tuple[list[int], list[int], int]:
    """Shape points between A and B as i16 deltas (first relative to A).

    Drops points that repeat their predecessor (or equal B) after quantisation and inserts
    evenly spaced points wherever a step (including the final step to B) would overflow i16.
    Returns (dlat, dlon, inserted_count)."""
    pts: list[tuple[int, int]] = []
    prev = a_q
    for la, lo in zip(inner_lat_q.tolist(), inner_lon_q.tolist()):
        if (la, lo) == prev:
            continue
        pts.append((la, lo))
        prev = (la, lo)
    while pts and pts[-1] == b_q:
        pts.pop()
    out_lat: list[int] = []
    out_lon: list[int] = []
    inserted = 0
    prev = a_q
    targets = pts + [b_q]
    last = len(targets) - 1
    for i, target in enumerate(targets):
        dla = target[0] - prev[0]
        dlo = target[1] - prev[1]
        steps = max(1, -(-max(abs(dla), abs(dlo)) // I16_MAX))
        for k in range(1, steps):
            out_lat.append(prev[0] + round(dla * k / steps))
            out_lon.append(prev[1] + round(dlo * k / steps))
            inserted += 1
        if i != last:  # B itself is a node, not a shape point
            out_lat.append(target[0])
            out_lon.append(target[1])
        prev = target
    # convert absolute to deltas
    dlat: list[int] = []
    dlon: list[int] = []
    pla, plo = a_q
    for la, lo in zip(out_lat, out_lon):
        dlat.append(la - pla)
        dlon.append(lo - plo)
        pla, plo = la, lo
    return dlat, dlon, inserted


def build_final_graph(
    raw: RawGraph,
    keep_nodes: np.ndarray,
    tolerance_fn: Callable[[np.ndarray, np.ndarray, int], np.ndarray],
    merge: bool = True,
    progress: Optional[Callable[[str], None]] = None,
    length_resolution_m: float = 1.0,
    area_flags: Optional[np.ndarray] = None,
    edge_surface: Optional[np.ndarray] = None,
) -> FinalGraph:
    """Main-component subgraph -> merged chains -> spatial order -> simplified, quantised shapes.

    tolerance_fn(lon, lat, road_class) gives the Douglas-Peucker tolerance in metres per vertex.
    area_flags (uint8 per raw edge, bits 4-5 only) is copied into edgeFlags; degree-2 merging
    never joins pieces whose area flags differ, so every written edge is classified uniformly.
    edge_surface (surface code per raw edge) replaces the way's own surface when given
    (zamch_data.surface_fill)."""
    ways = raw.ways
    edge_keep = keep_nodes[raw.edge_a] & keep_nodes[raw.edge_b]
    eidx = np.flatnonzero(edge_keep)
    old_nodes = np.flatnonzero(keep_nodes)
    remap = np.full(raw.n_nodes, -1, dtype=np.int64)
    remap[old_nodes] = np.arange(len(old_nodes))
    a = remap[raw.edge_a[eidx]]
    b = remap[raw.edge_b[eidx]]
    w = raw.edge_way[eidx]
    cls = ways.road_class[w].astype(np.int64)
    surf = (edge_surface[eidx] if edge_surface is not None else ways.surface[w]).astype(np.int64)
    name = ways.name[w].astype(np.int64)
    area = (area_flags[eidx] if area_flags is not None else np.zeros(len(eidx), dtype=np.uint8)).astype(np.int64) & AREA_FLAGS
    key = ((name * 16 + surf) * 16 + cls) * 4 + (area >> 4)
    oneway = ways.oneway[w].astype(np.int64)
    n_main = len(old_nodes)

    chains = merge_degree2(n_main, a, b, key, oneway, enabled=merge)
    used = np.unique(np.array([c.a for c in chains] + [c.b for c in chains], dtype=np.int64))
    if progress:
        progress(f"merged {len(eidx)} edges into {len(chains)} ({n_main - len(used)} degree-2 nodes removed)")

    # Spatial (Hilbert) order of the remaining nodes.
    lon_n = raw.node_lon[old_nodes][used]
    lat_n = raw.node_lat[old_nodes][used]
    osm_n = raw.node_osm[old_nodes][used]
    qx = ((lon_n - lon_n.min()) / max(1e-9, lon_n.max() - lon_n.min()) * 65535).astype(np.int64)
    qy = ((lat_n - lat_n.min()) / max(1e-9, lat_n.max() - lat_n.min()) * 65535).astype(np.int64)
    horder = np.argsort(hilbert_index(qx, qy), kind="stable")
    new_of_used = np.empty(len(used), dtype=np.int64)
    new_of_used[horder] = np.arange(len(used))
    node_new = np.full(n_main, -1, dtype=np.int64)
    node_new[used] = new_of_used
    node_lon = lon_n[horder]
    node_lat = lat_n[horder]
    node_osm = osm_n[horder]

    # Orient each chain so A < B and sort edges by (A, B).
    C = len(chains)
    ca = np.fromiter((node_new[c.a] for c in chains), dtype=np.int64, count=C)
    cb = np.fromiter((node_new[c.b] for c in chains), dtype=np.int64, count=C)
    flip = ca > cb
    fa = np.where(flip, cb, ca)
    fb = np.where(flip, ca, cb)
    corder = np.lexsort((fb, fa))

    # Names actually used, re-indexed 1..K in alphabetical order.
    names_sorted = sorted({ways.names[int(name[c.parts[0][0]])] for c in chains} - {""})
    name_new = {n: k + 1 for k, n in enumerate(names_sorted)}

    node_lat_q = _quantise(node_lat)
    node_lon_q = _quantise(node_lon)

    E = C
    edge_a = np.empty(E, dtype=np.uint32)
    edge_b = np.empty(E, dtype=np.uint32)
    edge_len = np.empty(E, dtype=np.float64)
    edge_name = np.empty(E, dtype=np.uint32)
    edge_class = np.empty(E, dtype=np.uint8)
    edge_flags = np.empty(E, dtype=np.uint8)
    edge_geom = np.zeros(E + 1, dtype=np.uint32)
    shape_lat: list[int] = []
    shape_lon: list[int] = []
    full_offsets = np.zeros(E + 1, dtype=np.int64)
    full_lon_parts: list[np.ndarray] = []
    full_lat_parts: list[np.ndarray] = []
    full_tol_parts: list[np.ndarray] = []
    inserted_total = 0
    input_inner = 0
    kept_inner = 0
    raw_s = raw.edge_s[eidx]
    raw_e = raw.edge_e[eidx]
    raw_len = raw.edge_len[eidx]

    for out_i, ci in enumerate(corder.tolist()):
        chain = chains[ci]
        parts = chain.parts
        # Full-resolution vertex indices along the chain, A..B in chain direction.
        idx_parts = []
        for k, (e, rev) in enumerate(parts):
            seg = np.arange(raw_s[e], raw_e[e] + 1)
            if rev:
                seg = seg[::-1]
            if k > 0:
                seg = seg[1:]
            idx_parts.append(seg)
        vidx = np.concatenate(idx_parts) if len(idx_parts) > 1 else idx_parts[0]
        ow = chain.oneway
        if flip[ci]:
            vidx = vidx[::-1]
            ow = -ow
        lon = ways.lon[vidx]
        lat = ways.lat[vidx]
        A = int(fa[ci])
        B = int(fb[ci])
        first_raw = parts[0][0]
        rw = w[first_raw]
        edge_a[out_i] = A
        edge_b[out_i] = B
        edge_len[out_i] = float(sum(raw_len[e] for e, _ in parts))
        nm = int(name[first_raw])
        edge_name[out_i] = name_new[ways.names[nm]] if nm else 0
        edge_class[out_i] = ways.road_class[rw]
        flags = (int(surf[first_raw]) & 3) | int(area[first_raw])
        if ow > 0:
            flags |= FLAG_ONEWAY_AB
        elif ow < 0:
            flags |= FLAG_ONEWAY_BA
        edge_flags[out_i] = flags

        tol = tolerance_fn(lon, lat, int(ways.road_class[rw]))
        full_lon_parts.append(lon)
        full_lat_parts.append(lat)
        full_tol_parts.append(tol.astype(np.float32))
        full_offsets[out_i + 1] = full_offsets[out_i] + len(lon)

        n_inner = len(lon) - 2
        input_inner += max(0, n_inner)
        if n_inner > 0:
            x, y = local_xy(lon, lat)
            kept = simplify_dp(x, y, tol)
            inner = kept[1:-1]
            kept_inner += len(inner)
            dla, dlo, ins = encode_shape(
                (int(node_lat_q[A]), int(node_lon_q[A])),
                (int(node_lat_q[B]), int(node_lon_q[B])),
                _quantise(lat[inner]),
                _quantise(lon[inner]),
            )
        else:
            dla, dlo, ins = encode_shape(
                (int(node_lat_q[A]), int(node_lon_q[A])),
                (int(node_lat_q[B]), int(node_lon_q[B])),
                np.empty(0, dtype=np.int64),
                np.empty(0, dtype=np.int64),
            )
        inserted_total += ins
        shape_lat.extend(dla)
        shape_lon.extend(dlo)
        edge_geom[out_i + 1] = len(shape_lat)

    # Lengths are summed from full-resolution geometry in float64, then rounded: 1 m keeps
    # route distances exact to metres while the f32 values compress far better.
    # Non-zero lengths never round down to zero.
    if length_resolution_m > 0:
        rounded = np.round(edge_len / length_resolution_m) * length_resolution_m
        edge_len = np.where(edge_len > 0, np.maximum(rounded, length_resolution_m), 0.0)

    dlat = np.asarray(shape_lat, dtype=np.int64)
    dlon = np.asarray(shape_lon, dtype=np.int64)
    assert np.all(np.abs(dlat) <= I16_MAX) and np.all(np.abs(dlon) <= I16_MAX)
    stats = {
        "edges_before_merge": int(len(eidx)),
        "edges": int(E),
        "nodes_before_merge": int(n_main),
        "nodes": int(len(used)),
        "full_res_inner_points": int(input_inner),
        "kept_inner_points": int(kept_inner),
        "shape_points": int(len(dlat)),
        "interpolated_points": int(inserted_total),
        "road_km": float(edge_len.sum() / 1000.0),
    }
    return FinalGraph(
        node_lat_q=node_lat_q.astype(np.int32),
        node_lon_q=node_lon_q.astype(np.int32),
        edge_a=edge_a,
        edge_b=edge_b,
        edge_len=edge_len.astype(np.float32),
        edge_name=edge_name,
        edge_geom=edge_geom,
        shape_dlat=dlat.astype(np.int16),
        shape_dlon=dlon.astype(np.int16),
        edge_class=edge_class,
        edge_flags=edge_flags,
        names=names_sorted,
        node_lon=node_lon,
        node_lat=node_lat,
        full_offsets=full_offsets,
        full_lon=np.concatenate(full_lon_parts) if full_lon_parts else np.empty(0),
        full_lat=np.concatenate(full_lat_parts) if full_lat_parts else np.empty(0),
        full_tol=np.concatenate(full_tol_parts) if full_tol_parts else np.empty(0, dtype=np.float32),
        node_osm=node_osm,
        stats=stats,
    )


def polyline_segments(g: FinalGraph) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """Every straight piece of the written geometry (A, shape points, B per edge) as
    (lat1, lon1, lat2, lon2) in degrees, from the quantised coordinates the app reads."""
    E = g.n_edges
    counts = np.diff(g.edge_geom.astype(np.int64))
    owner = np.repeat(np.arange(E, dtype=np.int64), counts)
    start = g.edge_geom[:-1].astype(np.int64)
    cl = np.cumsum(g.shape_dlat.astype(np.int64))
    co = np.cumsum(g.shape_dlon.astype(np.int64))
    base_l = np.concatenate(([0], cl))[start]
    base_o = np.concatenate(([0], co))[start]
    a = g.edge_a.astype(np.int64)
    b = g.edge_b.astype(np.int64)
    s_lat = g.node_lat_q[a].astype(np.int64)[owner] + cl - base_l[owner]
    s_lon = g.node_lon_q[a].astype(np.int64)[owner] + co - base_o[owner]
    # Vertex list per edge: A, its shape points, B. Position of edge e's first vertex:
    first = start + np.arange(E, dtype=np.int64) * 2
    n_v = len(s_lat) + 2 * E
    v_lat = np.empty(n_v, dtype=np.int64)
    v_lon = np.empty(n_v, dtype=np.int64)
    v_lat[first] = g.node_lat_q[a]
    v_lon[first] = g.node_lon_q[a]
    last = first + counts + 1
    v_lat[last] = g.node_lat_q[b]
    v_lon[last] = g.node_lon_q[b]
    inner = np.ones(n_v, dtype=bool)
    inner[first] = False
    inner[last] = False
    v_lat[inner] = s_lat
    v_lon[inner] = s_lon
    seg_start = np.ones(n_v, dtype=bool)
    seg_start[last] = False
    i = np.flatnonzero(seg_start)
    return v_lat[i] / COORD_SCALE, v_lon[i] / COORD_SCALE, v_lat[i + 1] / COORD_SCALE, v_lon[i + 1] / COORD_SCALE

