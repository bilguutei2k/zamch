import unittest

import numpy as np

import validate
from zamch_data import graphbin
from zamch_data.geom import GridIndex, haversine_m, hilbert_index, simplify_dp
from zamch_data.graph import (
    FLAG_ONEWAY_AB,
    FLAG_ONEWAY_BA,
    I16_MAX,
    build_final_graph,
    connected_components,
    encode_shape,
    split_at_junctions,
    subset_ways,
)
from zamch_data.osm_read import RoadWays
from zamch_data.roads import ROAD_CLASS, SURFACE_PAVED, SURFACE_UNPAVED


def make_ways(ways):
    """ways: list of (node_ids, [(lon, lat)...], class, surface, oneway, name_index)."""
    ids, lon, lat, offsets = [], [], [], [0]
    cls, surf, ow, nm = [], [], [], []
    for node_ids, coords, c, s, o, n in ways:
        ids += node_ids
        lon += [p[0] for p in coords]
        lat += [p[1] for p in coords]
        offsets.append(len(ids))
        cls.append(c)
        surf.append(s)
        ow.append(o)
        nm.append(n)
    return RoadWays(
        node_ids=np.array(ids, dtype=np.int64),
        lon=np.array(lon, dtype=np.float64),
        lat=np.array(lat, dtype=np.float64),
        offsets=np.array(offsets, dtype=np.int64),
        way_id=np.arange(len(ways), dtype=np.int64) + 100,
        road_class=np.array(cls, dtype=np.uint8),
        surface=np.array(surf, dtype=np.uint8),
        oneway=np.array(ow, dtype=np.int8),
        name=np.array(nm, dtype=np.int32),
        names=["", "УБ - Дархан"],
    )


LAT = 47.9
TRUNK, TRACK = ROAD_CLASS["trunk"], ROAD_CLASS["track"]


def sample_network():
    return make_ways(
        [
            # 1-2-3-4 straight east, named trunk
            ([1, 2, 3, 4], [(106.90, LAT), (106.91, LAT), (106.92, LAT), (106.93, LAT)], TRUNK, SURFACE_PAVED, 0, 1),
            # 3-5-6 and 6-7-8: same one-way track, should merge into one edge 3->8
            ([3, 5, 6], [(106.92, LAT), (106.921, LAT + 0.01), (106.92, LAT + 0.02)], TRACK, SURFACE_UNPAVED, 1, 0),
            ([6, 7, 8], [(106.92, LAT + 0.02), (106.919, LAT + 0.03), (106.92, LAT + 0.04)], TRACK, SURFACE_UNPAVED, 1, 0),
            # closed loop hanging off node 4
            ([4, 9, 10, 11, 4], [(106.93, LAT), (106.94, LAT + 0.005), (106.95, LAT), (106.94, LAT - 0.005), (106.93, LAT)], TRACK, SURFACE_UNPAVED, 0, 0),
            # an island far away
            ([20, 21], [(110.0, 45.0), (110.01, 45.0)], TRACK, SURFACE_UNPAVED, 0, 0),
        ]
    )


