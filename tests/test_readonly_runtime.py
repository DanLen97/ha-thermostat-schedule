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
    assert attrs()["observation"] is None
    await deliver(hass, NAME, {"fixture_schedule": True, "device": {"ieeeAddr": IEEE}})
    assert attrs()["observation"] is not None
    assert attrs()["observation"]["status"] == "cached"
    assert attrs()["schedule_freshness"]["monday"] == "unknown"
    assert all(value is None for value in attrs()["week_schedule"].values())
    await deliver(hass, NAME, {"fixture_schedule": True, "device": {"ieeeAddr": "0x0000000000000001"}})
    assert attrs()["observation"] is None
    await deliver(hass, NAME, {"fixture_schedule": True, "device": {"ieeeAddr": IEEE}})
    assert attrs()["observation"] is not None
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
    # Repeated online means a new metadata generation may be about to arrive.
    await deliver(hass, "bridge/state", {"state": "online"})
    assert attrs()["observation"] is None
    await deliver(hass, "renamed", {"fixture_schedule": True})
    assert attrs()["observation"] is None
    await deliver(hass, "bridge/devices", [metadata(friendly_name="renamed")])
    await deliver(hass, "renamed", {"fixture_schedule": True})
    assert attrs()["observation"] is None
    await deliver(hass, "bridge/info", bridge_info())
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

@pytest.mark.asyncio
async def test_readonly_bounds_and_explicit_identity_claims(hass, mqtt_mock, observed_sensor):
    _, entity_id = observed_sensor
    def attrs(): return hass.states.get(entity_id).attributes
    await deliver(hass, "bridge/info", bridge_info())
    for bad in [
        {"device": {"ieeeAddr": None}},
        {"ieee_address": "0x0000000000000001"},
        {"ieeeAddr": IEEE, "device": {"ieee_address": "0x0000000000000001"}},
        {"device": "invalid"},
        {"padding": "x"*65536},
        {"array": [0]*10001},
    ]:
        await deliver(hass, NAME, {"fixture_schedule": True, "device": {"ieeeAddr": IEEE}})
        assert attrs()["observation"] is not None
        await deliver(hass, NAME, {"fixture_schedule": True, **bad})
        assert attrs()["observation"] is None
    mqtt_mock.async_publish.assert_not_called()


@pytest.mark.asyncio
async def test_readonly_reload_anonymous_retained_and_reconfigure_do_not_publish(hass, mqtt_mock, observed_sensor, hass_admin_user):
    entry, entity_id = observed_sensor
    await deliver(hass, "bridge/info", bridge_info())
    await deliver(hass, NAME, {"fixture_schedule": True})
    assert hass.states.get(entity_id).attributes["observation"] is not None
    assert await hass.config_entries.async_reload(entry.entry_id)
    await hass.async_block_till_done()
    await deliver(hass, "bridge/info", bridge_info())
    await deliver(hass, "bridge/devices", [metadata()])
    await deliver(hass, NAME, {"fixture_schedule": True}, retain=True)
    attrs = hass.states.get(entity_id).attributes
    assert attrs["observation"] is None
    assert attrs["write_mode"] == "readonly"
    form = await hass.config_entries.flow.async_init(DOMAIN, context={"source": "reconfigure", "entry_id": entry.entry_id})
    assert form["type"] is FlowResultType.ABORT
    assert form["reason"] == "reconfigure_not_supported"
    for service,data in [("save_day",{"day":"monday","expected":[],"segments":[]}),
                         ("save_scope",{"scope_id":"program","expected_scope_epoch":"a"*64,"expected":{},"desired":{}})]:
        with pytest.raises(HomeAssistantError, match="read-only"):
            await hass.services.async_call(DOMAIN, service, {
                "entity_id":entity_id,"expected_device_identity":attrs["device_identity"],"request_id":"after-reload",**data},
                blocking=True,context=Context(user_id=hass_admin_user.id))
    mqtt_mock.async_publish.assert_not_called()

