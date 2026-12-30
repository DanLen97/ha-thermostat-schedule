"""HA configuration, dynamic verified binding, and target isolation."""
import asyncio
import json

import pytest
import voluptuous as vol
from homeassistant.config_entries import SOURCE_USER, ConfigEntryState
from homeassistant.core import Context
from homeassistant.data_entry_flow import FlowResultType
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import device_registry as dr, entity_registry as er
from pytest_homeassistant_custom_component.common import MockConfigEntry, async_fire_mqtt_message

from custom_components.thermostat_schedule.const import DOMAIN
from custom_components.thermostat_schedule.identity import DeviceIdentity

pytestmark = pytest.mark.usefixtures("enable_custom_integrations")

A = "0x00124b0012345678"
B = "0x00124b0012345679"
C = "0x00124b0012345680"
BASE = "site/heating"
BASELINE = [{"start_minute": 0, "temperature": 17}]
TARGET = [{"start_minute": 0, "temperature": 20}]


def metadata(ieee, name, model):
    return {"ieee_address": ieee, "friendly_name": name, "definition": {"model": model}}


async def report_devices(hass, base, *devices):
    async_fire_mqtt_message(hass, f"{base}/bridge/devices", json.dumps(devices))
    await hass.async_block_till_done()


async def configure_step(hass, flow_id, values, base, devices):
    task = asyncio.create_task(hass.config_entries.flow.async_configure(flow_id, values))
    await hass.async_block_till_done()
    async_fire_mqtt_message(hass, f"{base}/bridge/devices", json.dumps(devices))
    result = await task
    await hass.async_block_till_done()
    return result


@pytest.mark.asyncio
async def test_discovery_selector_only_supported_and_revalidates_current_name(hass, mqtt_mock):
    devices = [metadata(A, "bath", "TRVZB"), metadata(B, "bedroom", "368308_2010"),
               metadata(C, "unsupported", "TS0601")]
    result = await hass.config_entries.flow.async_init(DOMAIN, context={"source": SOURCE_USER})
    result = await configure_step(hass, result["flow_id"], {"base_topic": BASE}, BASE, devices)
    assert result["type"] is FlowResultType.FORM
    assert result["step_id"] == "select_device"
    assert result["data_schema"]({"device": A})["device"] == A
    assert result["data_schema"]({"device": B})["device"] == B
    with pytest.raises(vol.Invalid):
        result["data_schema"]({"device": C})
    result = await configure_step(hass, result["flow_id"], {"device": B}, BASE, [
        metadata(A, "bath", "TRVZB"), metadata(B, "new bedroom", "368308_2010")])
    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert result["data"] == {"base_topic": BASE, "friendly_name": "new bedroom",
                              "ieee_address": B, "model": "368308_2010", "auto_load_card": False}
    assert result["result"].unique_id == DeviceIdentity(BASE, B).key
    mqtt_mock.async_publish.assert_not_called()


@pytest.mark.asyncio
async def test_manual_ieee_requires_verified_metadata(hass, mqtt_mock):
    result = await hass.config_entries.flow.async_init(DOMAIN, context={"source": SOURCE_USER})
    result = await configure_step(hass, result["flow_id"], {"base_topic": BASE, "friendly_name": A.upper()},
                                  BASE, [metadata(A, "bath", "TRVZB")])
    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert result["data"]["friendly_name"] == "bath"
    assert result["result"].unique_id == DeviceIdentity(BASE, A).key
    mqtt_mock.async_publish.assert_not_called()


async def setup_sensor(hass, base=BASE, ieee=A, name="bath", model="TRVZB"):
    identity = DeviceIdentity(base, ieee)
    entry = MockConfigEntry(domain=DOMAIN, title=name, data={
        "base_topic": base, "friendly_name": name, "ieee_address": ieee, "model": model,
    }, unique_id=identity.key)
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    entity_id = er.async_get(hass).async_get_entity_id("sensor", DOMAIN, f"{identity.key}_native_schedule")
    assert entity_id is not None
    return entry, entity_id


