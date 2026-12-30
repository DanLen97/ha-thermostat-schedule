"""BRT guarded atomic program integration via authenticated HA/MQTT seam."""
from copy import deepcopy
import json

import pytest
import voluptuous as vol
from homeassistant.core import Context
from homeassistant.exceptions import HomeAssistantError
from pytest_homeassistant_custom_component.common import MockConfigEntry, async_fire_mqtt_message

from custom_components.thermostat_schedule.adapters import MODELS
from custom_components.thermostat_schedule.identity import DeviceDirectory, DeviceIdentity

from test_brt import PROGRAM

pytestmark = pytest.mark.usefixtures("enable_custom_integrations")
DOMAIN = "thermostat_schedule"
BASE = "fixture-zigbee"
IEEE = "0x00124b0012345678"
NAME = "synthetic-brt"
PROFILE = "brt_100_trv_integer_program"
TARGET = PROGRAM.replace("07:00/22°C", "07:00/23°C")


def metadata(model="BRT-100-TRV", manufacturer="_TZE200_qsoecqlk"):
    return {
        "ieee_address": IEEE, "friendly_name": NAME, "model_id": "TS0601",
        "manufacturer": manufacturer, "supported": True, "disabled": False,
        "interview_state": "SUCCESSFUL", "interviewing": False, "interview_completed": True,
        "definition": {"model": model, "source": "native", "exposes": [
            {"type": "text", "property": "programming_mode", "access": 3},
        ]},
    }


def verified_info():
    return {"version": "2.14.4", "zigbee_herdsman_converters": {"version": "26.139.0"},
            "restart_required": False, "config": {
                "mqtt": {"base_topic": BASE, "force_disable_retain": False},
                "advanced": {"cache_state": True, "output": "json"}, "device_options": {},
                "devices": {IEEE: {"friendly_name": NAME, "optimistic": False, "retain": False,
                                    "filtered_cache": ["programming_mode"]}},
            }}


@pytest.mark.parametrize("model,manufacturer", [
    ("BRT-100-TRV", "_TZE200_qsoecqlk"),
    ("BRT-100-TRV", "_TZE200_b6wax7g0"),
    ("BRT-100-TRV", "_TZE200_6y7kyjga"),
    ("Powerswitch-ZK(W)", "_TZE200_qsoecqlk"),
])
def test_exact_brt_native_profile(model, manufacturer):
    record = DeviceDirectory(BASE, [metadata(model, manufacturer)], MODELS).resolve_ieee(IEEE)
    assert record is not None
    assert record.profile_id == PROFILE
    assert record.contract_revision == 1
    assert record.profile_fingerprint == manufacturer


@pytest.mark.parametrize("mutate", [
    lambda row: row.update(manufacturer="_unknown"),
    lambda row: row.pop("manufacturer"),
    lambda row: row.update(model_id="TS0602"),
    lambda row: row.update(friendly_name="nested/name"),
    lambda row: row.update(supported=False),
    lambda row: row.update(disabled=True),
    lambda row: row.update(interview_state="FAILED"),
    lambda row: row.update(interviewing=True),
    lambda row: row.update(interview_completed=False),
    lambda row: row["definition"].update(source="external"),
    lambda row: row["definition"].update(model="BHT-002"),
    lambda row: row["definition"]["exposes"][0].update(access=7),
    lambda row: row["definition"]["exposes"][0].update(type="numeric"),
    lambda row: row["definition"]["exposes"].append(row["definition"]["exposes"][0]),
])
def test_invalid_profile_not_discoverable_but_keeps_claim(mutate):
    row = metadata()
    mutate(row)
    directory = DeviceDirectory(BASE, [row], MODELS)
    assert directory.resolve_ieee(IEEE) is None
    assert directory.resolve_ieee(IEEE, require_supported=False) is not None


async def deliver(hass, topic, payload, *, retain=False):
    async_fire_mqtt_message(hass, f"{BASE}/{topic}", json.dumps(payload), retain=retain)
    await hass.async_block_till_done()