@pytest.mark.asyncio
async def test_matching_explicit_retained_is_cached_only(hass, mqtt_mock, observed_sensor):
    _, entity_id = observed_sensor
    await deliver(hass, "bridge/info", bridge_info())
    await deliver(hass, NAME, {"fixture_schedule": True, "device": {"ieeeAddr": IEEE}}, retain=True)
    attrs = hass.states.get(entity_id).attributes
    assert attrs["observation"]["status"] == "cached"
    assert all(value is None for value in attrs["week_schedule"].values())
    assert attrs["write_eligible_days"] == []
    mqtt_mock.async_publish.assert_not_called()

@pytest.mark.asyncio
async def test_mixed_writable_and_readonly_reconnect_stale_callback_fenced(
        hass, mqtt_mock, observed_sensor, hass_admin_user, monkeypatch):
    from types import SimpleNamespace
    from homeassistant.components import mqtt
    from homeassistant.components.mqtt.const import MQTT_CONNECTION_STATE
    from homeassistant.helpers.dispatcher import async_dispatcher_send
    entry, readonly_id = observed_sensor
    writable_ieee = "0x00124b0012345679"
    writable = MockConfigEntry(domain=DOMAIN,title="writable",version=2,
        unique_id=DeviceIdentity(BASE,writable_ieee).key,data={"base_topic":BASE,"friendly_name":"writable",
        "ieee_address":writable_ieee,"model":"TRVZB"})
    writable.add_to_hass(hass)
    assert await hass.config_entries.async_setup(writable.entry_id)
    await hass.async_block_till_done()
    writable_id = next(x.entity_id for x in hass.states.async_all("sensor")
                       if x.attributes.get("model")=="SONOFF TRVZB")
    writable_row={"ieee_address":writable_ieee,"friendly_name":"writable","definition":{"model":"TRVZB"}}
    await deliver(hass,"bridge/devices",[metadata(),writable_row])
    await deliver(hass,"bridge/info",bridge_info())
    await deliver(hass,NAME,{"fixture_schedule":True})
    await deliver(hass,"writable",{"weekly_schedule_monday":"00:00/18"})
    assert hass.states.get(writable_id).attributes["write_eligible_days"]==["monday"]
    assert hass.states.get(readonly_id).attributes["observation"] is not None
    captures={}
    original=mqtt.async_subscribe
    async def subscribe(hass_,topic,callback,*args,**kwargs):
        captures[topic]=callback
        return await original(hass_,topic,callback,*args,**kwargs)
    monkeypatch.setattr(mqtt,"async_subscribe",subscribe)
    await deliver(hass,"bridge/devices",[metadata(friendly_name="one"),writable_row])
    old_callback=captures[f"{BASE}/one"]
    await deliver(hass,"one",{"fixture_schedule":True})
    await deliver(hass,"bridge/devices",[metadata(friendly_name="two"),writable_row])
    assert hass.states.get(readonly_id).attributes["observation"] is None
    old_callback(SimpleNamespace(payload=json.dumps({"fixture_schedule":True}),retain=False))
    await hass.async_block_till_done()
    assert hass.states.get(readonly_id).attributes["observation"] is None
    await deliver(hass,"two",{"fixture_schedule":True})
    assert hass.states.get(readonly_id).attributes["observation"] is not None
    async_dispatcher_send(hass,MQTT_CONNECTION_STATE,False)
    await hass.async_block_till_done()
    assert hass.states.get(readonly_id).state=="unavailable"
    async_dispatcher_send(hass,MQTT_CONNECTION_STATE,True)
    await hass.async_block_till_done()
    await deliver(hass,"two",{"fixture_schedule":True})
    assert hass.states.get(readonly_id).attributes["observation"] is None
    await deliver(hass,"bridge/devices",[metadata(friendly_name="two"),writable_row])
    await deliver(hass,"two",{"fixture_schedule":True})
    assert hass.states.get(readonly_id).attributes["observation"] is None
    await deliver(hass,"bridge/info",bridge_info())
    await deliver(hass,"two",{"fixture_schedule":True})
    attrs=hass.states.get(readonly_id).attributes
    assert attrs["observation"] is not None and attrs["write_eligible_days"]==[]
    assert "observation" not in hass.states.get(writable_id).attributes
    for target,service,data in [(readonly_id,"save_day",{"day":"monday","expected":[],"segments":[]}),
        (readonly_id,"save_scope",{"scope_id":"program","expected_scope_epoch":"a"*64,"expected":{},"desired":{}}),
        (writable_id,"save_day",{"day":"monday","expected":[],"segments":[]})]:
        with pytest.raises(HomeAssistantError):
            await hass.services.async_call(DOMAIN,service,{"entity_id":target,
                "expected_device_identity":attrs["device_identity"],"request_id":"crafted",**data},
                blocking=True,context=Context(user_id=hass_admin_user.id))
    assert await hass.config_entries.async_unload(writable.entry_id)
    mqtt_mock.async_publish.assert_not_called()


