"""Both native MQTT models use the same Home Assistant sensor and save service."""
import asyncio
import json

import pytest
from homeassistant.config_entries import SOURCE_USER
from homeassistant.core import Context
from homeassistant.data_entry_flow import FlowResultType
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import device_registry as dr
from pytest_homeassistant_custom_component.common import MockConfigEntry, async_fire_mqtt_message

from custom_components.thermostat_schedule.const import DOMAIN
from custom_components.thermostat_schedule.identity import DeviceIdentity

pytestmark = pytest.mark.usefixtures("enable_custom_integrations")

BASE = "testzigbee"
SILVERCREST_IEEE = "0x00124b0011111111"
SONOFF_IEEE = "0x00124b0022222222"
SILVERCREST = "fixture-silvercrest"
SONOFF = "fixture-sonoff"
BASELINE = [{"start_minute": 0, "temperature": 17}]
TARGET = [{"start_minute": 0, "temperature": 19}, {"start_minute": 360, "temperature": 22.5}]


def metadata(model, name, ieee):
    return {"friendly_name": name, "ieee_address": ieee, "definition": {"model": model}}


async def configure(hass, reported_devices, name=SILVERCREST):
    result = await hass.config_entries.flow.async_init(DOMAIN, context={"source": SOURCE_USER})
    task = asyncio.create_task(hass.config_entries.flow.async_configure(result["flow_id"], {
        "base_topic": BASE, "friendly_name": name,
    }))
    await hass.async_block_till_done()
    async_fire_mqtt_message(hass, f"{BASE}/bridge/devices", json.dumps(reported_devices))
    result = await task
    await hass.async_block_till_done()
    return result


@pytest.mark.asyncio
@pytest.mark.parametrize("model, name, ieee", [
    ("368308_2010", SILVERCREST, SILVERCREST_IEEE),
    ("TRVZB", SONOFF, SONOFF_IEEE),
])
async def test_exact_native_model_is_persisted_by_config_flow(hass, mqtt_mock, model, name, ieee):
    result = await configure(hass, [metadata(model, name, ieee)], name)
    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert result["data"]["model"] == model
    assert result["data"]["ieee_address"] == ieee
    mqtt_mock.async_publish.assert_not_called()


@pytest.mark.asyncio
@pytest.mark.parametrize("duplicate", [
    metadata("TS0601", SILVERCREST, SONOFF_IEEE),
    metadata("TS0601", "different-name", SILVERCREST_IEEE),
])
async def test_ambiguous_metadata_rejected_even_with_one_supported_model(hass, mqtt_mock, duplicate):
    result = await configure(hass, [
        metadata("368308_2010", SILVERCREST, SILVERCREST_IEEE),
        duplicate,
    ])
    assert result["type"] is FlowResultType.FORM
    assert result["errors"] == {"base": "device_not_found"}
    mqtt_mock.async_publish.assert_not_called()


async def setup_sensor(hass, model, name, ieee):
    entry = MockConfigEntry(domain=DOMAIN, title=name, data={
        "base_topic": BASE, "friendly_name": name, "ieee_address": ieee, "model": model,
    }, unique_id=ieee)
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    entity_id = next(state.entity_id for state in hass.states.async_all("sensor")
                     if state.attributes.get("friendly_name") == f"{name} Native schedule")
    return entry, entity_id


