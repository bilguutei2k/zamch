import unittest

import numpy as np
from shapely.geometry import MultiPolygon, Point, Polygon

from tests.test_graph import LAT, TRACK, TRUNK, make_ways
from zamch_data.builtup import FLAG_BUILTUP, FLAG_UB, NODE_RADIUS_M, BuiltUp, disc
from zamch_data.geom import haversine_m
from zamch_data.graph import build_final_graph, connected_components, edge_midpoints, split_at_junctions
from zamch_data.names import is_junk_name, tidy_name
from zamch_data.outline import polygon_rings, strokes
from zamch_data.roads import SURFACE_PAVED, SURFACE_UNPAVED


class TidyNameTest(unittest.TestCase):
    def test_homoglyphs_only_when_unambiguous(self):
        self.assertEqual(tidy_name("Туяa")[0], "Туяа")
        self.assertEqual(tidy_name("Дöрвöн Улирал")[0], "Дөрвөн Улирал")
        self.assertIsNone(tidy_name("Гyн Нуур")[0])  # y: у or ү
        self.assertIsNone(tidy_name("Цзнгyyн Хöвöö Camp")[0])

    def test_russian_and_soviet_forms(self):
        self.assertIsNone(tidy_name("озеро Дзун-Хол-Нур")[0])
        self.assertIsNone(tidy_name("65 лет победы при Халкин-Голе")[0])
        self.assertEqual(tidy_name("Байрмын-Даба"), ("Байрмын даваа", ["Байрмын-Даба"]))
        self.assertEqual(tidy_name("Бага-Нур"), ("Бага нуур", ["Бага-Нур"]))
        self.assertEqual(tidy_name("Их Хаг Нур"), ("Их Хаг нуур", ["Их Хаг Нур"]))
        self.assertEqual(tidy_name("Баян-Нур", generic_lower=False), ("Баян-Нур", []))
        self.assertEqual(tidy_name("Цумэрлэг-Дава")[0], "Цумэрлэг даваа")
        self.assertEqual(tidy_name("Дуутын даваө")[0], "Дуутын даваа")

    def test_case_and_suffixes(self):
        self.assertEqual(tidy_name("жанхайн даваа")[0], "Жанхайн даваа")
        self.assertEqual(tidy_name("ОНОНГИЙН ХАЛУУН РАШААН")[0], "Ононгийн халуун рашаан")
        self.assertEqual(tidy_name("Ачит Нуур")[0], "Ачит нуур")
        self.assertEqual(tidy_name("Баян Нуур", generic_lower=False)[0], "Баян Нуур")
        self.assertEqual(tidy_name("Ойгур /Согог"), ("Ойгур", ["Согог"]))
        self.assertEqual(tidy_name("Монгол голын даваа (4-10р сар)"), ("Монгол голын даваа", []))
        self.assertEqual(tidy_name("Хорьдолын даваа, 2238.0м")[0], "Хорьдолын даваа")
        self.assertEqual(tidy_name("1-р хороолол")[0], "1-р хороолол")

    def test_junk(self):
        self.assertTrue(is_junk_name("Элстэй манхантай гол Яг 2020"))
        self.assertTrue(is_junk_name("Сарьдагийн хийд-360жил"))
        self.assertFalse(is_junk_name("61-н гарам"))
        self.assertFalse(is_junk_name("Хантай 3-р багийн төв"))


class BuiltUpTest(unittest.TestCase):
    def test_disc_is_metric(self):
        d = disc(106.9, 47.9, 1000.0)
        for x, y in list(d.exterior.coords)[:-1]:
            self.assertAlmostEqual(float(haversine_m(47.9, 106.9, y, x)), 1000.0, delta=15.0)
        self.assertEqual(set(NODE_RADIUS_M), {"city", "town", "village", "hamlet"})

    def test_flags(self):
        town = Polygon([(106.0, 47.0), (106.1, 47.0), (106.1, 47.1), (106.0, 47.1)])
        ub_area = Polygon([(106.8, 47.8), (107.0, 47.8), (107.0, 48.0), (106.8, 48.0)])
        bu = BuiltUp(areas=[town, ub_area], sources=["place:town", "landuse:residential"], ub_urban=MultiPolygon([Polygon([(106.7, 47.7), (107.1, 47.7), (107.1, 48.1), (106.7, 48.1)])]))
        f = bu.flags(np.array([106.05, 106.9, 106.75, 105.0]), np.array([47.05, 47.9, 47.75, 47.0]))
        self.assertEqual(f.tolist(), [FLAG_BUILTUP, FLAG_BUILTUP | FLAG_UB, 0, 0])