@pytest.mark.asyncio
@pytest.mark.parametrize("offline_first", [False, True])
async def test_bridge_only_online_recovers_via_actual_retained_resubscribe(
        hass, mqtt_mock, mqtt_client_mock, observed_sensor, offline_first):
    """Simulated broker returns retained metadata only after real SUBSCRIBE."""
    entry, entity_id = observed_sensor
    metadata_topic = f"{BASE}/bridge/devices"
    info_topic = f"{BASE}/bridge/info"
    client = mqtt_mock._mock_wraps
    # Deliver the initial retained broker values; HA suppresses later retained
    # duplicates for the same Subscription. Do not fake a new live broadcast.
    await client._subscribe_debouncer.async_execute()
    await deliver(hass, "bridge/devices", [metadata()], retain=True)
    await deliver(hass, "bridge/info", bridge_info(), retain=True)
    await deliver(hass, NAME, {"fixture_schedule": True})
    assert hass.states.get(entity_id).attributes["observation"] is not None
    await client._subscribe_debouncer.async_execute()
    calls = []
    original = mqtt_client_mock.subscribe.side_effect
    retained = {metadata_topic: json.dumps([metadata(friendly_name="rebound")]),
                info_topic: json.dumps(bridge_info())}
    def subscribe(topics, qos=0):
        result = original(topics, qos)
        names = [topics] if isinstance(topics, str) else [topic for topic, _ in topics]
        calls.extend(names)
        for topic in names:
            if topic in retained:
                hass.loop.call_soon(async_fire_mqtt_message, hass, topic, retained[topic], 0, True)
        return result
    mqtt_client_mock.subscribe.side_effect = subscribe
    if offline_first:
        await deliver(hass, "bridge/state", {"state":"offline"})
    await deliver(hass, "bridge/state", {"state":"online"})
    assert hass.states.get(entity_id).attributes["observation"] is None
    await deliver(hass, NAME, {"fixture_schedule": True, "device":{"ieeeAddr":IEEE}})
    assert hass.states.get(entity_id).attributes["observation"] is None
    # Trigger HA's real debounced broker subscription operation. No test
    # metadata messages are sent except from the fake broker subscribe hook.
    await client._subscribe_debouncer.async_execute()
    await hass.async_block_till_done()
    assert set((metadata_topic, info_topic)) <= set(calls)
    assert calls.count(metadata_topic)==1 and calls.count(info_topic)==1
    assert entry.data["friendly_name"]=="rebound"
    assert hass.states.get(entity_id).attributes["identity_status"]=="verified"
    await deliver(hass, "rebound", {"fixture_schedule":True}, retain=True)
    assert hass.states.get(entity_id).attributes["observation"] is None
    await deliver(hass, "rebound", {"fixture_schedule":True,"device":{"ieeeAddr":"0x0000000000000001"}})
    assert hass.states.get(entity_id).attributes["observation"] is None
    await deliver(hass, "rebound", {"fixture_schedule":True,"device":{"ieeeAddr":IEEE}})
    assert hass.states.get(entity_id).attributes["observation"]["status"]=="cached"
    mqtt_mock.async_publish.assert_not_called()


