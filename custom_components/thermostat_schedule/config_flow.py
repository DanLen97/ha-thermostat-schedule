"""Configure one supported thermostat by exact metadata match on Zigbee2MQTT bridge/devices."""
from __future__ import annotations

import asyncio
import json
import voluptuous as vol
from homeassistant import config_entries
from homeassistant.components import mqtt
from homeassistant.core import callback

from .adapters import device_ieee, supported_device
from .const import DOMAIN, CONF_BASE_TOPIC, CONF_FRIENDLY_NAME, CONF_IEEE_ADDRESS, CONF_MODEL, DEFAULT_BASE_TOPIC

def _valid_topic_part(value: str) -> bool:
    return bool(value and value.strip() == value and not any(c in value for c in "#+\x00")
                and not value.startswith("/") and not value.endswith("/"))

class ThermostatScheduleConfigFlow(config_entries.ConfigFlow, domain=DOMAIN):
    VERSION = 1

    async def async_step_user(self, user_input=None):
        errors: dict[str, str] = {}
        if user_input is not None:
            base = user_input[CONF_BASE_TOPIC]
            name = user_input[CONF_FRIENDLY_NAME]
            if not _valid_topic_part(base) or not _valid_topic_part(name):
                errors["base"] = "invalid_topic"
            elif not await mqtt.async_wait_for_mqtt_client(self.hass):
                errors["base"] = "mqtt_unavailable"
            else:
                result = await self._find_thermostat(base, name)
                if result is None:
                    errors["base"] = "device_not_found"
                else:
                    identity, model = result
                    await self.async_set_unique_id(identity)
                    self._abort_if_unique_id_configured()
                    return self.async_create_entry(
                        title=f"{name} schedule",
                        data={CONF_BASE_TOPIC: base, CONF_FRIENDLY_NAME: name, CONF_IEEE_ADDRESS: identity, CONF_MODEL: model},
                    )
        data_schema = vol.Schema({
            vol.Required(CONF_BASE_TOPIC, default=DEFAULT_BASE_TOPIC): str,
            vol.Required(CONF_FRIENDLY_NAME): str,
        })
        return self.async_show_form(step_id="user", data_schema=data_schema, errors=errors)

    async def _find_thermostat(self, base: str, name: str) -> tuple[str, str] | None:
        future = asyncio.get_running_loop().create_future()

        @callback
        def on_devices(message):
            try:
                devices = json.loads(message.payload)
                if not isinstance(devices, list):
                    return
                matches = [device for device in devices if isinstance(device, dict)
                           and device.get("friendly_name") == name]
                result = supported_device(matches[0]) if len(matches) == 1 else None
                if result and sum(isinstance(device, dict) and device_ieee(device) == result[0]
                                  for device in devices) != 1:
                    result = None
                if not future.done():
                    future.set_result(result)
            except (TypeError, ValueError):
                return

        unsubscribe = await mqtt.async_subscribe(self.hass, f"{base}/bridge/devices", on_devices, qos=0)
        try:
            return await asyncio.wait_for(future, timeout=10)
        except TimeoutError:
            return None
        finally:
            unsubscribe()
