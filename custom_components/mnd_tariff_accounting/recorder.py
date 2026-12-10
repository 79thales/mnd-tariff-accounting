"""Nativní pouze čtecí adaptér Recorderu; původní statistiky se nikdy nemění."""

from __future__ import annotations

from datetime import datetime, time, timedelta
from functools import partial
from zoneinfo import ZoneInfoNotFoundError

from homeassistant.components.recorder import get_instance
from homeassistant.components.recorder.history import get_significant_states
from homeassistant.components.recorder.statistics import get_metadata, statistics_during_period
from homeassistant.helpers import entity_registry as er
from homeassistant.util import dt as dt_util

from .core.common import DataError, day, decimal, fingerprint, instant, wire
from .core.meter_check import PULSE_UNITS, REPORT_WINDOW, VOLUME_UNITS, pair_counter
from .core.statistics import daily_profile


async def async_pair_counter(hass, place, at, now):
    """Dohledá skutečné reporty uloženého zdroje, maximálně ±2 minuty.

    Preferuje historický zdroj, typicky původní Shelly s pulsy. Recorder
    nesmí do výsledku vložit umělý stav na počátku dotazu. Při chybějícím
    Recorderu lze použít skutečné archivované vzorky či živý report, pokud
    spadají do stejného časového okna. Žádné čtení nemění nastavení měřidla.
    """
    settings = place["settings"]
    entity = settings.get("history_registry_id") or settings.get("source_registry_id")
    segment = settings.get("segment")
    source = er.async_get(hass).async_get(entity) if entity else None
    if source is None or not segment:
        raise DataError("meter_check_source_missing")
    factor = decimal(settings.get("history_unit_m3"), optional=True, nonnegative=True)
    left, right = at - REPORT_WINDOW, min(now, at + REPORT_WINDOW)
    reports = []

    def report(state, timestamp):
        return {"at": timestamp, "unit": state.attributes.get("unit_of_measurement"),
                "state_class": state.attributes.get("state_class"), "value": state.state}

    current = hass.states.get(source.entity_id)
    if current:
        # HA rozlišuje poslední report od poslední změny hodnoty. U živého
        # odečtu je report správný čas i v době beze změny průtoku.
        reports.append(report(current, getattr(current, "last_reported", None) or current.last_updated))
    if "recorder" in hass.config.components and left < right:
        def read():
            states = get_significant_states(
                hass, left, right, entity_ids=[source.entity_id], include_start_time_state=False,
                significant_changes_only=False, minimal_response=False,
            )
            return [report(state, state.last_updated) for state in states.get(source.entity_id, [])]

        reports.extend(await get_instance(hass).async_add_executor_job(read))
    for row in place["samples"]:
        if row.get("entity") != entity or row.get("segment") != segment:
            continue
        if not left <= instant(row["at"]) <= right:
            continue
        if row.get("value") is None or row.get("continuity") is False:
            reports.append({"at": row["at"], "value": None})
        elif row.get("original_unit") in PULSE_UNITS:
            archived_factor = decimal(row.get("volume_per_unit_m3"), optional=True)
            if archived_factor and archived_factor == factor:
                reports.append({**row, "unit": row["original_unit"],
                                "value": decimal(row["value"]) / archived_factor})
        elif row.get("unit") in VOLUME_UNITS:
            # Starší importy mohly zdědit umělý čas začátku dotazu.
            if row.get("time_basis") != "reported" or row.get("counter_report") is True:
                reports.append(row)
        elif row.get("unit") in PULSE_UNITS:
            reports.append(row)
    result = pair_counter([row for row in reports if left <= instant(row["at"]) <= right], at, factor)
    return {**result, "entity": entity, "segment": segment}


