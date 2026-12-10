"""Kontrola dvou syntetických odečtů, bez dat z provozního HA."""

import unittest
from decimal import Decimal

from custom_components.mnd_tariff_accounting.core.common import DataError, instant
from custom_components.mnd_tariff_accounting.core.meter_check import (
    meter_check_summary,
    pair_counter,
    validate_check,
)

AT = "2026-03-28T15:00:00+01:00"
FACTOR = Decimal("0.01")


def report(at, value):
    return {"at": at, "value": value, "unit": "pulse", "state_class": "total_increasing"}


def point(key, at, counter, physical):
    return {
        "id": key,
        "place": "test",
        "at": at,
        "report_at": at,
        "counter": counter,
        "physical": physical,
        "unit": "pulse",
        "factor": FACTOR,
        "quality": "exact",
        "meter": "meter-a",
        "segment": "segment-a",
        "entity": "registry-a",
    }


class MeterCheckTest(unittest.TestCase):
    def test_exact_and_matching_surrounding_reports(self):
        readings = [
            report("2026-03-28T13:59:54Z", 1200),
            report("2026-03-28T14:00:09Z", 1200),
        ]
        result = pair_counter(readings, instant(AT), FACTOR)
        self.assertEqual(result["quality"], "bounded")
        self.assertEqual(result["confirmed_to"], instant(readings[1]["at"]))
        result = pair_counter([*readings, report(AT, 1200)], instant(AT), FACTOR)
        self.assertEqual(
            (result["quality"], result["counter"], result["factor"]), ("exact", 1200, FACTOR)
        )

    def test_unavailable_breaks_bracket_and_far_state_is_never_used(self):
        readings = [
            report("2026-03-28T13:59:55Z", 1200),
            report(AT, "unavailable"),
            report("2026-03-28T14:00:10Z", 1200),
        ]
        result = pair_counter(readings, instant(AT), FACTOR)
        self.assertEqual(result["quality"], "nearby")
        self.assertEqual(result["report_at"], instant(readings[0]["at"]))
        with self.assertRaisesRegex(DataError, "meter_check_report_missing"):
            pair_counter([report("2026-03-28T13:57:59Z", 1200)], instant(AT), FACTOR)

    def test_same_counter_delta_and_gap_over_local_dst_boundary(self):
        first = point("a", AT, 1200, 100)
        last = point("b", "2026-03-30T15:00:00+02:00", 2250, 110)
        validate_check(first, "test")
        validate_check(last, "test")
        place = {"meter_checks": [last, first]}
        result = meter_check_summary(place, "Europe/Prague")
        self.assertEqual(result["quality"], "approximate")
        self.assertEqual(result["full_days_missing"], 1)
        self.assertEqual(result["physical_m3"], Decimal("10"))
        self.assertEqual(result["ha_m3"], Decimal("10.50"))
        self.assertEqual(result["difference_m3"], Decimal("0.50"))
        self.assertEqual(result["difference_percent"], Decimal("5"))
        place["daily_profile"] = [
            {
                "date": "2026-03-29",
                "entity": "registry-a",
                "segment": "segment-a",
                "complete": True,
                "original_unit": "pulse",
                "volume_per_unit_m3": FACTOR,
            }
        ]
        self.assertEqual(meter_check_summary(place, "Europe/Prague")["quality"], "paired")

    def test_raw_reset_stops_comparison_even_if_endpoints_are_increasing(self):
        first = point("a", AT, 1200, 100)
        last = point("b", "2026-03-28T17:00:00+01:00", 2250, 110)
        samples = [
            {
                **report("2026-03-28T15:00:00Z", 200),
                "segment": first["segment"],
                "entity": first["entity"],
            }
        ]
        place = {"meter_checks": [first, last], "samples": samples}
        result = meter_check_summary(place, "Europe/Prague")
        self.assertEqual(result["reason"], "meter_check_reset")
        self.assertNotIn("ha_m3", result)

    def test_unmatched_sources_and_zero_physical_delta(self):
        first = point("a", AT, 1200, 100)
        last = point("b", "2026-03-28T17:00:00+01:00", 1250, 100)
        place = {"meter_checks": [first, last]}
        result = meter_check_summary(place, "Europe/Prague")
        self.assertEqual(result["difference_m3"], Decimal("0.50"))
        self.assertIsNone(result["difference_percent"])
        last["factor"] = Decimal("0.02")
        self.assertEqual(
            meter_check_summary(place, "Europe/Prague")["reason"], "meter_check_source_changed"
        )

    def test_legacy_place_without_checks_has_no_comparison(self):
        self.assertIsNone(meter_check_summary({}, "Europe/Prague"))
