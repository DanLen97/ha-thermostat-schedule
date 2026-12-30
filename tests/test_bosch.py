"""Bosch BTH-RA conditional midnight-aligned native schedule contract."""

import asyncio
import hashlib
import json

import pytest
from homeassistant.config_entries import SOURCE_USER
from homeassistant.core import Context
from homeassistant.data_entry_flow import FlowResultType
from homeassistant.exceptions import HomeAssistantError
from pytest_homeassistant_custom_component.common import MockConfigEntry, async_fire_mqtt_message

from custom_components.thermostat_schedule.adapters import MODELS
from custom_components.thermostat_schedule.identity import DeviceDirectory, DeviceIdentity
from custom_components.thermostat_schedule.schedule import DAYS

BASE = "fixture-zigbee"
IEEE = "0x00124b0012345678"
NAME = "synthetic-bosch"


def metadata(raw_model="RBSH-TRV0-ZB-EU", *, source="native"):
    return {
        "ieee_address": IEEE, "friendly_name": NAME, "model_id": raw_model,
        "definition": {"model": "BTH-RA", "source": source, "exposes": [
            {"type": "text", "property": f"schedule_{day}", "access": 7}
            for day in DAYS
        ]},
    }


@pytest.mark.parametrize("raw_model", ["RBSH-TRV0-ZB-EU", "RBSH-TRV1-ZB-EU"])
def test_profile_requires_exact_verified_signature(raw_model):
    record = DeviceDirectory(BASE, [metadata(raw_model)], MODELS).resolve_ieee(IEEE)
    assert record is not None
    assert record.model_id == "BTH-RA"
    assert record.profile_id == "bosch_bth_ra_midnight"
    assert record.contract_revision == 1


@pytest.mark.parametrize("mutation", [
    lambda m: m.update(model_id="RBSH-UNKNOWN"),
    lambda m: m.pop("model_id"),
    lambda m: m["definition"].update(source="external"),
    lambda m: m["definition"].pop("source"),
    lambda m: m["definition"]["exposes"].pop(),
    lambda m: m["definition"]["exposes"][0].update(access=3),
    lambda m: m["definition"]["exposes"][0].update(type="numeric"),
    lambda m: m["definition"]["exposes"].append(m["definition"]["exposes"][0]),
])
def test_unverified_metadata_is_unsupported_but_still_claims_identity(mutation):
    row = metadata()
    mutation(row)
    directory = DeviceDirectory(BASE, [row], MODELS)
    assert directory.supported == ()
    assert directory.resolve_ieee(IEEE) is None
    assert directory.resolve_ieee(IEEE, require_supported=False) is not None


def adapter():
    return MODELS["BTH-RA"].adapter()


def test_codec_preserves_report_precision_and_encodes_only_requested_day():
    codec = adapter()
    assert codec.capabilities == {
        "min_temperature": 5, "max_temperature": 30, "temperature_step": .1,
        "time_step": 1, "max_segments": 10,
    }
    report = codec.decode_report({"schedule_monday": "00:00/18.01 07:07/21.55 23:59/21.55",
                                 "operating_mode": "manual"})
    assert report == {"monday": [{"start_minute": 0, "temperature": 18.01},
                                  {"start_minute": 427, "temperature": 21.55}]}
    assert codec.normalize_plan(report["monday"], editor_grid=False) == report["monday"]
    with pytest.raises(ValueError):
        codec.normalize_plan(report["monday"], editor_grid=True)
    assert codec.encode_day("friday", [
        {"start_minute": 0, "temperature": 5},
        {"start_minute": 427, "temperature": 21.1},
        {"start_minute": 1439, "temperature": 30},
    ]) == {"schedule_friday": "00:00/5 07:07/21.1 23:59/30"}


