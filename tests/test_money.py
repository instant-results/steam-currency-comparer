import json
import unittest
from decimal import Decimal, ROUND_HALF_UP
from pathlib import Path

from steam_price_polisher.comparison import compare_game
from steam_price_polisher.configuration import REGION_CURRENCIES
from steam_price_polisher.models import ExchangeRate, StorePrice
from steam_price_polisher.job_runner import rates_to_baseline


def compare(home, other, amount, quote, baseline, expected):
    currency, foreign = REGION_CURRENCIES[home], REGION_CURRENCIES[other]
    rates = {currency: ExchangeRate(currency, baseline, None),
             foreign: ExchangeRate(foreign, quote, None)}
    return compare_game("1", "Game", StorePrice(home, currency, expected),
                        [StorePrice(other, foreign, amount)], rates_to_baseline(rates, currency))


class DisplayedPriceTests(unittest.TestCase):
    def test_shared_conversion_boundaries(self):
        for case in json.loads(Path(__file__).with_name("money_cases.json").read_text()):
            with self.subTest(**case):
                result = compare(**case)
                self.assertEqual(result.cheapest_alternative.amount_in_home, case["expected"])
                self.assertEqual(result.cheapest_alternative.original_amount, case["amount"])
                self.assertTrue(result.is_fair)
                self.assertEqual((result.savings, result.overpayment), (0, 0))

    def test_all_directed_pairs_against_independent_decimal_calculation(self):
        for home, currency in REGION_CURRENCIES.items():
            digits = 0 if currency in {"CLP", "JPY", "KRW", "VND"} else 3 if currency == "KWD" else 2
            for other in REGION_CURRENCIES:
                if home == other:
                    continue
                with self.subTest(home=home, other=other):
                    source = Decimal("1") if other == "pl" else Decimal("3.7425")
                    target = Decimal("1") if home == "pl" else Decimal("4.1367")
                    expected = (Decimal("19.99") * source / target).quantize(
                        Decimal(1).scaleb(-digits), rounding=ROUND_HALF_UP)
                    result = compare(home, other, 19.99, float(source), float(target), float(expected))
                    self.assertEqual(result.cheapest_alternative.amount_in_home, float(expected))
                    self.assertTrue(result.is_fair)

    def test_first_displayed_minimum_wins_and_deltas_have_no_float_residue(self):
        result = compare_game("1", "Game", StorePrice("pl", "PLN", 1.02),
                              [StorePrice("us", "USD", 1), StorePrice("de", "EUR", 1)],
                              {"USD": 1.014, "EUR": 1.006})
        self.assertEqual(result.cheapest_alternative.region, "us")
        self.assertFalse(result.is_fair)
        self.assertEqual(result.overpayment, 0.01)

    def test_whole_unit_baseline_is_rounded_without_changing_original(self):
        original = StorePrice("jp", "JPY", 100.49)
        result = compare_game("1", "Game", original, [StorePrice("us", "USD", 1)], {"USD": 100.01})
        self.assertTrue(result.is_fair)
        self.assertEqual(result.home_price.amount, 100)
        self.assertEqual(original.amount, 100.49)
