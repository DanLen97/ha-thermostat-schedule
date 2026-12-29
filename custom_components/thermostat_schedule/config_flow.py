"""Discover native schedules using exact Zigbee2MQTT device metadata."""
from __future__ import annotations

import asyncio
import json

import voluptuous as vol
from homeassistant import config_entries
from homeassistant.components import mqtt
from homeassistant.core import callback

from .adapters import MODELS
from .const import DOMAIN, CONF_BASE_TOPIC, CONF_FRIENDLY_NAME, CONF_IEEE_ADDRESS, CONF_MODEL, DEFAULT_BASE_TOPIC
from .identity import DeviceDirectory, DeviceRecord, bases_overlap, valid_topic_path

MANUAL = "__manual__"
CONF_DEVICE = "device"


class ThermostatScheduleConfigFlow(config_entries.ConfigFlow, domain=DOMAIN):
    VERSION = 2

    def _overlapping_base(self, base: str) -> bool:
        return any(bases_overlap(base, entry.data.get(CONF_BASE_TOPIC))
                   for entry in self._async_current_entries())

    async def async_step_user(self, user_input=None):
        errors: dict[str, str] = {}
        if user_input is not None:
            base = user_input[CONF_BASE_TOPIC]
            name = user_input.get(CONF_FRIENDLY_NAME, "")
            if not valid_topic_path(base) or (name and not valid_topic_path(name)):
                errors["base"] = "invalid_topic"
            elif self._overlapping_base(base):
                errors["base"] = "overlapping_base"
            elif not await mqtt.async_wait_for_mqtt_client(self.hass):
                errors["base"] = "mqtt_unavailable"
            else:
                self._base = base
                directory = await self._discover(base)
                if name:
                    if record := directory.resolve_target(name):
                        return await self._create_device(record)
                    errors["base"] = "device_not_found"
                else:
                    self._directory = directory
                    if directory.supported:
                        return await self.async_step_select_device()
                    return self._show_manual({"base": "device_not_found"})
        schema = vol.Schema({
            vol.Required(CONF_BASE_TOPIC, default=DEFAULT_BASE_TOPIC): str,
            vol.Optional(CONF_FRIENDLY_NAME, default=""): str,
        })
        return self.async_show_form(step_id="user", data_schema=schema, errors=errors)

    async def async_step_select_device(self, user_input=None):
        errors: dict[str, str] = {}
        if user_input is not None:
            selection = user_input[CONF_DEVICE]
            if selection == MANUAL:
                return self._show_manual({})
            if self._overlapping_base(self._base):
                errors["base"] = "overlapping_base"
            elif not await mqtt.async_wait_for_mqtt_client(self.hass):
                errors["base"] = "mqtt_unavailable"
            else:
                old_record = self._directory.resolve_ieee(selection)
                self._directory = await self._discover(self._base)
                record = self._directory.resolve_ieee(selection)
                if record and old_record and record.model_id == old_record.model_id:
                    return await self._create_device(record)
                errors["base"] = "device_not_found"
        options = {
            record.identity.ieee_address: f"{record.friendly_name} ({record.model_id}, {record.identity.ieee_address})"
            for record in self._directory.supported
        }
        options[MANUAL] = "Enter friendly name or IEEE address manually"
        return self.async_show_form(step_id="select_device",
            data_schema=vol.Schema({vol.Required(CONF_DEVICE): vol.In(options)}), errors=errors)

    def _show_manual(self, errors: dict[str, str]):
        return self.async_show_form(step_id="manual",
            data_schema=vol.Schema({vol.Required(CONF_FRIENDLY_NAME): str}), errors=errors)

    async def async_step_manual(self, user_input=None):
        errors: dict[str, str] = {}
        if user_input is not None:
            name = user_input[CONF_FRIENDLY_NAME]
            if not valid_topic_path(name):
                errors["base"] = "invalid_topic"
            elif self._overlapping_base(self._base):
                errors["base"] = "overlapping_base"
            elif not await mqtt.async_wait_for_mqtt_client(self.hass):
                errors["base"] = "mqtt_unavailable"
            else:
                directory = await self._discover(self._base)
                if record := directory.resolve_target(name):
                    return await self._create_device(record)
                errors["base"] = "device_not_found"
        return self._show_manual(errors)

    def _duplicate_identity(self, identity) -> bool:
        return any(identity.matches(entry.data.get(CONF_BASE_TOPIC), entry.data.get(CONF_IEEE_ADDRESS))
                   for entry in self._async_current_entries())

    async def _create_device(self, record: DeviceRecord):
        identity = record.identity
        if self._duplicate_identity(identity):
            return self.async_abort(reason="already_configured")
        if self._overlapping_base(identity.base_topic):
            return self.async_abort(reason="overlapping_base")
        await self.async_set_unique_id(identity.key)
        self._abort_if_unique_id_configured()
        if self._duplicate_identity(identity):
            return self.async_abort(reason="already_configured")
        if self._overlapping_base(identity.base_topic):
            return self.async_abort(reason="overlapping_base")
        return self.async_create_entry(
            title=f"{record.friendly_name} schedule",
            data={CONF_BASE_TOPIC: identity.base_topic, CONF_FRIENDLY_NAME: record.friendly_name,
                  CONF_IEEE_ADDRESS: identity.ieee_address, CONF_MODEL: record.model_id},
        )

    async def _discover(self, base: str) -> DeviceDirectory:
        """Observe one bridge/device list; no MQTT commands or guessed topics."""
        future = asyncio.get_running_loop().create_future()

        @callback
        def on_devices(message):
            try:
                payload = json.loads(message.payload)
            except (TypeError, ValueError):
                return
            if isinstance(payload, list) and not future.done():
                future.set_result(payload)

        unsubscribe = await mqtt.async_subscribe(self.hass, f"{base}/bridge/devices", on_devices, qos=0)
        try:
            payload = await asyncio.wait_for(future, timeout=10)
        except TimeoutError:
            payload = []
        finally:
            unsubscribe()
        return DeviceDirectory(base, payload, MODELS)
