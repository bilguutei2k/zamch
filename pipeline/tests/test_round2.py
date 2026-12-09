"""Surface gap filling, soum centres, off-road passes and graph.bin v2 (review round 2)."""

import unittest

import numpy as np

import validate
from zamch_data import graphbin
from zamch_data.graph import build_final_graph, connected_components, polyline_segments, split_at_junctions
from zamch_data.places import Candidate, add_extra_alt, drop_passes_off_road, promote_soum_centres
from zamch_data.roads import ROAD_CLASS, SURFACE_PAVED, SURFACE_UNKNOWN, SURFACE_UNPAVED, classify_way, normalize_ref
from zamch_data.surface_fill import edge_keys, fill_main_road_gaps

TRUNK, PRIMARY, TRACK = ROAD_CLASS["trunk"], ROAD_CLASS["primary"], ROAD_CLASS["track"]
P, U, X = SURFACE_PAVED, SURFACE_UNKNOWN, SURFACE_UNPAVED


def fill(edges, max_run_m=25_000.0):
    """edges: (a, b, length m, class, surface, ref or None, name index)."""
    a = np.array([e[0] for e in edges])
    b = np.array([e[1] for e in edges])
    refs = [""] + sorted({e[5] for e in edges if e[5]})
    ref_idx = np.array([refs.index(e[5]) if e[5] else 0 for e in edges])
    keys = edge_keys(ref_idx, refs, np.array([e[6] for e in edges]))
    res = fill_main_road_gaps(
        int(max(a.max(), b.max())) + 1,
        a,
        b,
        np.array([e[2] for e in edges], dtype=float),
        np.array([e[3] for e in edges]),
        np.array([e[4] for e in edges]),
        keys,
        max_run_m=max_run_m,
    )
    return res.filled.tolist()