@pytest.mark.asyncio
async def test_shared_bridge_retained_recovery_preserves_other_subscribers(
        hass, mqtt_mock, mqtt_client_mock, observed_sensor):
    from types import SimpleNamespace
    entry, first_id = observed_sensor
    second_ieee="0x00124b0012345679"
    second = MockConfigEntry(domain=DOMAIN,title="second",version=2,
        unique_id=DeviceIdentity(BASE,second_ieee).key,data={**entry.data,"friendly_name":"second","ieee_address":second_ieee})
    second.add_to_hass(hass)
    assert await hass.config_entries.async_setup(second.entry_id)
    writable_ieee="0x00124b0012345680"
    writable=MockConfigEntry(domain=DOMAIN,title="writable",version=2,
        unique_id=DeviceIdentity(BASE,writable_ieee).key,data={"base_topic":BASE,"friendly_name":"writable",
        "ieee_address":writable_ieee,"model":"TRVZB"})
    writable.add_to_hass(hass)
    assert await hass.config_entries.async_setup(writable.entry_id)
    await hass.async_block_till_done()
    second_id=next(x.entity_id for x in hass.states.async_all("sensor")
                   if x.entity_id!=first_id and x.attributes.get("write_mode")=="readonly")
    writable_id=next(x.entity_id for x in hass.states.async_all("sensor")
                     if x.attributes.get("model")=="SONOFF TRVZB")
    rows=[metadata(),{**metadata(),"friendly_name":"second","ieee_address":second_ieee},
        {"friendly_name":"writable","ieee_address":writable_ieee,"definition":{"model":"TRVZB"}}]
    info_topic=f"{BASE}/bridge/info"; devices_topic=f"{BASE}/bridge/devices"
    client=mqtt_mock._mock_wraps
    await client._subscribe_debouncer.async_execute()
    await deliver(hass,"bridge/devices",rows,retain=True)
    await deliver(hass,"bridge/info",bridge_info(),retain=True)
    await deliver(hass,NAME,{"fixture_schedule":True})
    await deliver(hass,"second",{"fixture_schedule":True})
    await deliver(hass,"writable",{"weekly_schedule_monday":"00:00/18"})
    assert hass.states.get(writable_id).attributes["write_eligible_days"]==["monday"]
    assert all(hass.states.get(e).attributes["observation"] is not None for e in (first_id,second_id))
    # Capture actual HA subscription identities; writable is not replaced.
    old_devices=set(client._simple_subscriptions[devices_topic])
    old_info=set(client._simple_subscriptions[info_topic])
    assert len(old_devices)==3 and len(old_info)==2
    await client._subscribe_debouncer.async_execute()
    calls=[]
    original=mqtt_client_mock.subscribe.side_effect
    retained={devices_topic:json.dumps(rows),info_topic:json.dumps(bridge_info())}
    def subscribe(topics,qos=0):
        result=original(topics,qos)
        names=[topics] if isinstance(topics,str) else [topic for topic,_ in topics]
        calls.extend(names)
        for topic in names:
            if topic in retained:
                hass.loop.call_soon(async_fire_mqtt_message,hass,topic,retained[topic],0,True)
        return result
    mqtt_client_mock.subscribe.side_effect=subscribe
    await deliver(hass,"bridge/state",{"state":"online"})
    # No extra loop/subscription on another online report while proof pending.
    await deliver(hass,"bridge/state",{"state":"online"})
    assert all(hass.states.get(e).attributes["observation"] is None for e in (first_id,second_id))
    await client._subscribe_debouncer.async_execute()
    await hass.async_block_till_done()
    assert calls.count(devices_topic)==1 and calls.count(info_topic)==1
    assert len(client._simple_subscriptions[devices_topic])==3
    assert len(client._simple_subscriptions[info_topic])==2
    assert len(old_devices & client._simple_subscriptions[devices_topic])==1
    assert not old_info & client._simple_subscriptions[info_topic]
    # The old metadata callback cannot replace the new current identity.
    stale=old_devices-client._simple_subscriptions[devices_topic]
    for subscription in stale:
        subscription.job.target(SimpleNamespace(payload=json.dumps([]),retain=False))
    await hass.async_block_till_done()
    assert all(hass.states.get(e).attributes["identity_status"]=="verified" for e in (first_id,second_id))
    # Same exact advertised name, no contradiction, ordinary later anonymous
    # non-retained state is displayable only as cached observation, never CAS.
    await deliver(hass,NAME,{"fixture_schedule":True})
    await deliver(hass,"second",{"fixture_schedule":True})
    for entity_id in (first_id,second_id):
        attrs=hass.states.get(entity_id).attributes
        assert attrs["observation"]["status"]=="cached"
        assert attrs["write_eligible_days"]==[]
        assert all(value is None for value in attrs["week_schedule"].values())
    assert hass.states.get(writable_id).attributes["write_eligible_days"]==["monday"]
    assert await hass.config_entries.async_unload(second.entry_id)
    assert len(client._simple_subscriptions[devices_topic])==2
    assert len(client._simple_subscriptions[info_topic])==1
    assert await hass.config_entries.async_unload(writable.entry_id)
    mqtt_mock.async_publish.assert_not_called()


