"""Skutečné HA rozhraní: oprávnění, izolace Overview a registry měřidla.

Síť míří jen na testovací HTTP server. Účet MND ani provozní HA se
nepoužívají; původní stavy cizího senzoru nesmí místní účetnictví měnit.
"""

from collections.abc import Mapping
from decimal import Decimal

import pytest
from homeassistant.components.lovelace import LOVELACE_DATA
from homeassistant.core import Context
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import entity_registry as er
from homeassistant.setup import async_setup_component

# Každá verze HA používá vlastní plugin, ale oba poskytují stejnou testovací položku.
try:
    from pytest_homeassistant.common import MockConfigEntry
except ModuleNotFoundError as error:
    if error.name != "pytest_homeassistant":
        raise
    from pytest_homeassistant_custom_component.common import MockConfigEntry

from custom_components.mnd_tariff_accounting.const import DOMAIN

PLACE = "27ZG000Z0000000X"


async def ready(hass):
    entry = MockConfigEntry(
        domain=DOMAIN,
        title="Synthetic MND",
        unique_id="synthetic-interfaces",
        data={
            "account_id": "synthetic-account",
            "mode": "import",
            "places": [{"id": PLACE, "name": "Synthetic"}],
        },
    )
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    return entry


async def test_dashboard_module_is_registered_once_in_lovelace(hass):
    """Skutečná storage kolekce musí evidovat modul i bez otevření panelu."""
    from custom_components.mnd_tariff_accounting.api import async_setup_api

    selected = await ready(hass)
    resources = hass.data[LOVELACE_DATA].resources
    await resources.async_get_info()
    before = list(resources.async_items())
    own = [r for r in before if r["url"].startswith(f"/{DOMAIN}/mnd-panel.js?v=")]
    assert len(own) == 1
    assert own[0]["type"] == "module"
    await async_setup_api(hass)
    assert list(resources.async_items()) == before
    # Skutečná kolekce ověřuje také res_type -> type a zachování ID při
    # změně obsahu souboru; mock těchto metod by kompatibilitu HA nedoložil.
    from custom_components.mnd_tariff_accounting.frontend_resource import ensure_resource

    updated_url = f"/{DOMAIN}/mnd-panel.js?v=synthetic-next"
    assert await ensure_resource(resources, updated_url) == "updated"
    own_after = [r for r in resources.async_items() if r["id"] == own[0]["id"]]
    assert len(own_after) == 1
    assert own_after[0]["url"] == updated_url
    assert own_after[0]["type"] == "module"
    assert await ensure_resource(resources, updated_url) == "unchanged"
    assert len(list(resources.async_items())) == len(before)
    await hass.config_entries.async_unload(selected.entry_id)


async def test_yaml_resources_are_not_modified_by_setup(hass, caplog):
    """Ruční YAML zůstane zdrojem pravdy; log obsahuje konkrétní cestu."""
    assert await async_setup_component(
        hass, "lovelace", {"lovelace": {"resource_mode": "yaml", "resources": []}}
    )
    selected = await ready(hass)
    assert list(hass.data[LOVELACE_DATA].resources.async_items()) == []
    assert f"/{DOMAIN}/mnd-panel.js?v=" in caplog.text
    assert "type: module" in caplog.text
    await hass.config_entries.async_unload(selected.entry_id)


async def test_flow_sensor_conversion_rename_and_unload(hass):
    selected = await ready(hass)
    coordinator = selected.runtime_data
    source_entry = MockConfigEntry(domain="test", data={})
    source_entry.add_to_hass(hass)
    registry = er.async_get(hass)
    source = registry.async_get_or_create(
        "sensor",
        "test",
        "synthetic-flow",
        suggested_object_id="synthetic_flow",
        config_entry=source_entry,
    )
    hass.states.async_set(source.entity_id, "10", {"unit_of_measurement": "L/min"})
    await coordinator.async_edit(
        PLACE,
        "settings",
        {"flow_entity": source.entity_id, "flow_registry_id": source.id, "flow_max_age": 900},
        coordinator.repository.data["revision"],
    )
    assert coordinator.data[PLACE]["current_flow_m3h"] == "0.60"
    renamed = registry.async_update_entity(source.entity_id, new_entity_id="sensor.renamed_flow")
    hass.states.async_set(renamed.entity_id, "20", {"unit_of_measurement": "L/min"})
    await hass.async_block_till_done()
    await coordinator.async_recompute()
    assert coordinator.data[PLACE]["current_flow_m3h"] == "1.20"
    hass.states.async_set(renamed.entity_id, "unavailable", {"unit_of_measurement": "L/min"})
    await coordinator.async_recompute()
    assert coordinator.data[PLACE]["current_flow_m3h"] is None
    await hass.config_entries.async_unload(selected.entry_id)