@pytest.fixture
async def brt_sensor(hass, mqtt_mock):
    entry = MockConfigEntry(domain=DOMAIN, title=NAME, data={
        "base_topic": BASE, "friendly_name": NAME, "ieee_address": IEEE,
        "model": "BRT-100-TRV", "profile_id": PROFILE, "contract_revision": 1,
        "profile_fingerprint": "_TZE200_qsoecqlk", "confirm_static_report_policy": True,
    }, unique_id=DeviceIdentity(BASE, IEEE).key, version=2)
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    await deliver(hass, "bridge/devices", [metadata()])
    await deliver(hass, "bridge/info", verified_info())
    entity_id = next(state.entity_id for state in hass.states.async_all("sensor")
                     if state.attributes.get("model") == "Moes BRT-100-TRV")
    yield entry, entity_id
    assert await hass.config_entries.async_unload(entry.entry_id)


def attrs(hass, entity_id):
    return hass.states.get(entity_id).attributes


@pytest.mark.asyncio
async def test_guarded_full_program_report_and_epoch(hass, mqtt_mock, brt_sensor):
    _, entity_id = brt_sensor
    initial = attrs(hass, entity_id)
    assert initial["write_mode"] == "scope"
    assert initial["scope_id"] == "program"
    assert initial["scope_epoch"] is None
    assert initial["scope_program"] is None
    assert initial["scope_write_eligible"] is False
    await deliver(hass, NAME, {"programming_mode": PROGRAM})  # before purge barrier
    assert attrs(hass, entity_id)["scope_write_eligible"] is False
    await deliver(hass, NAME, {"battery": 75})
    await deliver(hass, NAME, {"programming_mode": PROGRAM})
    state = attrs(hass, entity_id)
    assert state["scope_write_eligible"] is True
    assert state["write_eligible_days"] == []
    assert state["report_policy_status"] == "ready"
    assert set(state["scope_groups"]) == {"weekdays", "saturday", "sunday"}
    assert tuple(state["scope_groups"]["weekdays"]) == ("monday", "tuesday", "wednesday", "thursday", "friday")
    assert state["scope_program"]["weekdays"] == [
        {"start_minute": 0, "temperature": 17},
        {"start_minute": 367, "temperature": 21},
        {"start_minute": 555, "temperature": 21},
        {"start_minute": 1200, "temperature": 17},
    ]
    epoch = state["scope_epoch"]
    await deliver(hass, NAME, {"programming_mode": PROGRAM})
    assert attrs(hass, entity_id)["scope_epoch"] == epoch
    await deliver(hass, NAME, {"programming_mode": TARGET})
    await deliver(hass, NAME, {"programming_mode": PROGRAM})
    assert attrs(hass, entity_id)["scope_epoch"] != epoch
    mqtt_mock.async_publish.assert_not_called()


async def establish(hass):
    await deliver(hass, NAME, {"battery": 75})
    await deliver(hass, NAME, {"programming_mode": PROGRAM})


def save_data(hass, entity_id, **changes):
    state = attrs(hass, entity_id)
    expected = deepcopy(dict(state["scope_program"]))
    desired = deepcopy(expected)
    desired["saturday"][1]["temperature"] = 23
    return {"entity_id": entity_id, "scope_id": "program",
            "expected_device_identity": state["device_identity"],
            "expected_scope_epoch": state["scope_epoch"], "expected": expected,
            "desired": desired, "request_id": "scope-request", **changes}


async def save(hass, entity_id, user, **changes):
    await hass.services.async_call(DOMAIN, "save_scope", save_data(hass, entity_id, **changes),
                                   blocking=True, context=Context(user_id=user.id) if user else Context())
    await hass.async_block_till_done()