async def save(hass, entity_id, user, request="test", expected=BASELINE):
    await hass.services.async_call(DOMAIN, "save_day", {
        "entity_id": entity_id, "day": "monday", "segments": TARGET,
        "expected": expected, "request_id": request,
        "expected_device_identity": hass.states.get(entity_id).attributes["device_identity"],
    }, blocking=True, context=Context(user_id=user.id))
    await hass.async_block_till_done()


async def report_day(hass, topic, temperature, retain=False):
    async_fire_mqtt_message(hass, topic, json.dumps({"weekly_schedule_monday": f"00:00/{temperature}"}), retain=retain)
    await hass.async_block_till_done()


@pytest.mark.asyncio
async def test_two_instances_same_ieee_distinct_registry_identity_and_save(hass, mqtt_mock, hass_admin_user):
    first_base, second_base = "site/left", "site/right"
    first_entry, first = await setup_sensor(hass, first_base)
    second_entry, second = await setup_sensor(hass, second_base, model="368308_2010")
    assert first != second
    registry = dr.async_get(hass)
    left_device = registry.async_get_device(identifiers={(DOMAIN, DeviceIdentity(first_base, A).key)})
    right_device = registry.async_get_device(identifiers={(DOMAIN, DeviceIdentity(second_base, A).key)})
    assert left_device and right_device and left_device.id != right_device.id
    await report_devices(hass, first_base, metadata(A, "bath", "TRVZB"))
    await report_devices(hass, second_base, metadata(A, "bath", "368308_2010"))
    await report_day(hass, f"{first_base}/bath", 17)
    async_fire_mqtt_message(hass, f"{second_base}/bath",
        '{"monday_temp_1":"19","monday_hour_1":"24","monday_minute_1":"00"}')
    await hass.async_block_till_done()
    assert hass.states.get(first).attributes["week_schedule"]["monday"] == BASELINE
    assert hass.states.get(second).attributes["week_schedule"]["monday"] == [{"start_minute": 0, "temperature": 19}]
    await save(hass, first, hass_admin_user)
    assert mqtt_mock.async_publish.call_args.args[0] == f"{first_base}/{A}/set"
    assert hass.states.get(second).attributes["save_operation"] is None
    await save(hass, second, hass_admin_user, request="second", expected=[{"start_minute":0,"temperature":19}])
    assert mqtt_mock.async_publish.call_args.args[0] == f"{second_base}/{A}/set"
    assert await hass.config_entries.async_unload(first_entry.entry_id)
    assert await hass.config_entries.async_unload(second_entry.entry_id)


@pytest.mark.asyncio
async def test_overlapping_base_namespace_rejected_before_discovery(hass, mqtt_mock):
    await setup_sensor(hass, "site")
    result = await hass.config_entries.flow.async_init(DOMAIN, context={"source": SOURCE_USER})
    result = await hass.config_entries.flow.async_configure(result["flow_id"], {"base_topic": "site/heating"})
    assert result["type"] is FlowResultType.FORM
    assert result["errors"] == {"base": "overlapping_base"}
    mqtt_mock.async_publish.assert_not_called()


