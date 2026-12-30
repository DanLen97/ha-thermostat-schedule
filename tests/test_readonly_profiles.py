"""Real registered read-only models through HA discovery, sensor and services."""
import asyncio
import json

import pytest
from homeassistant.config_entries import SOURCE_USER
from homeassistant.core import Context
from homeassistant.data_entry_flow import FlowResultType
from homeassistant.exceptions import HomeAssistantError

from custom_components.thermostat_schedule.adapters import MODELS
from custom_components.thermostat_schedule.identity import DeviceDirectory
from custom_components.thermostat_schedule.schedule import DAYS
from test_readonly_runtime import BASE, DOMAIN, IEEE, NAME, bridge_info, deliver
from test_gen2_observation import metadata as gen2_metadata
from test_danfoss_observation import paired
from test_passive_tv02_bht import tv02_metadata, bht_metadata, PROGRAM
from test_aqara_e1_observation import FACTORY_REPORT

pytestmark = pytest.mark.usefixtures("enable_custom_integrations")


def metadata(model, maker=None):
    if model in ("TRV-ZBT", "TRV-ZBL"):
        row = gen2_metadata(model)
        row["manufacturer"] = "SONOFF"
    elif model == "014G2461":
        row = {"model_id": "eTRV0101", "manufacturer": "Danfoss",
            "definition": {"model": model, "source": "native", "exposes": [
                {"property": f"schedule_{day}", "type": "text", "access": 7} for day in DAYS]}}
    elif model in ("TV02-Zigbee", "TV01-ZB"):
        row = tv02_metadata(model, maker)
    elif model in ("BHT-002", "BHT-002/BHT-006"):
        row = bht_metadata(model, maker)
    else:
        row = {"model_id": "lumi.airrtc.agl001", "manufacturer": "LUMI",
            "definition": {"model": model, "source": "native", "exposes": [
                {"property": "schedule_settings", "type": "text", "access": 7},
                {"property": "schedule", "type": "binary", "access": 7, "value_on": True, "value_off": False}]}}
    return {**row, "ieee_address": IEEE, "friendly_name": NAME, "supported": True, "disabled": False,
            "interview_state": "SUCCESSFUL"}


@pytest.mark.parametrize("model,maker,kind,valid,invalid", [
    ("TRV-ZBT", None, "bank_unverified", {"schedule_group_to_edit":"2","weekly_schedule_monday":"00:00/18 06:07/21.03"},
        {"schedule_group_to_edit":"2","weekly_schedule_monday":None}),
    ("TRV-ZBL", None, "bank_unverified", {"schedule_group_to_edit":"3","weekly_schedule_tuesday":"00:00/18"},
        {"schedule_group_to_edit":"3","weekly_schedule_tuesday":None}),
    ("014G2461", None, "days", paired(), {"schedule_monday":"bad"}),
    ("TV02-Zigbee", "hue3yfsn", "days", {"working_day":"separate","schedule_monday":"06:00/18 24:00/21"},
        {"schedule_monday":"bad"}),
    ("TV01-ZB", "e9ba97vf", "days", {"working_day":"separate","schedule_monday":"24:00/21"},
        {"schedule_monday":None}),
    ("BHT-002", "_TZE200_aoclfnxz", "groups", {"program":PROGRAM}, {"program":{}}),
    ("BHT-002/BHT-006", "_TZE204_aoclfnxz", "groups", {"program":PROGRAM}, {"program":None}),
    ("SRTS-A01", None, "events", {"schedule_settings":FACTORY_REPORT}, {"schedule_settings":None}),
])
@pytest.mark.asyncio
async def test_registered_readonly_profile_through_config_sensor_and_save_fences(
        hass, mqtt_mock, hass_admin_user, model, maker, kind, valid, invalid):
    row = metadata(model, maker)
    record = DeviceDirectory(BASE, [row], MODELS).resolve_ieee(IEEE)
    assert record is not None
    assert MODELS[model].readonly
    assert MODELS[model].adapter is None and MODELS[model].scope_codec is None
    first = await hass.config_entries.flow.async_init(DOMAIN, context={"source": SOURCE_USER})
    task = asyncio.create_task(hass.config_entries.flow.async_configure(
        first["flow_id"], {"base_topic": BASE, "friendly_name": NAME}))
    await hass.async_block_till_done()
    await deliver(hass, "bridge/devices", [row])
    form = await task
    assert form["step_id"] == "readonly"
    task = asyncio.create_task(hass.config_entries.flow.async_configure(form["flow_id"], {"confirm_readonly": True}))
    await hass.async_block_till_done()
    await deliver(hass, "bridge/devices", [row])
    result = await task
    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert result["data"]["confirm_readonly"] is True
    assert result["data"]["profile_id"] == record.profile_id
    assert result["data"]["profile_fingerprint"] == record.profile_fingerprint
    assert "confirm_static_report_policy" not in result["data"]
    await hass.async_block_till_done()
    entry_id = result["result"].entry_id
    entity_id = next(x.entity_id for x in hass.states.async_all("sensor") if x.attributes.get("write_mode") == "readonly")
    def attrs(): return hass.states.get(entity_id).attributes
    try:
        # Metadata and valid schedule alone never establish an unaudited version.
        await deliver(hass, "bridge/devices", [row])
        await deliver(hass, NAME, valid)
        assert attrs()["observation"] is None
        await deliver(hass, "bridge/info", bridge_info())
        await deliver(hass, NAME, valid, retain=True)
        assert attrs()["observation"] is None
        await deliver(hass, NAME, {**valid, "device": {"ieeeAddr": IEEE}})
        detail = attrs()["observation"]
        assert detail["kind"] == kind
        assert detail["status"] in ("cached", "unverified")
        assert all(value is None for value in attrs()["week_schedule"].values())
        assert set(attrs()["schedule_freshness"].values()) <= {"cached", "unknown"}
        assert attrs()["write_eligible_days"] == []
        assert attrs()["save_operation"] is None
        common = {"entity_id":entity_id,"expected_device_identity":attrs()["device_identity"],"request_id":"attack"}
        for service, data in [("save_day", {"day":"monday","expected":[],"segments":[]}),
            ("save_scope", {"scope_id":"program","expected_scope_epoch":"a"*64,"expected":{},"desired":{}})]:
            with pytest.raises(HomeAssistantError, match="read-only"):
                await hass.services.async_call(DOMAIN, service, {**common, **data}, blocking=True,
                    context=Context(user_id=hass_admin_user.id))
        await deliver(hass, NAME, invalid)
        detail = attrs()["observation"]
        assert detail is None or detail["status"] in ("invalid", "unverified")
        assert attrs()["write_eligible_days"] == []
        await deliver(hass, NAME, valid)
        assert attrs()["observation"] is not None
        # A same-name, same-IEEE but different manufacturer claim clears display
        # even for raw Zigbee model families whose definition has no maker filter.
        await deliver(hass, "bridge/devices", [{**row, "manufacturer":"different"}])
        assert attrs()["observation"] is None
        assert attrs()["write_eligible_days"] == []
        mqtt_mock.async_publish.assert_not_called()
    finally:
        assert await hass.config_entries.async_unload(entry_id)

