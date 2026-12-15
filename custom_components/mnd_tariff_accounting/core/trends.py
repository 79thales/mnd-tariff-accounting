"""Denní snímky výhledů pro jedno místo. Nemění účetní ani měřicí model."""

from .common import DataError, day, decimal, instant, period, wire
from .meter_check import meter_check_summary


def validate_days(rows):
    """Starší archiv bez snímků je platný. Neplatný čas či částka zastaví zápis."""
    if not isinstance(rows, list):
        raise DataError("invalid_forecast_days")
    keys = set()
    for row in rows:
        if not isinstance(row, dict):
            raise DataError("invalid_forecast_day")
        start, end = period(row.get("from"), row.get("to"))
        date = day(row.get("date"))
        instant(row.get("at"))
        key = start, end, date
        if key in keys or not start <= date <= end:
            raise DataError("invalid_forecast_day")
        keys.add(key)
        for field in ("own", "mnd", "cost", "payments"):
            decimal(row.get(field), optional=True)


def daily_point(result, now):
    """Zachytí výhledy v Kč pro aktivní období. Fakturu nikdy nevydává za odhad."""
    b, own = result.get("billing", {}), result.get("own_billing", {})
    if not b.get("today") or b.get("confirmed_invoice") or b.get("status") == "confirmed":
        return None
    if not b["from"] <= b["today"] <= b["to"]:
        return None
    if own.get("balance_czk") is None and b.get("forecast_balance_czk") is None:
        return None
    return wire(
        {
            "from": b["from"],
            "to": b["to"],
            "date": b["today"],
            "at": now,
            "own": own.get("balance_czk"),
            "mnd": b.get("forecast_balance_czk"),
            "cost": own.get("forecast_cost_czk"),
            "payments": own.get("expected_payments_czk"),
            "method": own.get("method"),
            "reading_date": result.get("latest_mnd_date"),
        }
    )


def timeline(place, current):
    """První dostupný snímek dne zůstává v archivu, dnešek v grafu je živý.

    Rozklad je účetní identita v Kč. Samotná změna data odečtu nedokazuje
    příčinu změny ceny. Po výpadku delším než den nepočítáme včerejší rozdíl.
    """
    if not current:
        return {}
    rows = sorted(
        (
            r
            for r in place.get("forecast_days", [])
            if (r["from"], r["to"]) == (current["from"], current["to"])
            and r["date"] < current["date"]
        ),
        key=lambda r: r["date"],
    )
    result = {"days": [*rows, current]}
    if not rows or (day(current["date"]) - day(rows[-1]["date"])).days != 1:
        return result
    previous = rows[-1]
    changes = {}
    for key in ("own", "mnd", "cost", "payments"):
        if current.get(key) is not None and previous.get(key) is not None:
            changes[key] = decimal(current[key]) - decimal(previous[key])
    if "cost" in changes:
        changes["cost"] = -changes["cost"]
    return wire({**result, "changes": changes})


def check_intervals(place, zone):
    """Posledních 12 dvojic od nejnovější. Každá respektuje reset a změnu zdroje."""
    points = sorted(place.get("meter_checks", []), key=lambda p: instant(p["at"]))[-13:]
    rows = []
    for first, last in zip(points, points[1:]):
        try:
            summary = meter_check_summary({**place, "meter_checks": [first, last]}, zone)
        except DataError:
            summary = {"quality": "unavailable"}
        rows.append({"start": first["at"], "end": last["at"], **summary})
    return wire(rows[::-1])
