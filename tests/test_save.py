"""Save service behavior at the authenticated HA/MQTT seam."""
import json
import pytest
from homeassistant.core import Context
from homeassistant.exceptions import HomeAssistantError
from pytest_homeassistant_custom_component.common import MockConfigEntry, async_fire_mqtt_message
from custom_components.thermostat_schedule.const import DOMAIN

pytestmark = pytest.mark.usefixtures("enable_custom_integrations")
BASELINE = [{"start_minute": 0, "temperature": 17}]
TARGET = [{"start_minute": 0, "temperature": 20}, {"start_minute": 360, "temperature": 21.5}]
TOPIC = "zigbee2mqtt/fixture"

@pytest.fixture
async def schedule_sensor(hass, mqtt_mock):
    entry = MockConfigEntry(domain=DOMAIN, title="Fixture SONOFF",
        data={"base_topic":"zigbee2mqtt", "friendly_name":"fixture", "ieee_address":"0x00124b0012345678"},
        unique_id="0x00124b0012345678")
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    entity_id = next(state.entity_id for state in hass.states.async_all("sensor")
                     if state.attributes.get("model") == "SONOFF TRVZB")
    async_fire_mqtt_message(hass, "zigbee2mqtt/bridge/devices", json.dumps([
        {"friendly_name": "fixture", "definition": {"model": "TRVZB"},
         "ieee_address": "0x00124b0012345678"}]))
    async_fire_mqtt_message(hass, TOPIC, '{"weekly_schedule_monday":"00:00/17"}')
    await hass.async_block_till_done()
    yield entity_id
    assert await hass.config_entries.async_unload(entry.entry_id)

async def save(hass, entity_id, user, **changes):
    state = hass.states.get(entity_id)
    identity = state.attributes["device_identity"] if state else "0" * 64
    data = {"entity_id": entity_id, "day": "monday", "segments": TARGET,
            "expected": BASELINE, "request_id": "test-1",
            "expected_device_identity": identity, **changes}
    await hass.services.async_call(DOMAIN, "save_day", data, blocking=True,
        context=Context(user_id=user.id) if user else Context())
    await hass.async_block_till_done()

@pytest.mark.asyncio
async def test_save_awaits_matching_nonretained_report(hass, mqtt_mock, schedule_sensor, hass_admin_user):
    await save(hass, schedule_sensor, hass_admin_user)
    mqtt_mock.async_publish.assert_called_once()
    call = mqtt_mock.async_publish.call_args
    assert call.args[:2] == ("zigbee2mqtt/0x00124b0012345678/set", '{"weekly_schedule_monday": "00:00/20 06:00/21.5"}')
    assert call.kwargs.get("retain", call.args[3] if len(call.args) > 3 else None) is False
    state = hass.states.get(schedule_sensor)
    assert state.attributes["week_schedule"]["monday"] == BASELINE
    assert state.attributes["save_operation"] == {
        "request_id": "test-1", "day": "monday", "status": "pending"}
    async_fire_mqtt_message(hass, TOPIC, '{"weekly_schedule_monday":"00:00/20 06:00/21.5"}', retain=True)
    await hass.async_block_till_done()
    assert hass.states.get(schedule_sensor).attributes["save_operation"]["status"] == "pending"
    async_fire_mqtt_message(hass, TOPIC, '{"weekly_schedule_monday":"00:00/20 06:00/21.5"}')
    await hass.async_block_till_done()
    state = hass.states.get(schedule_sensor)
    assert state.attributes["week_schedule"]["monday"] == TARGET
    assert state.attributes["save_operation"] == {
        "request_id": "test-1", "day": "monday", "status": "confirmed", "evidence": "mqtt_report"}

@pytest.mark.asyncio
@pytest.mark.parametrize("changes", [
    {"day": "tuesday"},
    {"expected": [{"start_minute": 0, "temperature": 18}]},
    {"segments": BASELINE},
    {"segments": [{"start_minute": 15, "temperature": 20}]},
    {"segments": [{"start_minute": 0, "temperature": 20}, {"start_minute": 1, "temperature": 21}]},
    {"segments": [{"start_minute": 0, "temperature": 20.25}]},
    {"segments": [{"start_minute": 0, "temperature": 36}]},
    {"segments": [{"start_minute": 0, "temperature": True}]},
    {"segments": [{"start_minute": 0, "temperature": 20}] + [
        {"start_minute": i * 15, "temperature": 21} for i in range(1,7)]},
])
async def test_invalid_or_unnecessary_write_never_publishes(hass, mqtt_mock, schedule_sensor, hass_admin_user, changes):
    with pytest.raises(HomeAssistantError):
        await save(hass, schedule_sensor, hass_admin_user, **changes)
    mqtt_mock.async_publish.assert_not_called()
    assert hass.states.get(schedule_sensor).attributes["save_operation"] is None

