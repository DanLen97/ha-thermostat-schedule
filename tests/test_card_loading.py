"""Automatic card loading at the HA configuration and frontend API boundaries."""
import asyncio
import json
import re
from unittest.mock import patch

import pytest
import voluptuous as vol
from homeassistant import const as ha_const
from homeassistant.config_entries import SOURCE_USER, ConfigEntryState
from homeassistant.data_entry_flow import FlowResultType
from pytest_homeassistant_custom_component.common import MockConfigEntry, async_fire_mqtt_message

from custom_components.thermostat_schedule.const import DOMAIN

pytestmark = pytest.mark.usefixtures("enable_custom_integrations")

BASE = "site/heating"
FIRST = "0x00124b0012345678"
SECOND = "0x00124b0012345679"
AUTO = "auto_load_card"


async def configure(hass, flow, ieee=FIRST, **extra):
    name = "fixture-" + ieee[-2:]
    task = asyncio.create_task(hass.config_entries.flow.async_configure(
        flow["flow_id"], {"base_topic": BASE, "friendly_name": name, **extra}))
    await hass.async_block_till_done()
    async_fire_mqtt_message(hass, f"{BASE}/bridge/devices", json.dumps([{
        "friendly_name": name, "ieee_address": ieee, "definition": {"model": "TRVZB"},
    }]))
    result = await task
    await hass.async_block_till_done()
    return result


async def flow_start(hass):
    result = await hass.config_entries.flow.async_init(DOMAIN, context={"source": SOURCE_USER})
    assert result["type"] is FlowResultType.FORM
    return result


@pytest.mark.asyncio
async def test_first_modern_install_offers_unchecked_explicit_opt_in(
    hass, mqtt_mock, monkeypatch,
):
    monkeypatch.setattr(ha_const, "__version__", "2026.11.0")
    flow = await flow_start(hass)
    assert flow["data_schema"]({"base_topic": BASE})[AUTO] is False
    result = await configure(hass, flow, **{AUTO: True})
    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert result["data"][AUTO] is True
    mqtt_mock.async_publish.assert_not_called()


def make_entry(hass, ieee=FIRST, **extra):
    name = "fixture-" + ieee[-2:]
    entry = MockConfigEntry(domain=DOMAIN, title=name, version=2, data={
        "base_topic": BASE, "friendly_name": name, "ieee_address": ieee, "model": "TRVZB", **extra,
    }, unique_id=f"{len(BASE)}:{BASE}:{ieee}")
    entry.add_to_hass(hass)
    return entry


@pytest.mark.asyncio
async def test_opted_in_entry_registers_versioned_bundle_and_unloads(
    hass, mqtt_mock, monkeypatch, hass_client,
):
    from pathlib import Path
    from hashlib import sha256
    from homeassistant.components import frontend
    from custom_components.thermostat_schedule.const import CARD_URL

    monkeypatch.setattr(ha_const, "__version__", "2026.11.0")
    bundle = Path(__file__).parent.parent / "custom_components/thermostat_schedule/frontend/thermostat-schedule-card.js"
    version = sha256(bundle.read_bytes()).hexdigest()
    entry = make_entry(hass, **{AUTO: True})
    with patch.object(frontend, "add_extra_js_url") as add, patch.object(frontend, "remove_extra_js_url") as remove:
        assert await hass.config_entries.async_setup(entry.entry_id)
        await hass.async_block_till_done()
        add.assert_called_once()
        exact_url = add.call_args.args[1]
        assert add.call_args.args[0] is hass
        assert re.fullmatch(re.escape(CARD_URL + "?auto=" + version + "-") + r"[0-9a-f]{32}", exact_url)
        remove.assert_not_called()
        assert any(state.attributes.get("thermostat_schedule") for state in hass.states.async_all("sensor"))
        client = await hass_client()
        response = await client.get(exact_url)
        assert response.status == 200 and await response.read() == bundle.read_bytes()
        assert await hass.config_entries.async_unload(entry.entry_id)
        remove.assert_called_once_with(hass, exact_url)
        mqtt_mock.async_publish.assert_not_called()