class SurfaceFillTest(unittest.TestCase):
    def test_gap_between_paved_ends_of_the_same_number(self):
        edges = [(0, 1, 5000, TRUNK, P, "A0401", 0), (1, 2, 6000, TRUNK, U, "A0401", 0), (2, 3, 4000, TRUNK, U, "A0401", 0), (3, 4, 5000, TRUNK, P, "A0401", 0)]
        self.assertEqual(fill(edges), [False, True, True, False])

    def test_other_number_open_end_unpaved_or_too_long_stay_unknown(self):
        other = [(0, 1, 5000, TRUNK, P, "A0401", 0), (1, 2, 6000, TRUNK, U, "A0401", 0), (2, 3, 5000, TRUNK, P, "A0501", 0)]
        self.assertEqual(fill(other), [False, False, False])
        dead_end = [(0, 1, 5000, TRUNK, P, "A0401", 0), (1, 2, 6000, TRUNK, U, "A0401", 0), (2, 3, 6000, TRUNK, U, "A0401", 0), (2, 4, 5000, TRUNK, P, "A0401", 0)]
        self.assertEqual(fill(dead_end), [False, False, False, False])  # the branch to 3 ends nowhere
        gravel = [(0, 1, 5000, PRIMARY, P, "A14", 0), (1, 2, 6000, PRIMARY, U, "A14", 0), (2, 3, 5000, PRIMARY, P, "A14", 0), (2, 5, 5000, PRIMARY, X, "A14", 0)]
        self.assertEqual(fill(gravel), [False, False, False, False])
        long = [(0, 1, 5000, PRIMARY, P, "A14", 0), (1, 2, 26000, PRIMARY, U, "A14", 0), (2, 3, 5000, PRIMARY, P, "A14", 0)]
        self.assertEqual(fill(long), [False, False, False])
        long_trunk = [(0, 1, 5000, TRUNK, P, "A0401", 0), (1, 2, 41000, TRUNK, U, "A0401", 0), (2, 3, 5000, TRUNK, P, "A0401", 0)]
        self.assertEqual(fill(long_trunk), [False, False, False])

    def test_trunk_fills_up_to_40_km(self):
        trunk = [(0, 1, 5000, TRUNK, P, "A0401", 0), (1, 2, 20000, TRUNK, U, "A0401", 0), (2, 3, 19000, TRUNK, U, "A0401", 0), (3, 4, 5000, TRUNK, P, "A0401", 0)]
        self.assertEqual(fill(trunk), [False, True, True, False])
        mixed = [(0, 1, 5000, TRUNK, P, "A0401", 0), (1, 2, 20000, TRUNK, U, "A0401", 0), (2, 3, 10000, PRIMARY, U, "A0401", 0), (3, 4, 5000, TRUNK, P, "A0401", 0)]
        self.assertEqual(fill(mixed), [False, False, False, False])  # not all trunk: 25 km

    def test_unnumbered_trunk_joins_a_numbered_run(self):
        # УБ – Дархан: 18 km of untagged A0401, a roundabout and 10 km of trunk with no number and no
        # name, then paved A0401. A side ramp (2-6) that leads nowhere is pruned, not a reason to refuse.
        chain = [
            (0, 1, 5000, TRUNK, P, "A0401", 0),
            (1, 2, 18000, TRUNK, U, "A0401", 0),
            (2, 3, 100, TRUNK, U, None, 0),
            (3, 2, 100, TRUNK, U, None, 0),
            (3, 4, 10000, TRUNK, U, None, 0),
            (4, 5, 5000, TRUNK, P, "A0401", 0),
            (2, 6, 300, TRUNK, U, None, 0),
        ]
        self.assertEqual(fill(chain), [False, True, True, True, True, False, False])
        # The same with the unnumbered part ending on another road: left unknown.
        elsewhere = [(0, 1, 5000, TRUNK, P, "A0401", 0), (1, 2, 18000, TRUNK, U, "A0401", 0), (2, 3, 10000, TRUNK, U, None, 0), (3, 4, 5000, TRUNK, P, "A0501", 0)]
        self.assertEqual(fill(elsewhere), [False, False, False, False])
        # Unnumbered primary is not joined, and an unnumbered stretch alone is never filled.
        primary = [(0, 1, 5000, PRIMARY, P, "A14", 0), (1, 2, 8000, PRIMARY, U, "A14", 0), (2, 3, 5000, PRIMARY, U, None, 0), (3, 4, 5000, PRIMARY, P, "A14", 0)]
        self.assertEqual(fill(primary), [False, False, False, False])
        too_long = [(0, 1, 5000, TRUNK, P, "A0401", 0), (1, 2, 25000, TRUNK, U, "A0401", 0), (2, 3, 16000, TRUNK, U, None, 0), (3, 4, 5000, TRUNK, P, "A0401", 0)]
        self.assertEqual(fill(too_long), [False, False, False, False])

    def test_minor_roads_and_unnumbered_unnamed_roads_are_left_alone(self):
        track = [(0, 1, 5000, TRACK, P, None, 1), (1, 2, 600, TRACK, U, None, 1), (2, 3, 5000, TRACK, P, None, 1)]
        self.assertEqual(fill(track), [False, False, False])
        anonymous = [(0, 1, 5000, TRUNK, P, None, 0), (1, 2, 600, TRUNK, U, None, 0), (2, 3, 5000, TRUNK, P, None, 0)]
        self.assertEqual(fill(anonymous), [False, False, False])
        named = [(0, 1, 5000, PRIMARY, P, None, 7), (1, 2, 600, PRIMARY, U, None, 7), (2, 3, 5000, PRIMARY, P, None, 7)]
        self.assertEqual(fill(named), [False, True, False])

    def test_dual_carriageway_gap_and_shared_numbers(self):
        # Two one-way carriageways 1-2 between single paved road at both ends.
        dual = [(0, 1, 5000, TRUNK, P, "A0401", 0), (1, 2, 8000, TRUNK, U, "A0401", 0), (2, 1, 8000, TRUNK, U, "A0401", 0), (2, 3, 5000, TRUNK, P, "A0401", 0)]
        self.assertEqual(fill(dual), [False, True, True, False])
        shared = [(0, 1, 5000, TRUNK, P, "A0301;A0401", 0), (1, 2, 6000, TRUNK, U, "A0401", 0), (2, 3, 5000, TRUNK, P, "A0401", 0)]
        self.assertEqual(fill(shared), [False, True, False])

    def test_ref_normalisation(self):
        self.assertEqual(normalize_ref("А0401"), "A0401")  # Cyrillic А
        self.assertEqual(normalize_ref("AO303"), "A0303")
        self.assertEqual(normalize_ref("A0401;АН3"), "A0401;AH3")
        self.assertEqual(normalize_ref(" a 14 "), "A14")
        self.assertIsNone(normalize_ref(""))
        attrs, _ = classify_way({"highway": "trunk", "ref": "А0401", "name": "Дархан зам"})
        self.assertEqual(attrs.ref, "A0401")


def town(name, kind="village", soum="Луус", rel=1, osm_place="village", source=0, lat=45.5, lon=105.75, centre=False, cid=None):
    c = Candidate(id=cid or f"n{abs(hash((name, lat, lon, source))) % 10**9}", name=name, kind=kind, lon=lon, lat=lat, source=source, osm_place=osm_place)
    c.aimag, c.soum, c.soum_unit, c.soum_centre = "Дундговь", soum, rel, centre
    return c