@pytest.mark.asyncio
async def test_reject_duplicate_and_unrelated_report(hass, mqtt_mock, schedule_sensor, hass_admin_user):
    await save(hass, schedule_sensor, hass_admin_user)
    with pytest.raises(HomeAssistantError):
        await save(hass, schedule_sensor, hass_admin_user, request_id="second")
    async_fire_mqtt_message(hass, TOPIC, '{"weekly_schedule_tuesday":"00:00/20 06:00/21.5"}')
    async_fire_mqtt_message(hass, TOPIC, '{"weekly_schedule_monday":"00:00/19"}')
    await hass.async_block_till_done()
    assert hass.states.get(schedule_sensor).attributes["save_operation"]["status"] == "pending"
    mqtt_mock.async_publish.assert_called_once()

@pytest.mark.asyncio
async def test_timeout_error_then_explicit_retry(hass, mqtt_mock, schedule_sensor, hass_admin_user, freezer):
    from datetime import timedelta
    from homeassistant.util import dt as dt_util
    from pytest_homeassistant_custom_component.common import async_fire_time_changed
    await save(hass, schedule_sensor, hass_admin_user)
    async_fire_mqtt_message(hass, TOPIC, '{"weekly_schedule_monday":"00:00/19"}')
    await hass.async_block_till_done()
    freezer.tick(timedelta(seconds=31))
    async_fire_time_changed(hass, dt_util.utcnow())
    await hass.async_block_till_done()
    state = hass.states.get(schedule_sensor)
    assert state.attributes["save_operation"]["status"] == "error"
    assert state.attributes["week_schedule"]["monday"] == [{"start_minute": 0, "temperature": 19}]
    with pytest.raises(HomeAssistantError):
        await save(hass, schedule_sensor, hass_admin_user, request_id="retry-stale")
    await save(hass, schedule_sensor, hass_admin_user, request_id="retry-2",
        expected=[{"start_minute": 0, "temperature": 19}])
    assert mqtt_mock.async_publish.call_count == 2

@pytest.mark.asyncio
@pytest.mark.parametrize("payload", [
    ("zigbee2mqtt/fixture/availability", "offline"),
    ("zigbee2mqtt/bridge/state", "offline"),
    ("zigbee2mqtt/bridge/devices", "[]"),
    ("zigbee2mqtt/bridge/devices", '[{"friendly_name":"fixture","ieee_address":"different","definition":{"model":"TRVZB"}}]'),
])
async def test_offline_or_unverified_identity_never_publishes(hass, mqtt_mock, schedule_sensor, hass_admin_user, payload):
    async_fire_mqtt_message(hass, *payload)
    await hass.async_block_till_done()
    with pytest.raises(HomeAssistantError):
        await save(hass, schedule_sensor, hass_admin_user)
    mqtt_mock.async_publish.assert_not_called()

@pytest.mark.asyncio
async def test_publish_failure_does_not_change_schedule(hass, mqtt_mock, schedule_sensor, hass_admin_user):
    mqtt_mock.async_publish.side_effect = HomeAssistantError("test publish failure")
    with pytest.raises(HomeAssistantError):
        await save(hass, schedule_sensor, hass_admin_user)
    state = hass.states.get(schedule_sensor)
    assert state.attributes["save_operation"]["status"] == "error"
    assert state.attributes["week_schedule"]["monday"] == BASELINE
    mqtt_mock.async_publish.side_effect = None
    await save(hass, schedule_sensor, hass_admin_user, request_id="retry")
    assert mqtt_mock.async_publish.call_count == 2

@pytest.mark.asyncio
async def test_save_requires_authenticated_exact_sensor(hass, mqtt_mock, schedule_sensor, hass_admin_user):
    with pytest.raises(HomeAssistantError):
        await save(hass, schedule_sensor, None)
    with pytest.raises(HomeAssistantError):
        await save(hass, "sensor.other", hass_admin_user)
    mqtt_mock.async_publish.assert_not_called()