@pytest.mark.asyncio
@pytest.mark.parametrize("version,offers", [
    ("2026.2.3", False),
    ("2026.10.9", False),
    ("2026.11.0b1", False),
    ("2026.12.0.dev20261101", False),
    ("2026.12.0", True),
])
async def test_only_stable_compatible_versions_offer_card_loading(
    hass, mqtt_mock, monkeypatch, version, offers,
):
    monkeypatch.setattr(ha_const, "__version__", version)
    flow = await flow_start(hass)
    assert (AUTO in flow["data_schema"]({"base_topic": BASE})) is offers
    if not offers:
        with pytest.raises(vol.Invalid):
            flow["data_schema"]({"base_topic": BASE, AUTO: True})
    result = await configure(hass, flow)
    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert result["data"][AUTO] is False


@pytest.mark.asyncio
@pytest.mark.parametrize("existing", [({}, False), ({AUTO: False}, False), ({AUTO: True}, True)])
async def test_adding_device_inherits_only_explicit_existing_automatic_policy(
    hass, mqtt_mock, monkeypatch, existing,
):
    monkeypatch.setattr(ha_const, "__version__", "2026.12.0")
    data, inherits = existing
    first = make_entry(hass, **data)
    before = dict(first.data)
    flow = await flow_start(hass)
    assert AUTO not in flow["data_schema"]({"base_topic": BASE})
    result = await configure(hass, flow, SECOND)
    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert result["data"][AUTO] is inherits
    assert dict(first.data) == before


@pytest.mark.asyncio
async def test_mixed_existing_policy_remains_manual(hass, mqtt_mock, monkeypatch):
    from homeassistant.components import frontend

    monkeypatch.setattr(ha_const, "__version__", "2026.11.0")
    first = make_entry(hass, **{AUTO: True})
    second = make_entry(hass, SECOND)
    with patch.object(frontend, "add_extra_js_url") as add, patch.object(frontend, "remove_extra_js_url") as remove:
        assert await hass.config_entries.async_setup(first.entry_id)
        await hass.async_block_till_done()
        assert second.state is ConfigEntryState.LOADED
        flow = await flow_start(hass)
        result = await configure(hass, flow, "0x00124b0012345680")
        assert result["data"][AUTO] is False
        add.assert_not_called()
        assert await hass.config_entries.async_unload(first.entry_id)
        assert await hass.config_entries.async_unload(second.entry_id)
        remove.assert_not_called()


@pytest.mark.asyncio
@pytest.mark.parametrize("version,configured", [
    ("2026.2.3", {AUTO: True}),
    ("2026.11.0b1", {AUTO: True}),
    ("2026.12.0", {}),
    ("2026.12.0", {AUTO: False}),
])
async def test_manual_and_old_version_keep_existing_resources_unchanged(
    hass, mqtt_mock, monkeypatch, hass_storage, hass_client, version, configured,
):
    from homeassistant.components import frontend
    from custom_components.thermostat_schedule.const import CARD_URL

    monkeypatch.setattr(ha_const, "__version__", version)
    # A previous manually registered URL, including an explicit cache-buster.
    previous = {"version": 1, "data": {"items": [
        {"id": "manual-card", "url": f"{CARD_URL}?v=manual", "type": "module"},
        {"id": "other", "url": "/local/another-card.js", "type": "module"},
    ]}}
    import copy
    hass_storage["lovelace_resources"] = copy.deepcopy(previous)
    entry = make_entry(hass, **configured)
    with patch.object(frontend, "add_extra_js_url") as add, patch.object(frontend, "remove_extra_js_url") as remove:
        assert await hass.config_entries.async_setup(entry.entry_id)
        client = await hass_client()
        assert (await client.get(CARD_URL)).status == 200
        assert await hass.config_entries.async_unload(entry.entry_id)
        add.assert_not_called()
        remove.assert_not_called()
        assert hass_storage["lovelace_resources"] == previous