@pytest.mark.asyncio
async def test_retained_metadata_contradiction_after_bridge_online_stays_unknown(
        hass, mqtt_mock, mqtt_client_mock, observed_sensor):
    _, entity_id=observed_sensor
    client=mqtt_mock._mock_wraps
    await client._subscribe_debouncer.async_execute()
    await deliver(hass,"bridge/devices",[metadata()],retain=True)
    await deliver(hass,"bridge/info",bridge_info(),retain=True)
    await deliver(hass,NAME,{"fixture_schedule":True})
    original=mqtt_client_mock.subscribe.side_effect
    retained={f"{BASE}/bridge/devices":json.dumps([metadata(manufacturer="other")]),
              f"{BASE}/bridge/info":json.dumps(bridge_info())}
    def subscribe(topics,qos=0):
        result=original(topics,qos)
        names=[topics] if isinstance(topics,str) else [topic for topic,_ in topics]
        for topic in names:
            if topic in retained:
                hass.loop.call_soon(async_fire_mqtt_message,hass,topic,retained[topic],0,True)
        return result
    mqtt_client_mock.subscribe.side_effect=subscribe
    await deliver(hass,"bridge/state",{"state":"online"})
    await client._subscribe_debouncer.async_execute()
    await hass.async_block_till_done()
    await deliver(hass,NAME,{"fixture_schedule":True,"device":{"ieeeAddr":IEEE}})
    assert hass.states.get(entity_id).attributes["observation"] is None
    await deliver(hass,"bridge/devices",[metadata()])
    await deliver(hass,NAME,{"fixture_schedule":True})
    assert hass.states.get(entity_id).attributes["observation"]["status"]=="cached"
    # Contradictory explicit address quarantines anonymous packets until
    # actual coherent metadata or an explicitly matching live report.
    await deliver(hass,NAME,{"fixture_schedule":True,"device":{"ieeeAddr":"0x0000000000000001"}})
    await deliver(hass,NAME,{"fixture_schedule":True})
    assert hass.states.get(entity_id).attributes["observation"] is None
    await deliver(hass,NAME,{"fixture_schedule":True,"device":{"ieeeAddr":IEEE}})
    assert hass.states.get(entity_id).attributes["observation"]["status"]=="cached"
    mqtt_mock.async_publish.assert_not_called()


@pytest.mark.asyncio
async def test_partial_metadata_subscription_failure_cleans_up_without_retry(
        hass, mqtt_mock, observed_sensor, monkeypatch):
    from types import SimpleNamespace
    from homeassistant.components import mqtt
    _, entity_id=observed_sensor
    await deliver(hass,"bridge/info",bridge_info())
    await deliver(hass,NAME,{"fixture_schedule":True})
    original=mqtt.async_subscribe
    captured=[]
    async def failing(hass_,topic,callback,*args,**kwargs):
        captured.append((topic,callback))
        if topic==f"{BASE}/bridge/devices":
            raise RuntimeError("synthetic subscription failure")
        return await original(hass_,topic,callback,*args,**kwargs)
    monkeypatch.setattr(mqtt,"async_subscribe",failing)
    await deliver(hass,"bridge/state",{"state":"online"})
    assert hass.states.get(entity_id).attributes["observation"] is None
    assert len(captured)==2
    captured[0][1](SimpleNamespace(payload=json.dumps(bridge_info()),retain=True))
    await hass.async_block_till_done()
    assert hass.states.get(entity_id).attributes["observation_version_status"]=="waiting_for_pinned_bridge"
    assert len(captured)==2  # no retry loop
    client=mqtt_mock._mock_wraps
    assert not client._simple_subscriptions.get(f"{BASE}/bridge/info")
    assert not client._simple_subscriptions.get(f"{BASE}/bridge/devices")
    monkeypatch.setattr(mqtt,"async_subscribe",original)
    await deliver(hass,"bridge/state",{"state":"online"})
    await deliver(hass,"bridge/info",bridge_info())
    await deliver(hass,"bridge/devices",[metadata()])
    await deliver(hass,NAME,{"fixture_schedule":True})
    assert hass.states.get(entity_id).attributes["observation"]["status"]=="cached"
    mqtt_mock.async_publish.assert_not_called()