@pytest.mark.asyncio
async def test_explicit_scope_save_publishes_one_complete_program_and_confirmed_only_report(hass, mqtt_mock, brt_sensor, hass_admin_user):
    _, entity_id = brt_sensor
    await establish(hass)
    baseline = attrs(hass, entity_id)["scope_program"]
    request = save_data(hass, entity_id)
    await save(hass, entity_id, hass_admin_user)
    mqtt_mock.async_publish.assert_called_once()
    publish = mqtt_mock.async_publish.call_args
    assert publish.args[0] == f"{BASE}/{IEEE}/set"
    assert json.loads(publish.args[1]) == {"programming_mode": TARGET}
    assert publish.kwargs.get("retain", publish.args[3] if len(publish.args) > 3 else None) is False
    state = attrs(hass, entity_id)
    assert state["scope_program"] == baseline
    assert state["save_operation"] == {"request_id": "scope-request", "scope_id": "program", "status": "pending"}
    await deliver(hass, NAME, {"battery": 80})
    assert attrs(hass, entity_id)["save_operation"]["status"] == "pending"
    await deliver(hass, NAME, {"programming_mode": TARGET})
    state = attrs(hass, entity_id)
    assert state["scope_program"] == request["desired"]
    assert state["scope_epoch"] != request["expected_scope_epoch"]
    assert state["save_operation"] == {"request_id": "scope-request", "scope_id": "program",
                                       "status": "confirmed", "evidence": "mqtt_report",
                                       "confirmed_scope_epoch": state["scope_epoch"]}
    original_confirmation = dict(state["save_operation"])
    expected_epoch = state["scope_epoch"]
    await deliver(hass, NAME, {"programming_mode": TARGET})
    assert attrs(hass, entity_id)["scope_epoch"] == expected_epoch
    assert attrs(hass, entity_id)["save_operation"] == original_confirmation
    # Same desired values after an intervening external change cannot make
    # the old terminal confirmation evidence about this new scope epoch.
    await deliver(hass, NAME, {"programming_mode": PROGRAM})
    await deliver(hass, NAME, {"programming_mode": TARGET})
    assert attrs(hass, entity_id)["scope_program"] == request["desired"]
    assert attrs(hass, entity_id)["scope_epoch"] != expected_epoch
    assert attrs(hass, entity_id)["save_operation"] == original_confirmation
    mqtt_mock.async_publish.assert_called_once()


@pytest.mark.asyncio
async def test_scope_cas_no_day_or_copy_bypass(hass, mqtt_mock, brt_sensor, hass_admin_user):
    _, entity_id = brt_sensor
    await establish(hass)
    request = save_data(hass, entity_id)
    # Changing a same-temperature slot in the other bank alters exact raw
    # program and epoch, even though its continuous graph remains unchanged.
    await deliver(hass, NAME, {"programming_mode": PROGRAM.replace("09:15/21°C", "09:16/21°C")})
    await deliver(hass, NAME, {"programming_mode": PROGRAM})
    with pytest.raises(HomeAssistantError):
        await hass.services.async_call(DOMAIN, "save_scope", request, blocking=True,
                                       context=Context(user_id=hass_admin_user.id))
    for changes in (
        {"expected_device_identity": "0"*64},
        {"expected_copy_sources": []},
        {"scope_id": "saturday"},
        {"expected": {"saturday": request["expected"]["saturday"]}},
        {"desired": request["expected"]},
        {"desired": {**request["desired"], "sunday": []}},
    ):
        with pytest.raises((HomeAssistantError, vol.Invalid)):
            await save(hass, entity_id, hass_admin_user, **changes)
    with pytest.raises(HomeAssistantError):
        await save(hass, entity_id, None)
    with pytest.raises(HomeAssistantError):
        await hass.services.async_call(DOMAIN, "save_day", {
            "entity_id": entity_id, "day": "saturday", "segments": request["desired"]["saturday"],
            "expected": request["expected"]["saturday"], "request_id": "day-bypass",
            "expected_device_identity": request["expected_device_identity"],
        }, blocking=True, context=Context(user_id=hass_admin_user.id))
    mqtt_mock.async_publish.assert_not_called()
    assert attrs(hass, entity_id)["save_operation"] is None