@pytest.mark.asyncio
async def test_both_models_coexist_report_and_save_independently(hass, mqtt_mock, hass_admin_user):
    silver_entry, silver_entity = await setup_sensor(hass, "368308_2010", SILVERCREST, SILVERCREST_IEEE)
    sonoff_entry, sonoff_entity = await setup_sensor(hass, "TRVZB", SONOFF, SONOFF_IEEE)
    reported_devices = [
        metadata("368308_2010", SILVERCREST, SILVERCREST_IEEE),
        metadata("TRVZB", SONOFF, SONOFF_IEEE),
    ]
    async_fire_mqtt_message(hass, f"{BASE}/bridge/devices", json.dumps(reported_devices))
    async_fire_mqtt_message(hass, f"{BASE}/{SILVERCREST}", json.dumps({
        "monday_temp_1": "17.0", "monday_hour_1": "24", "monday_minute_1": "00",
        "tuesday_temp_1": "16.0", "tuesday_hour_1": "24", "tuesday_minute_1": "00",
    }))
    async_fire_mqtt_message(hass, f"{BASE}/{SONOFF}", '{"weekly_schedule_monday":"00:00/17"}')
    await hass.async_block_till_done()
    silver = hass.states.get(silver_entity)
    sonoff = hass.states.get(sonoff_entity)
    assert silver.attributes["model"] == "Lidl Silvercrest 368308_2010"
    device_registry = dr.async_get(hass)
    silver_device = device_registry.async_get_device(identifiers={(DOMAIN, DeviceIdentity(BASE, SILVERCREST_IEEE).key)})
    sonoff_device = device_registry.async_get_device(identifiers={(DOMAIN, DeviceIdentity(BASE, SONOFF_IEEE).key)})
    assert (silver_device.manufacturer, silver_device.model) == ("Lidl", "368308_2010")
    assert (sonoff_device.manufacturer, sonoff_device.model) == ("SONOFF", "TRVZB")
    assert silver.attributes["thermostat_schedule"] is True
    assert silver.attributes["capabilities"]["max_segments"] == 9
    assert sonoff.attributes["model"] == "SONOFF TRVZB"
    assert sonoff.attributes["capabilities"]["max_segments"] == 6
    assert silver.attributes["week_schedule"]["monday"] == sonoff.attributes["week_schedule"]["monday"] == BASELINE
    assert silver.attributes["week_schedule"]["tuesday"] == [{"start_minute": 0, "temperature": 16}]
    assert sonoff.attributes["week_schedule"]["tuesday"] is None
    mqtt_mock.async_publish.assert_not_called()

    async def save(entity, request_id):
        await hass.services.async_call(DOMAIN, "save_day", {
            "entity_id": entity, "day": "monday", "segments": TARGET,
            "expected": BASELINE, "request_id": request_id,
            "expected_device_identity": hass.states.get(entity).attributes["device_identity"],
        }, blocking=True, context=Context(user_id=hass_admin_user.id))
        await hass.async_block_till_done()

    await save(silver_entity, "silver-write")
    call = mqtt_mock.async_publish.call_args
    assert call.args[0] == f"{BASE}/{SILVERCREST_IEEE}/set"
    assert call.kwargs.get("retain", call.args[3] if len(call.args) > 3 else None) is False
    native_payload = json.loads(call.args[1])
    assert set(native_payload) == {"monday"}
    assert len(native_payload["monday"]) == 25
    assert all(key.startswith("monday_") for key in native_payload["monday"])
    assert hass.states.get(silver_entity).attributes["save_operation"]["status"] == "pending"
    assert hass.states.get(sonoff_entity).attributes["save_operation"] is None

    # Different padding representation of same plan in native flat format.
    response = {
        "monday_temp_1": "19.0", "monday_hour_1": "06", "monday_minute_1": "00",
        "monday_temp_2": "22.5", "monday_hour_2": "24", "monday_minute_2": "00",
    }
    async_fire_mqtt_message(hass, f"{BASE}/{SILVERCREST}", json.dumps(response), retain=True)
    await hass.async_block_till_done()
    assert hass.states.get(silver_entity).attributes["save_operation"]["status"] == "pending"
    async_fire_mqtt_message(hass, f"{BASE}/{SILVERCREST}", json.dumps(response))
    await hass.async_block_till_done()
    assert hass.states.get(silver_entity).attributes["week_schedule"]["monday"] == TARGET
    assert hass.states.get(silver_entity).attributes["save_operation"]["status"] == "confirmed"

    await save(sonoff_entity, "sonoff-write")
    call = mqtt_mock.async_publish.call_args
    assert call.args[0] == f"{BASE}/{SONOFF_IEEE}/set"
    assert json.loads(call.args[1]) == {"weekly_schedule_monday": "00:00/19 06:00/22.5"}
    async_fire_mqtt_message(hass, f"{BASE}/{SONOFF}", '{"weekly_schedule_monday":"00:00/19 06:00/22.5"}')
    await hass.async_block_till_done()
    assert hass.states.get(sonoff_entity).attributes["save_operation"]["status"] == "confirmed"

    async_fire_mqtt_message(hass, f"{BASE}/{SILVERCREST}/availability", "offline")
    await hass.async_block_till_done()
    offline = hass.states.get(silver_entity)
    assert offline.state == "unavailable"
    assert offline.attributes["thermostat_schedule"] is True
    assert offline.attributes["capabilities"]["max_segments"] == 9
    assert hass.states.get(sonoff_entity).state == "ready"
    assert await hass.config_entries.async_unload(silver_entry.entry_id)
    assert await hass.config_entries.async_unload(sonoff_entry.entry_id)


@pytest.mark.asyncio
async def test_model_substitution_blocks_write_and_keeps_original_adapter(hass, mqtt_mock, hass_admin_user):
    entry, entity_id = await setup_sensor(hass, "368308_2010", SILVERCREST, SILVERCREST_IEEE)
    async_fire_mqtt_message(hass, f"{BASE}/bridge/devices",
                            json.dumps([metadata("368308_2010", SILVERCREST, SILVERCREST_IEEE)]))
    async_fire_mqtt_message(hass, f"{BASE}/{SILVERCREST}",
                            '{"monday_temp_1":"17.0","monday_hour_1":"24","monday_minute_1":"00"}')
    await hass.async_block_till_done()
    assert hass.states.get(entity_id).attributes["write_eligible_days"] == ["monday"]
    async_fire_mqtt_message(hass, f"{BASE}/bridge/devices",
                            json.dumps([metadata("TRVZB", SILVERCREST, SILVERCREST_IEEE)]))
    async_fire_mqtt_message(hass, f"{BASE}/{SILVERCREST}", '{"weekly_schedule_monday":"00:00/17"}')
    await hass.async_block_till_done()
    state = hass.states.get(entity_id)
    assert state.attributes["model"] == "Lidl Silvercrest 368308_2010"
    assert state.attributes["week_schedule"]["monday"] is None
    assert state.attributes["write_eligible_days"] == []
    with pytest.raises(HomeAssistantError):
        await hass.services.async_call(DOMAIN, "save_day", {
            "entity_id": entity_id, "day": "monday", "segments": TARGET,
            "expected": BASELINE, "request_id": "wrong-model",
            "expected_device_identity": state.attributes["device_identity"],
        }, blocking=True, context=Context(user_id=hass_admin_user.id))
    mqtt_mock.async_publish.assert_not_called()
    assert await hass.config_entries.async_unload(entry.entry_id)