@pytest.mark.asyncio
async def test_confirms_semantically_equal_report(hass, mqtt_mock, schedule_sensor, hass_admin_user):
    await save(hass, schedule_sensor, hass_admin_user)
    async_fire_mqtt_message(hass, TOPIC, '{"weekly_schedule_monday":"00:00/20.0 01:00/20 06:00/21.5"}')
    await hass.async_block_till_done()
    assert hass.states.get(schedule_sensor).attributes["save_operation"]["status"] == "confirmed"

@pytest.mark.asyncio
async def test_read_only_user_cannot_save(hass, mqtt_mock, schedule_sensor, hass_read_only_user):
    with pytest.raises(HomeAssistantError):
        await save(hass, schedule_sensor, hass_read_only_user)
    mqtt_mock.async_publish.assert_not_called()

@pytest.mark.asyncio
async def test_identity_change_during_save_prevents_confirmation(hass, mqtt_mock, schedule_sensor, hass_admin_user):
    await save(hass, schedule_sensor, hass_admin_user)
    async_fire_mqtt_message(hass, "zigbee2mqtt/bridge/devices", "[]")
    async_fire_mqtt_message(hass, TOPIC, '{"weekly_schedule_monday":"00:00/20 06:00/21.5"}')
    await hass.async_block_till_done()
    state = hass.states.get(schedule_sensor)
    assert state.attributes["save_operation"]["status"] == "error"
    assert state.attributes["week_schedule"]["monday"] is None

@pytest.mark.asyncio
async def test_six_transitions_with_redundant_final_interval(hass, mqtt_mock, schedule_sensor, hass_admin_user):
    target = [
        {"start_minute": 0, "temperature": 17},
        {"start_minute": 315, "temperature": 22.5},
        {"start_minute": 525, "temperature": 18},
        {"start_minute": 900, "temperature": 21},
        {"start_minute": 1170, "temperature": 16.5},
    ]
    await save(hass, schedule_sensor, hass_admin_user, segments=target)
    call = mqtt_mock.async_publish.call_args
    assert json.loads(call.args[1]) == {"weekly_schedule_monday":
        "00:00/17 05:15/22.5 08:45/18 15:00/21 19:30/16.5"}
    async_fire_mqtt_message(hass, TOPIC, json.dumps({
        "weekly_schedule_monday": "00:00/17 05:15/22.5 08:45/18 15:00/21 19:30/16.5 22:45/16.5",
        **{f"weekly_schedule_{day}": "00:00/18" for day in
           ("tuesday", "wednesday", "thursday", "friday", "saturday", "sunday")},
        "system_mode": "heat", "current_heating_setpoint": 21,
    }))
    await hass.async_block_till_done()
    state = hass.states.get(schedule_sensor)
    assert state.attributes["save_operation"]["status"] == "confirmed"
    assert state.attributes["week_schedule"]["monday"] == target
    assert mqtt_mock.async_publish.call_count == 1

@pytest.mark.asyncio
async def test_disconnected_broker_blocks_publish(hass, mqtt_mock, schedule_sensor, hass_admin_user, monkeypatch):
    from homeassistant.components import mqtt
    monkeypatch.setattr(mqtt, "is_connected", lambda _hass: False)
    with pytest.raises(HomeAssistantError):
        await save(hass, schedule_sensor, hass_admin_user)
    mqtt_mock.async_publish.assert_not_called()

@pytest.mark.asyncio
async def test_off_grid_report_can_be_explicitly_corrected(hass, mqtt_mock, schedule_sensor, hass_admin_user):
    baseline = [{"start_minute": 0, "temperature": 18.1},
                {"start_minute": 427, "temperature": 20.13}]
    async_fire_mqtt_message(hass, TOPIC, '{"weekly_schedule_monday":"00:00/18.1 07:07/20.13"}')
    await hass.async_block_till_done()
    assert hass.states.get(schedule_sensor).attributes["week_schedule"]["monday"] == baseline
    with pytest.raises(HomeAssistantError):
        await save(hass, schedule_sensor, hass_admin_user, segments=baseline, expected=baseline)
    mqtt_mock.async_publish.assert_not_called()
    await save(hass, schedule_sensor, hass_admin_user, expected=baseline)
    assert json.loads(mqtt_mock.async_publish.call_args.args[1]) == {
        "weekly_schedule_monday": "00:00/20 06:00/21.5"}