@pytest.mark.asyncio
@pytest.mark.parametrize("event", [
    "retained", "partial", "fractional", "mismatch", "policy", "metadata", "offline", "bridge_online",
])
async def test_pending_scope_loss_requires_new_barrier_and_never_late_confirms(hass, mqtt_mock, brt_sensor, hass_admin_user, event):
    _, entity_id = brt_sensor
    await establish(hass)
    request = save_data(hass, entity_id)
    await save(hass, entity_id, hass_admin_user)
    if event == "retained":
        await deliver(hass, NAME, {"programming_mode": TARGET}, retain=True)
    elif event == "partial":
        await deliver(hass, NAME, {"programming_mode": TARGET.rsplit("  ", 1)[0]})
    elif event == "fractional":
        await deliver(hass, NAME, {"programming_mode": TARGET.replace("23°C", "23.5°C")})
    elif event == "mismatch":
        await deliver(hass, NAME, {"programming_mode": PROGRAM.replace("09:15/21°C", "09:16/21°C")})
    elif event == "policy":
        bad = verified_info()
        bad["config"]["devices"][IEEE]["filtered_cache"] = []
        await deliver(hass, "bridge/info", bad)
    elif event == "metadata":
        await deliver(hass, "bridge/devices", [metadata(manufacturer="_unknown")])
    elif event == "offline":
        await deliver(hass, f"{NAME}/availability", "offline")
        assert hass.states.get(entity_id).state == "unavailable"
        assert attrs(hass, entity_id)["write_mode"] == "scope"
        await deliver(hass, f"{NAME}/availability", "online")
    elif event == "bridge_online":
        await deliver(hass, "bridge/state", "online")
    state = attrs(hass, entity_id)
    assert state["scope_write_eligible"] is False
    assert state["scope_epoch"] != request["expected_scope_epoch"]
    assert state["save_operation"]["status"] == "error"
    await deliver(hass, NAME, {"programming_mode": TARGET})
    assert attrs(hass, entity_id)["save_operation"]["status"] == "error"
    assert attrs(hass, entity_id)["scope_write_eligible"] is False
    mqtt_mock.async_publish.assert_called_once()


@pytest.mark.asyncio
async def test_scope_timeout_requires_explicit_review_after_barrier(hass, mqtt_mock, brt_sensor, hass_admin_user, freezer):
    from datetime import timedelta
    from homeassistant.util import dt as dt_util
    from pytest_homeassistant_custom_component.common import async_fire_time_changed
    _, entity_id = brt_sensor
    await establish(hass)
    request = save_data(hass, entity_id)
    await save(hass, entity_id, hass_admin_user)
    freezer.tick(timedelta(seconds=31))
    async_fire_time_changed(hass, dt_util.utcnow())
    await hass.async_block_till_done()
    state = attrs(hass, entity_id)
    assert state["save_operation"]["status"] == "error"
    assert state["scope_write_eligible"] is False
    assert state["report_policy_status"] == "waiting_for_schedule_free_telemetry"
    assert state["scope_epoch"] != request["expected_scope_epoch"]
    await deliver(hass, NAME, {"programming_mode": TARGET})
    assert attrs(hass, entity_id)["scope_write_eligible"] is False
    await deliver(hass, NAME, {"battery": 75})
    await deliver(hass, NAME, {"programming_mode": TARGET})
    assert attrs(hass, entity_id)["scope_write_eligible"] is True
    assert attrs(hass, entity_id)["save_operation"]["status"] == "error"
    with pytest.raises(HomeAssistantError):
        await hass.services.async_call(DOMAIN, "save_scope", request, blocking=True,
                                       context=Context(user_id=hass_admin_user.id))
    mqtt_mock.async_publish.assert_called_once()


@pytest.mark.asyncio
async def test_early_matching_report_waits_for_transport_success(hass, mqtt_mock, brt_sensor, hass_admin_user):
    import asyncio
    _, entity_id = brt_sensor
    await establish(hass)
    release = asyncio.Event()
    entered = asyncio.Event()

    async def delayed(*args, **kwargs):
        entered.set()
        await release.wait()

    mqtt_mock.async_publish.side_effect = delayed
    task = asyncio.create_task(hass.services.async_call(DOMAIN, "save_scope", save_data(hass, entity_id),
        blocking=True, context=Context(user_id=hass_admin_user.id)))
    await entered.wait()
    await deliver(hass, NAME, {"programming_mode": TARGET})
    state = attrs(hass, entity_id)
    assert state["save_operation"]["status"] == "pending"
    assert "confirmed_scope_epoch" not in state["save_operation"]
    expected_epoch = state["scope_epoch"]
    release.set()
    await task
    await hass.async_block_till_done()
    state = attrs(hass, entity_id)
    assert state["save_operation"]["status"] == "confirmed"
    assert state["save_operation"]["confirmed_scope_epoch"] == expected_epoch == state["scope_epoch"]
    mqtt_mock.async_publish.assert_called_once()