@pytest.mark.asyncio
async def test_rename_rebind_ignores_old_topic_and_requires_new_day_evidence(hass, mqtt_mock, hass_admin_user):
    entry, entity_id = await setup_sensor(hass)
    old_topic = f"{BASE}/bath"
    new_topic = f"{BASE}/bath-renamed"
    await report_day(hass, old_topic, 31)  # before metadata
    assert hass.states.get(entity_id).attributes["week_schedule"]["monday"] is None
    await report_devices(hass, BASE, metadata(A, "bath", "TRVZB"))
    await report_day(hass, old_topic, 17)
    await save(hass, entity_id, hass_admin_user)
    # Queue the old-topic report with the metadata change; generation must win
    # even before the asynchronous unsubscribe completes.
    async_fire_mqtt_message(hass, f"{BASE}/bridge/devices", json.dumps([
        metadata(A, "bath-renamed", "TRVZB"), metadata(B, "bath", "TRVZB")]))
    async_fire_mqtt_message(hass, old_topic, '{"weekly_schedule_monday":"00:00/20"}')
    await hass.async_block_till_done()
    state = hass.states.get(entity_id)
    assert state.attributes["save_operation"]["status"] == "error"
    assert state.attributes["week_schedule"]["monday"] == BASELINE
    assert state.attributes["write_eligible_days"] == []
    assert entry.data["friendly_name"] == "bath-renamed"
    same_entity = er.async_get(hass).async_get_entity_id("sensor", DOMAIN,
                      f"{DeviceIdentity(BASE, A).key}_native_schedule")
    assert same_entity == entity_id
    await report_day(hass, old_topic, 29)
    async_fire_mqtt_message(hass, old_topic + "/availability", "offline")
    await hass.async_block_till_done()
    assert hass.states.get(entity_id).state == "ready"
    assert hass.states.get(entity_id).attributes["week_schedule"]["monday"] == BASELINE
    await report_day(hass, new_topic, 17, retain=True)
    with pytest.raises(HomeAssistantError):
        await save(hass, entity_id, hass_admin_user, "stale")
    assert mqtt_mock.async_publish.call_count == 1
    await report_day(hass, new_topic, 18)
    with pytest.raises(HomeAssistantError):
        await save(hass, entity_id, hass_admin_user, "conflict")
    await save(hass, entity_id, hass_admin_user, "reviewed", expected=[{"start_minute":0,"temperature":18}])
    assert mqtt_mock.async_publish.call_count == 2
    assert mqtt_mock.async_publish.call_args.args[0] == f"{BASE}/{A}/set"
    await report_day(hass, new_topic, 20)
    assert hass.states.get(entity_id).attributes["save_operation"]["status"] == "confirmed"
    assert await hass.config_entries.async_unload(entry.entry_id)


@pytest.mark.asyncio
async def test_ambiguous_live_metadata_invalidates_and_blocks_write(hass, mqtt_mock, hass_admin_user):
    entry, entity_id = await setup_sensor(hass)
    await report_devices(hass, BASE, metadata(A, "bath", "TRVZB"))
    await report_day(hass, f"{BASE}/bath", 17)
    await report_devices(hass, BASE, metadata(A, "bath", "TRVZB"),
                         metadata(B, A, "unsupported"))
    assert hass.states.get(entity_id).attributes["write_eligible_days"] == []
    await report_day(hass, f"{BASE}/bath", 19)
    assert hass.states.get(entity_id).attributes["week_schedule"]["monday"] is None
    with pytest.raises(HomeAssistantError):
        await save(hass, entity_id, hass_admin_user)
    mqtt_mock.async_publish.assert_not_called()
    assert await hass.config_entries.async_unload(entry.entry_id)

@pytest.mark.asyncio
async def test_manual_fallback_from_missing_metadata_then_exact_verification(hass, mqtt_mock):
    result = await hass.config_entries.flow.async_init(DOMAIN, context={"source": SOURCE_USER})
    result = await configure_step(hass, result["flow_id"], {"base_topic": BASE}, BASE, [])
    assert result["step_id"] == "manual"
    assert result["errors"] == {"base":"device_not_found"}
    result = await configure_step(hass, result["flow_id"], {"friendly_name": A}, BASE,
                                  [metadata(A, "bath", "unsupported")])
    assert result["step_id"] == "manual"
    assert result["errors"] == {"base":"device_not_found"}
    result = await configure_step(hass, result["flow_id"], {"friendly_name": A}, BASE,
                                  [metadata(A, "bath", "368308_2010")])
    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert result["data"]["model"] == "368308_2010"
    mqtt_mock.async_publish.assert_not_called()


@pytest.mark.asyncio
async def test_duplicate_identity_rejected_only_within_same_base(hass, mqtt_mock):
    records = [metadata(A, "bath", "TRVZB")]
    for base in ("site/left", "site/right"):
        flow = await hass.config_entries.flow.async_init(DOMAIN, context={"source": SOURCE_USER})
        result = await configure_step(hass, flow["flow_id"],
            {"base_topic":base, "friendly_name":A}, base, records)
        assert result["type"] is FlowResultType.CREATE_ENTRY
    flow = await hass.config_entries.flow.async_init(DOMAIN, context={"source": SOURCE_USER})
    result = await configure_step(hass, flow["flow_id"],
        {"base_topic":"site/left", "friendly_name":A}, "site/left",
        [metadata(A, "renamed", "TRVZB")])
    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "already_configured"
    mqtt_mock.async_publish.assert_not_called()