@pytest.mark.asyncio
async def test_multiple_opted_in_entries_register_once_until_last_unload_then_reload(
    hass, mqtt_mock, monkeypatch,
):
    from homeassistant.components import frontend

    monkeypatch.setattr(ha_const, "__version__", "2026.11.0")
    first = make_entry(hass, **{AUTO: True})
    second = make_entry(hass, SECOND, **{AUTO: True})
    with patch.object(frontend, "add_extra_js_url") as add, patch.object(frontend, "remove_extra_js_url") as remove:
        assert all(await asyncio.gather(hass.config_entries.async_setup(first.entry_id),
                                        hass.config_entries.async_setup(second.entry_id)))
        await hass.async_block_till_done()
        add.assert_called_once()
        exact_url = add.call_args.args[1]
        assert await hass.config_entries.async_unload(first.entry_id)
        remove.assert_not_called()
        assert await hass.config_entries.async_reload(second.entry_id)
        assert add.call_count == 2
        remove.assert_called_once_with(hass, exact_url)
        assert add.call_args.args == (hass, exact_url)
        assert await hass.config_entries.async_unload(second.entry_id)
        assert remove.call_count == 2
        assert remove.call_args.args == (hass, exact_url)
        mqtt_mock.async_publish.assert_not_called()


@pytest.mark.asyncio
async def test_failed_sensor_setup_does_not_register_module(hass, mqtt_mock, monkeypatch):
    from homeassistant.components import frontend

    monkeypatch.setattr(ha_const, "__version__", "2026.11.0")
    entry = make_entry(hass, **{AUTO: True})
    with patch.object(frontend, "add_extra_js_url") as add:
        # The real HA forwarding method returns None even for a failed
        # sensor-platform setup. Simulate it returning without an entity.
        with patch.object(hass.config_entries, "async_forward_entry_setups", return_value=None):
            assert await hass.config_entries.async_setup(entry.entry_id)
        add.assert_not_called()


@pytest.mark.asyncio
async def test_failed_unload_keeps_registration(hass, mqtt_mock, monkeypatch):
    from homeassistant.components import frontend
    from custom_components.thermostat_schedule import async_unload_entry

    monkeypatch.setattr(ha_const, "__version__", "2026.11.0")
    entry = make_entry(hass, **{AUTO: True})
    with patch.object(frontend, "add_extra_js_url") as add, patch.object(frontend, "remove_extra_js_url") as remove:
        assert await hass.config_entries.async_setup(entry.entry_id)
        with patch.object(hass.config_entries, "async_unload_platforms", return_value=False):
            assert not await async_unload_entry(hass, entry)
        remove.assert_not_called()
        assert await hass.config_entries.async_unload(entry.entry_id)
        remove.assert_called_once_with(*add.call_args.args)


@pytest.mark.asyncio
async def test_missing_bundle_keeps_schedule_sensor_available(hass, mqtt_mock, monkeypatch, caplog):
    from pathlib import Path
    from homeassistant.components import frontend

    monkeypatch.setattr(ha_const, "__version__", "2026.11.0")
    original = Path.read_bytes

    def missing_bundle(path):
        if path.name == "thermostat-schedule-card.js":
            raise FileNotFoundError("test bundle missing")
        return original(path)

    monkeypatch.setattr(Path, "read_bytes", missing_bundle)
    entry = make_entry(hass, **{AUTO: True})
    with patch.object(frontend, "add_extra_js_url") as add, patch.object(frontend, "remove_extra_js_url") as remove:
        assert await hass.config_entries.async_setup(entry.entry_id)
        assert any(state.attributes.get("thermostat_schedule") for state in hass.states.async_all("sensor"))
        assert await hass.config_entries.async_unload(entry.entry_id)
        add.assert_not_called()
        remove.assert_not_called()
    assert "check the integration installation and restart Home Assistant" in caplog.text
    assert "do not register a manual dashboard resource while automatic loading is enabled" in caplog.text