@pytest.mark.asyncio
async def test_scope_read_only_user_and_incompatible_profile_cannot_publish(hass, mqtt_mock, brt_sensor, hass_read_only_user, hass_admin_user):
    _, entity_id = brt_sensor
    await establish(hass)
    with pytest.raises(HomeAssistantError):
        await save(hass, entity_id, hass_read_only_user)
    legacy = MockConfigEntry(domain=DOMAIN, title="legacy", data={
        "base_topic": BASE, "friendly_name": "legacy", "ieee_address": "0x00124b0012345679",
        "model": "TRVZB",
    }, unique_id=DeviceIdentity(BASE, "0x00124b0012345679").key, version=2)
    legacy.add_to_hass(hass)
    assert await hass.config_entries.async_setup(legacy.entry_id)
    await hass.async_block_till_done()
    try:
        legacy_id = next(state.entity_id for state in hass.states.async_all("sensor")
                         if state.attributes.get("model") == "SONOFF TRVZB")
        data = save_data(hass, entity_id)
        data["entity_id"] = legacy_id
        data["expected_device_identity"] = attrs(hass, legacy_id)["device_identity"]
        with pytest.raises(HomeAssistantError):
            await hass.services.async_call(DOMAIN, "save_scope", data, blocking=True,
                                           context=Context(user_id=hass_admin_user.id))
    finally:
        assert await hass.config_entries.async_unload(legacy.entry_id)
    mqtt_mock.async_publish.assert_not_called()


@pytest.mark.asyncio
async def test_early_match_then_publish_error_never_confirms(hass, mqtt_mock, brt_sensor, hass_admin_user):
    import asyncio
    _, entity_id = brt_sensor
    await establish(hass)
    entered, release = asyncio.Event(), asyncio.Event()

    async def delayed_failure(*args, **kwargs):
        entered.set()
        await release.wait()
        raise RuntimeError("synthetic transport failure")

    mqtt_mock.async_publish.side_effect = delayed_failure
    task = asyncio.create_task(hass.services.async_call(DOMAIN, "save_scope", save_data(hass, entity_id),
        blocking=True, context=Context(user_id=hass_admin_user.id)))
    await entered.wait()
    await deliver(hass, NAME, {"programming_mode": TARGET})
    assert attrs(hass, entity_id)["save_operation"]["status"] == "pending"
    release.set()
    with pytest.raises(HomeAssistantError):
        await task
    await hass.async_block_till_done()
    assert attrs(hass, entity_id)["save_operation"]["status"] == "error"
    assert attrs(hass, entity_id)["scope_write_eligible"] is False
    await deliver(hass, NAME, {"programming_mode": TARGET})
    assert attrs(hass, entity_id)["scope_write_eligible"] is False
    mqtt_mock.async_publish.assert_called_once()


@pytest.mark.asyncio
async def test_same_ieee_allowed_fingerprint_swap_invalidates_scope(hass, mqtt_mock, brt_sensor, hass_admin_user):
    _, entity_id = brt_sensor
    await establish(hass)
    request = save_data(hass, entity_id)
    await deliver(hass, "bridge/devices", [metadata(manufacturer="_TZE200_b6wax7g0")])
    await deliver(hass, NAME, {"battery": 75})
    await deliver(hass, NAME, {"programming_mode": PROGRAM})
    state = attrs(hass, entity_id)
    assert state["identity_status"] == "unverified"
    assert state["scope_program"] is None
    assert state["scope_write_eligible"] is False
    with pytest.raises(HomeAssistantError):
        await hass.services.async_call(DOMAIN, "save_scope", request, blocking=True,
                                       context=Context(user_id=hass_admin_user.id))
    await deliver(hass, "bridge/devices", [metadata()])
    await deliver(hass, "bridge/info", verified_info())
    await establish(hass)
    assert attrs(hass, entity_id)["scope_epoch"] != request["expected_scope_epoch"]
    with pytest.raises(HomeAssistantError):
        await hass.services.async_call(DOMAIN, "save_scope", request, blocking=True,
                                       context=Context(user_id=hass_admin_user.id))
    mqtt_mock.async_publish.assert_not_called()


