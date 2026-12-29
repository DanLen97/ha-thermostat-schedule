"""Read-only per-device sensor fed by the existing Home Assistant MQTT client."""
from __future__ import annotations

import json
from homeassistant.components import mqtt
from homeassistant.components.sensor import SensorEntity
from homeassistant.core import callback
from homeassistant.helpers.device_registry import DeviceInfo

from .const import DOMAIN, MODEL, CONF_BASE_TOPIC, CONF_FRIENDLY_NAME, CONF_IEEE_ADDRESS
from .schedule import ScheduleState, SonoffAdapter

async def async_setup_entry(hass, entry, async_add_entities):
    async_add_entities([ThermostatScheduleSensor(entry.data)])

class ThermostatScheduleSensor(SensorEntity):
    """Expose native week and capability attributes without any write service."""
    _attr_has_entity_name = True
    _attr_name = "Native schedule"
    _attr_icon = "mdi:calendar-clock"
    _attr_should_poll = False

    def __init__(self, data):
        identity = data[CONF_IEEE_ADDRESS]
        name = data[CONF_FRIENDLY_NAME]
        self._topic = f"{data[CONF_BASE_TOPIC]}/{name}"
        self._bridge_topic = f"{data[CONF_BASE_TOPIC]}/bridge/state"
        self._schedule = ScheduleState(SonoffAdapter())
        self._attr_unique_id = f"{identity}_native_schedule"
        self._attr_device_info = DeviceInfo(
            identifiers={(DOMAIN, identity)}, name=name, manufacturer="SONOFF", model="TRVZB",
        )
        self._device_available = True
        self._bridge_available = True

    @property
    def native_value(self):
        return "ready" if any(plan is not None for plan in self._schedule.week.values()) else None

    @property
    def available(self):
        return self._device_available and self._bridge_available

    @property
    def capability_attributes(self):
        """Keep invariant card identification available when this sensor is offline."""
        return {
            **(super().capability_attributes or {}),
            "model": MODEL,
            "capabilities": self._schedule.adapter.capabilities,
        }

    @property
    def extra_state_attributes(self):
        return {
            "week_schedule": dict(self._schedule.week),
            "schedule_freshness": dict(self._schedule.freshness),
        }

    async def async_added_to_hass(self):
        await super().async_added_to_hass()

        @callback
        def on_state(message):
            try:
                payload = json.loads(message.payload)
            except (ValueError, TypeError):
                return
            if isinstance(payload, dict) and self._schedule.apply_report(payload, retained=message.retain):
                self.async_write_ha_state()

        def parse_availability(message):
            payload = message.payload
            try:
                decoded = json.loads(payload)
                if isinstance(decoded, dict):
                    payload = decoded.get("state")
                elif isinstance(decoded, str):
                    payload = decoded
            except (TypeError, ValueError):
                pass
            return payload if payload in ("online", "offline") else None

        @callback
        def on_availability(message):
            if (state := parse_availability(message)) is not None:
                self._device_available = state == "online"
                self.async_write_ha_state()

        @callback
        def on_bridge_availability(message):
            if (state := parse_availability(message)) is not None:
                self._bridge_available = state == "online"
                self.async_write_ha_state()

        self.async_on_remove(await mqtt.async_subscribe(self.hass, self._topic, on_state, qos=0))
        self.async_on_remove(await mqtt.async_subscribe(self.hass, f"{self._topic}/availability", on_availability, qos=0))
        self.async_on_remove(await mqtt.async_subscribe(self.hass, self._bridge_topic, on_bridge_availability, qos=0))