@pytest.mark.asyncio
async def test_frontend_add_failure_preserves_manual_url_and_other_loaded_entry(
    hass, mqtt_mock, monkeypatch, hass_client,
):
    from homeassistant.components import frontend
    from custom_components.thermostat_schedule.const import CARD_URL

    monkeypatch.setattr(ha_const, "__version__", "2026.11.0")
    first = make_entry(hass, **{AUTO: True})
    second = make_entry(hass, SECOND, **{AUTO: True})
    with patch.object(frontend, "add_extra_js_url", side_effect=[RuntimeError("test failure"), None]) as add, \
         patch.object(frontend, "remove_extra_js_url") as remove:
        assert await hass.config_entries.async_setup(first.entry_id)
        assert any(state.attributes.get("thermostat_schedule") for state in hass.states.async_all("sensor"))
        client = await hass_client()
        assert (await client.get(CARD_URL)).status == 200
        await hass.async_block_till_done()
        assert second.state is ConfigEntryState.LOADED
        assert add.call_count == 2
        # A partial failed add always rolls back the reserved URL.
        remove.assert_called_once_with(*add.call_args.args)
        assert await hass.config_entries.async_unload(second.entry_id)
        assert remove.call_count == 1
        assert await hass.config_entries.async_unload(first.entry_id)
        assert remove.call_count == 2
        assert remove.call_args.args == add.call_args.args


@pytest.mark.asyncio
async def test_real_frontend_url_set_keeps_other_manual_resources(
    hass, mqtt_mock, monkeypatch, hass_storage,
):
    from homeassistant.components import frontend
    from homeassistant.setup import async_setup_component
    from custom_components.thermostat_schedule.const import CARD_URL

    monkeypatch.setattr(ha_const, "__version__", "2026.11.0")
    previous = {"version": 1, "data": {"items": [
        {"id": "other", "url": "/local/another-card.js", "type": "module"},
    ]}}
    import copy
    hass_storage["lovelace_resources"] = copy.deepcopy(previous)
    # A user-managed non-card frontend module is not our registration.
    assert await async_setup_component(hass, "frontend", {})
    frontend.add_extra_js_url(hass, "/local/user-extra.js")
    frontend.add_extra_js_url(hass, CARD_URL + "?v=existing-manual")
    entry = make_entry(hass, **{AUTO: True})
    assert await hass.config_entries.async_setup(entry.entry_id)
    urls = hass.data[frontend.DATA_EXTRA_MODULE_URL].urls
    assert "/local/user-extra.js" in urls
    assert CARD_URL + "?v=existing-manual" in urls
    assert len(urls) == 3 and any(url.startswith(CARD_URL + "?auto=") for url in urls)
    assert await hass.config_entries.async_unload(entry.entry_id)
    assert hass.data[frontend.DATA_EXTRA_MODULE_URL].urls == {"/local/user-extra.js", CARD_URL + "?v=existing-manual"}
    assert hass_storage["lovelace_resources"] == previous


@pytest.mark.asyncio
async def test_failed_registration_remove_keeps_sensor_unload_recoverable(hass, mqtt_mock, monkeypatch):
    from homeassistant.components import frontend

    monkeypatch.setattr(ha_const, "__version__", "2026.11.0")
    entry = make_entry(hass, **{AUTO: True})
    with patch.object(frontend, "add_extra_js_url") as add, \
         patch.object(frontend, "remove_extra_js_url", side_effect=[RuntimeError("test remove failure"), None]) as remove:
        assert await hass.config_entries.async_setup(entry.entry_id)
        assert await hass.config_entries.async_unload(entry.entry_id)
        assert await hass.config_entries.async_setup(entry.entry_id)
        assert add.call_count == 2
        assert remove.call_count == 2  # retry uncertain removal before re-add
        assert await hass.config_entries.async_unload(entry.entry_id)
        assert remove.call_count == 3


@pytest.mark.asyncio
@pytest.mark.parametrize("first_choice,stale_choice", [(False, True), (True, False), (True, True), (False, False)])
async def test_stale_first_flow_preserves_explicit_checkbox_consent(
    hass, mqtt_mock, monkeypatch, first_choice, stale_choice,
):
    from homeassistant.components import frontend

    monkeypatch.setattr(ha_const, "__version__", "2026.11.0")
    first = await flow_start(hass)
    stale = await flow_start(hass)
    assert AUTO in first["data_schema"]({"base_topic": BASE})
    assert AUTO in stale["data_schema"]({"base_topic": BASE})
    with patch.object(frontend, "add_extra_js_url") as add, patch.object(frontend, "remove_extra_js_url") as remove:
        configured = await configure(hass, first, **{AUTO: first_choice})
        assert configured["data"][AUTO] is first_choice
        attempted = await configure(hass, stale, SECOND, **{AUTO: stale_choice})
        if first_choice is stale_choice:
            assert attempted["type"] is FlowResultType.CREATE_ENTRY
            assert attempted["data"][AUTO] is first_choice
        else:
            assert attempted["type"] is FlowResultType.ABORT
            assert attempted["reason"] == "card_loading_policy_changed"
            assert len(hass.config_entries.async_entries(DOMAIN)) == 1
        assert configured["result"].data[AUTO] is first_choice
        assert add.call_count == int(first_choice)
        remove.assert_not_called()