@pytest.mark.asyncio
async def test_danfoss_clock_invalid_remains_latched_across_ok_replay_and_reload(hass, mqtt_mock):
    from pytest_homeassistant_custom_component.common import MockConfigEntry
    from custom_components.thermostat_schedule.identity import DeviceIdentity
    row = metadata("014G2461")
    record = DeviceDirectory(BASE, [row], MODELS).resolve_ieee(IEEE)
    entry = MockConfigEntry(domain=DOMAIN,title=NAME,version=2,
        unique_id=DeviceIdentity(BASE,IEEE).key, data={"base_topic":BASE,"friendly_name":NAME,"ieee_address":IEEE,
            "model":"014G2461","profile_id":record.profile_id,"contract_revision":record.contract_revision,
            "profile_fingerprint":record.profile_fingerprint,"confirm_readonly":True})
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    entity_id=next(x.entity_id for x in hass.states.async_all("sensor") if x.attributes.get("write_mode")=="readonly")
    def attrs(): return hass.states.get(entity_id).attributes
    await deliver(hass,"bridge/devices",[row])
    await deliver(hass,"bridge/info",bridge_info())
    await deliver(hass,NAME,paired())
    assert attrs()["observation"]["status"]=="cached"
    await deliver(hass,NAME,{"system_status_code":"invalid_clock_information",**paired()})
    assert attrs()["observation"]=={"kind":"days","status":"invalid","days":{},"reason":"clock_invalid"}
    assert entry.data["readonly_clock_invalid"] is True
    await deliver(hass,NAME,{"system_status_code":"ok",**paired()})
    assert attrs()["observation"]["reason"]=="clock_invalid"
    assert await hass.config_entries.async_reload(entry.entry_id)
    await hass.async_block_till_done()
    await deliver(hass,"bridge/devices",[row])
    await deliver(hass,"bridge/info",bridge_info())
    await deliver(hass,NAME,{"system_status_code":"ok",**paired()})
    assert attrs()["observation"]["reason"]=="clock_invalid"
    assert attrs()["observation"]["days"]=={}
    assert all(value is None for value in attrs()["week_schedule"].values())
    assert entry.data["readonly_clock_invalid"] is True
    mqtt_mock.async_publish.assert_not_called()
    assert await hass.config_entries.async_unload(entry.entry_id)
