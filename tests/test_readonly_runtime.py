"""Read-only profile contract through real HA and mocked MQTT."""
import asyncio
import json

import pytest
from homeassistant.core import Context
from homeassistant.config_entries import SOURCE_USER
from homeassistant.data_entry_flow import FlowResultType
from homeassistant.exceptions import HomeAssistantError
from pytest_homeassistant_custom_component.common import MockConfigEntry, async_fire_mqtt_message

from custom_components.thermostat_schedule.adapters import MODELS, ModelDefinition
from custom_components.thermostat_schedule.identity import DeviceIdentity
from custom_components.thermostat_schedule.observation import ObservationSnapshot

pytestmark = pytest.mark.usefixtures("enable_custom_integrations")
DOMAIN = "thermostat_schedule"
BASE = "readonly-fixture"
IEEE = "0x00124b0012345678"
NAME = "synthetic-observation"
PROFILE = "fixture_readonly"


class FixtureObservation:
    model = "Fixture observation"
    capabilities = {"min_temperature": 5, "max_temperature": 30, "temperature_step": .5,
                    "time_step": 1, "max_segments": 6}

    @classmethod
    def matches_metadata(cls, item):
        return item.get("model_id") == "Fixture" and item.get("manufacturer") == "FixtureVendor"

    def observe(self, payload, previous, *, retained):
        if "fixture_schedule" not in payload:
            return None
        week = dict(previous.week_schedule)
        events = [{"start_minute": 0, "temperature": 18}]
        week["monday"] = events
        return ObservationSnapshot(week, {"kind": "days", "status": "cached",
            "days": {"monday": {"status": "cached", "events": events, "prefix_unknown": False}}})


@pytest.fixture(autouse=True)
def register_fixture(monkeypatch):
    monkeypatch.setitem(MODELS, "Fixture", ModelDefinition("Fixture", None,
        profile_id=PROFILE, contract_revision=1, raw_model_ids=frozenset({"Fixture"}),
        observation_codec=FixtureObservation))


def metadata(**changes):
    return {"ieee_address": IEEE, "friendly_name": NAME, "model_id": "Fixture",
            "manufacturer": "FixtureVendor", "supported": True, "disabled": False,
            "interview_state": "SUCCESSFUL", "definition": {"model": "Fixture", "source": "native", "exposes": []},
            **changes}


def bridge_info(**changes):
    return {"version": "2.14.4", "zigbee_herdsman_converters": {"version": "26.139.0"},
            "restart_required": False, "config": {"mqtt": {"base_topic": BASE}, "advanced": {"output": "json"}},
            **changes}


async def deliver(hass, topic, payload, retain=False):
    async_fire_mqtt_message(hass, f"{BASE}/{topic}", json.dumps(payload), retain=retain)
    await hass.async_block_till_done()


@pytest.fixture
async def observed_sensor(hass, mqtt_mock):
    entry = MockConfigEntry(domain=DOMAIN, title=NAME, data={
        "base_topic": BASE, "friendly_name": NAME, "ieee_address": IEEE,
        "model": "Fixture", "profile_id": PROFILE, "contract_revision": 1,
        "profile_fingerprint": json.dumps(["Fixture", "FixtureVendor"], separators=(",", ":")),
        "confirm_readonly": True,
    }, unique_id=DeviceIdentity(BASE, IEEE).key, version=2)
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    entity_id = next(x.entity_id for x in hass.states.async_all("sensor")
                     if x.attributes.get("model") == FixtureObservation.model)
    await deliver(hass, "bridge/devices", [metadata()])
    yield entry, entity_id
    assert await hass.config_entries.async_unload(entry.entry_id)