@pytest.mark.asyncio
@pytest.mark.parametrize("first_choice,stale_choice", [(False, True), (True, False)])
async def test_policy_change_while_selecting_device_requires_new_flow(
    hass, mqtt_mock, monkeypatch, first_choice, stale_choice,
):
    from homeassistant.components import frontend

    monkeypatch.setattr(ha_const, "__version__", "2026.11.0")
    first = await flow_start(hass)
    stale = await flow_start(hass)
    task = asyncio.create_task(hass.config_entries.flow.async_configure(
        stale["flow_id"], {"base_topic": BASE, AUTO: stale_choice}))
    await hass.async_block_till_done()
    second_metadata = {"friendly_name": "fixture-79", "ieee_address": SECOND,
                       "definition": {"model": "TRVZB"}}
    async_fire_mqtt_message(hass, f"{BASE}/bridge/devices", json.dumps([second_metadata]))
    selection = await task
    assert selection["step_id"] == "select_device"
    with patch.object(frontend, "add_extra_js_url") as add:
        configured = await configure(hass, first, **{AUTO: first_choice})
        task = asyncio.create_task(hass.config_entries.flow.async_configure(
            selection["flow_id"], {"device": SECOND}))
        await hass.async_block_till_done()
        async_fire_mqtt_message(hass, f"{BASE}/bridge/devices", json.dumps([second_metadata]))
        attempted = await task
        assert attempted["type"] is FlowResultType.ABORT
        assert attempted["reason"] == "card_loading_policy_changed"
        assert len(hass.config_entries.async_entries(DOMAIN)) == 1
        assert configured["result"].data[AUTO] is first_choice
        assert add.call_count == int(first_choice)


@pytest.mark.asyncio
async def test_mixed_policy_appearing_while_loaded_revokes_only_owned_auto_module(
    hass, mqtt_mock, monkeypatch,
):
    from homeassistant.components import frontend

    monkeypatch.setattr(ha_const, "__version__", "2026.11.0")
    first = make_entry(hass, **{AUTO: True})
    with patch.object(frontend, "add_extra_js_url") as add, patch.object(frontend, "remove_extra_js_url") as remove:
        assert await hass.config_entries.async_setup(first.entry_id)
        add.assert_called_once()
        exact_url = add.call_args.args[1]
        # An imported or externally edited legacy entry must revoke automatic
        # loading even if the configured automatic entry was already loaded.
        second = make_entry(hass, SECOND)
        assert await hass.config_entries.async_setup(second.entry_id)
        remove.assert_called_once_with(hass, exact_url)
        assert await hass.config_entries.async_unload(second.entry_id)
        assert await hass.config_entries.async_unload(first.entry_id)
        remove.assert_called_once()


