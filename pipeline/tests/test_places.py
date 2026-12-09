import collections
import unittest

from shapely.geometry import Point, Polygon

from zamch_data.osm_read import Feature
from zamch_data.places import Candidate, collect_candidates, dedupe, display_name, parse_ele, settlement_name


def cand(name, kind, lat, lon, source=0, alt=None):
    return Candidate(id=f"n{abs(hash((name, lat, lon))) % 10**9}", name=name, kind=kind, lon=lon, lat=lat, source=source, alt=alt or [])


class PlacesTest(unittest.TestCase):
    def test_display_name(self):
        self.assertEqual(display_name({"name": "Галуут ᠭᠠᠯᠠᠭᠲᠤ"}), "Галуут")
        self.assertEqual(display_name({"name": "Сөгнөгөрийн Амралт - Segnegeriin amralt"}), "Сөгнөгөрийн Амралт")
        self.assertEqual(display_name({"name": "Хатгал (Khatgal)"}), "Хатгал")
        self.assertIsNone(display_name({"name": "Dulguun"}))
        self.assertIsNone(display_name({"name": "宝格达乌拉总场 ᠪᠣᠭᠯ ᠠᠭᠤᠯᠠ"}))
        self.assertEqual(display_name({"name": "Bayankhangai", "name:mn": "Эрдэнэ"}), "Эрдэнэ")

    def test_settlement_name(self):
        self.assertEqual(settlement_name("Хөлөнбуйр сум"), "Хөлөнбуйр")
        self.assertEqual(settlement_name("Багануур дүүрэг"), "Багануур")
        self.assertEqual(settlement_name("Ялалт баг"), "Ялалт баг")

    def test_ele(self):
        self.assertEqual(parse_ele("2110.1m"), 2110)
        self.assertEqual(parse_ele("1 849"), 1)  # first number only; OSM ele has no thousands separators
        self.assertEqual(parse_ele("1849,6"), 1850)
        self.assertIsNone(parse_ele("high"))
        self.assertIsNone(parse_ele("99999"))

    def test_dedupe_same_family_within_5km(self):
        node = cand("Галуут", "town", 46.70, 100.13, source=0, alt=["Galuut"])
        area = cand("Галуут", "town", 46.71, 100.13, source=1, alt=["Галуутын төв"])
        far = cand("Галуут", "village", 47.50, 101.00)
        lake = cand("Галуут", "lake", 46.70, 100.14)
        report = {}
        out = dedupe([area, node, far, lake], report)
        self.assertEqual(report["deduplicated"], 1)
        kept = {(c.kind, c.source) for c in out}
        self.assertEqual(kept, {("town", 0), ("village", 0), ("lake", 0)})
        town = next(c for c in out if c.kind == "town")
        self.assertIn("Галуутын төв", town.alt)

    def test_dedupe_area_centre_in_same_soum(self):
        # Түнэл, Хөвсгөл: the place polygon's centre is 6.4 km from the village node.
        node = cand("Түнэл", "town", 49.86156, 100.62668, source=0)
        area = cand("Түнэл", "town", 49.82878, 100.69958, source=2)
        other_soum = cand("Түнэл", "town", 49.80, 100.70, source=2)
        for c in (node, area):
            c.aimag, c.soum = "Хөвсгөл", "Түнэл"
        other_soum.aimag, other_soum.soum = "Хөвсгөл", "Тариалан"
        report = {}
        out = dedupe([area, node, other_soum], report)
        self.assertEqual(report["deduplicated"], 1)
        self.assertEqual({(c.source, c.soum) for c in out}, {(0, "Түнэл"), (2, "Тариалан")})

    def test_collect_filters_country_and_names(self):
        country = Polygon([(100, 40), (110, 40), (110, 50), (100, 50)])
        lake_poly = Polygon([(101, 45), (101.03, 45), (101.03, 45.03), (101, 45.03)])  # ~7 km²
        pond = Polygon([(102, 45), (102.001, 45), (102.001, 45.001), (102, 45.001)])
        feats = [
            Feature("n", 1, {"place": "town", "name": "Хужирт ᠬᠤᠵᠢᠷᠲᠤ"}, Point(102.5, 46.8)),
            Feature("n", 2, {"place": "town", "name": "Kosh-Agach"}, Point(102.5, 46.8)),
            Feature("n", 3, {"place": "village", "name": "Тест"}, Point(99, 46)),
            Feature("w", 4, {"natural": "water", "name": "Тест нуур"}, lake_poly),
            Feature("w", 5, {"natural": "water", "name": "Цөөрөм"}, pond),
            Feature("n", 6, {"tourism": "camp_site", "name": "гуанз"}, Point(103, 47)),
            Feature("n", 7, {"tourism": "camp_site", "name": "Хустай бааз"}, Point(103, 47)),
            Feature("n", 8, {"mountain_pass": "yes"}, Point(103, 47)),
        ]
        drops = collections.Counter()
        out = collect_candidates(feats, country, drops)
        self.assertEqual([(c.id, c.name, c.kind) for c in out], [("n1", "Хужирт", "town"), ("w4", "Тест нуур", "lake"), ("n7", "Хустай бааз", "camp")])
        self.assertEqual(drops["settlement: outside Mongolia"], 1)
        self.assertEqual(drops["settlement: no Cyrillic name"], 1)
        self.assertEqual(drops["camp: lowercase note, not a name"], 1)


if __name__ == "__main__":
    unittest.main()