@pytest.mark.asyncio
async def test_passive_version_and_metadata_fence(hass, mqtt_mock, observed_sensor):
    _, entity_id = observed_sensor
    def attrs(): return hass.states.get(entity_id).attributes
    assert attrs()["write_mode"] == "readonly"
    assert attrs()["write_eligible_days"] == []
    assert attrs()["observation"] is None
    await deliver(hass, NAME, {"fixture_schedule": True})
    assert attrs()["observation"] is None
    await deliver(hass, "bridge/info", bridge_info())
    await deliver(hass, NAME, {"fixture_schedule": True}, retain=True)
    assert attrs()["observation"]["status"] == "cached"
    assert attrs()["schedule_freshness"]["monday"] == "cached"
    assert attrs()["write_eligible_days"] == []
    assert attrs()["save_operation"] is None
    await deliver(hass, "bridge/info", bridge_info(version="2.14.5"))
    assert attrs()["observation"] is None
    await deliver(hass, NAME, {"fixture_schedule": True})
    assert attrs()["observation"] is None
    await deliver(hass, "bridge/info", bridge_info())
    await deliver(hass, NAME, {"fixture_schedule": True}, retain=True)
    assert attrs()["observation"] is None
    await deliver(hass, NAME, {"fixture_schedule": True})
    assert attrs()["observation"] is not None
    async_fire_mqtt_message(hass, f"{BASE}/{NAME}", '{"fixture_schedule":true,"fixture_schedule":false}')
    await hass.async_block_till_done()
    assert attrs()["observation"] is None
    await deliver(hass, NAME, {"fixture_schedule": True})
    assert attrs()["observation"] is not None
    await deliver(hass, "bridge/devices", [metadata(friendly_name="renamed")])
    assert attrs()["observation"] is None
    await deliver(hass, NAME, {"fixture_schedule": True})
    assert attrs()["observation"] is None
    await deliver(hass, "renamed", {"fixture_schedule": True}, retain=True)
    assert attrs()["observation"] is None
    await deliver(hass, "renamed", {"fixture_schedule": True})
    assert attrs()["observation"] is not None
    await deliver(hass, "bridge/state", {"state": "offline"})
    await deliver(hass, "bridge/state", {"state": "online"})
    await deliver(hass, "bridge/devices", [metadata(friendly_name="renamed")])
    await deliver(hass, "renamed", {"fixture_schedule": True})
    assert attrs()["observation"] is None
    await deliver(hass, "bridge/info", bridge_info())
    await deliver(hass, "renamed", {"fixture_schedule": True})
    assert attrs()["observation"] is not None
    await deliver(hass, "bridge/devices", [metadata(friendly_name="renamed", manufacturer="other")])
    assert attrs()["observation"] is None
    mqtt_mock.async_publish.assert_not_called()


@pytest.mark.asyncio
async def test_all_save_services_reject_readonly(hass, mqtt_mock, observed_sensor, hass_admin_user):
    _, entity_id = observed_sensor
    await deliver(hass, "bridge/info", bridge_info())
    await deliver(hass, NAME, {"fixture_schedule": True})
    attrs = hass.states.get(entity_id).attributes
    common = {"entity_id": entity_id, "expected_device_identity": attrs["device_identity"], "request_id": "fixture"}
    for service, data in [("save_day", {"day": "monday", "segments": [{"start_minute": 0, "temperature": 19}],
                                        "expected": [{"start_minute": 0, "temperature": 18}]}),
                          ("save_scope", {"scope_id": "program", "expected_scope_epoch": "a"*64,
                                          "expected": {}, "desired": {}})]:
        with pytest.raises(HomeAssistantError, match="read-only"):
            await hass.services.async_call(DOMAIN, service, {**common, **data}, blocking=True,
                                           context=Context(user_id=hass_admin_user.id))
    assert hass.states.get(entity_id).attributes["save_operation"] is None
    mqtt_mock.async_publish.assert_not_called()


@pytest.mark.asyncio
async def test_setup_explicit_readonly_consent(hass, mqtt_mock):
    result = await hass.config_entries.flow.async_init(DOMAIN, context={"source": SOURCE_USER})
    task = asyncio.create_task(hass.config_entries.flow.async_configure(
        result["flow_id"], {"base_topic": BASE, "friendly_name": NAME}))
    await hass.async_block_till_done()
    await deliver(hass, "bridge/devices", [metadata()])
    form = await task
    assert form["type"] is FlowResultType.FORM
    assert form["step_id"] == "readonly"
    declined = await hass.config_entries.flow.async_configure(form["flow_id"], {"confirm_readonly": False})
    assert declined["type"] is FlowResultType.ABORT
    assert declined["reason"] == "readonly_declined"
    mqtt_mock.async_publish.assert_not_called()

@pytest.mark.asyncio
async def test_setup_readonly_acceptance_and_reverify(hass, mqtt_mock):
    result = await hass.config_entries.flow.async_init(DOMAIN, context={"source": SOURCE_USER})
    task = asyncio.create_task(hass.config_entries.flow.async_configure(
        result["flow_id"], {"base_topic": BASE, "friendly_name": NAME}))
    await hass.async_block_till_done()
    await deliver(hass, "bridge/devices", [metadata()])
    form = await task
    task = asyncio.create_task(hass.config_entries.flow.async_configure(
        form["flow_id"], {"confirm_readonly": True}))
    await hass.async_block_till_done()
    await deliver(hass, "bridge/devices", [metadata()])
    result = await task
    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert result["data"]["confirm_readonly"] is True
    assert result["data"]["profile_id"] == PROFILE
    assert "confirm_static_report_policy" not in result["data"]
    assert result["data"]["profile_fingerprint"] == json.dumps(["Fixture", "FixtureVendor"], separators=(",", ":"))
    await hass.async_block_till_done()
    mqtt_mock.async_publish.assert_not_called()


def test_readonly_and_writable_profile_cannot_mix():
    with pytest.raises(ValueError, match="writable contract"):
        ModelDefinition("fixture", MODELS["TRVZB"].adapter, profile_id=PROFILE,
            contract_revision=1, raw_model_ids=frozenset({"Fixture"}), observation_codec=FixtureObservation)
    assert not MODELS["TRVZB"].matches_config({"confirm_readonly":True})
    assert not MODELS["Fixture"].matches_config({"profile_id":PROFILE,"contract_revision":1})