async def test_non_admin_cannot_read_or_mutate_private_websocket(
    hass, hass_ws_client, hass_read_only_access_token
):
    selected = await ready(hass)
    client = await hass_ws_client(hass, access_token=hass_read_only_access_token)
    for i, action in enumerate(("entries", "summary", "edit"), 1):
        await client.send_json(
            {
                "id": i,
                "type": DOMAIN + "/command",
                "action": action,
                "entry_id": selected.entry_id,
                "place": PLACE,
                "payload": {"section": "settings", "record": {"opening_credit": "900"}},
            }
        )
        response = await client.receive_json()
        assert not response["success"]
        assert response["error"]["code"] == "unauthorized"
    assert (
        "opening_credit" not in selected.runtime_data.repository.data["places"][PLACE]["settings"]
    )
    await hass.config_entries.async_unload(selected.entry_id)


@pytest.mark.parametrize(
    "route,method", [("backup", "get"), ("artifact", "get"), ("import", "post")]
)
async def test_non_admin_cannot_download_or_upload_documents(
    hass, hass_client, hass_read_only_access_token, route, method
):
    selected = await ready(hass)
    client = await hass_client(access_token=hass_read_only_access_token)
    url = f"/api/{DOMAIN}/{route}/{selected.entry_id}/{PLACE}"
    if route == "artifact":
        url += "/" + "0" * 64
    response = await getattr(client, method)(url)
    assert response.status == 403
    await hass.config_entries.async_unload(selected.entry_id)


async def test_admin_summary_and_unknown_entry_are_separate(hass, hass_ws_client):
    selected = await ready(hass)
    client = await hass_ws_client(hass)
    await client.send_json(
        {
            "id": 1,
            "type": DOMAIN + "/command",
            "action": "summary",
            "entry_id": selected.entry_id,
        }
    )
    response = await client.receive_json()
    assert response["success"]
    assert response["result"]["places"] == [{"id": PLACE, "name": "Synthetic"}]
    assert response["result"]["results"][PLACE]["status"] == "needs_configuration"
    assert response["result"]["results"][PLACE].get("current_meter") is None
    await client.send_json(
        {
            "id": 2,
            "type": DOMAIN + "/command",
            "action": "summary",
            "entry_id": "does-not-exist",
        }
    )
    response = await client.receive_json()
    assert not response["success"] and response["error"]["code"] == "entry_not_loaded"
    await hass.config_entries.async_unload(selected.entry_id)


async def test_setup_keeps_existing_overview_and_serves_only_code(hass, hass_client):
    assert await async_setup_component(hass, "frontend", {})
    lovelace = hass.data["lovelace"]
    dashboards = lovelace["dashboards"] if isinstance(lovelace, Mapping) else lovelace.dashboards
    overview = dashboards[None]
    original = {"title": "Synthetic home", "views": [{"path": "home", "cards": []}]}
    await overview.async_save(original)
    selected = await ready(hass)
    assert await overview.async_load(False) == original
    client = await hass_client(hass)
    response = await client.get(f"/{DOMAIN}/mnd-panel.js")
    assert response.status == 200
    text = await response.text()
    assert '"mnd-accounting-panel"' in text
    assert PLACE not in text
    await hass.config_entries.async_reload(selected.entry_id)
    assert await overview.async_load(False) == original
    await hass.config_entries.async_unload(selected.entry_id)