def test_readonly_setup_preserves_approved_branding():
    from pathlib import Path
    root = Path(__file__).parents[1] / "custom_components" / "thermostat_schedule"
    for filename, title, auto_prefix in (
        ("strings.json", "Set up Native Heating Schedule", "Only enable this if the Native Heating Schedule card"),
        ("translations/en.json", "Set up Native Heating Schedule", "Only enable this if the Native Heating Schedule card"),
        ("translations/de.json", "Native Heating Schedule einrichten", "Nur aktivieren, wenn die Karte Native Heating Schedule"),
    ):
        step = json.loads((root / filename).read_text(encoding="utf-8"))["config"]["step"]
        assert step["user"]["title"] == title
        assert step["user"]["data_description"]["auto_load_card"].startswith(auto_prefix)
        assert step["readonly"]["data"]["confirm_readonly"]


@pytest.mark.asyncio
async def test_transport_reconnect_while_bridge_offline_defers_metadata_refresh(
        hass, mqtt_mock, mqtt_client_mock, observed_sensor):
    from homeassistant.components.mqtt.const import MQTT_CONNECTION_STATE
    from homeassistant.helpers.dispatcher import async_dispatcher_send
    _, entity_id=observed_sensor
    metadata_topic=f"{BASE}/bridge/devices"
    info_topic=f"{BASE}/bridge/info"
    client=mqtt_mock._mock_wraps
    await client._subscribe_debouncer.async_execute()
    await deliver(hass,"bridge/devices",[metadata()],retain=True)
    await deliver(hass,"bridge/info",bridge_info(),retain=True)
    await deliver(hass,NAME,{"fixture_schedule":True})
    assert hass.states.get(entity_id).attributes["observation"] is not None
    await client._subscribe_debouncer.async_execute()
    calls=[]
    original=mqtt_client_mock.subscribe.side_effect
    retained={metadata_topic:json.dumps([metadata()]),info_topic:json.dumps(bridge_info())}
    def subscribe(topics,qos=0):
        result=original(topics,qos)
        names=[topics] if isinstance(topics,str) else [topic for topic,_ in topics]
        calls.extend(names)
        for topic in names:
            if topic in retained:
                hass.loop.call_soon(async_fire_mqtt_message,hass,topic,retained[topic],0,True)
        return result
    mqtt_client_mock.subscribe.side_effect=subscribe
    await deliver(hass,"bridge/state",{"state":"offline"})
    async_dispatcher_send(hass,MQTT_CONNECTION_STATE,False)
    await hass.async_block_till_done()
    async_dispatcher_send(hass,MQTT_CONNECTION_STATE,True)
    await hass.async_block_till_done()
    await client._subscribe_debouncer.async_execute()
    await hass.async_block_till_done()
    assert metadata_topic not in calls and info_topic not in calls
    assert hass.states.get(entity_id).state=="unavailable"
    await deliver(hass,"bridge/state",{"state":"online"})
    await client._subscribe_debouncer.async_execute()
    await hass.async_block_till_done()
    assert calls.count(metadata_topic)==1 and calls.count(info_topic)==1
    await deliver(hass,NAME,{"fixture_schedule":True})
    assert hass.states.get(entity_id).attributes["observation"]["status"]=="cached"
    mqtt_mock.async_publish.assert_not_called()
