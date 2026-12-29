"""Contract tests at Home Assistant's entity/MQTT seam (mock broker only)."""
import pytest
from homeassistant.config_entries import SOURCE_USER
from homeassistant.components import mqtt
from homeassistant.core import HomeAssistant
from pytest_homeassistant_custom_component.common import MockConfigEntry, async_fire_mqtt_message
from custom_components.thermostat_schedule.const import DOMAIN

pytestmark = pytest.mark.usefixtures("enable_custom_integrations")

@pytest.mark.asyncio
async def test_reported_schedule_through_sensor(hass: HomeAssistant, mqtt_mock):
    entry = MockConfigEntry(domain=DOMAIN, title="Fixture SONOFF",
        data={"base_topic":"zigbee2mqtt", "friendly_name":"fixture", "ieee_address":"0x00124b0012345678"},
        unique_id="0x00124b0012345678")
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    entity_id = next(state.entity_id for state in hass.states.async_all("sensor")
                     if state.attributes.get("model") == "SONOFF TRVZB")
    state = hass.states.get(entity_id)
    assert all(value is None for value in state.attributes["week_schedule"].values())
    async_fire_mqtt_message(hass, "zigbee2mqtt/bridge/devices",
        '[{"friendly_name":"fixture","ieee_address":"0x00124b0012345678","definition":{"model":"TRVZB"}}]')
    await hass.async_block_till_done()
    async_fire_mqtt_message(hass, "zigbee2mqtt/fixture",
        '{"weekly_schedule_monday":"00:00/17 06:00/21.5"}')
    await hass.async_block_till_done()
    state = hass.states.get(entity_id)
    assert state.state == "ready"
    assert state.attributes["week_schedule"]["monday"] == [
        {"start_minute":0, "temperature":17}, {"start_minute":360, "temperature":21.5}]
    async_fire_mqtt_message(hass, "zigbee2mqtt/fixture",
        '{"weekly_schedule_tuesday":"00:00/20"}')
    await hass.async_block_till_done()
    assert hass.states.get(entity_id).attributes["week_schedule"]["monday"] is not None
    async_fire_mqtt_message(hass, "zigbee2mqtt/fixture/availability", '{"state":"offline"}')
    await hass.async_block_till_done()
    offline = hass.states.get(entity_id)
    assert offline.state == "unavailable"
    assert offline.attributes["model"] == "SONOFF TRVZB"
    assert offline.attributes["capabilities"]["max_segments"] == 6
    assert "week_schedule" not in offline.attributes
    async_fire_mqtt_message(hass, "zigbee2mqtt/bridge/state", '{"state":"offline"}')
    async_fire_mqtt_message(hass, "zigbee2mqtt/fixture/availability", "online")
    await hass.async_block_till_done()
    assert hass.states.get(entity_id).state == "unavailable"
    async_fire_mqtt_message(hass, "zigbee2mqtt/bridge/state", '{"state":"online"}')
    async_fire_mqtt_message(hass, "zigbee2mqtt/bridge/devices",
        '[{"friendly_name":"fixture","ieee_address":"0x00124b0012345678","definition":{"model":"TRVZB"}}]')
    await hass.async_block_till_done()
    assert hass.states.get(entity_id).state == "ready"
    assert hass.states.get(entity_id).attributes["week_schedule"]["monday"] is not None
    async_fire_mqtt_message(hass, "zigbee2mqtt/bridge/state", "offline")
    await hass.async_block_till_done()
    assert hass.states.get(entity_id).state == "unavailable"
    async_fire_mqtt_message(hass, "zigbee2mqtt/bridge/state", "online")
    await hass.async_block_till_done()
    assert hass.states.get(entity_id).state == "ready"
    mqtt_mock.async_publish.assert_not_called()
    assert await hass.config_entries.async_unload(entry.entry_id)

@pytest.mark.asyncio
async def test_manual_config_verifies_exact_model(hass: HomeAssistant, mqtt_mock):
    """Only matching reported bridge metadata can create an entry."""
    import asyncio
    import json
    from homeassistant.data_entry_flow import FlowResultType

    result = await hass.config_entries.flow.async_init(DOMAIN, context={"source": SOURCE_USER})
    assert result["type"] is FlowResultType.FORM
    task = asyncio.create_task(hass.config_entries.flow.async_configure(
        result["flow_id"], {"base_topic": "zigbee2mqtt", "friendly_name": "fixture"}))
    await hass.async_block_till_done()
    async_fire_mqtt_message(hass, "zigbee2mqtt/bridge/devices", json.dumps([
        {"friendly_name": "fixture", "definition": {"model": "TRVZB"},
         "ieee_address": "0x00124b0012345678"}
    ]))
    result = await task
    await hass.async_block_till_done()
    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert result["data"]["ieee_address"] == "0x00124b0012345678"
    mqtt_mock.async_publish.assert_not_called()

@pytest.mark.asyncio
async def test_manual_config_rejects_another_model(hass: HomeAssistant, mqtt_mock):
    """Do not subscribe to a schedule based on a friendly name alone."""
    import asyncio
    import json
    from homeassistant.data_entry_flow import FlowResultType

    result = await hass.config_entries.flow.async_init(DOMAIN, context={"source": SOURCE_USER})
    task = asyncio.create_task(hass.config_entries.flow.async_configure(
        result["flow_id"], {"base_topic": "zigbee2mqtt", "friendly_name": "fixture"}))
    await hass.async_block_till_done()
    async_fire_mqtt_message(hass, "zigbee2mqtt/bridge/devices", json.dumps([
        {"friendly_name": "fixture", "definition": {"model": "TS0601"},
         "ieee_address": "0x00124b0012345678"}
    ]))
    result = await task
    assert result["type"] is FlowResultType.FORM
    assert result["errors"] == {"base": "device_not_found"}
    mqtt_mock.async_publish.assert_not_called()
 
@pytest.mark.asyncio
async def test_bundled_card_is_served(hass: HomeAssistant, mqtt_mock, hass_client):
    """The registered static URL returns the shipped card module unchanged."""
    from pathlib import Path
    from homeassistant.setup import async_setup_component
    from custom_components.thermostat_schedule.const import CARD_URL

    assert await async_setup_component(hass, DOMAIN, {})
    client = await hass_client()
    response = await client.get(CARD_URL)
    assert response.status == 200
    bundled = Path(__file__).parent.parent / "custom_components/thermostat_schedule/frontend/thermostat-schedule-card.js"
    assert await response.read() == bundled.read_bytes()