async def test_registry_rename_keeps_uuid_and_records_intermediate_reset(hass):
    selected = await ready(hass)
    coordinator = selected.runtime_data
    source_entry = MockConfigEntry(domain="test", data={})
    source_entry.add_to_hass(hass)
    registry = er.async_get(hass)
    source = registry.async_get_or_create(
        "sensor",
        "test",
        "synthetic-meter",
        suggested_object_id="synthetic_gas",
        config_entry=source_entry,
    )
    attributes = {"unit_of_measurement": "m³", "state_class": "total_increasing"}
    hass.states.async_set(source.entity_id, "100", attributes)
    await coordinator.async_edit(
        PLACE,
        "settings",
        {
            "source_mode": "sensor",
            "source_entity": source.entity_id,
            "source_registry_id": source.id,
            "segment": "0001",
        },
        coordinator.repository.data["revision"],
    )
    # Dvě události uvnitř debounce okna nesmějí přepsat mezilehlý reset.
    hass.states.async_set(source.entity_id, "2", attributes)
    hass.states.async_set(source.entity_id, "3", attributes)
    await hass.async_block_till_done()
    renamed = registry.async_update_entity(source.entity_id, new_entity_id="sensor.renamed_gas")
    await hass.async_block_till_done()
    hass.states.async_set(renamed.entity_id, "4", attributes)
    await hass.async_block_till_done()
    await coordinator.async_flush_samples()
    samples = coordinator.repository.data["places"][PLACE]["samples"]
    assert {"100", "2", "3", "4"}.issubset({row["value"] for row in samples})
    assert all(row["entity"] == source.id for row in samples)
    assert hass.states.get(renamed.entity_id).state == "4"
    await hass.config_entries.async_unload(selected.entry_id)


async def test_own_forecast_entity_reports_missing_period_without_replacing_supplier(hass):
    selected = await ready(hass)
    coordinator = selected.runtime_data
    registry = er.async_get(hass)
    unique = f"synthetic-account:{PLACE}:own_forecast_balance_czk"
    own_id = registry.async_get_entity_id("sensor", DOMAIN, unique)
    assert own_id is not None
    own = hass.states.get(own_id)
    assert own.state == "unknown"
    assert own.attributes["reason"] == "billing_period_missing"
    supplier_id = registry.async_get_entity_id(
        "sensor", DOMAIN, f"synthetic-account:{PLACE}:billing_forecast_balance_czk"
    )
    assert supplier_id is not None and supplier_id != own_id
    assert coordinator.data[PLACE]["own_billing"]["balance_czk"] is None
    await hass.config_entries.async_unload(selected.entry_id)


async def test_detail_resolves_renamed_forecast_entity(hass, hass_ws_client):
    """Historie používá skutečné ID entity i po jejím přejmenování v HA."""
    selected = await ready(hass)
    registry = er.async_get(hass)
    unique = f"synthetic-account:{PLACE}:own_forecast_balance_czk"
    original = registry.async_get_entity_id("sensor", DOMAIN, unique)
    assert original is not None
    registry.async_update_entity(original, new_entity_id="sensor.renamed_forecast")
    client = await hass_ws_client(hass)
    await client.send_json({"id": 1, "type": DOMAIN + "/command", "action": "detail",
                            "entry_id": selected.entry_id, "place": PLACE, "payload": {}})
    response = await client.receive_json()
    assert response["success"], response
    assert response["result"]["entities"]["own_forecast_balance_czk"] == "sensor.renamed_forecast"
    await hass.config_entries.async_unload(selected.entry_id)


async def test_confirmed_history_binding_follows_registry_ids_and_invalidates_on_change(
    hass, hass_ws_client
):
    selected = await ready(hass)
    coordinator = selected.runtime_data
    source_entry = MockConfigEntry(domain="test", data={})
    source_entry.add_to_hass(hass)
    registry = er.async_get(hass)
    volume = registry.async_get_or_create("sensor", "test", "gas-volume", config_entry=source_entry)
    pulses = registry.async_get_or_create("sensor", "test", "gas-pulses", config_entry=source_entry)
    hass.states.async_set(volume.entity_id, "12", {"unit_of_measurement": "m3", "state_class": "total_increasing"})
    hass.states.async_set(pulses.entity_id, "1200", {"unit_of_measurement": "pulse", "state_class": "total_increasing"})
    client = await hass_ws_client(hass)
    await client.send_json({"id": 1, "type": DOMAIN + "/command", "action": "edit",
        "entry_id": selected.entry_id, "place": PLACE, "payload": {
            "section": "settings", "revision": coordinator.repository.data["revision"],
            "record": {"source_mode": "sensor", "source_entity": volume.entity_id,
                       "history_source_entity": pulses.entity_id, "history_unit_m3": "0.01",
                       "segment": "0001", "history_link_confirmed": True}}})
    response = await client.receive_json()
    assert response["success"], response
    settings = coordinator.repository.data["places"][PLACE]["settings"]
    assert settings["history_binding"]["source"] == volume.id
    assert settings["history_binding"]["history"] == pulses.id
    from custom_components.mnd_tariff_accounting.core.own_billing import history_binding_matches

    assert history_binding_matches(settings)
    assert not history_binding_matches({**settings, "history_unit_m3": "0.02"})
    assert not history_binding_matches({**settings, "segment": "new-meter"})
    await hass.config_entries.async_unload(selected.entry_id)


