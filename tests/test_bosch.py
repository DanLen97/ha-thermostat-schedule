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
        "supported": True, "disabled": False, "interview_state": "SUCCESSFUL",
        "interviewing": False, "interview_completed": True,
        "definition": {"model": "BTH-RA", "source": source, "exposes": [
            {"type": "text", "property": f"weekly_schedule_{day}", "access": 7}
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
    lambda m: m.update(friendly_name="nested/thermostat"),
    lambda m: m.update(supported=False),
    lambda m: m.pop("supported"),
    lambda m: m.update(disabled=True),
    lambda m: m.pop("disabled"),
    lambda m: m.update(interview_state="FAILED"),
    lambda m: m.update(interview_state="IN_PROGRESS"),
    lambda m: m.pop("interview_state"),
    lambda m: m.update(interviewing=True),
    lambda m: m.update(interview_completed=False),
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
    report = codec.decode_report({"weekly_schedule_monday": "00:00/18.01 07:07/21.55 23:59/21.55",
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
    ]) == {"weekly_schedule_friday": "00:00/5 07:07/21.1 23:59/30"}


@pytest.mark.parametrize("raw", [
    None, 18, "", "00:01/18", "00:00/18 00:00/18",
    "00:00/18 08:00/20 07:00/21", "00:00/4.99", "00:00/30.01",
    "00:00/18.001", "00:00/18 24:00/20", "00:00/18 00:60/20",
    " ".join(f"00:{i:02}/18" for i in range(11)),
])
def test_unsupported_report_does_not_invent_midnight_or_round(raw):
    assert adapter().decode_report({"weekly_schedule_sunday": raw}) == {"sunday": None}

# HA integration seam: all seven explicit midnight reports are prerequisites,
# including days not in a copied target's source dependency list.
pytestmark = pytest.mark.usefixtures("enable_custom_integrations")
DOMAIN = "thermostat_schedule"
BASELINE = [{"start_minute": 0, "temperature": 17}]
TARGET = [{"start_minute": 0, "temperature": 18.1}, {"start_minute": 427, "temperature": 21.3}]


async def configure(hass, row, *, attest=True):
    result = await hass.config_entries.flow.async_init(DOMAIN, context={"source": SOURCE_USER})
    task = asyncio.create_task(hass.config_entries.flow.async_configure(result["flow_id"], {
        "base_topic": BASE, "friendly_name": NAME,
    }))
    await hass.async_block_till_done()
    async_fire_mqtt_message(hass, f"{BASE}/bridge/devices", json.dumps([row]))
    result = await task
    await hass.async_block_till_done()
    assert result["type"] is FlowResultType.FORM
    assert result["step_id"] == "provenance"
    task = asyncio.create_task(hass.config_entries.flow.async_configure(result["flow_id"], {
        "confirm_static_report_policy": attest,
    }))
    await hass.async_block_till_done()
    async_fire_mqtt_message(hass, f"{BASE}/bridge/devices", json.dumps([row]))
    result = await task
    await hass.async_block_till_done()
    return result


def verified_info():
    return {"version": "2.14.4", "zigbee_herdsman_converters": {"version": "26.139.0"},
            "restart_required": False, "config": {
                "mqtt": {"base_topic": BASE, "force_disable_retain": False}, "advanced": {"cache_state": True, "output": "json"},
                "device_options": {},
                "devices": {IEEE: {"friendly_name": NAME, "optimistic": False, "retain": False,
                    "filtered_cache": [f"weekly_schedule_{day}" for day in DAYS]}},
            }}


async def info(hass, payload):
    async_fire_mqtt_message(hass, f"{BASE}/bridge/info", json.dumps(payload))
    await hass.async_block_till_done()


async def report(hass, fields, *, retain=False, aggregate=False):
    if not retain and not aggregate and sum(key.startswith("weekly_schedule_") for key in fields) > 1:
        for key, value in fields.items():
            await report(hass, {key: value}, retain=retain)
        return
    async_fire_mqtt_message(hass, f"{BASE}/{NAME}", json.dumps(fields), retain=retain)
    await hass.async_block_till_done()


@pytest.fixture
async def bosch_sensor(hass, mqtt_mock):
    result = await configure(hass, metadata())
    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert result["data"]["profile_id"] == "bosch_bth_ra_midnight"
    assert result["data"]["contract_revision"] == 1
    assert result["data"]["confirm_static_report_policy"] is True
    entry = result["result"]
    async_fire_mqtt_message(hass, f"{BASE}/bridge/devices", json.dumps([metadata()]))
    await hass.async_block_till_done()
    await info(hass, verified_info())
    await report(hass, {"battery": 75})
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
    week = {f"weekly_schedule_{day}": "00:00/17" for day in DAYS}
    await report(hass, week, retain=True)
    state = hass.states.get(entity_id).attributes
    assert state["week_schedule"]["monday"] == BASELINE
    assert state["write_eligible_days"] == []
    await report(hass, {"battery": 75})
    await report(hass, {key: value for key, value in week.items() if key != "weekly_schedule_sunday"})
    assert hass.states.get(entity_id).attributes["write_eligible_days"] == []
    with pytest.raises(HomeAssistantError):
        await save(hass, entity_id, hass_admin_user)
    await report(hass, {"weekly_schedule_sunday": "07:00/17"})
    assert hass.states.get(entity_id).attributes["week_schedule"]["sunday"] is None
    with pytest.raises(HomeAssistantError):
        await save(hass, entity_id, hass_admin_user)
    mqtt_mock.async_publish.assert_not_called()
    await report(hass, {"weekly_schedule_sunday": "00:00/17"})
    assert hass.states.get(entity_id).attributes["write_eligible_days"] == list(DAYS)
    await save(hass, entity_id, hass_admin_user, expected_copy_sources=[
        {"day": "tuesday", "expected": BASELINE},
    ])
    mqtt_mock.async_publish.assert_called_once()
    call = mqtt_mock.async_publish.call_args
    assert call.args[0] == f"{BASE}/{IEEE}/set"
    assert json.loads(call.args[1]) == {"weekly_schedule_monday": "00:00/18.1 07:07/21.3"}
    assert call.kwargs.get("retain", call.args[3] if len(call.args) > 3 else None) is False
    assert hass.states.get(entity_id).attributes["save_operation"]["status"] == "pending"
    await report(hass, {"weekly_schedule_monday": "00:00/18.1 07:07/21.3"})
    state = hass.states.get(entity_id).attributes
    assert state["save_operation"]["status"] == "confirmed"
    assert state["save_operation"]["evidence"] == "mqtt_report"
    assert state["week_schedule"]["monday"] == TARGET
    assert state["week_schedule"]["sunday"] == BASELINE


@pytest.mark.asyncio
async def test_bosch_gate_loss_aborts_pending_and_no_late_confirm(hass, mqtt_mock, bosch_sensor, hass_admin_user):
    _, entity_id = bosch_sensor
    await report(hass, {f"weekly_schedule_{day}": "00:00/17" for day in DAYS})
    await save(hass, entity_id, hass_admin_user)
    await report(hass, {"weekly_schedule_tuesday": "06:00/17",
                        "weekly_schedule_monday": "00:00/18.1 07:07/21.3"})
    state = hass.states.get(entity_id).attributes
    assert state["write_eligible_days"] == []
    assert state["save_operation"]["status"] == "error"
    await report(hass, {"weekly_schedule_tuesday": "00:00/17",
                        "weekly_schedule_monday": "00:00/18.1 07:07/21.3"})
    state = hass.states.get(entity_id).attributes
    assert state["save_operation"]["status"] == "error"
    assert state["write_eligible_days"] == []
    with pytest.raises(HomeAssistantError):
        await save(hass, entity_id, hass_admin_user, request_id="after-loss", day="wednesday")
    await report(hass, {f"weekly_schedule_{day}": "00:00/17" for day in DAYS if day not in ("monday", "tuesday")})
    assert hass.states.get(entity_id).attributes["write_eligible_days"] == []
    await report(hass, {"battery": 75})
    await report(hass, {f"weekly_schedule_{day}": "00:00/17" for day in DAYS})
    assert hass.states.get(entity_id).attributes["write_eligible_days"] == list(DAYS)
    mqtt_mock.async_publish.assert_called_once()


@pytest.mark.asyncio
async def test_bosch_runtime_signature_loss_blocks_even_with_matching_baseline(hass, mqtt_mock, bosch_sensor, hass_admin_user):
    _, entity_id = bosch_sensor
    await report(hass, {f"weekly_schedule_{day}": "00:00/17" for day in DAYS})
    async_fire_mqtt_message(hass, f"{BASE}/bridge/devices", json.dumps([metadata(source="external")]))
    await hass.async_block_till_done()
    await report(hass, {f"weekly_schedule_{day}": "00:00/17" for day in DAYS})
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
    await report(hass, {f"weekly_schedule_{day}": "00:00/17" for day in DAYS})
    await save(hass, entity_id, hass_admin_user)
    await report(hass, {"weekly_schedule_sunday": "00:00/18"}, retain=True)
    state = hass.states.get(entity_id).attributes
    assert state["week_schedule"]["sunday"] == [{"start_minute": 0, "temperature": 18}]
    assert state["write_eligible_days"] == []
    assert state["save_operation"]["status"] == "error"
    await report(hass, {"weekly_schedule_monday": "00:00/18.1 07:07/21.3"})
    with pytest.raises(HomeAssistantError):
        await save(hass, entity_id, hass_admin_user, request_id="retry",
                   day="tuesday", expected_copy_sources=[{"day": "sunday", "expected": BASELINE}])
    await report(hass, {"battery": 75})
    await report(hass, {"weekly_schedule_sunday": "00:00/18"})
    state = hass.states.get(entity_id).attributes
    assert state["write_eligible_days"] == []
    assert state["save_operation"]["status"] == "error"
    await report(hass, {"weekly_schedule_monday": "00:00/18.1 07:07/21.3"})
    await report(hass, {f"weekly_schedule_{day}": "00:00/17" for day in DAYS if day not in ("monday", "sunday")})
    assert hass.states.get(entity_id).attributes["write_eligible_days"] == list(DAYS)
    with pytest.raises(HomeAssistantError):
        await save(hass, entity_id, hass_admin_user, request_id="retry",
                   day="tuesday", expected_copy_sources=[{"day": "sunday", "expected": BASELINE}])
    mqtt_mock.async_publish.assert_called_once()


@pytest.mark.asyncio
async def test_bosch_reconnect_requires_fresh_all_week_again(hass, mqtt_mock, bosch_sensor, hass_admin_user):
    _, entity_id = bosch_sensor
    week = {f"weekly_schedule_{day}": "00:00/17" for day in DAYS}
    await report(hass, week)
    assert hass.states.get(entity_id).attributes["write_eligible_days"] == list(DAYS)
    async_fire_mqtt_message(hass, f"{BASE}/bridge/state", "offline")
    await hass.async_block_till_done()
    async_fire_mqtt_message(hass, f"{BASE}/bridge/state", "online")
    async_fire_mqtt_message(hass, f"{BASE}/bridge/devices", json.dumps([metadata()]))
    await hass.async_block_till_done()
    await info(hass, verified_info())
    await report(hass, {"battery": 74})
    await report(hass, week, retain=True)
    assert hass.states.get(entity_id).attributes["write_eligible_days"] == []
    await report(hass, {"battery": 75})
    await report(hass, {key: value for key, value in week.items() if key != "weekly_schedule_sunday"})
    with pytest.raises(HomeAssistantError):
        await save(hass, entity_id, hass_admin_user)
    mqtt_mock.async_publish.assert_not_called()
    await report(hass, {"weekly_schedule_sunday": "00:00/17"})
    assert hass.states.get(entity_id).attributes["write_eligible_days"] == list(DAYS)


@pytest.mark.asyncio
async def test_bosch_legacy_token_cannot_write_and_rename_preserves_profile(hass, mqtt_mock, bosch_sensor, hass_admin_user):
    entry, entity_id = bosch_sensor
    week = {f"weekly_schedule_{day}": "00:00/17" for day in DAYS}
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


def test_bosch_similarly_named_non_native_schedule_property_is_ignored():
    row = metadata()
    for expose in row["definition"]["exposes"]:
        expose["property"] = expose["property"].removeprefix("weekly_")
    assert DeviceDirectory(BASE, [row], MODELS).supported == ()
    assert adapter().decode_report({"schedule_monday": "00:00/17"}) == {}


@pytest.mark.asyncio
async def test_bosch_wrong_non_native_day_keys_never_make_week_eligible(hass, mqtt_mock, bosch_sensor, hass_admin_user):
    _, entity_id = bosch_sensor
    await report(hass, {f"schedule_{day}": "00:00/17" for day in DAYS})
    assert hass.states.get(entity_id).attributes["write_eligible_days"] == []
    with pytest.raises(HomeAssistantError):
        await save(hass, entity_id, hass_admin_user)
    mqtt_mock.async_publish.assert_not_called()


@pytest.mark.asyncio
@pytest.mark.parametrize("old_publish_error", [False, True])
async def test_old_publish_completion_cannot_finish_reused_request_id(hass, mqtt_mock, bosch_sensor, hass_admin_user, old_publish_error):
    _, entity_id = bosch_sensor
    await report(hass, {f"weekly_schedule_{day}": "00:00/17" for day in DAYS})
    first_started, first_done = asyncio.Event(), asyncio.Event()
    latest_started, latest_done = asyncio.Event(), asyncio.Event()
    publishes = 0

    async def delayed(*_args, **_kwargs):
        nonlocal publishes
        publishes += 1
        if publishes == 1:
            first_started.set()
            await first_done.wait()
            if old_publish_error:
                raise HomeAssistantError("Old publish failed")
        elif publishes == 3:
            latest_started.set()
            await latest_done.wait()

    mqtt_mock.async_publish.side_effect = delayed
    first = asyncio.create_task(save(hass, entity_id, hass_admin_user, request_id="A"))
    await first_started.wait()
    await report(hass, {"weekly_schedule_sunday": "07:00/17"})
    await report(hass, {"weekly_schedule_sunday": "00:00/17"})
    assert hass.states.get(entity_id).attributes["write_eligible_days"] == []
    await report(hass, {f"weekly_schedule_{day}": "00:00/17" for day in DAYS if day != "sunday"})
    assert hass.states.get(entity_id).attributes["save_operation"]["status"] == "error"
    await report(hass, {"battery": 75})
    await report(hass, {f"weekly_schedule_{day}": "00:00/17" for day in DAYS})
    assert hass.states.get(entity_id).attributes["write_eligible_days"] == []
    with pytest.raises(HomeAssistantError):
        await save(hass, entity_id, hass_admin_user, request_id="overlap", day="tuesday")
    assert publishes == 1
    first_done.set()
    if old_publish_error:
        with pytest.raises(HomeAssistantError):
            await first
    else:
        await first
    assert hass.states.get(entity_id).attributes["save_operation"]["status"] == "error"
    await report(hass, {f"weekly_schedule_{day}": "00:00/17" for day in DAYS})
    assert hass.states.get(entity_id).attributes["write_eligible_days"] == []
    await report(hass, {"battery": 75})
    await report(hass, {f"weekly_schedule_{day}": "00:00/17" for day in DAYS})
    await save(hass, entity_id, hass_admin_user, request_id="B", day="tuesday")
    await report(hass, {"weekly_schedule_tuesday": "00:00/18.1 07:07/21.3"})
    assert hass.states.get(entity_id).attributes["save_operation"]["status"] == "confirmed"

    latest = asyncio.create_task(save(hass, entity_id, hass_admin_user, request_id="A"))
    await latest_started.wait()
    await report(hass, {"weekly_schedule_monday": "00:00/18.1 07:07/21.3"})
    assert hass.states.get(entity_id).attributes["save_operation"]["status"] == "pending"
    latest_done.set()
    await latest
    assert hass.states.get(entity_id).attributes["save_operation"]["status"] == "confirmed"
    assert publishes == 3


@pytest.mark.asyncio
async def test_bosch_cached_aggregate_and_first_leak_do_not_establish_direct_provenance(hass, mqtt_mock, bosch_sensor, hass_admin_user):
    _, entity_id = bosch_sensor
    week = {f"weekly_schedule_{day}": "00:00/17" for day in DAYS}
    async_fire_mqtt_message(hass, f"{BASE}/bridge/state", "offline")
    await hass.async_block_till_done()
    async_fire_mqtt_message(hass, f"{BASE}/bridge/state", "online")
    async_fire_mqtt_message(hass, f"{BASE}/bridge/devices", json.dumps([metadata()]))
    await hass.async_block_till_done()
    await report(hass, week, aggregate=True)
    assert hass.states.get(entity_id).attributes["write_eligible_days"] == []
    await info(hass, verified_info())
    await report(hass, week, aggregate=True)
    await report(hass, week)
    assert hass.states.get(entity_id).attributes["write_eligible_days"] == []
    await report(hass, {"battery": 60}, retain=True)
    await report(hass, week)
    assert hass.states.get(entity_id).attributes["write_eligible_days"] == []
    await report(hass, {"battery": 60})
    await report(hass, week, aggregate=True)
    assert hass.states.get(entity_id).attributes["write_eligible_days"] == []
    await report(hass, week)
    with pytest.raises(HomeAssistantError):
        await save(hass, entity_id, hass_admin_user)
    mqtt_mock.async_publish.assert_not_called()
    await report(hass, {"battery": 59})
    await report(hass, week)
    assert hass.states.get(entity_id).attributes["write_eligible_days"] == list(DAYS)


@pytest.mark.asyncio
@pytest.mark.parametrize("mutate", [
    lambda c: c.update(version="2.14.3"),
    lambda c: c["zigbee_herdsman_converters"].update(version="26.138.0"),
    lambda c: c.update(restart_required=True),
    lambda c: c["config"]["advanced"].update(output="attribute"),
    lambda c: c["config"]["mqtt"].update(base_topic="other-bridge"),
    lambda c: c["config"]["mqtt"].update(force_disable_retain=True),
    lambda c: c["config"]["devices"][IEEE]["filtered_cache"].pop(),
    lambda c: c["config"]["devices"][IEEE].update(filtered_attributes=["weekly_schedule_monday"]),
    lambda c: c["config"]["devices"][IEEE].update(optimistic=True),
    lambda c: c["config"]["devices"][IEEE].update(debounce=1),
    lambda c: c["config"]["devices"][IEEE].update(throttle=1),
    lambda c: c["config"]["devices"][IEEE].update(retain=True),
    lambda c: c["config"]["devices"].pop(IEEE),
])
async def test_bosch_invalid_policy_revokes_whole_week_and_blocks_writes(hass, mqtt_mock, bosch_sensor, hass_admin_user, mutate):
    entry, entity_id = bosch_sensor
    week = {f"weekly_schedule_{day}": "00:00/17" for day in DAYS}
    await report(hass, week)
    assert hass.states.get(entity_id).attributes["write_eligible_days"] == list(DAYS)
    policy = verified_info()
    mutate(policy)
    await info(hass, policy)
    assert entry.data["confirm_static_report_policy"] is False
    await info(hass, verified_info())
    await report(hass, {"battery": 60})
    await report(hass, week)
    assert hass.states.get(entity_id).attributes["write_eligible_days"] == []
    with pytest.raises(HomeAssistantError):
        await save(hass, entity_id, hass_admin_user)
    mqtt_mock.async_publish.assert_not_called()


@pytest.mark.asyncio
async def test_bosch_explicit_attestation_defaults_false_and_reconfigure_can_enable(hass, mqtt_mock, hass_admin_user):
    from homeassistant.config_entries import SOURCE_RECONFIGURE
    result = await configure(hass, metadata(), attest=False)
    assert result["data"]["confirm_static_report_policy"] is False
    entry = result["result"]
    async_fire_mqtt_message(hass, f"{BASE}/bridge/devices", json.dumps([metadata()]))
    await hass.async_block_till_done()
    await info(hass, verified_info())
    await report(hass, {"battery": 72})
    await report(hass, {f"weekly_schedule_{day}": "00:00/17" for day in DAYS})
    entity_id = next(state.entity_id for state in hass.states.async_all("sensor")
                     if state.attributes.get("model") == "Bosch BTH-RA")
    state = hass.states.get(entity_id).attributes
    assert state["week_schedule"]["monday"] == BASELINE
    assert state["write_eligible_days"] == []
    with pytest.raises(HomeAssistantError):
        await save(hass, entity_id, hass_admin_user)
    result = await hass.config_entries.flow.async_init(DOMAIN, context={
        "source": SOURCE_RECONFIGURE, "entry_id": entry.entry_id,
    })
    assert result["step_id"] == "reconfigure"
    result = await hass.config_entries.flow.async_configure(result["flow_id"], {
        "confirm_static_report_policy": True,
    })
    assert result["type"] is FlowResultType.ABORT
    assert entry.data["confirm_static_report_policy"] is True
    await hass.async_block_till_done()
    assert await hass.config_entries.async_unload(entry.entry_id)
    mqtt_mock.async_publish.assert_not_called()


@pytest.mark.asyncio
async def test_bosch_empty_and_metadata_only_messages_are_not_purge_barrier(hass, mqtt_mock, bosch_sensor, hass_admin_user):
    _, entity_id = bosch_sensor
    # Repeated online status is a new evidence generation even if the device
    # never became unavailable from HA's point of view.
    async_fire_mqtt_message(hass, f"{BASE}/bridge/state", "online")
    await hass.async_block_till_done()
    week = {f"weekly_schedule_{day}": "00:00/17" for day in DAYS}
    for spoof in ({}, {"device": {"ieeeAddr": IEEE}}, {"last_seen": "2026-01-01"},
                  {"battery": True}, {"local_temperature": "21.3"}):
        await report(hass, spoof)
        await report(hass, week)
    assert hass.states.get(entity_id).attributes["write_eligible_days"] == []
    with pytest.raises(HomeAssistantError):
        await save(hass, entity_id, hass_admin_user)
    mqtt_mock.async_publish.assert_not_called()
    await report(hass, {"linkquality": 100})
    assert hass.states.get(entity_id).attributes["report_policy_status"] == "waiting_for_fresh_midnight_week"
    await report(hass, week)
    assert hass.states.get(entity_id).attributes["report_policy_status"] == "ready"
    assert hass.states.get(entity_id).attributes["write_eligible_days"] == list(DAYS)


@pytest.mark.asyncio
async def test_bosch_unproven_cached_aggregate_cannot_ack_pending_save(hass, mqtt_mock, bosch_sensor, hass_admin_user):
    _, entity_id = bosch_sensor
    week = {f"weekly_schedule_{day}": "00:00/17" for day in DAYS}
    await report(hass, week)
    await save(hass, entity_id, hass_admin_user)
    week["weekly_schedule_monday"] = "00:00/18.1 07:07/21.3"
    await report(hass, week, aggregate=True)
    state = hass.states.get(entity_id).attributes
    assert state["save_operation"]["status"] == "error"
    assert state["write_eligible_days"] == []
    await report(hass, week)
    assert hass.states.get(entity_id).attributes["write_eligible_days"] == []
    mqtt_mock.async_publish.assert_called_once()


@pytest.mark.asyncio
async def test_revoked_attestation_stays_blocked_after_reload_and_valid_info(hass, mqtt_mock, bosch_sensor, hass_admin_user):
    from homeassistant.config_entries import SOURCE_RECONFIGURE
    entry, entity_id = bosch_sensor
    week = {f"weekly_schedule_{day}": "00:00/17" for day in DAYS}
    await report(hass, week)
    await save(hass, entity_id, hass_admin_user)
    bad = verified_info()
    bad["config"]["devices"][IEEE]["retain"] = True
    await info(hass, bad)
    state = hass.states.get(entity_id).attributes
    assert state["save_operation"]["status"] == "error"
    assert state["report_policy_status"] == "owner_confirmation_required"
    assert entry.data["confirm_static_report_policy"] is False
    assert await hass.config_entries.async_reload(entry.entry_id)
    await hass.async_block_till_done()
    async_fire_mqtt_message(hass, f"{BASE}/bridge/devices", json.dumps([metadata()]))
    await hass.async_block_till_done()
    await info(hass, verified_info())
    await report(hass, {"battery": 70})
    await report(hass, week)
    with pytest.raises(HomeAssistantError):
        await save(hass, entity_id, hass_admin_user, request_id="no-reattest")
    mqtt_mock.async_publish.assert_called_once()
    result = await hass.config_entries.flow.async_init(DOMAIN, context={
        "source": SOURCE_RECONFIGURE, "entry_id": entry.entry_id,
    })
    result = await hass.config_entries.flow.async_configure(result["flow_id"], {
        "confirm_static_report_policy": True,
    })
    assert result["type"] is FlowResultType.ABORT
    assert entry.data["confirm_static_report_policy"] is True
    await hass.async_block_till_done()
    async_fire_mqtt_message(hass, f"{BASE}/bridge/devices", json.dumps([metadata()]))
    await hass.async_block_till_done()
    await info(hass, verified_info())
    await report(hass, {"battery": 70})
    await report(hass, week)
    assert hass.states.get(entity_id).attributes["write_eligible_days"] == list(DAYS)


@pytest.mark.asyncio
@pytest.mark.parametrize("failure", ["timeout", "publish_error", "publish_cancelled"])
async def test_uncertain_save_discards_entire_week_evidence(hass, mqtt_mock, bosch_sensor, hass_admin_user, freezer, failure):
    from datetime import timedelta
    from homeassistant.util import dt as dt_util
    from pytest_homeassistant_custom_component.common import async_fire_time_changed
    _, entity_id = bosch_sensor
    week = {f"weekly_schedule_{day}": "00:00/17" for day in DAYS}
    await report(hass, week)
    assert hass.states.get(entity_id).attributes["write_eligible_days"] == list(DAYS)
    if failure == "timeout":
        await save(hass, entity_id, hass_admin_user)
        freezer.tick(timedelta(seconds=31))
        async_fire_time_changed(hass, dt_util.utcnow())
        await hass.async_block_till_done()
    else:
        error = HomeAssistantError if failure == "publish_error" else asyncio.CancelledError
        mqtt_mock.async_publish.side_effect = error("Synthetic uncertain MQTT outcome")
        with pytest.raises(error):
            await save(hass, entity_id, hass_admin_user)
        mqtt_mock.async_publish.side_effect = None
    state = hass.states.get(entity_id).attributes
    assert state["save_operation"]["status"] == "error"
    assert state["write_eligible_days"] == []
    assert state["report_policy_status"] == "waiting_for_schedule_free_telemetry"
    # The converter may still be queued and publish a late matching readback.
    week["weekly_schedule_monday"] = "00:00/18.1 07:07/21.3"
    await report(hass, {"weekly_schedule_monday": week["weekly_schedule_monday"]})
    assert hass.states.get(entity_id).attributes["save_operation"]["status"] == "error"
    with pytest.raises(HomeAssistantError):
        await save(hass, entity_id, hass_admin_user, request_id="late", day="tuesday")
    await report(hass, {"battery": 70})
    await report(hass, {"weekly_schedule_monday": week["weekly_schedule_monday"]})
    assert hass.states.get(entity_id).attributes["write_eligible_days"] == []
    await report(hass, {key: value for key, value in week.items() if key != "weekly_schedule_monday"})
    assert hass.states.get(entity_id).attributes["write_eligible_days"] == list(DAYS)
    mqtt_mock.async_publish.assert_called_once()


@pytest.mark.asyncio
@pytest.mark.parametrize("incompatible_offline", [False, True])
async def test_offline_bridge_advertisement_can_revoke_but_not_authorize(hass, mqtt_mock, bosch_sensor, hass_admin_user, incompatible_offline):
    entry, entity_id = bosch_sensor
    week = {f"weekly_schedule_{day}": "00:00/17" for day in DAYS}
    await report(hass, week)
    assert hass.states.get(entity_id).attributes["write_eligible_days"] == list(DAYS)
    async_fire_mqtt_message(hass, f"{BASE}/bridge/state", "offline")
    await hass.async_block_till_done()
    advertised = verified_info()
    if incompatible_offline:
        advertised["config"]["devices"][IEEE]["retain"] = True
    await info(hass, advertised)
    assert entry.data["confirm_static_report_policy"] is not incompatible_offline
    async_fire_mqtt_message(hass, f"{BASE}/bridge/state", "online")
    async_fire_mqtt_message(hass, f"{BASE}/bridge/devices", json.dumps([metadata()]))
    await hass.async_block_till_done()
    await report(hass, {"battery": 70})
    await report(hass, week)
    assert hass.states.get(entity_id).attributes["write_eligible_days"] == []
    await info(hass, verified_info())
    await report(hass, {"battery": 70})
    await report(hass, week)
    state = hass.states.get(entity_id).attributes
    if not incompatible_offline:
        assert state["write_eligible_days"] == list(DAYS)
        return
    assert state["report_policy_status"] == "owner_confirmation_required"
    assert state["write_eligible_days"] == []
    assert await hass.config_entries.async_reload(entry.entry_id)
    await hass.async_block_till_done()
    async_fire_mqtt_message(hass, f"{BASE}/bridge/devices", json.dumps([metadata()]))
    await hass.async_block_till_done()
    await info(hass, verified_info())
    await report(hass, {"battery": 70})
    await report(hass, week)
    assert hass.states.get(entity_id).attributes["report_policy_status"] == "owner_confirmation_required"
    with pytest.raises(HomeAssistantError):
        await save(hass, entity_id, hass_admin_user)
    mqtt_mock.async_publish.assert_not_called()


@pytest.mark.asyncio
@pytest.mark.parametrize("malformed", [
    '{"weekly_schedule_monday":"00:00/16","weekly_schedule_monday":"00:00/18.1 07:07/21.3"}',
    '{"weekly_schedule_monday":"00:00/18.1 07:07/21.3","device":{"battery":70,"battery":71}}',
    '{"weekly_schedule_monday":"00:00/18.1 07:07/21.3","battery":NaN}',
    '{"weekly_schedule_monday":"00:00/18.1 07:07/21.3","battery":1e999}',
    '[]',
])
async def test_malformed_guarded_state_cannot_confirm_or_reopen_evidence(hass, mqtt_mock, bosch_sensor, hass_admin_user, malformed):
    _, entity_id = bosch_sensor
    week = {f"weekly_schedule_{day}": "00:00/17" for day in DAYS}
    await report(hass, week)
    await save(hass, entity_id, hass_admin_user)
    async_fire_mqtt_message(hass, f"{BASE}/{NAME}", malformed)
    await hass.async_block_till_done()
    state = hass.states.get(entity_id).attributes
    assert state["save_operation"]["status"] == "error"
    assert state["week_schedule"]["monday"] == BASELINE
    assert state["write_eligible_days"] == []
    await report(hass, week)
    assert hass.states.get(entity_id).attributes["write_eligible_days"] == []
    assert hass.states.get(entity_id).attributes["report_policy_status"] == "waiting_for_schedule_free_telemetry"
    mqtt_mock.async_publish.assert_called_once()


@pytest.mark.asyncio
async def test_duplicate_native_day_key_cannot_supply_last_day_evidence(hass, mqtt_mock, bosch_sensor, hass_admin_user):
    _, entity_id = bosch_sensor
    await report(hass, {f"weekly_schedule_{day}": "00:00/17" for day in DAYS if day != "monday"})
    async_fire_mqtt_message(hass, f"{BASE}/{NAME}",
        '{"weekly_schedule_monday":"06:00/18","weekly_schedule_monday":"00:00/17"}')
    await hass.async_block_till_done()
    assert hass.states.get(entity_id).attributes["write_eligible_days"] == []
    with pytest.raises(HomeAssistantError):
        await save(hass, entity_id, hass_admin_user)
    mqtt_mock.async_publish.assert_not_called()


@pytest.mark.asyncio
async def test_duplicate_nested_bridge_policy_option_revokes_consent(hass, mqtt_mock, bosch_sensor, hass_admin_user):
    entry, entity_id = bosch_sensor
    week = {f"weekly_schedule_{day}": "00:00/17" for day in DAYS}
    await report(hass, week)
    content = json.dumps(verified_info()).replace('"retain": false', '"retain": true, "retain": false')
    async_fire_mqtt_message(hass, f"{BASE}/bridge/info", content)
    await hass.async_block_till_done()
    assert entry.data["confirm_static_report_policy"] is False
    assert hass.states.get(entity_id).attributes["report_policy_status"] == "owner_confirmation_required"
    await info(hass, verified_info())
    await report(hass, {"battery": 70})
    await report(hass, week)
    with pytest.raises(HomeAssistantError):
        await save(hass, entity_id, hass_admin_user)
    mqtt_mock.async_publish.assert_not_called()


@pytest.mark.asyncio
async def test_duplicate_metadata_definition_key_invalidates_guarded_identity(hass, mqtt_mock, bosch_sensor, hass_admin_user):
    _, entity_id = bosch_sensor
    await report(hass, {f"weekly_schedule_{day}": "00:00/17" for day in DAYS})
    content = json.dumps([metadata()]).replace('"model": "BTH-RA"', '"model": "TS0601", "model": "BTH-RA"')
    async_fire_mqtt_message(hass, f"{BASE}/bridge/devices", content)
    await hass.async_block_till_done()
    state = hass.states.get(entity_id).attributes
    assert state["identity_status"] == "unverified"
    assert state["write_eligible_days"] == []
    with pytest.raises(HomeAssistantError):
        await save(hass, entity_id, hass_admin_user)
    mqtt_mock.async_publish.assert_not_called()


@pytest.mark.asyncio
async def test_duplicate_metadata_cannot_open_discovery_candidate(hass, mqtt_mock):
    result = await hass.config_entries.flow.async_init(DOMAIN, context={"source": SOURCE_USER})
    task = asyncio.create_task(hass.config_entries.flow.async_configure(result["flow_id"], {
        "base_topic": BASE, "friendly_name": NAME,
    }))
    await hass.async_block_till_done()
    content = json.dumps([metadata()]).replace('"model": "BTH-RA"', '"model": "TS0601", "model": "BTH-RA"')
    async_fire_mqtt_message(hass, f"{BASE}/bridge/devices", content)
    result = await task
    await hass.async_block_till_done()
    assert result["type"] is FlowResultType.FORM
    assert result["errors"] == {"base": "device_not_found"}
    mqtt_mock.async_publish.assert_not_called()


@pytest.mark.asyncio
@pytest.mark.parametrize("topic", [f"{BASE}/{NAME}/availability", f"{BASE}/bridge/state"])
async def test_conflicting_guarded_availability_json_cannot_keep_eligibility(hass, mqtt_mock, bosch_sensor, hass_admin_user, topic):
    _, entity_id = bosch_sensor
    await report(hass, {f"weekly_schedule_{day}": "00:00/17" for day in DAYS})
    assert hass.states.get(entity_id).attributes["write_eligible_days"] == list(DAYS)
    async_fire_mqtt_message(hass, topic, '{"state":"offline","state":"online"}')
    await hass.async_block_till_done()
    state = hass.states.get(entity_id)
    assert state.state == "unavailable"
    with pytest.raises(HomeAssistantError):
        await save(hass, entity_id, hass_admin_user)
    mqtt_mock.async_publish.assert_not_called()


@pytest.mark.asyncio
async def test_reload_during_old_bosch_publish_requires_new_week_evidence(hass, mqtt_mock, bosch_sensor, hass_admin_user):
    entry, entity_id = bosch_sensor
    week = {f"weekly_schedule_{day}": "00:00/17" for day in DAYS}
    await report(hass, week)
    started, release = asyncio.Event(), asyncio.Event()

    async def delayed(*_args, **_kwargs):
        started.set()
        await release.wait()

    mqtt_mock.async_publish.side_effect = delayed
    old = asyncio.create_task(save(hass, entity_id, hass_admin_user, request_id="old-entry"))
    await started.wait()
    try:
        assert await hass.config_entries.async_reload(entry.entry_id)
        await hass.async_block_till_done()
        async_fire_mqtt_message(hass, f"{BASE}/bridge/devices", json.dumps([metadata()]))
        await hass.async_block_till_done()
        await info(hass, verified_info())
        await report(hass, {"battery": 75})
        await report(hass, week)
        assert not old.done()
        assert hass.states.get(entity_id).attributes["write_eligible_days"] == []
        with pytest.raises(HomeAssistantError):
            await save(hass, entity_id, hass_admin_user, request_id="overlap")
        mqtt_mock.async_publish.assert_called_once()
    finally:
        release.set()
        await old
    await report(hass, week)
    assert hass.states.get(entity_id).attributes["write_eligible_days"] == []
    await report(hass, {"battery": 75})
    await report(hass, week)
    assert hass.states.get(entity_id).attributes["write_eligible_days"] == list(DAYS)
    mqtt_mock.async_publish.side_effect = None
    await save(hass, entity_id, hass_admin_user, request_id="new-explicit-review")
    assert mqtt_mock.async_publish.call_count == 2