@pytest.mark.parametrize("raw", [
    None, 18, "", "00:01/18", "00:00/18 00:00/18",
    "00:00/18 08:00/20 07:00/21", "00:00/4.99", "00:00/30.01",
    "00:00/18.001", "00:00/18 24:00/20", "00:00/18 00:60/20",
    " ".join(f"00:{i:02}/18" for i in range(11)),
])
def test_unsupported_report_does_not_invent_midnight_or_round(raw):
    assert adapter().decode_report({"schedule_sunday": raw}) == {"sunday": None}

# HA integration seam: all seven explicit midnight reports are prerequisites,
# including days not in a copied target's source dependency list.
pytestmark = pytest.mark.usefixtures("enable_custom_integrations")
DOMAIN = "thermostat_schedule"
BASELINE = [{"start_minute": 0, "temperature": 17}]
TARGET = [{"start_minute": 0, "temperature": 18.1}, {"start_minute": 427, "temperature": 21.3}]


async def configure(hass, row):
    result = await hass.config_entries.flow.async_init(DOMAIN, context={"source": SOURCE_USER})
    task = asyncio.create_task(hass.config_entries.flow.async_configure(result["flow_id"], {
        "base_topic": BASE, "friendly_name": NAME,
    }))
    await hass.async_block_till_done()
    async_fire_mqtt_message(hass, f"{BASE}/bridge/devices", json.dumps([row]))
    result = await task
    await hass.async_block_till_done()
    return result


async def report(hass, fields, *, retain=False):
    async_fire_mqtt_message(hass, f"{BASE}/{NAME}", json.dumps(fields), retain=retain)
    await hass.async_block_till_done()


@pytest.fixture
async def bosch_sensor(hass, mqtt_mock):
    result = await configure(hass, metadata())
    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert result["data"]["profile_id"] == "bosch_bth_ra_midnight"
    assert result["data"]["contract_revision"] == 1
    entry = result["result"]
    async_fire_mqtt_message(hass, f"{BASE}/bridge/devices", json.dumps([metadata()]))
    await hass.async_block_till_done()
    entity_id = next(state.entity_id for state in hass.states.async_all("sensor")
                     if state.attributes.get("model") == "Bosch BTH-RA")
    yield entry, entity_id
    assert await hass.config_entries.async_unload(entry.entry_id)


async def save(hass, entity_id, user, **changes):
    await hass.services.async_call(DOMAIN, "save_day", {
        "entity_id": entity_id, "day": "monday", "segments": TARGET,
        "expected": BASELINE, "request_id": "bosch-save",
        "expected_device_identity": hass.states.get(entity_id).attributes["device_identity"],
        **changes,
    }, blocking=True, context=Context(user_id=user.id))
    await hass.async_block_till_done()


@pytest.mark.asyncio
async def test_bosch_all_week_gate_requires_fresh_explicit_midnight(hass, mqtt_mock, bosch_sensor, hass_admin_user):
    _, entity_id = bosch_sensor
    week = {f"schedule_{day}": "00:00/17" for day in DAYS}
    await report(hass, week, retain=True)
    state = hass.states.get(entity_id).attributes
    assert state["week_schedule"]["monday"] == BASELINE
    assert state["write_eligible_days"] == []
    await report(hass, {key: value for key, value in week.items() if key != "schedule_sunday"})
    assert hass.states.get(entity_id).attributes["write_eligible_days"] == []
    with pytest.raises(HomeAssistantError):
        await save(hass, entity_id, hass_admin_user)
    await report(hass, {"schedule_sunday": "07:00/17"})
    assert hass.states.get(entity_id).attributes["week_schedule"]["sunday"] is None
    with pytest.raises(HomeAssistantError):
        await save(hass, entity_id, hass_admin_user)
    mqtt_mock.async_publish.assert_not_called()
    await report(hass, {"schedule_sunday": "00:00/17"})
    assert hass.states.get(entity_id).attributes["write_eligible_days"] == list(DAYS)
    await save(hass, entity_id, hass_admin_user, expected_copy_sources=[
        {"day": "tuesday", "expected": BASELINE},
    ])
    mqtt_mock.async_publish.assert_called_once()
    call = mqtt_mock.async_publish.call_args
    assert call.args[0] == f"{BASE}/{IEEE}/set"
    assert json.loads(call.args[1]) == {"schedule_monday": "00:00/18.1 07:07/21.3"}
    assert call.kwargs.get("retain", call.args[3] if len(call.args) > 3 else None) is False
    assert hass.states.get(entity_id).attributes["save_operation"]["status"] == "pending"
    await report(hass, {"schedule_monday": "00:00/18.1 07:07/21.3"})
    state = hass.states.get(entity_id).attributes
    assert state["save_operation"]["status"] == "confirmed"
    assert state["save_operation"]["evidence"] == "mqtt_report"
    assert state["week_schedule"]["monday"] == TARGET
    assert state["week_schedule"]["sunday"] == BASELINE