class GraphTest(unittest.TestCase):
    def build(self, merge=True):
        raw = split_at_junctions(sample_network())
        labels = connected_components(raw.n_nodes, raw.edge_a, raw.edge_b)
        g = build_final_graph(raw, labels == 0, lambda lon, lat, c: np.full(len(lon), 5.0), merge=merge)
        return raw, labels, g

    def test_split_components_and_loops(self):
        raw, labels, _ = self.build()
        # junctions 1, 3, 4, 6, 8, 10 (loop midpoint) + island 20, 21
        self.assertEqual(sorted(raw.node_osm.tolist()), [1, 3, 4, 6, 8, 10, 20, 21])
        self.assertEqual(raw.loops_split, 1)
        self.assertEqual(int(labels.max()) + 1, 2)
        island = labels[np.searchsorted(raw.node_osm, [20, 21])]
        self.assertTrue(np.all(island == 1))

    def test_merge_and_roundtrip_through_independent_decoder(self):
        _, _, g = self.build()
        self.assertEqual(g.n_nodes, 5)  # 1, 3, 4, 8, 10 (6 merged away)
        self.assertEqual(g.n_edges, 5)
        dec = validate.decode(graphbin.encode(g))
        self.assertEqual((dec.N, dec.E, dec.G, dec.K), (g.n_nodes, g.n_edges, g.n_shape, 1))
        self.assertEqual(dec.names, ["УБ - Дархан"])
        osm = g.node_osm
        pairs = {tuple(sorted((int(osm[a]), int(osm[b])))): e for e, (a, b) in enumerate(zip(dec.edge_a, dec.edge_b))}
        self.assertIn((3, 8), pairs)
        e = pairs[(3, 8)]
        # one-way from node 3 towards node 8, whichever end is A
        a_is_3 = int(osm[dec.edge_a[e]]) == 3
        self.assertEqual(int(dec.edge_flags[e]) & 12, FLAG_ONEWAY_AB if a_is_3 else FLAG_ONEWAY_BA)
        self.assertEqual(int(dec.edge_flags[e]) & 3, SURFACE_UNPAVED)
        # straight trunk 1-3 keeps no shape point and its name
        e13 = pairs[(1, 3)]
        self.assertEqual(int(dec.edge_geom[e13 + 1] - dec.edge_geom[e13]), 0)
        self.assertEqual(int(dec.edge_name[e13]), 1)
        self.assertAlmostEqual(float(dec.edge_len[e13]), round(float(haversine_m(LAT, 106.90, LAT, 106.92))), places=3)
        # every decoded edge ends exactly at node B
        checks = validate.Checks()
        validate.structural_checks(dec, checks)
        failed = [r for r in checks.failed if "bbox" not in r[0]]
        self.assertEqual(failed, [])

    def test_no_merge_keeps_degree2_nodes(self):
        _, _, g = self.build(merge=False)
        self.assertEqual(g.n_nodes, 6)
        self.assertEqual(g.n_edges, 6)

    def test_subset_ways_cuts_runs(self):
        ways = sample_network()
        keep = np.ones(len(ways.node_ids), dtype=bool)
        keep[1] = False  # drop node 2 of way 0: 1 | 3-4
        out, touched = subset_ways(ways, keep)
        self.assertEqual(touched, 1)
        self.assertEqual(out.count, ways.count)  # way 0 loses "1" (a 1-vertex run) but keeps 3-4
        self.assertEqual(out.node_ids[out.offsets[0] : out.offsets[1]].tolist(), [3, 4])


class ShapeTest(unittest.TestCase):
    def test_overflow_inserts_points(self):
        dlat, dlon, inserted = encode_shape((0, 0), (100_000, -70_000), np.empty(0, np.int64), np.empty(0, np.int64))
        self.assertEqual(inserted, 3)
        self.assertTrue(all(abs(d) <= I16_MAX for d in dlat + dlon))
        # last delta step to B also fits
        self.assertLessEqual(abs(100_000 - sum(dlat)), I16_MAX)
        self.assertLessEqual(abs(-70_000 - sum(dlon)), I16_MAX)

    def test_drops_duplicates(self):
        dlat, dlon, _ = encode_shape((10, 10), (20, 20), np.array([10, 15, 15, 20]), np.array([10, 15, 15, 20]))
        self.assertEqual((dlat, dlon), ([5], [5]))

    def test_simplify(self):
        x = np.array([0.0, 10, 20, 30, 40])
        y = np.array([0.0, 0.5, -0.5, 0.2, 0.0])
        self.assertEqual(simplify_dp(x, y, np.full(5, 1.0)).tolist(), [0, 4])
        y2 = np.array([0.0, 15.2, 30.0, 14.9, 0.0])  # a tent: only the peak matters
        self.assertEqual(simplify_dp(x, y2, np.full(5, 1.0)).tolist(), [0, 2, 4])
        # per-vertex tolerance: vertex 2 survives only where its tolerance is tight
        self.assertNotIn(2, simplify_dp(x, y2, np.array([1, 1, 50, 1, 1.0])).tolist())


class SpatialTest(unittest.TestCase):
    def test_grid_nearest_matches_brute_force(self):
        rng = np.random.default_rng(7)
        lat = rng.uniform(42, 52, 3000)
        lon = rng.uniform(88, 119, 3000)
        grid = GridIndex(lat, lon, cell_deg=0.05)
        for qlat, qlon in zip(rng.uniform(41, 53, 200), rng.uniform(87, 120, 200)):
            i, d = grid.nearest(qlat, qlon)
            brute = haversine_m(qlat, qlon, lat, lon)
            self.assertAlmostEqual(d, float(brute.min()), places=6)

    def test_hilbert_is_a_permutation_with_unit_steps(self):
        xs, ys = np.meshgrid(np.arange(8), np.arange(8))
        d = hilbert_index(xs.ravel(), ys.ravel(), order=3)
        self.assertEqual(sorted(d.tolist()), list(range(64)))
        order = np.argsort(d)
        px, py = xs.ravel()[order], ys.ravel()[order]
        steps = np.abs(np.diff(px)) + np.abs(np.diff(py))
        self.assertTrue(np.all(steps == 1))


if __name__ == "__main__":
    unittest.main()