@pytest.mark.asyncio
async def test_selection_rejects_model_substitution_before_creation(hass, mqtt_mock):
    flow = await hass.config_entries.flow.async_init(DOMAIN, context={"source": SOURCE_USER})
    result = await configure_step(hass, flow["flow_id"], {"base_topic": BASE}, BASE,
        [metadata(A, "bath", "TRVZB")])
    result = await configure_step(hass, result["flow_id"], {"device":A}, BASE,
        [metadata(A, "bath", "368308_2010")])
    assert result["type"] is FlowResultType.FORM
    assert result["errors"] == {"base":"device_not_found"}
    mqtt_mock.async_publish.assert_not_called()


@pytest.mark.asyncio
async def test_rename_detected_on_restart_preserves_registry_and_model(hass, mqtt_mock, hass_admin_user):
    entry, entity_id = await setup_sensor(hass, model="368308_2010")
    device_id = er.async_get(hass).async_get(entity_id).device_id
    await report_devices(hass, BASE, metadata(A, "bath-renamed", "368308_2010"))
    async_fire_mqtt_message(hass, f"{BASE}/bath-renamed",
        '{"monday_temp_1":"17","monday_hour_1":"24","monday_minute_1":"00"}', retain=True)
    await hass.async_block_till_done()
    state = hass.states.get(entity_id)
    assert state.attributes["model"] == "Lidl Silvercrest 368308_2010"
    assert state.attributes["week_schedule"]["monday"] == BASELINE
    assert state.attributes["write_eligible_days"] == []
    with pytest.raises(HomeAssistantError):
        await save(hass, entity_id, hass_admin_user)
    async_fire_mqtt_message(hass, f"{BASE}/bath-renamed",
        '{"monday_temp_1":"17","monday_hour_1":"24","monday_minute_1":"00"}')
    await hass.async_block_till_done()
    assert hass.states.get(entity_id).attributes["write_eligible_days"] == ["monday"]
    assert entry.data["friendly_name"] == "bath-renamed"
    assert dr.async_get(hass).async_get(device_id).name == "bath-renamed"
    assert mqtt_mock.async_publish.call_count == 0
    assert await hass.config_entries.async_unload(entry.entry_id)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    await report_devices(hass, BASE, metadata(A, "bath-renamed", "368308_2010"))
    assert er.async_get(hass).async_get_entity_id("sensor", DOMAIN,
        f"{DeviceIdentity(BASE, A).key}_native_schedule") == entity_id
    assert er.async_get(hass).async_get(entity_id).device_id == device_id
    assert await hass.config_entries.async_unload(entry.entry_id)

@pytest.mark.asyncio
async def test_invalid_overlapping_existing_entries_do_not_load(hass, mqtt_mock):
    entries = []
    for base in ("site", "site/heating"):
        entry = MockConfigEntry(domain=DOMAIN, title="bath", data={
            "base_topic":base, "friendly_name":"bath", "ieee_address":A, "model":"TRVZB",
        }, unique_id=DeviceIdentity(base,A).key)
        entry.add_to_hass(hass)
        entries.append(entry)
    assert not await hass.config_entries.async_setup(entries[0].entry_id)
    await hass.async_block_till_done()
    assert all(entry.state is ConfigEntryState.SETUP_ERROR for entry in entries)
    assert not hass.states.async_all("sensor")
    mqtt_mock.async_publish.assert_not_called()

@pytest.mark.asyncio
async def test_legacy_entry_blocks_duplicate_before_it_has_migrated(hass, mqtt_mock):
    legacy = MockConfigEntry(domain=DOMAIN, title="legacy bath", version=1, unique_id=A,
        data={"base_topic":BASE,"friendly_name":"bath","ieee_address":A})
    legacy.add_to_hass(hass)
    flow = await hass.config_entries.flow.async_init(DOMAIN, context={"source":SOURCE_USER})
    result = await configure_step(hass, flow["flow_id"],
        {"base_topic":BASE,"friendly_name":A}, BASE, [metadata(A,"bath","TRVZB")])
    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "already_configured"
    assert hass.config_entries.async_entries(DOMAIN) == [legacy]
    mqtt_mock.async_publish.assert_not_called()