@pytest.mark.asyncio
async def test_bosch_gate_loss_aborts_pending_and_no_late_confirm(hass, mqtt_mock, bosch_sensor, hass_admin_user):
    _, entity_id = bosch_sensor
    await report(hass, {f"schedule_{day}": "00:00/17" for day in DAYS})
    await save(hass, entity_id, hass_admin_user)
    await report(hass, {"schedule_tuesday": "06:00/17",
                        "schedule_monday": "00:00/18.1 07:07/21.3"})
    state = hass.states.get(entity_id).attributes
    assert state["write_eligible_days"] == []
    assert state["save_operation"]["status"] == "error"
    await report(hass, {"schedule_tuesday": "00:00/17",
                        "schedule_monday": "00:00/18.1 07:07/21.3"})
    assert hass.states.get(entity_id).attributes["save_operation"]["status"] == "error"
    mqtt_mock.async_publish.assert_called_once()


@pytest.mark.asyncio
async def test_bosch_runtime_signature_loss_blocks_even_with_matching_baseline(hass, mqtt_mock, bosch_sensor, hass_admin_user):
    _, entity_id = bosch_sensor
    await report(hass, {f"schedule_{day}": "00:00/17" for day in DAYS})
    async_fire_mqtt_message(hass, f"{BASE}/bridge/devices", json.dumps([metadata(source="external")]))
    await hass.async_block_till_done()
    await report(hass, {f"schedule_{day}": "00:00/17" for day in DAYS})
    state = hass.states.get(entity_id).attributes
    assert state["identity_status"] == "unverified"
    assert state["write_eligible_days"] == []
    with pytest.raises(HomeAssistantError):
        await save(hass, entity_id, hass_admin_user)
    mqtt_mock.async_publish.assert_not_called()


def test_bosch_unsupported_duplicate_claim_blocks_valid_metadata():
    valid = metadata()
    incompatible = metadata("unreviewed")
    incompatible["friendly_name"] = "conflicting-device"
    assert DeviceDirectory(BASE, [valid, incompatible], MODELS).supported == ()


@pytest.mark.asyncio
async def test_bosch_retained_changed_neighbor_blocks_pending_and_fresh_recovery(hass, mqtt_mock, bosch_sensor, hass_admin_user):
    _, entity_id = bosch_sensor
    await report(hass, {f"schedule_{day}": "00:00/17" for day in DAYS})
    await save(hass, entity_id, hass_admin_user)
    await report(hass, {"schedule_sunday": "00:00/18"}, retain=True)
    state = hass.states.get(entity_id).attributes
    assert state["week_schedule"]["sunday"] == [{"start_minute": 0, "temperature": 18}]
    assert state["write_eligible_days"] == []
    assert state["save_operation"]["status"] == "error"
    await report(hass, {"schedule_monday": "00:00/18.1 07:07/21.3"})
    with pytest.raises(HomeAssistantError):
        await save(hass, entity_id, hass_admin_user, request_id="retry",
                   day="tuesday", expected_copy_sources=[{"day": "sunday", "expected": BASELINE}])
    await report(hass, {"schedule_sunday": "00:00/18"})
    state = hass.states.get(entity_id).attributes
    assert state["write_eligible_days"] == list(DAYS)
    assert state["save_operation"]["status"] == "error"
    with pytest.raises(HomeAssistantError):
        await save(hass, entity_id, hass_admin_user, request_id="retry",
                   day="tuesday", expected_copy_sources=[{"day": "sunday", "expected": BASELINE}])
    mqtt_mock.async_publish.assert_called_once()