@pytest.mark.asyncio
@pytest.mark.parametrize("disconnect", ["broker", "bridge", "device"])
async def test_disconnect_requires_new_day_evidence(hass, mqtt_mock, schedule_sensor,
                                                    hass_admin_user, disconnect):
    from homeassistant.components.mqtt.const import MQTT_CONNECTION_STATE
    from homeassistant.helpers.dispatcher import async_dispatcher_send
    if disconnect == "broker":
        async_dispatcher_send(hass, MQTT_CONNECTION_STATE, False)
    elif disconnect == "bridge":
        async_fire_mqtt_message(hass, "zigbee2mqtt/bridge/state", "offline")
    else:
        async_fire_mqtt_message(hass, TOPIC + "/availability", "offline")
    await hass.async_block_till_done()
    assert hass.states.get(schedule_sensor).state == "unavailable"
    if disconnect == "broker":
        async_dispatcher_send(hass, MQTT_CONNECTION_STATE, True)
    elif disconnect == "bridge":
        async_fire_mqtt_message(hass, "zigbee2mqtt/bridge/state", "online")
    else:
        async_fire_mqtt_message(hass, TOPIC + "/availability", "online")
    async_fire_mqtt_message(hass, "zigbee2mqtt/bridge/devices", json.dumps([
        {"friendly_name": "fixture", "definition": {"model": "TRVZB"},
         "ieee_address": "0x00124b0012345678"}]))
    await hass.async_block_till_done()
    with pytest.raises(HomeAssistantError):
        await save(hass, schedule_sensor, hass_admin_user)
    assert hass.states.get(schedule_sensor).attributes["write_eligible_days"] == []
    async_fire_mqtt_message(hass, TOPIC, '{"weekly_schedule_monday":"00:00/17"}', retain=True)
    async_fire_mqtt_message(hass, TOPIC, '{"weekly_schedule_tuesday":"00:00/17"}')
    await hass.async_block_till_done()
    assert hass.states.get(schedule_sensor).attributes["write_eligible_days"] == ["tuesday"]
    with pytest.raises(HomeAssistantError):
        await save(hass, schedule_sensor, hass_admin_user)
    mqtt_mock.async_publish.assert_not_called()
    async_fire_mqtt_message(hass, TOPIC, '{"weekly_schedule_monday":"00:00/17"}')
    await hass.async_block_till_done()
    assert hass.states.get(schedule_sensor).attributes["write_eligible_days"] == ["monday", "tuesday"]
    await save(hass, schedule_sensor, hass_admin_user)
    mqtt_mock.async_publish.assert_called_once()

@pytest.mark.asyncio
@pytest.mark.parametrize("publish_fails", [False, True])
async def test_report_during_publish_needs_successful_publish(hass, mqtt_mock, schedule_sensor,
                                                              hass_admin_user, publish_fails):
    async def publish(*args, **kwargs):
        async_fire_mqtt_message(hass, TOPIC, '{"weekly_schedule_monday":"00:00/20 06:00/21.5"}')
        await hass.async_block_till_done()
        assert hass.states.get(schedule_sensor).attributes["save_operation"]["status"] == "pending"
        if publish_fails:
            raise HomeAssistantError("test publish failed after matching report")
    mqtt_mock.async_publish.side_effect = publish
    if publish_fails:
        with pytest.raises(HomeAssistantError):
            await save(hass, schedule_sensor, hass_admin_user)
    else:
        await save(hass, schedule_sensor, hass_admin_user)
    state = hass.states.get(schedule_sensor)
    assert state.attributes["save_operation"]["status"] == ("error" if publish_fails else "confirmed")
    assert state.attributes["week_schedule"]["monday"] == TARGET

@pytest.mark.asyncio
async def test_initial_retained_report_is_visible_but_waits_for_nonretained_day(hass, mqtt_mock,
                                                                         schedule_sensor, hass_admin_user):
    async_fire_mqtt_message(hass, TOPIC,
        '{"weekly_schedule_friday":"00:00/17","weekly_schedule_wednesday":"00:00/17"}', retain=True)
    await hass.async_block_till_done()
    state = hass.states.get(schedule_sensor)
    assert state.attributes["schedule_freshness"]["friday"] == "cached"
    assert state.attributes["write_eligible_days"] == ["monday"]
    assert state.attributes["week_schedule"]["friday"] == BASELINE
    with pytest.raises(HomeAssistantError):
        await save(hass, schedule_sensor, hass_admin_user, day="friday")
    mqtt_mock.async_publish.assert_not_called()
    async_fire_mqtt_message(hass, TOPIC, '{"weekly_schedule_friday":"00:00/17","weekly_schedule_wednesday":"00:00/17"}')
    await hass.async_block_till_done()
    assert hass.states.get(schedule_sensor).attributes["write_eligible_days"] == ["monday", "wednesday", "friday"]
    await save(hass, schedule_sensor, hass_admin_user, day="friday")
    mqtt_mock.async_publish.assert_called_once()