@pytest.mark.asyncio
@pytest.mark.parametrize("swap", [False, True])
async def test_provenance_confirmation_rechecks_exact_fingerprint(hass, mqtt_mock, swap):
    import asyncio
    from homeassistant.config_entries import SOURCE_USER
    from homeassistant.data_entry_flow import FlowResultType
    result = await hass.config_entries.flow.async_init(DOMAIN, context={"source": SOURCE_USER})
    task = asyncio.create_task(hass.config_entries.flow.async_configure(result["flow_id"], {
        "base_topic": BASE, "friendly_name": NAME,
    }))
    await hass.async_block_till_done()
    await deliver(hass, "bridge/devices", [metadata()])
    result = await task
    assert result["type"] is FlowResultType.FORM
    assert result["step_id"] == "provenance"
    # Omitting the checkbox leaves writes disabled.
    task = asyncio.create_task(hass.config_entries.flow.async_configure(result["flow_id"], {}))
    await hass.async_block_till_done()
    await deliver(hass, "bridge/devices", [metadata(manufacturer="_TZE200_b6wax7g0") if swap else metadata()])
    result = await task
    await hass.async_block_till_done()
    if swap:
        assert result["type"] is FlowResultType.ABORT
        assert result["reason"] == "device_not_found"
    else:
        assert result["type"] is FlowResultType.CREATE_ENTRY
        assert result["data"]["profile_fingerprint"] == "_TZE200_qsoecqlk"
        assert result["data"]["confirm_static_report_policy"] is False
        entry = result["result"]
        try:
            await deliver(hass, "bridge/devices", [metadata()])
            await deliver(hass, "bridge/info", verified_info())
            await establish(hass)
            entity_id = next(state.entity_id for state in hass.states.async_all("sensor")
                             if state.attributes.get("model") == "Moes BRT-100-TRV")
            state = attrs(hass, entity_id)
            assert state["scope_program"] is not None
            assert state["scope_write_eligible"] is False
            assert state["report_policy_status"] == "owner_confirmation_required"
        finally:
            assert await hass.config_entries.async_unload(entry.entry_id)
    mqtt_mock.async_publish.assert_not_called()


@pytest.mark.asyncio
async def test_failed_scope_cannot_overlap_a_still_active_transport(hass, mqtt_mock, brt_sensor, hass_admin_user):
    import asyncio
    _, entity_id = brt_sensor
    await establish(hass)
    entered, release = asyncio.Event(), asyncio.Event()

    async def delayed(*args, **kwargs):
        entered.set()
        await release.wait()

    mqtt_mock.async_publish.side_effect = delayed
    task = asyncio.create_task(hass.services.async_call(DOMAIN, "save_scope", save_data(hass, entity_id),
        blocking=True, context=Context(user_id=hass_admin_user.id)))
    await entered.wait()
    await deliver(hass, NAME, {"programming_mode": TARGET.rsplit("  ", 1)[0]})
    assert attrs(hass, entity_id)["save_operation"]["status"] == "error"
    await establish(hass)
    assert attrs(hass, entity_id)["scope_write_eligible"] is False
    with pytest.raises(HomeAssistantError):
        await save(hass, entity_id, hass_admin_user, request_id="second")
    mqtt_mock.async_publish.assert_called_once()
    release.set()
    await task
    await hass.async_block_till_done()
    assert attrs(hass, entity_id)["save_operation"]["status"] == "error"
    mqtt_mock.async_publish.side_effect = None
    await deliver(hass, NAME, {"programming_mode": PROGRAM})
    assert attrs(hass, entity_id)["scope_write_eligible"] is False
    await establish(hass)
    await save(hass, entity_id, hass_admin_user, request_id="explicit-new-review")
    assert attrs(hass, entity_id)["save_operation"]["request_id"] == "explicit-new-review"
    assert mqtt_mock.async_publish.call_count == 2


