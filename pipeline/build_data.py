#!/usr/bin/env python3
"""Build Замч's static data files from the Geofabrik Mongolia extract.

Outputs (docs/ARCHITECTURE.md, "Data files"):
  public/data/graph2.bin.gz  road graph, format v2 (a new path per format version, so a
                             cached file of another version never reaches the decoder)
  public/data/places.json    PlacesFile
  public/data/fuel.json      FuelFile
  public/data/meta.json      DataMeta
  public/data/outline.json   OutlineFile (country, aimags, large lakes, trunk/primary roads)

Also writes pipeline/.cache/build_stats.json and pipeline/.cache/graph_check.npz
(full-resolution geometry per written edge) for pipeline/validate.py.

Usage: python pipeline/build_data.py [--refresh] [--pbf PATH] [--out DIR]
"""

from __future__ import annotations

import argparse
import collections
import datetime as dt
import hashlib
import json
import os
import sys
import time
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

from zamch_data import graphbin  # noqa: E402
from zamch_data.admin import AdminIndex  # noqa: E402
from zamch_data.builtup import FLAG_BUILTUP, FLAG_UB, build_builtup  # noqa: E402
from zamch_data.download import GEOFABRIK_URL, ensure_pbf  # noqa: E402
from zamch_data.fuel import build_stations  # noqa: E402
from zamch_data.geom import GridIndex, RasterMask  # noqa: E402
from zamch_data.graph import (  # noqa: E402
    build_final_graph,
    connected_components,
    describe_components,
    edge_midpoints,
    gather_ranges,
    polyline_segments,
    split_at_junctions,
    subset_ways,
)
from zamch_data.osm_read import read_osm  # noqa: E402
from zamch_data.surface_fill import MAX_RUN_M as SURFACE_FILL_MAX_M  # noqa: E402
from zamch_data.surface_fill import TRUNK_MAX_RUN_M as SURFACE_FILL_TRUNK_MAX_M  # noqa: E402
from zamch_data.surface_fill import edge_keys, fill_main_road_gaps  # noqa: E402
from zamch_data.outline import BUDGET_BYTES as OUTLINE_BUDGET  # noqa: E402
from zamch_data.outline import LOOSEN_FACTOR as OUTLINE_LOOSEN  # noqa: E402
from zamch_data.outline import build_outline, lake_features  # noqa: E402
from zamch_data.roads import SURFACE_PAVED  # noqa: E402
from zamch_data.places import (  # noqa: E402
    add_extra_alt,
    anchor_destinations,
    dedupe_wikidata,
    ub_quarters,
    drop_passes_off_road,
    drop_unreachable,
    area_km2,
    assign_admin,
    collect_candidates,
    dedupe,
    finish_capital,
    lake_name,
    promote_soum_centres,
    refine_kinds,
    snap,
    reach_lakes,
    snap_area_sights,
    sort_key,
    to_json,
    ub_districts,
)

ROOT = HERE.parent
DEFAULT_PBF = HERE / ".cache" / "mongolia-latest.osm.pbf"
DEFAULT_OUT = ROOT / "public" / "data"
CACHE = HERE / ".cache"

# Roads are clipped to Mongolia plus this margin (degrees, ~0.5 km) so border posts stay
# on the network but routes cannot wander through Russia or China.
ROAD_BUFFER_DEG = 0.005
# Settlement radii for the tight simplification tolerance (metres).
SETTLEMENT_RADIUS_M = {"aimag": 5000.0, "town": 3000.0, "village": 1500.0, "district": 1500.0}
BUDGET = {"graph": 3_000_000, "places": 400_000, "fuel": 120_000, "outline": OUTLINE_BUDGET}
# Leave room under the 3.0 MB budget; when OSM grows past this the rural tolerances loosen.
TARGET_GRAPH_BYTES = 2_950_000
MAX_LOOSEN_STEPS = 4
LOOSEN_FACTOR = 1.25
MAJOR_CLASS_MAX = 4  # motorway..tertiary
# The graph's file name carries its format version (docs/ARCHITECTURE.md, "graph.bin format v2").
GRAPH_FILE = f"graph{graphbin.VERSION}.bin.gz"
STALE_FILES = ("graph.bin.gz",)


def log(msg: str) -> None:
    print(f"[data] {msg}", flush=True)


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def write_atomic(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_bytes(data)
    os.replace(tmp, path)


def dump_json(obj) -> bytes:
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":")).encode("utf-8")


