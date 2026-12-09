"""Camps, lakes on their shore and places the app cannot route to (review round 4)."""

import collections
import unittest

import numpy as np
from shapely.geometry import Point, Polygon

from zamch_data.osm_read import Feature
from zamch_data.places import Candidate, camp_verdict, collect_candidates, drop_unreachable, place_name, reach_lakes


def camp(name, **tags):
    return camp_verdict({"tourism": "camp_site", **tags}, name)


class CampTest(unittest.TestCase):
    def test_tourist_camps_are_kept(self):
        for name in ("Анжа эко бааз", "Дөл жуулчны бааз", "Болор камп", "Хатгал Кэмп", "Бугат амралт", "Гүн Галуут ЖБ", "Памук ресорт", "Үндсэн отог", "Талбиун гэр бааз", "Буйр Гэр Бүлийн амралт"):
            self.assertIsNone(camp(name), name)
        self.assertIsNone(camp("Наранзангилаа", internet_access="wlan"))
        self.assertIsNone(camp("Гав хад", phone="+97699946363"))

    def test_households_seasonal_camps_and_notes_are_left_out(self):
        for name in (
            "Бааяа ахын өвөлжөө",
            "Жаран Пүрэвээ өвөлжөө",
            "Лхагва ахын зуслан",
            "Лхагва Ах",
            "Батаагийнх",
            "Хөдөө гэр",
            "Сайн эрсийн гэр",
            "Айл баянгийн уурхай",
            "Ар сүүжийн худаг",
            "Баян Өнжүүл рүү салдаг",
            "Хагийн хар нуурын замд",
            "Хөвсгөл аймаг Батуука",
            "Оюу толгой кэймп",
            "Мондулаан Трейд кемп",
        ):
            self.assertIsNotNone(camp(name, phone="99112233"), name)
        self.assertIsNotNone(camp("Батболд"))  # nothing says it takes visitors
        self.assertIsNotNone(camp("Жуулчны бааз"))  # no name of its own
        self.assertIsNotNone(camp_verdict({"tourism": "alpine_hut"}, "Бага богд отог"))

    def test_a_spring_is_a_sight(self):
        self.assertEqual(camp("Ононгийн халуун рашаан"), "sight")
        country = Polygon([(100, 40), (110, 40), (110, 50), (100, 50)])
        feats = [
            Feature("n", 1, {"tourism": "camp_site", "name": "Ононгийн халуун рашаан"}, Point(108, 48)),
            Feature("n", 2, {"tourism": "camp_site", "name": "Бооёоо ахын өвөлжөө"}, Point(106, 47)),
        ]
        drops = collections.Counter()
        report = {}
        out = collect_candidates(feats, country, drops, report)
        self.assertEqual([(c.name, c.kind) for c in out], [("Ононгийн халуун рашаан", "sight")])
        self.assertEqual(drops["camp: a household or a seasonal camp"], 1)
        self.assertEqual(len(report["camps_dropped"]), 1)


def place(name, kind, lat, lon, aimag="Хөвсгөл", cid=None):
    c = Candidate(id=cid or f"n{abs(hash((name, lat, lon))) % 10**9}", name=name, kind=kind, lon=lon, lat=lat, source=0)
    c.aimag = aimag
    return c


class LakeTest(unittest.TestCase):
    def setUp(self):
        # A lake 0.2° wide and 1° long; a town at each end, and the aimag centre to the south.
        self.lake = place("Тест нуур", "lake", 51.0, 100.5)
        self.lake.shore = Polygon([(100.4, 50.5), (100.6, 50.5), (100.6, 51.5), (100.4, 51.5)])
        self.south = place("Өмнөд", "town", 50.49, 100.5)
        self.north = place("Хойд", "town", 51.51, 100.5)
        self.centre = place("Төв", "aimag", 49.6, 100.2)

    def test_lake_goes_to_the_shore_by_the_settlement_nearer_its_aimag_centre(self):
        node_lat = np.array([50.48, 51.52, 51.0])
        node_lon = np.array([100.5, 100.5, 100.62])
        report = {}
        moved = reach_lakes([self.lake, self.south, self.north, self.centre], node_lat, node_lon, report)
        self.assertEqual(moved, [self.lake])
        self.assertAlmostEqual(self.lake.lat, 50.5, places=4)
        self.assertEqual(self.lake.node, 0)
        self.assertLess(self.lake.snap_m, 2500)
        self.assertIn("shore at Өмнөд", report["lakes_on_their_shore"][0])

    def test_lake_without_a_settlement_goes_to_the_shore_nearest_a_road(self):
        node_lat = np.array([51.0, 49.0])
        node_lon = np.array([100.63, 100.0])
        reach_lakes([self.lake], node_lat, node_lon, report := {})
        self.assertAlmostEqual(self.lake.lon, 100.6, places=4)
        self.assertEqual(self.lake.node, 0)
        self.assertLess(self.lake.snap_m, 3000)
        self.assertIn("shore nearest a road", report["lakes_on_their_shore"][0])

    def test_places_beyond_25_km_from_a_road_are_left_out(self):
        near = place("Ойр", "camp", 47.0, 106.0)
        near.snap_m = 24_000
        far = place("Хол", "camp", 47.0, 107.0)
        far.snap_m = 26_000
        report = {}
        self.assertEqual(drop_unreachable([near, far], report), [near])
        self.assertEqual(len(report["dropped_far_from_road"]), 1)


class NameTest(unittest.TestCase):
    def test_names_fixed_or_dropped_by_hand(self):
        self.assertEqual(place_name({"name": "Нижний Мукэй"}, "lake", "w61561596"), (None, []))
        self.assertEqual(place_name({"name": "Цагаан Хужиртыйн даваа"}, "pass", "n4884768315")[0], "Цагаан Хужиртын даваа")
        # Only that object: the same name elsewhere goes through the usual rules.
        self.assertEqual(place_name({"name": "Цагаан Хужиртыйн даваа"}, "pass", "n1")[0], "Цагаан Хужиртыйн даваа")


if __name__ == "__main__":
    unittest.main()
