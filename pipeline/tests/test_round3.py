"""Destinations (airports, protected areas, sights) and UB quarters from cited names (review round 3)."""

import unittest

import shapely

from zamch_data.osm_read import Feature, is_destination
from zamch_data.places import (
    airport_name,
    feature_kind,
    is_sight,
    looks_russian,
    lower_last_term,
    lower_park_category,
    SIGHT_TERMS,
    ub_quarters,
)
from zamch_data.quarters import QUARTERS


def feature(tags, osm_type="n", osm_id=1, geom=None):
    return Feature(osm_type, osm_id, tags, geom if geom is not None else shapely.Point(106.9, 47.9))


class AirportTest(unittest.TestCase):
    def test_names_end_with_nisekh_buudal_once(self):
        self.assertEqual(airport_name("Чингис хаан олон улсын нисэх буудал"), "Чингис хаан олон улсын нисэх буудал")
        self.assertEqual(airport_name("Мөрөн Нисэх Буудал"), "Мөрөн нисэх буудал")
        self.assertEqual(airport_name("Эрдэнэт нисэх онгоцны буудал"), "Эрдэнэт нисэх буудал")
        self.assertEqual(airport_name("Хатгал"), "Хатгал нисэх буудал")

    def test_a_name_that_is_only_the_generic_words_is_no_name(self):
        self.assertIsNone(airport_name("Нисэх онгоцны буудал"))
        self.assertIsNone(airport_name("Онгоцны буудал"))

    def test_military_airfields_are_left_out(self):
        civil = feature({"aeroway": "aerodrome", "name": "Мөрөн нисэх буудал", "iata": "MXV"})
        military = feature({"aeroway": "aerodrome", "name": "Нисэх буудал", "military": "airfield"})
        self.assertTrue(is_destination(civil.tags))
        self.assertEqual(feature_kind(civil), "airport")
        self.assertIsNone(feature_kind(military))


class NamesTest(unittest.TestCase):
    def test_russian_names_are_recognised(self):
        self.assertTrue(looks_russian("Аэропорт Ховд"))
        self.assertTrue(looks_russian("Озеро Хубсугул"))
        self.assertFalse(looks_russian("Хонгорын элс"))
        self.assertFalse(looks_russian("Хустай"))

    def test_generic_last_words_are_written_lower_case(self):
        self.assertEqual(lower_last_term("Ёлын Ам", SIGHT_TERMS), "Ёлын ам")
        self.assertEqual(lower_last_term("Хонгорын Элс", SIGHT_TERMS), "Хонгорын элс")
        self.assertEqual(lower_last_term("Баянзаг", SIGHT_TERMS), "Баянзаг")
        self.assertEqual(
            lower_park_category("Хустайн нуруу Байгалийн Цогцолборт Газар"),
            "Хустайн нуруу байгалийн цогцолборт газар",
        )


class SightTest(unittest.TestCase):
    def test_a_sight_needs_a_wiki_link_unless_it_is_a_landform_people_visit(self):
        self.assertTrue(is_sight(feature({"tourism": "attraction", "name": "Цонжин болдог", "wikidata": "Q1"})))
        self.assertFalse(is_sight(feature({"tourism": "attraction", "name": "Хашаа"})))
        self.assertTrue(is_sight(feature({"natural": "sand", "name": "Хонгорын элс"})))
        self.assertFalse(is_sight(feature({"tourism": "museum", "name": "Музей", "wikidata": "Q2"})))
        self.assertFalse(is_sight(feature({"natural": "water", "name": "Нуур", "wikidata": "Q3"})))


class QuartersTest(unittest.TestCase):
    def evidence(self, shift_deg=0.0, rename=None):
        ev = {}
        for q in QUARTERS:
            for i, n in enumerate(q.nodes):
                name = f"{q.token} автобусны буудал" if q.token else q.name
                ev[n] = (rename if rename and q is QUARTERS[0] and i == 0 else name, 106.9 + (shift_deg if i else 0.0), 47.9)
        return ev

    def test_every_quarter_whose_cited_names_agree_is_placed(self):
        report = {}
        got = ub_quarters(self.evidence(), report)
        self.assertEqual([c.name for c in got], [q.name for q in QUARTERS])
        self.assertTrue(all(c.kind == "district" for c in got))
        self.assertEqual(report["ub_quarters_left_out"], [])

    def test_a_renamed_or_scattered_citation_drops_the_quarter(self):
        report = {}
        got = ub_quarters(self.evidence(rename="Дэлгүүр"), report)
        self.assertNotIn(QUARTERS[0].name, [c.name for c in got])
        self.assertTrue(report["ub_quarters_left_out"][0].startswith(QUARTERS[0].name))
        report = {}
        got = ub_quarters(self.evidence(shift_deg=0.1), report)
        multi = [q.name for q in QUARTERS if len(q.nodes) > 1]
        self.assertTrue(all(name not in [c.name for c in got] for name in multi))


if __name__ == "__main__":
    unittest.main()
