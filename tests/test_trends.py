"""Syntetické denní odhady a výpadky bez přístupu do HA."""

import unittest

from test_meter_check import point

from custom_components.mnd_tariff_accounting.core.trends import (
    DataError,
    check_intervals,
    daily_point,
    timeline,
    validate_days,
)


class TrendTest(unittest.TestCase):
    def test_daily(self):
        billing = {
            "today": "2026-03-29",
            "from": "2026-01-01",
            "to": "2027-01-01",
            "forecast_balance_czk": "0",
        }
        own = {"balance_czk": "10", "forecast_cost_czk": "30", "expected_payments_czk": "40"}
        row = daily_point({"billing": billing, "own_billing": own}, "2026-03-29T04:00:00Z")
        prev = {
            **row,
            "date": "2026-03-28",
            "at": "2026-03-28T04:00:00Z",
            "own": "0",
            "cost": "35",
            "payments": "35",
        }
        validate_days([prev, row])
        with self.assertRaises(DataError):
            validate_days([prev, prev])
        place = {"forecast_days": [prev, row]}
        result = timeline(place, row)
        self.assertEqual(len(result["days"]), 2)
        self.assertEqual(result["changes"], {"own": "10", "cost": "5", "payments": "5", "mnd": "0"})
        self.assertNotIn("changes", timeline(place, {**row, "date": "2026-04-02"}))
        self.assertNotIn("changes", timeline(place, {**row, "from": "2026-02-01"}))
        self.assertIsNone(daily_point({"billing": {**billing, "status": "confirmed"}}, None))

    def test_intervals(self):
        checks = [
            point(str(i), f"2026-03-2{i}T12:00:00Z", count, i)
            for i, count in enumerate([10, 110, 0])
        ]
        rows = check_intervals({"meter_checks": checks}, "Europe/Prague")
        self.assertEqual(rows[0]["reason"], "meter_check_reset")
        self.assertEqual(float(rows[1]["difference_m3"]), 0)
