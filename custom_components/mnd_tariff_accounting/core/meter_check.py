"""Kontrolní odečty měřidla a přírůstky čítače mimo účetní knihu."""

from datetime import timedelta
from decimal import Decimal

from .common import DataError, day, decimal, instant, local_day

VOLUME_UNITS = ("m³", "m3")
PULSE_UNITS = ("pulse", "pulses", "imp")
REPORT_WINDOW = timedelta(minutes=2)


def pair_counter(reports, at, factor):
    """Vybere doložený stav čítače v okolí fyzického odečtu.

    Vstupem jsou skutečné reporty s časem, stavem a jednotkou. Shodné
    stavy po obou stranách dokládají stejný stav jen bez rozporného nebo
    nedostupného vzorku mezi nimi. Jinak uchováme nejbližší číselný report
    s jeho skutečným časem a výslovně orientační kvalitou.
    """

    def numeric(report):
        unit = report.get("unit")
        if report.get("state_class") not in ("total", "total_increasing"):
            return None
        if unit in VOLUME_UNITS:
            multiplier, kind = Decimal(1), "m³"
        elif unit in PULSE_UNITS and factor is not None and factor > 0:
            multiplier, kind = factor, "pulse"
        else:
            return None
        try:
            value = decimal(report.get("value"), nonnegative=True)
        except DataError:
            return None
        return {"counter": value, "unit": kind, "factor": multiplier}

    groups = {}
    for row in reports:
        when = instant(row["at"])
        if abs(when - at) <= REPORT_WINDOW:
            groups.setdefault(when, []).append(numeric(row))
    states = {
        when: values[0] if all(value == values[0] for value in values) else None
        for when, values in groups.items()
    }
    candidates = [when for when, value in states.items() if value is not None]
    if not candidates:
        raise DataError("meter_check_report_missing")
    if at in candidates:
        return {**states[at], "report_at": at, "quality": "exact"}
    before = max((when for when in candidates if when < at), default=None)
    after = min((when for when in candidates if when > at), default=None)
    if (
        before
        and after
        and all(
            value == states[before] for when, value in states.items() if before <= when <= after
        )
    ):
        return {**states[before], "report_at": before, "confirmed_to": after, "quality": "bounded"}
    nearest = min(candidates, key=lambda when: (abs(when - at), when))
    return {**states[nearest], "report_at": nearest, "quality": "nearby"}


def validate_check(record, place_id):
    """Ověří i záznamy obnovené ze soukromé zálohy staršího archivu."""
    if (
        not isinstance(record, dict)
        or record.get("place") != place_id
        or any(
            not isinstance(record.get(k), str) or not record[k]
            for k in ("id", "meter", "segment", "entity", "at", "report_at")
        )
    ):
        raise DataError("invalid_meter_check")
    at, report = instant(record["at"]), instant(record["report_at"])
    quality = record.get("quality")
    factor = decimal(record.get("factor"), nonnegative=True)
    if (
        abs(at - report) > REPORT_WINDOW
        or quality not in ("exact", "bounded", "nearby")
        or (quality == "exact" and at != report)
        or (
            quality == "bounded"
            and not report < at < instant(record.get("confirmed_to")) <= at + REPORT_WINDOW
        )
        or record.get("unit") not in ("m³", "pulse")
        or factor <= 0
        or (record["unit"] == "m³" and factor != 1)
    ):
        raise DataError("invalid_meter_check")
    for key in ("physical", "counter"):
        decimal(record.get(key), nonnegative=True)


