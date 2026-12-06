import unittest

from zamch_data.names import alt_names, clean, fold, has_traditional, is_cyrillic_text, latin_name, pick_name, strip_admin_words
from zamch_data.roads import (
    ONEWAY_BACKWARD,
    ONEWAY_FORWARD,
    ONEWAY_NONE,
    ROAD_CLASS,
    SURFACE_PAVED,
    SURFACE_UNKNOWN,
    SURFACE_UNPAVED,
    car_allowed,
    classify_oneway,
    classify_surface,
    classify_way,
    road_name,
)


class NamesTest(unittest.TestCase):
    def test_strips_traditional_script(self):
        self.assertEqual(clean("Галуут ᠭᠠᠯᠠᠭᠲᠤ"), "Галуут")
        self.assertEqual(clean("Шарынгол ᠱᠠᠷ᠎ᠠ ᠶᠢᠨ ᠭᠣᠣᠯ"), "Шарынгол")
        self.assertEqual(clean("1-р хороолол ᠑ ᠳᠦᠭᠡᠷ"), "1-р хороолол")
        self.assertEqual(clean("Хатгал (ᠬᠠᠳᠭᠠᠯ)"), "Хатгал")
        self.assertEqual(clean("  Баян   Өлгий  "), "Баян Өлгий")
        self.assertEqual(clean("ᠬᠠᠳᠭᠠᠯ"), "")
        self.assertFalse(has_traditional(clean("Улаанбаатар ᠤᠯᠠᠭᠠᠨ ᠪᠠᠭᠠᠲᠤᠷ")))

    def test_prefers_cyrillic_name_mn(self):
        self.assertEqual(pick_name({"name": "Улан-Батор", "name:mn": "Улаанбаатар"}), "Улаанбаатар")
        # Real case: Сайншанд has name:mn="»".
        self.assertEqual(pick_name({"name": "Сайншанд ᠰᠠᠶᠢᠨᠱᠠᠩᠳᠠ", "name:mn": "»"}), "Сайншанд")
        self.assertEqual(pick_name({"name": "Төв ᠲᠥᠪ", "name:mn": "Töv"}), "Төв")
        self.assertEqual(pick_name({"name": "A;B"}), "A")
        self.assertIsNone(pick_name({}))

    def test_cyrillic_detection(self):
        self.assertTrue(is_cyrillic_text("Өвөрхангай"))
        self.assertTrue(is_cyrillic_text("10 мянгат"))
        self.assertFalse(is_cyrillic_text("Khovd"))
        self.assertFalse(is_cyrillic_text("Хатгал / Khatgal"))
        self.assertFalse(is_cyrillic_text("123"))

    def test_admin_words(self):
        self.assertEqual(strip_admin_words("Өвөрхангай аймаг"), "Өвөрхангай")
        self.assertEqual(strip_admin_words("Хужирт сум"), "Хужирт")
        self.assertEqual(strip_admin_words("Баянзүрх дүүрэг"), "Баянзүрх")
        self.assertEqual(strip_admin_words("Сүмбэр"), "Сүмбэр")

    def test_latin_and_alt(self):
        self.assertEqual(latin_name({"name:en": "Arvaikheer"}), "Arvaikheer")
        self.assertIsNone(latin_name({"name:en": "Арвайхээр"}))
        tags = {"old_name": "Өндөрхаан;Чингис хот", "alt_name": "Ondorkhaan", "short_name": "Өндөрхаан"}
        self.assertEqual(alt_names(tags, "Чингис хот"), ["Өндөрхаан"])

    def test_fold(self):
        self.assertEqual(fold("Шарын гол"), fold("Шарынгол"))
        self.assertEqual(fold("Баян-Өлгий"), fold("баян өлгий"))


class RoadsTest(unittest.TestCase):
    def test_surface(self):
        self.assertEqual(classify_surface("asphalt"), SURFACE_PAVED)
        self.assertEqual(classify_surface("concrete:plates"), SURFACE_PAVED)
        self.assertEqual(classify_surface("ground"), SURFACE_UNPAVED)
        self.assertEqual(classify_surface("unpaved,_dirt"), SURFACE_UNPAVED)
        self.assertEqual(classify_surface("dirt/sand"), SURFACE_UNPAVED)
        self.assertEqual(classify_surface("asphalt;gravel"), SURFACE_UNKNOWN)
        self.assertEqual(classify_surface("wood"), SURFACE_UNKNOWN)
        self.assertEqual(classify_surface(None), SURFACE_UNKNOWN)

    def test_access_precedence(self):
        self.assertTrue(car_allowed({}))
        self.assertFalse(car_allowed({"access": "private"}))
        self.assertTrue(car_allowed({"access": "private", "motor_vehicle": "yes"}))
        self.assertTrue(car_allowed({"access": "no", "motorcar": "yes"}))
        self.assertFalse(car_allowed({"motor_vehicle": "no"}))
        self.assertTrue(car_allowed({"motor_vehicle": "no", "motorcar": "yes"}))
        self.assertTrue(car_allowed({"access": "destination"}))

    def test_oneway(self):
        self.assertEqual(classify_oneway({"oneway": "yes"}, "primary"), ONEWAY_FORWARD)
        self.assertEqual(classify_oneway({"oneway": "-1"}, "primary"), ONEWAY_BACKWARD)
        self.assertEqual(classify_oneway({"junction": "roundabout"}, "primary"), ONEWAY_FORWARD)
        self.assertEqual(classify_oneway({"junction": "roundabout", "oneway": "no"}, "primary"), ONEWAY_NONE)
        self.assertEqual(classify_oneway({}, "motorway"), ONEWAY_FORWARD)
        self.assertEqual(
            classify_oneway({"oneway": "reversible", "oneway:conditional": "yes @ (06:00-23:00); -1 @ (23:01-05:59)"}, "primary"),
            ONEWAY_FORWARD,
        )
        self.assertEqual(classify_oneway({"oneway": "reversible"}, "primary"), ONEWAY_NONE)

    def test_name_or_ref(self):
        self.assertEqual(road_name({"name": "УБ - Дархан", "ref": "A0401"}), "УБ - Дархан")
        self.assertEqual(road_name({"name": "Old G0501 Road", "ref": "A0501"}), "A0501")
        self.assertEqual(road_name({"name": "Tariat-Jargalant"}), "Tariat-Jargalant")
        self.assertEqual(road_name({"ref": "A0501;A0601"}), "A0501")
        self.assertIsNone(road_name({}))

    def test_classify_way(self):
        attrs, reason = classify_way({"highway": "trunk_link", "surface": "asphalt", "oneway": "yes"})
        self.assertIsNone(reason)
        self.assertEqual(attrs.road_class, ROAD_CLASS["trunk"])
        self.assertEqual(attrs.surface, SURFACE_PAVED)
        self.assertEqual(attrs.oneway, ONEWAY_FORWARD)
        self.assertEqual(classify_way({"highway": "footway"}), (None, None))
        self.assertEqual(classify_way({"highway": "service", "service": "parking_aisle"})[1], "service")
        self.assertEqual(classify_way({"highway": "residential", "area": "yes"})[1], "area")
        self.assertEqual(classify_way({"highway": "track", "motor_vehicle": "no"})[1], "access")
        self.assertEqual(classify_way({"highway": "primary", "construction": "primary"})[1], "construction")
        self.assertIsNone(classify_way({"highway": "primary", "construction": "tertiary"})[1])
        self.assertEqual(classify_way({"highway": "track", "smoothness": "impassable"})[1], "impassable")


if __name__ == "__main__":
    unittest.main()