@pytest.mark.asyncio
async def test_migration_preserves_existing_dashboard_entity_and_device_id(hass, mqtt_mock):
    legacy = MockConfigEntry(domain=DOMAIN, title="legacy bath", version=1, unique_id=A,
        data={"base_topic":BASE,"friendly_name":"bath","ieee_address":A})
    legacy.add_to_hass(hass)
    devices = dr.async_get(hass)
    original_device = devices.async_get_or_create(config_entry_id=legacy.entry_id,
        identifiers={(DOMAIN,A)}, name="bath")
    entities = er.async_get(hass)
    original_entity = entities.async_get_or_create("sensor",DOMAIN,f"{A}_native_schedule",
        config_entry=legacy,device_id=original_device.id,suggested_object_id="dashboard_native_schedule")
    assert await hass.config_entries.async_setup(legacy.entry_id)
    await hass.async_block_till_done()
    key = DeviceIdentity(BASE,A).key
    assert legacy.version == 2
    assert legacy.unique_id == key
    assert entities.async_get_entity_id("sensor",DOMAIN,f"{key}_native_schedule") == original_entity.entity_id
    assert entities.async_get_entity_id("sensor",DOMAIN,f"{A}_native_schedule") is None
    assert devices.async_get_device(identifiers={(DOMAIN,key)}).id == original_device.id
    assert devices.async_get_device(identifiers={(DOMAIN,A)}) is None
    assert len(hass.states.async_all("sensor")) == 1
    await report_devices(hass,BASE,metadata(A,"new bath","TRVZB"))
    assert legacy.data["friendly_name"] == "new bath"
    await report_day(hass,f"{BASE}/new bath",17)
    assert hass.states.get(original_entity.entity_id).attributes["week_schedule"]["monday"] == BASELINE
    assert entities.async_get(original_entity.entity_id).device_id == original_device.id
    assert await hass.config_entries.async_unload(legacy.entry_id)
    assert await hass.config_entries.async_setup(legacy.entry_id)
    await hass.async_block_till_done()
    assert len(hass.states.async_all("sensor")) == 1
    assert entities.async_get_entity_id("sensor",DOMAIN,f"{key}_native_schedule") == original_entity.entity_id
    assert await hass.config_entries.async_unload(legacy.entry_id)
    mqtt_mock.async_publish.assert_not_called()

@pytest.mark.asyncio
async def test_reload_cannot_bypass_retained_rename_guard(hass, mqtt_mock, hass_admin_user):
    entry, entity_id = await setup_sensor(hass)
    await report_devices(hass, BASE, metadata(A, "bath", "TRVZB"))
    await report_day(hass, f"{BASE}/bath", 17)
    await report_devices(hass, BASE, metadata(A, "new-bath", "TRVZB"))
    await report_day(hass, f"{BASE}/new-bath", 17, retain=True)
    assert hass.states.get(entity_id).attributes["write_eligible_days"] == []
    assert entry.data["friendly_name"] == "new-bath"
    assert await hass.config_entries.async_unload(entry.entry_id)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    await report_devices(hass, BASE, metadata(A, "new-bath", "TRVZB"))
    await report_day(hass, f"{BASE}/new-bath", 17, retain=True)
    assert hass.states.get(entity_id).attributes["week_schedule"]["monday"] == BASELINE
    assert hass.states.get(entity_id).attributes["write_eligible_days"] == []
    with pytest.raises(HomeAssistantError):
        await save(hass, entity_id, hass_admin_user)
    mqtt_mock.async_publish.assert_not_called()
    await report_day(hass, f"{BASE}/new-bath", 17)
    assert hass.states.get(entity_id).attributes["write_eligible_days"] == ["monday"]
    await save(hass, entity_id, hass_admin_user)
    mqtt_mock.async_publish.assert_called_once()
    assert await hass.config_entries.async_unload(entry.entry_id)