@pytest.mark.asyncio
async def test_full_scope_baseline_cas_checks_redundant_slots_even_with_current_epoch(hass, mqtt_mock, brt_sensor, hass_admin_user):
    _, entity_id = brt_sensor
    await establish(hass)
    first = save_data(hass, entity_id)
    await deliver(hass, NAME, {"programming_mode": PROGRAM.replace("09:15/21°C", "09:16/21°C")})
    with pytest.raises(HomeAssistantError):
        await save(hass, entity_id, hass_admin_user, expected=first["expected"])
    mqtt_mock.async_publish.assert_not_called()


@pytest.mark.asyncio
async def test_duplicate_program_json_cannot_authorize_or_confirm(hass, mqtt_mock, brt_sensor, hass_admin_user):
    _, entity_id = brt_sensor
    await deliver(hass, NAME, {"battery": 75})
    # Deliberately conflicting duplicate JSON keys are ambiguous before parsing;
    # a default last-value-wins JSON decoder would silently accept PROGRAM.
    raw = '{"programming_mode":null,"programming_mode":' + json.dumps(PROGRAM) + '}'
    async_fire_mqtt_message(hass, f"{BASE}/{NAME}", raw)
    await hass.async_block_till_done()
    assert attrs(hass, entity_id)["scope_write_eligible"] is False
    assert attrs(hass, entity_id)["report_policy_status"] == "waiting_for_schedule_free_telemetry"
    await establish(hass)
    await save(hass, entity_id, hass_admin_user)
    raw = '{"programming_mode":' + json.dumps(PROGRAM) + ',"programming_mode":' + json.dumps(TARGET) + '}'
    async_fire_mqtt_message(hass, f"{BASE}/{NAME}", raw)
    await hass.async_block_till_done()
    state = attrs(hass, entity_id)
    assert state["scope_write_eligible"] is False
    assert state["save_operation"]["status"] == "error"
    assert state["report_policy_status"] == "waiting_for_schedule_free_telemetry"
    await deliver(hass, NAME, {"programming_mode": TARGET})
    assert attrs(hass, entity_id)["save_operation"]["status"] == "error"
    mqtt_mock.async_publish.assert_called_once()

@pytest.mark.asyncio
@pytest.mark.parametrize("outcome", ["returned", "cancelled", "error"])
async def test_reload_cannot_overlap_old_transport_or_reuse_during_publish_baseline(hass, mqtt_mock, brt_sensor, hass_admin_user, outcome):
    import asyncio
    entry, entity_id = brt_sensor
    await establish(hass)
    entered, release = asyncio.Event(), asyncio.Event()

    async def delayed(*args, **kwargs):
        entered.set()
        await release.wait()
        if outcome == "error":
            raise HomeAssistantError("synthetic old publish failure")

    mqtt_mock.async_publish.side_effect = delayed
    task = asyncio.create_task(hass.services.async_call(DOMAIN, "save_scope", save_data(hass, entity_id),
        blocking=True, context=Context(user_id=hass_admin_user.id)))
    await entered.wait()
    try:
        assert await hass.config_entries.async_reload(entry.entry_id)
        await hass.async_block_till_done()
        await deliver(hass, "bridge/devices", [metadata()])
        await deliver(hass, "bridge/info", verified_info())
        await establish(hass)
        assert not task.done()
        assert attrs(hass, entity_id)["scope_write_eligible"] is False
        with pytest.raises(HomeAssistantError):
            await save(hass, entity_id, hass_admin_user, request_id="overlap")
        mqtt_mock.async_publish.assert_called_once()
    finally:
        release.set()
        if outcome == "cancelled":
            task.cancel()
            with pytest.raises(asyncio.CancelledError):
                await task
        elif outcome == "error":
            with pytest.raises(HomeAssistantError):
                await task
        else:
            await task
        await hass.async_block_till_done()
    assert attrs(hass, entity_id)["scope_write_eligible"] is False
    await deliver(hass, NAME, {"programming_mode": PROGRAM})
    assert attrs(hass, entity_id)["scope_write_eligible"] is False
    await establish(hass)
    assert attrs(hass, entity_id)["scope_write_eligible"] is True
    mqtt_mock.async_publish.side_effect = None
    await save(hass, entity_id, hass_admin_user, request_id="new-explicit-review")
    assert mqtt_mock.async_publish.call_count == 2