class SoumCentreTest(unittest.TestCase):
    def test_village_named_like_its_soum_becomes_a_town(self):
        luus = town("Луус")
        bag = town("Хайрхан", lat=45.6)
        promote_soum_centres([luus, bag], report := {})
        self.assertEqual((luus.kind, bag.kind), ("town", "village"))
        self.assertEqual(report["soum_centres_promoted_to_town"], 1)

    def test_admin_centre_wins_and_existing_town_blocks(self):
        named = town("Эрдэнэ", soum="Эрдэнэ", rel=2)
        centre = town("Баянхангай", soum="Эрдэнэ", rel=2, centre=True, lat=45.55)
        promote_soum_centres([named, centre], {})
        self.assertEqual((named.kind, centre.kind), ("village", "town"))
        already = town("Эрдэнэ", kind="town", soum="Эрдэнэ", rel=3, osm_place="town")
        namesake = town("Эрдэнэ", soum="Эрдэнэ", rel=3, lat=45.58)
        promote_soum_centres([already, namesake], {})
        self.assertEqual(namesake.kind, "village")

    def test_area_copy_follows_its_node(self):
        node = town("Номгон", soum="Номгон", rel=4, lat=42.84, lon=105.13)
        area = town("Номгон", soum="Номгон", rel=4, source=1, lat=42.86, lon=105.14)
        promote_soum_centres([node, area], {})
        self.assertEqual((node.kind, area.kind), ("town", "town"))

    def test_extra_alt_for_kharkhorin(self):
        c = town("Хархорин", kind="town", soum="Хархорин")
        c.aimag = "Өвөрхангай"
        add_extra_alt([c])
        self.assertEqual(c.alt, ["Хархорум", "Каракорум"])


class GraphV2Test(unittest.TestCase):
    def graph(self, lengths_m):
        """A path of len(lengths_m) edges along a parallel, written as one way per edge."""
        from tests.test_graph import make_ways

        lat = 47.0
        ways = []
        lon = 100.0
        for i, length in enumerate(lengths_m):
            nxt = lon + length / (111_320 * np.cos(np.radians(lat)))
            mid = (lon + nxt) / 2
            ways.append(([i * 10, i * 10 + 5, (i + 1) * 10], [(lon, lat), (mid, lat + 0.001 * (i % 2 * 2 - 1)), (nxt, lat)], TRUNK, P, 0, 1))
            lon = nxt
        raw = split_at_junctions(make_ways(ways))
        labels = connected_components(raw.n_nodes, raw.edge_a, raw.edge_b)
        return build_final_graph(raw, labels == 0, lambda lo, la, c: np.full(len(lo), 0.5), merge=False)

    def test_roundtrip_with_length_overflow(self):
        g = self.graph([70_000, 1_200, 65_000, 60_000])
        g.edge_len = np.array([70_000, 1_200, 65_535, 65_534], dtype=np.float32)
        buf = graphbin.encode(g)
        self.assertEqual(buf[4], 2)
        self.assertEqual(int.from_bytes(buf[36:40], "little"), 2)  # 70 km and exactly 65 535 m escape
        dec = validate.decode(buf)
        np.testing.assert_array_equal(dec.node_lat, g.node_lat_q)
        np.testing.assert_array_equal(dec.node_lon, g.node_lon_q)
        np.testing.assert_array_equal(dec.edge_a, g.edge_a)
        np.testing.assert_array_equal(dec.edge_b, g.edge_b)
        np.testing.assert_array_equal(dec.edge_len, np.round(g.edge_len))
        np.testing.assert_array_equal(dec.edge_geom, g.edge_geom)
        np.testing.assert_array_equal(dec.dlat, g.shape_dlat)
        np.testing.assert_array_equal(dec.dlon, g.shape_dlon)
        np.testing.assert_array_equal(dec.edge_flags, g.edge_flags)
        self.assertGreater(float(dec.edge_len.max()), 65_535)

    def test_corrupt_inputs_are_refused(self):
        buf = bytearray(graphbin.encode(self.graph([1_000, 2_000])))
        with self.assertRaises(validate.FormatError):
            validate.decode(bytes(buf[:-3]))
        bad = bytearray(buf)
        bad[4] = 1
        with self.assertRaises(validate.FormatError):
            validate.decode(bytes(bad))

    def test_segments_and_pass_distance(self):
        g = self.graph([5_000, 5_000])
        seg = polyline_segments(g)
        self.assertEqual(len(seg[0]), g.n_shape + g.n_edges)
        near = Candidate(id="n1", name="Ойрын даваа", kind="pass", lat=47.004, lon=100.03, source=0)
        far = Candidate(id="n2", name="Холын даваа", kind="pass", lat=47.05, lon=100.03, source=0)
        kept = drop_passes_off_road([near, far], seg, report := {})
        self.assertEqual([c.name for c in kept], ["Ойрын даваа"])
        self.assertEqual(report["passes_off_road_dropped"], 1)


if __name__ == "__main__":
    unittest.main()