async def test_meter_check_uses_raw_ha_report_and_keeps_accounting_untouched(hass, hass_ws_client):
    """Živý stav Shelly i opakované uložení projdou skutečným WS rozhraním."""
    entry = await ready(hass)
    coordinator = entry.runtime_data
    source_entry = MockConfigEntry(domain="test", data={})
    source_entry.add_to_hass(hass)
    registry = er.async_get(hass)
    volume = registry.async_get_or_create("sensor", "test", "check-volume", config_entry=source_entry)
    pulses = registry.async_get_or_create("sensor", "test", "check-pulses", config_entry=source_entry)
    attributes = {"unit_of_measurement": "pulse", "state_class": "total_increasing"}
    hass.states.async_set(volume.entity_id, "17", {**attributes, "unit_of_measurement": "m3"})
    hass.states.async_set(pulses.entity_id, "1700", attributes)
    await coordinator.async_edit(
        PLACE, "settings",
        {"source_mode": "sensor", "source_entity": volume.entity_id, "source_registry_id": volume.id,
         "history_source_entity": pulses.entity_id, "history_registry_id": pulses.id,
         "history_unit_m3": "0.01", "segment": "meter-a"},
        coordinator.repository.data["revision"],
    )
    initial = coordinator.repository.data["places"][PLACE]
    client = await hass_ws_client(hass)

    async def request(message_id, action, payload):
        await client.send_json({
            "id": message_id, "type": DOMAIN + "/command", "action": action,
            "entry_id": entry.entry_id, "place": PLACE, "payload": payload,
        })
        response = await client.receive_json()
        assert response["success"], response
        return response["result"]

    for message_id, counter, physical in ((1, "1700", "100"), (2, "2750", "110")):
        hass.states.async_set(pulses.entity_id, counter, attributes)
        at = hass.states.get(pulses.entity_id).last_reported.isoformat()
        record = {"at": at, "physical": physical, "meter": "meter-a"}
        await request(message_id, "edit", {
            "section": "meter_check", "record": record, "revision": coordinator.repository.data["revision"],
        })
    await request(3, "edit", {
        "section": "meter_check", "record": record, "revision": coordinator.repository.data["revision"],
    })
    detail = await request(4, "detail", {})
    points = detail["place"]["meter_checks"]
    assert [(p["counter"], p["entity"], p["quality"]) for p in points] == [
        ("1700", pulses.id, "exact"), ("2750", pulses.id, "exact"),
    ]
    assert Decimal(detail["result"]["meter_check_summary"]["difference_percent"]) == 5
    # Detail přidává odvozený příznak potvrzení vazby až při čtení.
    # Uloženou konfiguraci porovnáváme přímo s revizí před kontrolou.
    assert coordinator.repository.data["places"][PLACE]["settings"] == initial["settings"]
    for key in ("readings", "invoices", "events", "calibrations"):
        assert detail["place"].get(key) == initial.get(key)
    await hass.config_entries.async_unload(entry.entry_id)


async def test_service_rejects_non_admin_context(hass, hass_read_only_user):
    selected = await ready(hass)
    coordinator = selected.runtime_data
    revision = coordinator.repository.data["revision"]
    with pytest.raises(HomeAssistantError, match="administrator_required"):
        await hass.services.async_call(
            DOMAIN,
            "record_reading",
            {
                "entry_id": selected.entry_id,
                "place": PLACE,
                "meter": "0001",
                "value": "500",
                "observed_at": "2026-01-01T00:00:00Z",
            },
            blocking=True,
            context=Context(user_id=hass_read_only_user.id),
        )
    assert coordinator.repository.data["revision"] == revision
    await hass.config_entries.async_unload(selected.entry_id)
