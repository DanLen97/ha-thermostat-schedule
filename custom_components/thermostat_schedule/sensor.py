"""Per-device sensor fed by the existing Home Assistant MQTT client."""
from __future__ import annotations

import asyncio
import json
from homeassistant.components import mqtt
from homeassistant.components.sensor import SensorEntity
from homeassistant.core import callback
from homeassistant.helpers.device_registry import DeviceInfo
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError
from homeassistant.helpers.event import async_call_later

from .adapters import MODELS, device_ieee, supported_device
from .const import DOMAIN, DEFAULT_MODEL, CONF_MODEL, CONF_BASE_TOPIC, CONF_FRIENDLY_NAME, CONF_IEEE_ADDRESS
from .schedule import DAYS, ScheduleState

SAVE_TIMEOUT = 30

async def async_setup_entry(hass, entry, async_add_entities):
    async_add_entities([ThermostatScheduleSensor(entry.data)])

class ThermostatScheduleSensor(SensorEntity):
    """Expose native week and run single-day save operations."""
    _attr_has_entity_name = True
    _attr_name = "Native schedule"
    _attr_icon = "mdi:calendar-clock"
    _attr_should_poll = False

    def __init__(self, data):
        identity = data[CONF_IEEE_ADDRESS].lower()
        self._model_id = data.get(CONF_MODEL, DEFAULT_MODEL)
        definition = MODELS[self._model_id]
        name = data[CONF_FRIENDLY_NAME]
        self._topic = f"{data[CONF_BASE_TOPIC]}/{name}"
        # Address commands by immutable IEEE instead of a potentially reused friendly name.
        self._command_topic = f"{data[CONF_BASE_TOPIC]}/{identity}/set"
        self._identity = identity
        self._friendly_name = name
        self._devices_topic = f"{data[CONF_BASE_TOPIC]}/bridge/devices"
        self._identity_verified = False
        self._metadata_invalid = False
        self._mqtt_connected = True
        self._write_eligible_days = set()
        self._requires_fresh_reports = False
        self._publish_succeeded = False
        self._matching_report = False
        self._save_operation = None
        self._pending_plan = None
        self._cancel_timeout = None
        self._bridge_topic = f"{data[CONF_BASE_TOPIC]}/bridge/state"
        self._schedule = ScheduleState(definition.adapter())
        self._attr_unique_id = f"{identity}_native_schedule"
        self._attr_device_info = DeviceInfo(
            identifiers={(DOMAIN, identity)}, name=name, manufacturer=definition.manufacturer, model=self._model_id,
        )
        self._device_available = True
        self._bridge_available = True

    @property
    def native_value(self):
        return "ready" if any(plan is not None for plan in self._schedule.week.values()) else None

    @property
    def available(self):
        return self._mqtt_connected and self._device_available and self._bridge_available

    @property
    def capability_attributes(self):
        """Keep invariant card identification available when this sensor is offline."""
        return {
            **(super().capability_attributes or {}),
            "thermostat_schedule": True,
            "model": self._schedule.adapter.model,
            "capabilities": self._schedule.adapter.capabilities,
        }

    @property
    def extra_state_attributes(self):
        return {
            "week_schedule": dict(self._schedule.week),
            "schedule_freshness": dict(self._schedule.freshness),
            "save_operation": self._save_operation,
            "write_eligible_days": [day for day in DAYS if day in self._write_eligible_days]
                if self.available and self._identity_verified else [],
        }

    @callback
    def _finish_save(self, status, *, error=None, evidence=None):
        """End the current operation without inventing state."""
        if not self._pending_plan:
            return
        if self._cancel_timeout:
            self._cancel_timeout()
            self._cancel_timeout = None
        self._pending_plan = None
        self._publish_succeeded = False
        self._matching_report = False
        self._save_operation = {
            "request_id": self._save_operation["request_id"],
            "day": self._save_operation["day"],
            "status": status,
        }
        if error:
            self._save_operation["error"] = error
        if evidence:
            self._save_operation["evidence"] = evidence
        self.async_write_ha_state()

    @callback
    def _invalidate_write_baselines(self):
        """Keep last-known display values, but require new non-retained day evidence."""
        self._write_eligible_days.clear()
        self._requires_fresh_reports = True
        for day, plan in self._schedule.week.items():
            if plan is not None:
                self._schedule.freshness[day] = "cached"

    async def async_save_day(self, day, segments, expected, request_id):
        """Validate known baseline and identity; send exactly one changed day."""
        if not self.available or not self._identity_verified or not mqtt.is_connected(self.hass):
            raise ServiceValidationError("Thermostat is offline or its MQTT identity is not verified")
        if self._pending_plan is not None:
            raise ServiceValidationError("A schedule save is already pending")
        if self._save_operation and self._save_operation["request_id"] == request_id:
            raise ServiceValidationError("Duplicate schedule save request")
        adapter = self._schedule.adapter
        try:
            target = adapter.normalize_plan(segments, editor_grid=True)
            baseline = adapter.normalize_plan(expected, editor_grid=False)
            payload = adapter.encode_day(day, target)
        except ValueError as exc:
            raise ServiceValidationError(str(exc)) from exc
        current = self._schedule.week[day]
        if current is None:
            raise ServiceValidationError("The reported day schedule is unknown")
        if day not in self._write_eligible_days:
            raise ServiceValidationError("Wait for a new report of this day's schedule before saving")
        if current != baseline:
            raise ServiceValidationError("The reported day changed since editing; review the conflict")
        if current == target:
            raise ServiceValidationError("Schedule is unchanged")

        self._pending_plan = target
        self._publish_succeeded = False
        self._matching_report = False
        self._save_operation = {"request_id": request_id, "day": day, "status": "pending"}
        self.async_write_ha_state()

        @callback
        def on_timeout(_now):
            self._cancel_timeout = None
            self._finish_save("error", error="Timed out waiting for a matching MQTT report")

        self._cancel_timeout = async_call_later(self.hass, SAVE_TIMEOUT, on_timeout)
        try:
            async with asyncio.timeout(10):
                await mqtt.async_publish(self.hass, self._command_topic, json.dumps(payload),
                                         qos=0, retain=False)
        except (Exception, asyncio.CancelledError) as exc:
            if self._save_operation["request_id"] == request_id:
                self._finish_save("error", error="MQTT publish failed")
            if isinstance(exc, asyncio.CancelledError):
                raise
            raise HomeAssistantError("MQTT schedule publish failed") from exc
        # A report can arrive before async_publish resolves. Accept it only
        # after transport success, and only while this same operation is pending.
        if self._pending_plan is not None and self._save_operation["request_id"] == request_id:
            self._publish_succeeded = True
            if (self._matching_report and self._schedule.week[day] == self._pending_plan
                    and self.available and self._identity_verified):
                self._finish_save("confirmed", evidence="mqtt_report")

    @callback
    def _remove_save_state(self):
        if self._cancel_timeout:
            self._cancel_timeout()
            self._cancel_timeout = None
        self._pending_plan = None

    async def async_added_to_hass(self):
        await super().async_added_to_hass()
        self._mqtt_connected = mqtt.is_connected(self.hass)
        sensors = self.hass.data[DOMAIN]
        sensors.add(self)
        self.async_on_remove(lambda: sensors.discard(self))
        self.async_on_remove(self._remove_save_state)

        @callback
        def on_state(message):
            try:
                payload = json.loads(message.payload)
            except (ValueError, TypeError):
                return
            if self._metadata_invalid or not isinstance(payload, dict):
                return
            updates = self._schedule.adapter.decode_report(payload)
            if not updates:
                return
            for day, plan in updates.items():
                if plan is None or (message.retain and plan != self._schedule.week[day]):
                    self._write_eligible_days.discard(day)
                if (plan is not None and self.available and self._identity_verified
                        and (not message.retain or not self._requires_fresh_reports)):
                    self._write_eligible_days.add(day)
            self._schedule.apply_report(payload, retained=message.retain)
            if self._pending_plan is not None and not message.retain and self.available and self._identity_verified:
                day = self._save_operation["day"]
                # Only an explicit matching field from a later non-retained report
                # counts. The converter may optimistically echo; not physical proof.
                if day in updates:
                    self._matching_report = updates[day] == self._pending_plan
                    if self._matching_report and self._publish_succeeded:
                        self._finish_save("confirmed", evidence="mqtt_report")
            self.async_write_ha_state()

        @callback
        def on_devices(message):
            try:
                payload = json.loads(message.payload)
            except (TypeError, ValueError):
                payload = []
            if not isinstance(payload, list):
                payload = []
            matches = [device for device in payload if isinstance(device, dict)
                       and (device_ieee(device) == self._identity
                            or device.get("friendly_name") == self._friendly_name)]
            self._identity_verified = (
                len(matches) == 1
                and supported_device(matches[0]) == (self._identity, self._model_id)
                and matches[0].get("friendly_name") == self._friendly_name
            )
            self._metadata_invalid = not self._identity_verified
            if not self._identity_verified:
                self._invalidate_write_baselines()
                self._schedule = ScheduleState(self._schedule.adapter)
                self._finish_save("error", error="Thermostat MQTT identity changed")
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
                if not self._device_available:
                    self._invalidate_write_baselines()
                    self._finish_save("error", error="Thermostat became unavailable")
                self.async_write_ha_state()

        @callback
        def on_bridge_availability(message):
            if (state := parse_availability(message)) is not None:
                self._bridge_available = state == "online"
                if not self._bridge_available:
                    self._identity_verified = False
                    self._invalidate_write_baselines()
                    self._finish_save("error", error="Zigbee2MQTT bridge became unavailable")
                self.async_write_ha_state()

        @callback
        def on_connection(connected):
            self._mqtt_connected = connected
            if not connected:
                self._identity_verified = False
                self._invalidate_write_baselines()
                self._finish_save("error", error="MQTT connection lost")
            self.async_write_ha_state()

        self.async_on_remove(mqtt.async_subscribe_connection_status(self.hass, on_connection))
        self.async_on_remove(await mqtt.async_subscribe(self.hass, self._bridge_topic, on_bridge_availability, qos=0))
        self.async_on_remove(await mqtt.async_subscribe(self.hass, f"{self._topic}/availability", on_availability, qos=0))
        self.async_on_remove(await mqtt.async_subscribe(self.hass, self._devices_topic, on_devices, qos=0))
        self.async_on_remove(await mqtt.async_subscribe(self.hass, self._topic, on_state, qos=0))