@pytest.mark.asyncio
@pytest.mark.parametrize("changes", [
    {},
    {"expected_device_identity": ""},
    {"expected_device_identity": "A" * 64},
    {"expected_device_identity": "a" * 63},
    {"expected_device_identity": "g" * 64},
    {"expected_device_identity": "a" * 64 + "\n"},
    {"expected_device_identity": "1" * 64},
])
async def test_save_requires_exact_device_identity(hass, mqtt_mock, schedule_sensor, hass_admin_user, changes):
    import voluptuous as vol
    with pytest.raises((HomeAssistantError, vol.Invalid)):
        await hass.services.async_call(DOMAIN, "save_day", {
            "entity_id": schedule_sensor, "day": "monday", "segments": TARGET,
            "expected": BASELINE, "request_id": "identity", **changes,
        }, blocking=True, context=Context(user_id=hass_admin_user.id))
    mqtt_mock.async_publish.assert_not_called()
    assert hass.states.get(schedule_sensor).attributes["save_operation"] is None

@pytest.mark.asyncio
@pytest.mark.parametrize("changes", [
    {"sources": ["tuesday"], "reported": "00:00/18"},
    {"sources": ["tuesday", "wednesday"], "reported": "00:00/17"},
    {"sources": ["tuesday"], "reported": "00:00/17", "retain": True},
    {"sources": ["tuesday"], "reported": None},
    {"sources": ["tuesday", "tuesday"], "reported": "00:00/17"},
    {"sources": ["monday"], "reported": "00:00/17"},
])
async def test_copy_source_must_be_fresh_unchanged_and_distinct(
    hass, mqtt_mock, schedule_sensor, hass_admin_user, changes,
):
    if changes["reported"] is not None:
        async_fire_mqtt_message(hass, TOPIC, json.dumps({
            "weekly_schedule_tuesday": changes["reported"]
        }), retain=changes.get("retain", False))
        await hass.async_block_till_done()
    with pytest.raises(HomeAssistantError):
        await save(hass, schedule_sensor, hass_admin_user,
            expected_copy_sources=[{"day": day, "expected": BASELINE} for day in changes["sources"]])
    mqtt_mock.async_publish.assert_not_called()
    assert hass.states.get(schedule_sensor).attributes["save_operation"] is None


@pytest.mark.asyncio
async def test_copy_with_multiple_fresh_sources_publishes_only_target(
    hass, mqtt_mock, schedule_sensor, hass_admin_user,
):
    async_fire_mqtt_message(hass, TOPIC,
        '{"weekly_schedule_tuesday":"00:00/17","weekly_schedule_wednesday":"00:00/17"}')
    await hass.async_block_till_done()
    await save(hass, schedule_sensor, hass_admin_user, expected_copy_sources=[
        {"day": "tuesday", "expected": BASELINE},
        {"day": "wednesday", "expected": BASELINE},
    ])
    mqtt_mock.async_publish.assert_called_once()
    assert json.loads(mqtt_mock.async_publish.call_args.args[1]) == {
        "weekly_schedule_monday": "00:00/20 06:00/21.5"}

@pytest.mark.asyncio
@pytest.mark.parametrize("sources", [
    [{"day":"tuesday","expected":BASELINE}] * 7,
    [{"day":"invalid","expected":BASELINE}],
    [{"day":"tuesday"}],
    [{"day":"tuesday","expected":BASELINE,"entity_id":"sensor.other"}],
])
async def test_copy_source_schema_rejects_malformed_or_arbitrary_routing(
    hass, mqtt_mock, schedule_sensor, hass_admin_user, sources,
):
    import voluptuous as vol
    with pytest.raises(vol.Invalid):
        await save(hass, schedule_sensor, hass_admin_user, expected_copy_sources=sources)
    mqtt_mock.async_publish.assert_not_called()
