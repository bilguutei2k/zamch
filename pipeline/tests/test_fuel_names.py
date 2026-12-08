import unittest

from zamch_data.fuel_names import find_brands, normalize_station, plain_name


def norm(**tags):
    r = normalize_station(tags)
    return r["name"], r["brand"]


class FuelNamesTest(unittest.TestCase):
    def test_brand_aliases_from_the_review(self):
        # design-phone-2, copy-8, qa-11, truth-14
        self.assertEqual(norm(name="Shunhlai Inc"), ("Шунхлай", "Шунхлай"))
        self.assertEqual(norm(name="Petrovis Inc"), ("Петровис", "Петровис"))
        self.assertEqual(norm(name='"Шунхлай" шатахуун түгээх газар'), ("Шунхлай", "Шунхлай"))
        self.assertEqual(norm(name="Сод монгол"), ("Сод Монгол", "Сод Монгол"))
        self.assertEqual(norm(name="Сод Монгол Групп ШТС"), ("Сод Монгол", "Сод Монгол"))
        self.assertEqual(norm(name="МТШ"), ("Магнай трейд", "Магнай трейд"))
        self.assertEqual(norm(name="МТ ШТС"), ("Магнай трейд", "Магнай трейд"))
        self.assertEqual(norm(name="MT - petroleum station"), ("Магнай трейд", "Магнай трейд"))
        self.assertEqual(norm(name="Just Oil"), ("Жаст ойл", "Жаст ойл"))
        self.assertEqual(norm(name="Tes"), ("ТЭС петролиум", "ТЭС петролиум"))
        self.assertEqual(norm(name="ТЭС Петролеум ШТС"), ("ТЭС петролиум", "ТЭС петролиум"))
        self.assertEqual(norm(name="Тэс-петролиум"), ("ТЭС петролиум", "ТЭС петролиум"))
        self.assertEqual(norm(name="ШТС МОНСУЛЬ"), ("Монсуль", "Монсуль"))
        self.assertEqual(norm(name="shunkhlai shts"), ("Шунхлай", "Шунхлай"))

    def test_homoglyphs_typos_and_branch_numbers(self):
        self.assertEqual(norm(name="Петровиc"), ("Петровис", "Петровис"))  # Latin c
        self.assertEqual(norm(name="MТ"), ("Магнай трейд", "Магнай трейд"))  # Latin M, Cyrillic Т
        self.assertEqual(norm(brand="Cод монголгрупп"), (None, "Сод Монгол"))  # Latin C
        self.assertEqual(norm(name="Петровес"), ("Петровис", "Петровис"))
        self.assertEqual(norm(name="Петровис ШТС 2"), ("Петровис", "Петровис"))
        self.assertEqual(norm(name="Жаст Ойл ШТС1"), ("Жаст ойл", "Жаст ойл"))
        self.assertEqual(norm(name="Сод Монгол ШТС - Хайлааст"), ("Сод Монгол", "Сод Монгол"))
        self.assertEqual(norm(name="ШТС2 /Нутгийн буян ХХК/"), ("Нутгийн буян", None))

    def test_generic_and_junk_names_dropped(self):
        for name in ("ШТС", "штс3", "Шатахуун түгээх станц", "Бензин клонк", "Хувийн ШТС", "Petrol", "Fuel",
                     "Independent Fuel Station", "Open - 2026", "ONA [2026] Visa Card", "76", "ТЗС", "Хулж баг"):
            self.assertEqual(norm(name=name), (None, None), name)

    def test_latin_without_known_cyrillic_form_dropped(self):
        self.assertEqual(norm(name="Xorc"), (None, None))
        self.assertEqual(norm(name="Nes-Oil"), (None, None))
        self.assertEqual(norm(name="Baishint oil"), (None, None))

    def test_plain_names_kept_and_cased(self):
        self.assertEqual(norm(name="Бадрал ШТС"), ("Бадрал", None))
        self.assertEqual(norm(name="ЕНТҮМ ШТС"), ("Ентүм", None))
        self.assertEqual(norm(name="нэмэн"), ("Нэмэн", None))
        self.assertEqual(plain_name("Шивээт Хужирт ХХК"), "Шивээт Хужирт")

    def test_brand_from_other_tags_and_wrong_brand_tags(self):
        self.assertEqual(norm(name="ШТС", operator="Петровис"), (None, "Петровис"))
        self.assertEqual(norm(name="Сод Монгол ШТС", brand="Petrom"), ("Сод Монгол", "Сод Монгол"))
        self.assertEqual(norm(name="ШТС", brand="Petrom"), (None, None))
        self.assertEqual(norm(name="Тес", brand="Роснефть"), ("ТЭС петролиум", "ТЭС петролиум"))
        self.assertEqual(norm(name="Mobil", brand="Mobil"), (None, None))
        # name:mn wins over name
        self.assertEqual(norm(**{"name": "Shonhlai", "name:mn": "Шунхлай ШТС"}), ("Шунхлай", "Шунхлай"))

    def test_co_branded_takes_the_first(self):
        self.assertEqual([b for b, _ in find_brands("НИК-ПЕТРОВИС ШТС")], ["НИК", "Петровис"])
        self.assertEqual(norm(name="Nic, Petrovis"), ("НИК", "НИК"))

    def test_autogas_only(self):
        r = normalize_station({"name": "Дашваанжил АХЦС", "brand": "Petrom", "fuel:octane_92": "yes"})
        self.assertTrue(r["lpg_only"])
        self.assertTrue(normalize_station({"name": "Юни Газ"})["lpg_only"])
        self.assertTrue(normalize_station({"name": "Risjan - Автогаз"})["lpg_only"])
        self.assertFalse(normalize_station({"name": "Петровис ШТС", "fuel:lpg": "yes"})["lpg_only"])
        self.assertFalse(normalize_station({"name": "ШТС"})["lpg_only"])

    def test_closed(self):
        self.assertTrue(normalize_station({"brand": "Расул", "description": "geschlossen"})["closed"])
        self.assertFalse(normalize_station({"name": "Петровис", "opening_hours": "24/7"})["closed"])

    def test_no_ascii_quotes_or_shts_in_output(self):
        for tags in ({"name": '"Шунхлай" шатахуун түгээх газар'}, {"name": "«Бадрал» ШТС"}, {"name": "Сод Монгол ШТС 2"}):
            name, brand = norm(**tags)
            for v in (name, brand):
                if v:
                    self.assertNotIn('"', v)
                    self.assertNotIn("ШТС", v)
                    self.assertNotIn("«", v)


if __name__ == "__main__":
    unittest.main()