@pytest.mark.asyncio
@pytest.mark.parametrize("rollback_fails", [False, True])
async def test_partial_frontend_add_rolls_back_only_owned_url(
    hass, mqtt_mock, monkeypatch, rollback_fails, caplog,
):
    from homeassistant.components import frontend
    from homeassistant.setup import async_setup_component

    monkeypatch.setattr(ha_const, "__version__", "2026.11.0")
    assert await async_setup_component(hass, "frontend", {})
    notifications = []
    manual = {"/local/user-extra.js", "/thermostat_schedule/thermostat-schedule-card.js?v=manual"}

    def notify(change, url):
        notifications.append((change, url))
        if change == "added":
            # Real UrlManager updates its set before this callback.
            raise RuntimeError("test subscriber failed after URL was added")

    manager = frontend.UrlManager(notify, list(manual))
    hass.data[frontend.DATA_EXTRA_MODULE_URL] = manager
    real_remove = frontend.remove_extra_js_url
    failed = False

    def remove(hass, url):
        nonlocal failed
        if rollback_fails and not failed:
            failed = True
            raise RuntimeError("test rollback failed before URL removal")
        real_remove(hass, url)

    entry = make_entry(hass, **{AUTO: True})
    with patch.object(frontend, "remove_extra_js_url", side_effect=remove) as remove_mock:
        assert await hass.config_entries.async_setup(entry.entry_id)
        owned = notifications[0][1]
        assert owned not in manual
        remove_mock.assert_called_once_with(hass, owned)
        assert manager.urls == (manual | {owned} if rollback_fails else manual)
        assert "Do not register a manual dashboard resource while automatic loading is enabled" in caplog.text
        assert "use manual dashboard resource registration" not in caplog.text
        if rollback_fails:
            assert "restart Home Assistant first" in caplog.text
        else:
            assert "reload the integration or restart Home Assistant" in caplog.text
        assert "refresh the browser and check the card" in caplog.text
        assert await hass.config_entries.async_unload(entry.entry_id)
        assert manager.urls == manual
        assert remove_mock.call_count == (2 if rollback_fails else 1)
        assert all(call.args == (hass, owned) for call in remove_mock.call_args_list)


@pytest.mark.asyncio
async def test_remove_notification_failure_after_mutation_recovers_on_reload(
    hass, mqtt_mock, monkeypatch,
):
    from homeassistant.components import frontend
    from homeassistant.setup import async_setup_component

    monkeypatch.setattr(ha_const, "__version__", "2026.11.0")
    assert await async_setup_component(hass, "frontend", {})
    manual = {"/local/user-extra.js"}
    notifications = []
    failed = False

    def notify(change, url):
        nonlocal failed
        notifications.append((change, url))
        if change == "removed" and not failed:
            failed = True
            raise RuntimeError("test subscriber failed after URL was removed")

    manager = frontend.UrlManager(notify, list(manual))
    hass.data[frontend.DATA_EXTRA_MODULE_URL] = manager
    entry = make_entry(hass, **{AUTO: True})
    assert await hass.config_entries.async_setup(entry.entry_id)
    owned = next(iter(manager.urls - manual))
    assert await hass.config_entries.async_unload(entry.entry_id)
    assert manager.urls == manual
    assert await hass.config_entries.async_setup(entry.entry_id)
    assert manager.urls == manual | {owned}
    assert [change for change, url in notifications] == ["added", "removed", "removed", "added"]
    assert all(url == owned for change, url in notifications)
    assert await hass.config_entries.async_unload(entry.entry_id)
    assert manager.urls == manual


@pytest.mark.asyncio
async def test_conflicting_first_flows_cannot_both_finish_before_entry_persistence(
    hass, mqtt_mock, monkeypatch,
):
    from homeassistant.components import frontend

    monkeypatch.setattr(ha_const, "__version__", "2026.11.0")
    first = await flow_start(hass)
    second = await flow_start(hass)
    ready = asyncio.Event()
    release = asyncio.Event()
    original_finish = hass.config_entries.flow.async_finish_flow

    async def finish(flow, result):
        if flow.flow_id == first["flow_id"] and result["type"] is FlowResultType.CREATE_ENTRY:
            ready.set()
            await release.wait()
        return await original_finish(flow, result)

    with patch.object(hass.config_entries.flow, "async_finish_flow", side_effect=finish), \
         patch.object(frontend, "add_extra_js_url") as add:
        pending = asyncio.create_task(configure(hass, first, **{AUTO: False}))
        try:
            await asyncio.wait_for(ready.wait(), timeout=3)
            assert not hass.config_entries.async_entries(DOMAIN)
            attempted = await configure(hass, second, SECOND, **{AUTO: True})
            assert attempted["type"] is FlowResultType.ABORT
            assert attempted["reason"] == "card_loading_policy_changed"
        finally:
            release.set()
            result = await pending
        assert result["data"][AUTO] is False
        assert len(hass.config_entries.async_entries(DOMAIN)) == 1
        add.assert_not_called()