async def async_read_history(coordinator, place_id, start, end, job_cursor=None):
    """Nejvýše 7 dní na jeden blok mimo event loop, v pásmu konfigurace HA.

    Vrací skutečně dostupné reportované stavy a samostatně agregáty. Chybějící
    Recorder nebo změna jednotek se odmítne, nikoli nahradí nulovou spotřebou.
    Registry ID přežije přejmenování entity. Agregáty nenahrazují přesný čas.
    """
    hass = coordinator.hass
    settings = coordinator.repository.data["places"][place_id]["settings"]
    source = er.async_get(hass).async_get(
        settings.get("history_registry_id") or settings.get("source_registry_id", "")
    )
    if source is None:
        raise DataError("source_registry_missing")
    first, last = day(start), day(end)
    if not 0 < (last - first).days <= 7:
        raise DataError("history_block_limit")
    # Nedostupné pásmo odmítneme před čtením a transakcí stejně jako dříve;
    # použití None by jinak vytvořilo hranice bez časového pásma.
    zone = await dt_util.async_get_time_zone(hass.config.time_zone)
    if zone is None:
        raise ZoneInfoNotFoundError(hass.config.time_zone)
    left = datetime.combine(first, time.min, zone)
    right = datetime.combine(last, time.min, zone)

    def read():
        metadata = get_metadata(hass, statistic_ids={source.entity_id})
        info = metadata.get(source.entity_id)
        unit = info[1].get("unit_of_measurement") if info else None
        factor = None
        if unit in ("m³", "m3"):
            factor = decimal("1")
        elif unit in ("pulse", "pulses", "imp") and settings.get("history_registry_id"):
            factor = decimal(settings.get("history_unit_m3"), optional=True, nonnegative=True)
        if not info or factor is None or factor <= 0 or not info[1].get("has_sum"):
            raise DataError("source_statistics_incompatible")
        statistics = statistics_during_period(
            hass,
            left - timedelta(hours=1),
            right,
            {source.entity_id},
            "hour",
            None,
            {"state", "sum", "change"},
        )
        history = get_significant_states(
            hass,
            left,
            right,
            entity_ids=[source.entity_id],
            include_start_time_state=False,
            significant_changes_only=False,
            minimal_response=False,
        )
        samples = []
        for state in history.get(source.entity_id, []):
            sample = {
                "entity": source.id,
                "segment": settings["segment"],
                "unit": state.attributes.get("unit_of_measurement"),
                "state_class": state.attributes.get("state_class"),
                "at": state.last_updated.isoformat(),
                "value": state.state if state.state not in ("unknown", "unavailable") else None,
                "continuity": True,
                "time_basis": "reported",
                "counter_report": True,
            }
            samples.append(sample)
        rows = statistics.get(source.entity_id, [])
        if unit not in ("m³", "m3"):
            # Přesný objemový faktor pochází z výslovné konfigurace měřidla.
            # Původní Recorder se nemění a pulsní řada se nepřičítá k její
            # odvozené m³ entitě. Čas hodinového agregátu nezíská přesnost vzorku.
            for row in rows:
                for key in ("state", "sum", "change"):
                    if row.get(key) is not None:
                        row[key] = str(decimal(str(row[key])) * factor)
            for sample in samples:
                sample["original_unit"] = sample["unit"]
                sample["unit"] = "m³"
                sample["volume_per_unit_m3"] = str(factor)
                if sample["value"] is not None:
                    sample["value"] = str(decimal(sample["value"]) * factor)
        return rows, samples, unit, factor

    rows, samples, original_unit, factor = await get_instance(hass).async_add_executor_job(
        partial(read)
    )
    profile = await hass.async_add_executor_job(daily_profile, rows, hass.config.time_zone)

    def commit(data):
        place = data["places"][place_id]
        # Opravený záznam shodného klíče nahradí stejný interval, nepřičítá se.
        existing = {fingerprint([s["entity"], s["segment"], s["at"]]): s for s in place["samples"]}
        existing.update({fingerprint([s["entity"], s["segment"], s["at"]]): s for s in samples})
        place["samples"] = list(existing.values())
        daily = {
            (r["date"], r.get("entity"), r.get("segment")): r
            for r in place.get("daily_profile", [])
        }
        for row in profile:
            if first <= day(row["date"]) < last:
                daily[(row["date"], source.id, settings["segment"])] = wire(
                    {
                        **row,
                        "entity": source.id,
                        "segment": settings["segment"],
                        "source_statistic_id": source.entity_id,
                        "original_unit": original_unit,
                        "volume_per_unit_m3": factor,
                    }
                )
        place["daily_profile"] = list(daily.values())
        if job_cursor is not None:
            data["job"]["cursor"] = job_cursor
            data["job"]["completed_blocks"] = data["job"].get("completed_blocks", 0) + 1

    await coordinator.repository.transact(commit)
    await coordinator.async_recompute()
    return {
        "samples": len(samples),
        "days": len(profile),
        "complete_days": sum(row["complete"] for row in profile),
    }