def meter_check_summary(place, zone):
    """Porovná poslední dva uložené body. Historie jen dokládá kvalitu.

    Přírůstek Shelly pochází z původních stavů na hranicích, ve stejných
    jednotkách a s uloženým faktorem. Denní profil označuje chybějící
    uzavřené dny i známé resety. Archiv vzorků navíc zachytí nedostupnost
    a poklesy mezi reporty. Pokrytí denního profilu nedokazuje nepřetržité
    reportování ani včasné odhalení všech resetů.
    """
    rows = sorted(place.get("meter_checks", []), key=lambda row: instant(row["at"]))
    if len(rows) < 2:
        return None
    first, last = rows[-2:]
    start, end = instant(first["at"]), instant(last["at"])
    report_start, report_end = instant(first["report_at"]), instant(last["report_at"])
    result = {"quality": "unavailable"}
    if any(first[key] != last[key] for key in ("meter", "segment", "entity", "unit")) or decimal(
        first["factor"]
    ) != decimal(last["factor"]):
        return {**result, "reason": "meter_check_source_changed"}
    first_confirmed = instant(first.get("confirmed_to") or first["report_at"])
    if start >= end or first_confirmed >= report_end:
        return {**result, "reason": "meter_check_boundary_overlap"}
    physical = decimal(last["physical"]) - decimal(first["physical"])
    if physical < 0:
        return {**result, "reason": "meter_check_physical_decrease"}
    factor = decimal(first["factor"])
    counter_start, counter_end = decimal(first["counter"]), decimal(last["counter"])
    if counter_end < counter_start:
        return {**result, "physical_m3": physical, "reason": "meter_check_reset"}
    last_confirmed = instant(last.get("confirmed_to") or last["report_at"])
    left, right = min(start, report_start), max(end, last_confirmed)
    start_day, end_day = local_day(left, zone), local_day(right, zone)
    full_days = max(0, (end_day - start_day).days - 1)
    profile = {}
    reset_days = set()
    for row in place.get("daily_profile", []):
        if row.get("entity") != first["entity"] or row.get("segment") != first["segment"]:
            continue
        current = day(row["date"])
        if start_day <= current <= end_day and "statistic_reset" in (row.get("reasons") or []):
            reset_days.add(current)
        if start_day < current < end_day and row.get("complete") and not row.get("estimated"):
            unit = row.get("original_unit")
            if first["unit"] == "pulse":
                if (
                    unit not in PULSE_UNITS
                    or decimal(row.get("volume_per_unit_m3"), optional=True) != factor
                ):
                    continue
            elif unit not in VOLUME_UNITS:
                continue
            profile[current] = row
    # Reset evidovaný jen jako důvod celého hraničního dne může být mimo
    # fyzické hranice. Uvnitř uzavřených dnů už je reset jistě v intervalu.
    reset = any(start_day < current < end_day for current in reset_days)
    gap = bool(reset_days) or len(profile) < full_days
    previous = counter_start * factor
    samples = {}
    for sample in place.get("samples", []):
        if sample.get("entity") != first["entity"] or sample.get("segment") != first["segment"]:
            continue
        when = instant(sample["at"])
        if not report_start < when < report_end:
            continue
        value = decimal(sample.get("value"), optional=True, nonnegative=True)
        if value is None or sample.get("continuity") is False:
            gap = True
            continue
        # Starý archiv může obsahovat umělý čas a u pulsů chybějící
        # původní faktor. Pro hledání resetu použijeme jen srovnatelné stavy.
        if sample.get("time_basis") == "reported" and sample.get("counter_report") is not True:
            continue
        unit = sample.get("unit")
        if first["unit"] == "pulse" and unit in PULSE_UNITS:
            value *= factor
        elif unit not in VOLUME_UNITS or (
            first["unit"] == "pulse"
            and decimal(sample.get("volume_per_unit_m3"), optional=True) != factor
        ):
            gap = True
            continue
        samples.setdefault(when, set()).add(value)
    for _, values in sorted(samples.items()):
        if len(values) != 1:
            gap = True
            continue
        value = next(iter(values))
        reset |= value < previous or value > counter_end * factor
        previous = value
    if reset:
        return {**result, "physical_m3": physical, "reason": "meter_check_reset"}
    measured = (counter_end - counter_start) * factor
    difference = measured - physical
    return {
        **result,
        "quality": "approximate"
        if gap or "nearby" in (first["quality"], last["quality"])
        else "paired",
        "physical_m3": physical,
        "ha_m3": measured,
        "difference_m3": difference,
        "difference_percent": difference * 100 / physical if physical else None,
        "full_days_missing": full_days - len(profile),
        "gap_detected": gap,
    }