class AreaFlagsInGraphTest(unittest.TestCase):
    def test_midpoints_and_merge_respects_flags(self):
        # One straight trunk 1-2-3-4 east; the piece 2-3 is "built-up" so 1-2, 2-3, 3-4 must not merge into one edge.
        ways = make_ways(
            [
                ([1, 2], [(106.90, LAT), (106.91, LAT)], TRUNK, SURFACE_PAVED, 0, 1),
                ([2, 3], [(106.91, LAT), (106.92, LAT)], TRUNK, SURFACE_PAVED, 0, 1),
                ([3, 4], [(106.92, LAT), (106.93, LAT)], TRUNK, SURFACE_PAVED, 0, 1),
            ]
        )
        raw = split_at_junctions(ways)
        lon, lat = edge_midpoints(raw)
        self.assertTrue(np.allclose(sorted(lon), [106.905, 106.915, 106.925]))
        self.assertTrue(np.allclose(lat, LAT))
        labels = connected_components(raw.n_nodes, raw.edge_a, raw.edge_b)
        tol = lambda lo, la, c: np.full(len(lo), 5.0)  # noqa: E731
        plain = build_final_graph(raw, labels == 0, tol)
        self.assertEqual(plain.n_edges, 1)
        area = np.where(np.isclose(lon, 106.915), FLAG_BUILTUP, 0).astype(np.uint8)
        g = build_final_graph(raw, labels == 0, tol, area_flags=area)
        self.assertEqual(g.n_edges, 3)
        self.assertEqual(sorted((g.edge_flags & FLAG_BUILTUP).tolist()), [0, 0, FLAG_BUILTUP])
        self.assertTrue(np.all((g.edge_flags & 3) == SURFACE_PAVED))

    def test_midpoint_of_a_bent_edge_is_halfway_along(self):
        ways = make_ways([([1, 2, 3], [(106.90, LAT), (106.90, LAT + 0.02), (106.91, LAT + 0.02)], TRACK, SURFACE_UNPAVED, 0, 0)])
        raw = split_at_junctions(ways)
        lon, lat = edge_midpoints(raw)
        total = haversine_m(LAT, 106.90, LAT + 0.02, 106.90) + haversine_m(LAT + 0.02, 106.90, LAT + 0.02, 106.91)
        along = haversine_m(LAT, 106.90, lat[0], lon[0]) if lon[0] == 106.90 else None
        self.assertIsNotNone(along)
        self.assertAlmostEqual(float(along), float(total) / 2, delta=1.0)


class OutlineTest(unittest.TestCase):
    def test_strokes_join_straight_through_junctions(self):
        # A cross: two straight roads (W-E and S-N) meeting at the origin, as four arms.
        L = 5000.0
        arms = [
            np.array([[-L, 0.0], [0.0, 0.0]]),
            np.array([[0.0, 0.0], [L, 0.0]]),
            np.array([[0.0, -L], [0.0, 0.0]]),
            np.array([[0.0, 0.0], [0.0, L]]),
        ]
        out = strokes(arms)
        self.assertEqual(len(out), 2)
        for s in out:
            self.assertEqual(len(s), 3)
            # straight: both ends on the same axis
            self.assertTrue(s[0][0] == s[-1][0] or s[0][1] == s[-1][1])

    def test_strokes_do_not_join_sharp_turns(self):
        a = np.array([[0.0, 0.0], [5000.0, 0.0]])
        b = np.array([[5000.0, 0.0], [0.0, 500.0]])  # turns back by ~174°
        self.assertEqual(len(strokes([a, b])), 2)

    def test_polygon_rings(self):
        sq = Polygon([(100.0, 45.0), (101.0, 45.0), (101.0, 46.0), (100.0, 46.0)], [[(100.4, 45.4), (100.6, 45.4), (100.6, 45.6), (100.4, 45.6)]])
        rings = polygon_rings(sq, 1000.0)
        self.assertEqual(len(rings), 2)
        for r in rings:
            self.assertEqual(r[0], r[-1])
            for x, y in r:
                self.assertEqual(round(x, 4), x)
                self.assertEqual(round(y, 4), y)
        tiny = Point(100.0, 45.0).buffer(0.001)
        self.assertEqual(polygon_rings(tiny, 1000.0), [])


if __name__ == "__main__":
    unittest.main()