@pytest.mark.asyncio
async def test_bosch_reconnect_requires_fresh_all_week_again(hass, mqtt_mock, bosch_sensor, hass_admin_user):
    _, entity_id = bosch_sensor
    week = {f"schedule_{day}": "00:00/17" for day in DAYS}
    await report(hass, week)
    assert hass.states.get(entity_id).attributes["write_eligible_days"] == list(DAYS)
    async_fire_mqtt_message(hass, f"{BASE}/bridge/state", "offline")
    await hass.async_block_till_done()
    async_fire_mqtt_message(hass, f"{BASE}/bridge/state", "online")
    async_fire_mqtt_message(hass, f"{BASE}/bridge/devices", json.dumps([metadata()]))
    await hass.async_block_till_done()
    await report(hass, week, retain=True)
    assert hass.states.get(entity_id).attributes["write_eligible_days"] == []
    await report(hass, {key: value for key, value in week.items() if key != "schedule_sunday"})
    with pytest.raises(HomeAssistantError):
        await save(hass, entity_id, hass_admin_user)
    mqtt_mock.async_publish.assert_not_called()
    await report(hass, {"schedule_sunday": "00:00/17"})
    assert hass.states.get(entity_id).attributes["write_eligible_days"] == list(DAYS)


@pytest.mark.asyncio
async def test_bosch_legacy_token_cannot_write_and_rename_preserves_profile(hass, mqtt_mock, bosch_sensor, hass_admin_user):
    entry, entity_id = bosch_sensor
    week = {f"schedule_{day}": "00:00/17" for day in DAYS}
    await report(hass, week)
    token = hass.states.get(entity_id).attributes["device_identity"]
    legacy = hashlib.sha256(json.dumps(("v1", entry.entry_id, DeviceIdentity(BASE, IEEE).key, "BTH-RA")).encode()).hexdigest()
    assert legacy != token
    with pytest.raises(HomeAssistantError):
        await save(hass, entity_id, hass_admin_user, expected_device_identity=legacy)
    changed = metadata()
    changed["friendly_name"] = "renamed-bosch"
    async_fire_mqtt_message(hass, f"{BASE}/bridge/devices", json.dumps([changed]))
    await hass.async_block_till_done()
    assert hass.states.get(entity_id).attributes["device_identity"] == token
    assert hass.states.get(entity_id).attributes["write_eligible_days"] == []
    assert entry.data["profile_id"] == "bosch_bth_ra_midnight"
    assert entry.data["friendly_name"] == "renamed-bosch"
    mqtt_mock.async_publish.assert_not_called()


@pytest.mark.asyncio
async def test_bosch_missing_contract_revision_cannot_setup(hass, mqtt_mock):
    entry = MockConfigEntry(domain=DOMAIN, title=NAME, data={
        "base_topic": BASE, "friendly_name": NAME, "ieee_address": IEEE, "model": "BTH-RA",
        "profile_id": "bosch_bth_ra_midnight",
    }, unique_id=DeviceIdentity(BASE, IEEE).key, version=2)
    entry.add_to_hass(hass)
    assert not await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    assert not [state for state in hass.states.async_all("sensor")
                if state.attributes.get("model") == "Bosch BTH-RA"]
    mqtt_mock.async_publish.assert_not_called()