@pytest.mark.asyncio
async def test_migration_refuses_conflicting_registry_entries_without_mutation(hass, mqtt_mock):
    legacy = MockConfigEntry(domain=DOMAIN,title="legacy bath",version=1,unique_id=A,
        data={"base_topic":BASE,"friendly_name":"bath","ieee_address":A})
    legacy.add_to_hass(hass)
    key = DeviceIdentity(BASE,A).key
    devices = dr.async_get(hass)
    original_device = devices.async_get_or_create(config_entry_id=legacy.entry_id,
        identifiers={(DOMAIN,A)},name="bath")
    entities = er.async_get(hass)
    old = entities.async_get_or_create("sensor",DOMAIN,f"{A}_native_schedule",
        config_entry=legacy,device_id=original_device.id,suggested_object_id="dashboard")
    conflicting = entities.async_get_or_create("sensor",DOMAIN,f"{key}_native_schedule",
        config_entry=legacy,device_id=original_device.id,suggested_object_id="conflicting")
    assert not await hass.config_entries.async_setup(legacy.entry_id)
    await hass.async_block_till_done()
    assert legacy.version == 1
    assert legacy.unique_id == A
    assert entities.async_get_entity_id("sensor",DOMAIN,f"{A}_native_schedule") == old.entity_id
    assert entities.async_get_entity_id("sensor",DOMAIN,f"{key}_native_schedule") == conflicting.entity_id
    assert devices.async_get_device(identifiers={(DOMAIN,A)}).id == original_device.id
    assert devices.async_get_device(identifiers={(DOMAIN,key)}) is None
    assert not hass.states.async_all("sensor")
    mqtt_mock.async_publish.assert_not_called()

@pytest.mark.asyncio
async def test_reused_entity_id_rejects_old_device_identity(hass, mqtt_mock, hass_admin_user):
    """Identical native schedules are not sufficient proof of the same target."""
    first_entry, first = await setup_sensor(hass, "site/left", name="bath")
    await report_devices(hass, "site/left", metadata(A, "bath", "TRVZB"))
    await report_day(hass, "site/left/bath", 17)
    old_token = hass.states.get(first).attributes.get("device_identity")
    assert await hass.config_entries.async_unload(first_entry.entry_id)
    er.async_get(hass).async_remove(first)

    second_entry, second = await setup_sensor(hass, "site/right", name="bath")
    assert first == second
    await report_devices(hass, "site/right", metadata(A, "bath", "TRVZB"))
    await report_day(hass, "site/right/bath", 17)
    state = hass.states.get(second)
    new_token = state.attributes.get("device_identity")
    assert state.attributes["week_schedule"]["monday"] == BASELINE
    assert state.attributes["write_eligible_days"] == ["monday"]
    assert isinstance(old_token, str) and len(old_token) == 64
    assert isinstance(new_token, str) and len(new_token) == 64 and new_token != old_token
    service_data = {
        "entity_id": first, "day": "monday", "segments": TARGET,
        "expected": BASELINE, "request_id": "replacement",
        "expected_device_identity": old_token,
    }
    with pytest.raises(HomeAssistantError, match="identity"):
        await hass.services.async_call(DOMAIN, "save_day", service_data, blocking=True,
            context=Context(user_id=hass_admin_user.id))
    mqtt_mock.async_publish.assert_not_called()
    assert hass.states.get(second).attributes["save_operation"] is None
    await hass.services.async_call(DOMAIN, "save_day", {
        **service_data, "expected_device_identity": new_token,
    }, blocking=True, context=Context(user_id=hass_admin_user.id))
    assert mqtt_mock.async_publish.call_args.args[0] == f"site/right/{A}/set"
    assert await hass.config_entries.async_unload(second_entry.entry_id)

@pytest.mark.asyncio
async def test_identity_token_stable_on_rename_reload_and_unavailability(hass, mqtt_mock):
    entry, entity_id = await setup_sensor(hass)
    token = hass.states.get(entity_id).attributes.get("device_identity")
    assert isinstance(token, str) and len(token) == 64
    await report_devices(hass, BASE, metadata(A, "renamed", "TRVZB"))
    assert hass.states.get(entity_id).attributes["device_identity"] == token
    async_fire_mqtt_message(hass, f"{BASE}/renamed/availability", "offline")
    await hass.async_block_till_done()
    assert hass.states.get(entity_id).state == "unavailable"
    assert hass.states.get(entity_id).attributes["device_identity"] == token
    assert await hass.config_entries.async_unload(entry.entry_id)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    assert hass.states.get(entity_id).attributes["device_identity"] == token
    assert await hass.config_entries.async_unload(entry.entry_id)
    mqtt_mock.async_publish.assert_not_called()