def settlement_mask(cands, admin: AdminIndex) -> RasterMask:
    w, s, e, n = admin.country.bounds
    mask = RasterMask((w - 0.1, s - 0.1, e + 0.1, n + 0.1), cell_deg=0.004)
    for c in cands:
        r = SETTLEMENT_RADIUS_M.get(c.kind)
        if r:
            mask.add_disc(c.lat, c.lon, r)
    ub = admin.ub.geom
    uw, us, ue, un = ub.bounds

    def in_ub(gx, gy):
        out = np.zeros(gx.shape, dtype=bool)
        sel = (gx >= uw) & (gx <= ue) & (gy >= us) & (gy <= un)
        out[sel] = admin.in_ub(gx[sel], gy[sel])
        return out

    mask.add_cells(in_ub)
    return mask


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--pbf", type=Path, default=DEFAULT_PBF)
    ap.add_argument("--url", default=GEOFABRIK_URL)
    ap.add_argument("--refresh", action="store_true", help="download the extract even if cached")
    ap.add_argument("--out", type=Path, default=DEFAULT_OUT)
    ap.add_argument("--tol-town", type=float, default=5.0, help="Douglas-Peucker tolerance in settlements, m")
    ap.add_argument("--tol-major", type=float, default=20.0, help="tolerance on rural motorway..tertiary roads, m")
    ap.add_argument("--tol-minor", type=float, default=35.0, help="tolerance on other rural roads and tracks, m")
    ap.add_argument(
        "--target-bytes",
        type=int,
        default=TARGET_GRAPH_BYTES,
        help="loosen the rural tolerances step by step until graph2.bin.gz fits (0 = never)",
    )
    ap.add_argument("--no-merge", action="store_true", help="keep degree-2 nodes")
    args = ap.parse_args(argv)

    t_start = time.time()
    timings: dict[str, float] = {}
    stats: dict = {"params": {"merge_degree2": not args.no_merge, "road_buffer_deg": ROAD_BUFFER_DEG, "length_resolution_m": 1.0}}

    def lap(name: str, t0: float) -> float:
        timings[name] = round(time.time() - t0, 2)
        return time.time()

    t = time.time()
    pbf = ensure_pbf(args.pbf, args.url, refresh=args.refresh, log=log)
    t = lap("download", t)
    stats["pbf"] = {"path": str(pbf.relative_to(ROOT)) if pbf.is_relative_to(ROOT) else str(pbf), "bytes": pbf.stat().st_size}

    log(f"reading {pbf.name}")
    osm = read_osm(pbf)
    t = lap("read_osm", t)
    log(f"  {osm.roads.count} road ways, {len(osm.roads.node_ids)} vertices, {len(osm.features)} features, {len(osm.admin)} admin areas ({timings['read_osm']} s)")
    stats["osm"] = {"timestamp": osm.osm_timestamp, "timestamp_source": osm.timestamp_source, **osm.road_stats, **osm.counters}

    admin = AdminIndex(osm.admin, osm.admin_members, osm.member_locations)
    stats["admin_levels"] = admin.level_report
    log(f"  admin: {len(admin.aimags)} level-4 units, {len(admin.soums)} level-6 units")
    builtup = build_builtup(osm.features, osm.landuse, admin)
    log(f"  built-up: {len(builtup.areas)} areas ({len(osm.landuse)} landuse polygons)")

    # ---------- places (before the graph: settlements steer simplification) ----------
    drops: collections.Counter = collections.Counter()
    place_report: dict = {}
    cands = collect_candidates(osm.features, admin.country, drops, place_report)
    anchor_destinations(cands, osm.features, place_report)
    cands = dedupe_wikidata(cands, place_report)
    cands += ub_quarters(osm.evidence, place_report)
    assign_admin(cands, admin)
    districts = ub_districts(admin, [c for c in cands if c.family == "settlement"])
    assign_admin(districts, admin)
    cands += districts
    place_report["ub_districts_from_boundaries"] = [d.name for d in districts]
    refine_kinds(cands, place_report)
    promote_soum_centres(cands, place_report)
    before = len(cands)
    cands = [c for c in cands if not (c.kind == "camp" and c.in_ub)]
    drops["camp: inside Ulaanbaatar"] += before - len(cands)
    mask_source = list(cands)
    cands = dedupe(cands, place_report)
    place_report["extra_alt"] = add_extra_alt(cands)
    finish_capital(cands)
    t = lap("places", t)

    # ---------- road graph ----------
    ways = osm.roads
    keep_v = admin.in_country(ways.lon, ways.lat, ROAD_BUFFER_DEG)
    ways, touched = subset_ways(ways, keep_v)
    stats["clip"] = {"vertices_outside": int((~keep_v).sum()), "ways_cut_or_dropped": touched, "ways_after": ways.count}
    raw = split_at_junctions(ways)
    labels = connected_components(raw.n_nodes, raw.edge_a, raw.edge_b)
    comps, comp_summary = describe_components(raw, labels)
    mid_lon, mid_lat = edge_midpoints(raw)
    area_flags = builtup.flags(mid_lon, mid_lat)
    # Untagged gaps in paved trunk/primary roads (zamch_data.surface_fill).
    raw_cls = ways.road_class[raw.edge_way]
    raw_surface = ways.surface[raw.edge_way].copy()
    fill = fill_main_road_gaps(
        raw.n_nodes,
        raw.edge_a,
        raw.edge_b,
        raw.edge_len,
        raw_cls,
        raw_surface,
        edge_keys(ways.ref[raw.edge_way], ways.refs, ways.name[raw.edge_way]),
    )
    raw_surface[fill.filled] = SURFACE_PAVED
    in_main = labels[raw.edge_a] == 0
    main_road = np.isin(raw_cls, (1, 2)) & in_main

    def km_of(sel: np.ndarray) -> float:
        return round(float(raw.edge_len[sel].sum()) / 1000, 1)

    stats["surface_fill"] = {
        "max_run_km": SURFACE_FILL_MAX_M / 1000,
        "trunk_max_run_km": SURFACE_FILL_TRUNK_MAX_M / 1000,
        "trunk_joined": [
            {"ref": r["key"].split(":", 1)[1], "km": r["km"], "unnumbered_km": r["unnumbered_km"]}
            for r in fill.runs
            if r.get("trunk_pass") and r["filled"] and r["key"].startswith("ref:")
        ],
        "filled_km": km_of(fill.filled & in_main),
        "filled_runs": sum(1 for r in fill.runs if r["filled"]),
        "rejected": dict(fill.rejected),
        "longest_filled_km": max((r["km"] for r in fill.runs if r["filled"]), default=0.0),
        "longest_rejected": sorted(
            ({"ref": r["key"].split(":", 1)[1] if r["key"].startswith("ref:") else ways.names[int(r["key"].split(":", 1)[1])], "km": r["km"], "reason": r["reason"]} for r in fill.runs if not r["filled"]),
            key=lambda r: -r["km"],
        )[:10],
        "trunk_primary_km_before": {
            name: km_of(main_road & (ways.surface[raw.edge_way] == code)) for code, name in ((1, "paved"), (2, "unpaved"), (0, "unknown"))
        },
        "trunk_primary_km_after": {name: km_of(main_road & (raw_surface == code)) for code, name in ((1, "paved"), (2, "unpaved"), (0, "unknown"))},
    }
    t = lap("split_components", t)
    sf = stats["surface_fill"]
    log(f"  surface gaps: {sf['filled_km']} km of untagged trunk/primary in {sf['filled_runs']} runs filled as paved (max run {sf['max_run_km']:g} km, trunk {sf['trunk_max_run_km']:g} km)")
    log(f"  raw graph: {raw.n_nodes} nodes, {raw.n_edges} edges, {comp_summary['components']} components; main {comp_summary['main_nodes']} nodes, {comp_summary['main_km']:.0f} of {comp_summary['total_km']:.0f} km")

    mask = settlement_mask(mask_source, admin)
    tol_major, tol_minor = args.tol_major, args.tol_minor
    attempts = []
    for step in range(MAX_LOOSEN_STEPS + 1):

        def tolerance(lon: np.ndarray, lat: np.ndarray, road_class: int, _maj=tol_major, _min=tol_minor) -> np.ndarray:
            rural = _maj if road_class <= MAJOR_CLASS_MAX else _min
            return np.where(mask.lookup(lon, lat), args.tol_town, rural)

        g = build_final_graph(
            raw, labels == 0, tolerance, merge=not args.no_merge, progress=lambda m: log("  " + m), area_flags=area_flags, edge_surface=raw_surface
        )
        data = graphbin.encode(g)
        gz = graphbin.gzip_bytes(data)
        attempts.append({"tol_town_m": args.tol_town, "tol_major_m": tol_major, "tol_minor_m": tol_minor, "gz_bytes": len(gz)})
        log(f"  graph: {g.n_nodes} nodes, {g.n_edges} edges, {g.n_shape} shape points, {len(g.names)} names; {len(data)} bytes raw, {len(gz)} gzipped (tolerance {args.tol_town:g}/{tol_major:g}/{tol_minor:g} m)")
        if not args.target_bytes or len(gz) <= args.target_bytes or step == MAX_LOOSEN_STEPS:
            break
        tol_major = round(tol_major * LOOSEN_FACTOR, 1)
        tol_minor = round(tol_minor * LOOSEN_FACTOR, 1)
        log(f"  over {args.target_bytes} bytes: loosening rural tolerances to {tol_major:g}/{tol_minor:g} m")
    stats["params"].update(attempts[-1])
    stats["params"]["tolerance_attempts"] = attempts
    t = lap("graph", t)

    # ---------- snap places, describe islands ----------
    # Snap against the coordinates as stored in the graph file (quantised), so snapM is reproducible.
    snap(cands, g.node_lat_q / 1e5, g.node_lon_q / 1e5)
    snap_area_sights(cands, g.node_lat_q / 1e5, g.node_lon_q / 1e5, place_report)
    assign_admin(reach_lakes(cands, g.node_lat_q / 1e5, g.node_lon_q / 1e5, place_report), admin)
    cands = drop_passes_off_road(cands, polyline_segments(g), place_report)
    cands = drop_unreachable(cands, place_report)
    raw_grid = GridIndex(raw.node_lat, raw.node_lon, cell_deg=0.05)
    # Closest approach between a dropped component and the main network, over full-resolution vertices.
    edge_label = labels[raw.edge_a]
    main_v = gather_ranges(raw.edge_s[edge_label == 0], raw.edge_e[edge_label == 0] + 1)
    main_grid = GridIndex(ways.lat[main_v], ways.lon[main_v], cell_deg=0.02)

    def gap_to_main(label: int) -> float:
        sel = edge_label == label
        v = gather_ranges(raw.edge_s[sel], raw.edge_e[sel] + 1)
        if len(v) > 600:
            v = v[np.linspace(0, len(v) - 1, 600).astype(np.int64)]
        return min(main_grid.nearest(float(ways.lat[i]), float(ways.lon[i]))[1] for i in v.tolist())

    island_places: dict[int, list[str]] = collections.defaultdict(list)
    for c in cands:
        if c.family != "settlement":
            continue
        i, d = raw_grid.nearest(c.lat, c.lon, max_m=5000)
        if i >= 0 and labels[i] != 0 and d + 500 < c.snap_m:
            island_places[int(labels[i])].append(f"{c.name} ({c.kind}, {d:.0f} m from island, {c.snap_m / 1000:.1f} km from main network)")
    stats["components"] = {
        **comp_summary,
        "largest_others": [
            {
                "nodes": ci.nodes,
                "edges": ci.edges,
                "km": round(ci.length_m / 1000, 1),
                "lat": round(ci.lat, 4),
                "lon": round(ci.lon, 4),
                "gap_m": round(gap_to_main(ci.label)),
                "places_near": island_places.get(ci.label, []),
            }
            for ci in comps
        ],
        "islands_with_places": sum(1 for v in island_places.values() if v),
        "places_served_only_by_islands": sum(len(v) for v in island_places.values()),
    }
    cands.sort(key=sort_key)
    places_json = {"version": 1, "places": [to_json(c) for c in cands]}
    places_bytes = dump_json(places_json)

    kinds = collections.Counter(c.kind for c in cands)
    far = sorted((c for c in cands if c.snap_m > 5000), key=lambda c: -c.snap_m)
    place_report.update(
        {
            "count": len(cands),
            "by_kind": dict(sorted(kinds.items(), key=lambda kv: -kv[1])),
            "dropped": dict(sorted(drops.items())),
            "snap_over_5km": [
                {"id": c.id, "name": c.name, "kind": c.kind, "aimag": c.aimag, "snapKm": round(c.snap_m / 1000, 1)} for c in far
            ],
            "without_aimag": [c.id for c in cands if not c.aimag],
            "without_soum": len([c for c in cands if not c.soum]),
        }
    )
    stats["places"] = place_report

    fuel_report: dict = {}
    stations = build_stations(osm.features, admin, fuel_report)
    fuel_bytes = dump_json({"version": 1, "stations": stations})
    stats["fuel"] = fuel_report
    t = lap("places_fuel_output", t)

    # ---------- outline ----------
    lakes = lake_features(osm.features, admin, lake_name, area_km2)
    for step in range(MAX_LOOSEN_STEPS + 1):
        outline, outline_report = build_outline(admin, lakes, g, scale=OUTLINE_LOOSEN**step)
        outline_bytes = dump_json(outline)
        if len(outline_bytes) <= OUTLINE_BUDGET or step == MAX_LOOSEN_STEPS:
            break
        log(f"  outline.json {len(outline_bytes):,} bytes is over budget: loosening tolerances x{OUTLINE_LOOSEN}")
    stats["outline"] = outline_report
    t = lap("outline", t)
    log(f"  outline: {len(outline['aimags'])} aimags, {len(outline['lakes'])} lakes, {len(outline['roads'])} road strokes, {len(outline_bytes):,} bytes")

    # ---------- write ----------
    out = args.out
    files = {
        "graph": (GRAPH_FILE, gz),
        "places": ("places.json", places_bytes),
        "fuel": ("fuel.json", fuel_bytes),
        "outline": ("outline.json", outline_bytes),
    }
    for _, (fname, payload) in files.items():
        write_atomic(out / fname, payload)
    for stale in STALE_FILES:
        # An older format's file must not be deployed next to the new one.
        (out / stale).unlink(missing_ok=True)
    meta = {
        "version": 1,
        "osmTimestamp": osm.osm_timestamp,
        "builtAt": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "counts": {
            "nodes": g.n_nodes,
            "edges": g.n_edges,
            "shapePoints": g.n_shape,
            "places": len(cands),
            "fuel": len(stations),
            "roadKm": round(g.stats["road_km"], 1),
        },
        "files": {
            key: {"path": f"data/{fname}", "bytes": len(payload), "sha256": sha256(payload)} for key, (fname, payload) in files.items()
        },
    }
    write_atomic(out / "meta.json", json.dumps(meta, ensure_ascii=False, indent=2).encode("utf-8") + b"\n")

    CACHE.mkdir(parents=True, exist_ok=True)
    check_tmp = CACHE / "graph_check.tmp.npz"
    np.savez(
        check_tmp,
        full_offsets=g.full_offsets,
        full_lon=g.full_lon,
        full_lat=g.full_lat,
        full_tol=g.full_tol,
        node_osm=g.node_osm,
    )
    os.replace(check_tmp, CACHE / "graph_check.npz")
    t = lap("write", t)

    stats["graph"] = {
        **g.stats,
        "names": len(g.names),
        "raw_bytes": len(data),
        "gz_bytes": len(gz),
        "loops_split": raw.loops_split,
        "loops_dropped": raw.loops_dropped,
        "raw_nodes": raw.n_nodes,
        "raw_edges": raw.n_edges,
        "flags": {
            "paved_km": round(float(g.edge_len[(g.edge_flags & 3) == 1].sum()) / 1000, 1),
            "unpaved_km": round(float(g.edge_len[(g.edge_flags & 3) == 2].sum()) / 1000, 1),
            "unknown_km": round(float(g.edge_len[(g.edge_flags & 3) == 0].sum()) / 1000, 1),
            "oneway_edges": int(((g.edge_flags & 12) != 0).sum()),
            "builtup_km": round(float(g.edge_len[(g.edge_flags & FLAG_BUILTUP) != 0].sum()) / 1000, 1),
            "ub_km": round(float(g.edge_len[(g.edge_flags & FLAG_UB) != 0].sum()) / 1000, 1),
            "builtup_edges": int(((g.edge_flags & FLAG_BUILTUP) != 0).sum()),
            "ub_edges": int(((g.edge_flags & FLAG_UB) != 0).sum()),
        },
        "builtup_km_by_class": {
            str(k): round(float(g.edge_len[(g.edge_class == k) & ((g.edge_flags & FLAG_BUILTUP) != 0)].sum()) / 1000, 1) for k in range(11)
        },
        "class_km": {str(k): round(float(g.edge_len[g.edge_class == k].sum()) / 1000, 1) for k in range(11)},
    }
    stats["builtup"] = builtup.report
    stats["sizes"] = {key: {"bytes": len(payload), "budget": BUDGET[key]} for key, (_, payload) in files.items()}
    timings["total"] = round(time.time() - t_start, 2)
    stats["timings_s"] = timings
    stats["meta"] = meta
    (CACHE / "build_stats.json").write_text(json.dumps(stats, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    over = [k for k, (_, payload) in files.items() if len(payload) > BUDGET[k]]
    for key, (fname, payload) in files.items():
        log(f"  {fname}: {len(payload):,} bytes (budget {BUDGET[key]:,})")
    log(f"done in {timings['total']} s -> {out}")
    if over:
        log(f"OVER BUDGET: {', '.join(over)}")
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
