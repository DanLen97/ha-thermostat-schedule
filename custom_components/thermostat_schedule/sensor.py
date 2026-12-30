"""Per-device sensor fed by the existing Home Assistant MQTT client."""
from __future__ import annotations

import asyncio
import hashlib
import json
import logging
from homeassistant.components import mqtt
from homeassistant.components.sensor import SensorEntity
from homeassistant.core import callback
from homeassistant.helpers.device_registry import DeviceInfo
from homeassistant.helpers import device_registry as dr
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError
from homeassistant.helpers.event import async_call_later

from .adapters import MODELS
from .identity import DeviceDirectory, DeviceIdentity, DeviceRecord, normalize_ieee
from .const import DOMAIN, DEFAULT_MODEL, CONF_MODEL, CONF_BASE_TOPIC, CONF_FRIENDLY_NAME, CONF_IEEE_ADDRESS, CONF_STATIC_REPORT_POLICY
from .schedule import DAYS, ScheduleState
from .provenance import DirectReportPolicy, strict_json_loads
from .scope import ProgramScope, SCOPE_ID, SCOPE_GROUPS
from .observation import (BRIDGE_LIMIT, ObservationSnapshot, bounded_observation_json,
                          matches_observation_version)
from .danfoss_observation import clock_invalid_snapshot

SAVE_TIMEOUT = 30
# HA-lifetime ownership survives replacing a config-entry sensor during reload.
DATA_PUBLISH_ATTEMPTS = f"{DOMAIN}_publish_attempts"
_LOGGER = logging.getLogger(__name__)

async def async_setup_entry(hass, entry, async_add_entities):
    async_add_entities([ThermostatScheduleSensor(entry)])

class ThermostatScheduleSensor(SensorEntity):
    """Expose native week and run single-day save operations."""
    _attr_has_entity_name = True
    _attr_name = "Native schedule"
    _attr_icon = "mdi:calendar-clock"
    _attr_should_poll = False

    def __init__(self, entry):
        self._entry = entry
        data = entry.data
        self._identity = DeviceIdentity(data[CONF_BASE_TOPIC], data[CONF_IEEE_ADDRESS])
        self._model_id = data.get(CONF_MODEL, DEFAULT_MODEL)
        definition = MODELS[self._model_id]
        self._profile = definition
        self._observation_codec = definition.observation_codec() if definition.readonly else None
        self._observation = ObservationSnapshot.empty()
        self._observation_version_verified = False
        self._observation_allow_retained = True
        self._observation_identity_quarantined = False
        self._metadata_generation = 0
        self._metadata_refresh_needed = False
        self._metadata_unsubscribers = []
        self._metadata_lock = asyncio.Lock()
        self._readonly_clock_invalid = (definition.profile_id == "danfoss_ally_observation"
                                        and data.get("readonly_clock_invalid") is True)
        self._report_policy = (DirectReportPolicy(definition.direct_report_keys)
                               if definition.direct_report_keys else None)
        # Bind every draft to its actual configuration, not its reusable HA name.
        identity_tuple = ("v1", entry.entry_id, self._identity.key, self._model_id)
        if definition.profile_id is not None:
            identity_tuple = ("v2", entry.entry_id, self._identity.key, self._model_id,
                              definition.profile_id, definition.contract_revision)
        if definition.scope_codec is not None or definition.readonly:
            identity_tuple = (*identity_tuple, data["profile_fingerprint"])
        self._device_identity = hashlib.sha256(json.dumps(identity_tuple).encode()).hexdigest()
        name = data[CONF_FRIENDLY_NAME]
        self._friendly_name = name
        self._command_topic = self._identity.command_topic
        self._devices_topic = f"{self._identity.base_topic}/bridge/devices"
        self._identity_verified = False
        self._binding_complete = False
        self._identity_status = "waiting_for_metadata"
        self._latest_record: DeviceRecord | None = None
        self._desired_record: DeviceRecord | None = None
        self._generation = 0
        self._bound_unsubscribers = []
        self._bind_tasks = set()
        self._bind_lock = asyncio.Lock()
        self._removed = False
        self._mqtt_connected = True
        self._write_eligible_days = set()
        self._publish_succeeded = False
        self._matching_report = False
        self._save_operation = None
        self._pending_plan = None
        self._save_attempt: object | None = None
        self._cancel_timeout = None
        self._bridge_topic = f"{data[CONF_BASE_TOPIC]}/bridge/state"
        self._scope = ProgramScope() if definition.scope_codec is not None else None
        self._schedule = ScheduleState(definition.adapter()) if definition.adapter is not None else None
        self._attr_unique_id = f"{self._identity.key}_native_schedule"
        self._attr_device_info = DeviceInfo(
            identifiers={(DOMAIN, self._identity.key)}, name=name, manufacturer=definition.manufacturer, model=self._model_id,
        )
        self._device_available = True
        self._bridge_available = True

    @property
    def native_value(self):
        if self._observation_codec is not None:
            detail = self._display_observation().observation
            return "ready" if detail is not None and detail.get("status") in ("cached", "unverified", "empty") else None
        week = self._scope.week if self._scope is not None else self._schedule.week
        return "ready" if any(plan is not None for plan in week.values()) else None

    @property
    def available(self):
        return self._mqtt_connected and self._device_available and self._bridge_available

    @property
    def capability_attributes(self):
        """Keep invariant card identification available when this sensor is offline."""
        if self._observation_codec is not None:
            return {
                **(super().capability_attributes or {}),
                "thermostat_schedule": True,
                "device_identity": self._device_identity,
                "model": self._observation_codec.model,
                "capabilities": self._observation_codec.capabilities,
                "write_mode": "readonly",
            }
        return {
            **(super().capability_attributes or {}),
            "thermostat_schedule": True,
            "device_identity": self._device_identity,
            "model": (self._scope.codec if self._scope is not None else self._schedule.adapter).model,
            "capabilities": (self._scope.codec if self._scope is not None else self._schedule.adapter).capabilities,
            **({"write_mode": "scope", "scope_id": SCOPE_ID,
                "scope_groups": {key: list(days) for key, days in SCOPE_GROUPS.items()}}
               if self._scope is not None else {}),
        }

    def _display_observation(self):
        return clock_invalid_snapshot() if self._readonly_clock_invalid else self._observation

    @property
    def extra_state_attributes(self):
        if self._observation_codec is not None:
            return {
                # A cached pre-readonly card sees no editable legacy day at all.
                # Observed data is available only through the dedicated renderer.
                "week_schedule": dict.fromkeys(DAYS),
                "schedule_freshness": dict.fromkeys(DAYS, "unknown"),
                "observation": self._display_observation().observation,
                "observation_version_status": "ready" if self._observation_version_verified else "waiting_for_pinned_bridge",
                "write_eligible_days": [],
                "save_operation": None,
                "identity_status": self._identity_status,
            }
        if self._scope is not None:
            return {
                "week_schedule": self._scope.week,
                "schedule_freshness": {day: ("reported" if self._scope.eligible else "cached")
                    if self._scope.token is not None else "unknown" for day in DAYS},
                "scope_program": self._scope.plan,
                "scope_epoch": self._scope.epoch,
                "scope_write_eligible": self._effective_scope_eligible(),
                "write_eligible_days": [],
                "save_operation": self._save_operation,
                "identity_status": self._identity_status,
                "report_policy_status": self._report_policy_status(),
            }
        return {
            "week_schedule": dict(self._schedule.week),
            "schedule_freshness": dict(self._schedule.freshness),
            "save_operation": self._save_operation,
            "identity_status": self._identity_status,
            "write_eligible_days": [day for day in DAYS if day in self._effective_write_eligible_days()],
            **({"report_policy_status": self._report_policy_status()}
               if self._report_policy is not None else {}),
        }

    def _report_policy_status(self):
        if self._entry.data.get(CONF_STATIC_REPORT_POLICY) is not True:
            return "owner_confirmation_required"
        if not self._report_policy.verified:
            return "waiting_for_verified_bridge_policy"
        if not self._report_policy.cleared:
            return "waiting_for_schedule_free_telemetry"
        if self._scope is not None:
            return "ready" if self._effective_scope_eligible() else "waiting_for_fresh_program"
        if not self._effective_write_eligible_days():
            return "waiting_for_fresh_midnight_week"
        return "ready"

    def _publish_blocked(self):
        """An unresolved transport not belonging to the current pending save."""
        attempt = self.hass.data.get(DATA_PUBLISH_ATTEMPTS, {}).get(self._identity.key)
        return attempt is not None and attempt is not self._save_attempt

    def _write_binding_ready(self):
        return (not self._profile.readonly and self.available and self._identity_verified and self._binding_complete
                and self._desired_record is not None and self._matches_profile(self._desired_record)
                and (self._report_policy is None or (
                    self._entry.data.get(CONF_STATIC_REPORT_POLICY) is True and self._report_policy.ready
                    and not self._publish_blocked())))

    def _effective_scope_eligible(self):
        return self._scope is not None and self._scope.eligible and self._write_binding_ready()

    def _effective_write_eligible_days(self):
        """Raw explicit reports may be insufficient for model-specific scope safety."""
        if self._scope is not None or not self._write_binding_ready():
            return set()
        if self._profile.requires_midnight_week and any(
                day not in self._write_eligible_days
                or not self._schedule.week[day]
                or self._schedule.week[day][0]["start_minute"] != 0
                for day in DAYS):
            return set()
        return self._write_eligible_days

    def _matches_profile(self, record):
        return (record.model_id == self._model_id
                and record.profile_id == self._profile.profile_id
                and record.contract_revision == self._profile.contract_revision
                and (self._scope is None and not self._profile.readonly or record.profile_fingerprint == self._entry.data.get("profile_fingerprint"))
                and self._profile.matches_config(self._entry.data))

    @callback
    def _finish_save(self, status, *, error=None, evidence=None):
        """End the current operation without inventing state."""
        if not self._pending_plan:
            return
        confirmed_scope_epoch = None
        if status == "confirmed" and self._scope is not None:
            if (not self._publish_succeeded or not self._matching_report
                    or not self._effective_scope_eligible() or self._scope.token != self._pending_plan
                    or self._scope.epoch is None):
                status, error, evidence = "error", "Program confirmation lost its current scope", None
            else:
                # This is historical confirmation evidence, not a pointer to
                # future program state. An intervening change rotates the epoch.
                confirmed_scope_epoch = self._scope.epoch
        if status == "error" and self._report_policy is not None:
            # Guarded profiles depend on the complete native write scope.
            # An uncertain save or gate loss requires new evidence for every
            # dependent report, not repeated use of the other old baselines.
            self._report_policy.reset()
            self._invalidate_write_baselines()
        if self._cancel_timeout:
            self._cancel_timeout()
            self._cancel_timeout = None
        self._pending_plan = None
        self._save_attempt = None
        self._publish_succeeded = False
        self._matching_report = False
        scope_field = "scope_id" if self._scope is not None else "day"
        self._save_operation = {
            "request_id": self._save_operation["request_id"],
            scope_field: self._save_operation[scope_field],
            "status": status,
        }
        if error:
            self._save_operation["error"] = error
        if evidence:
            self._save_operation["evidence"] = evidence
        if confirmed_scope_epoch is not None:
            self._save_operation["confirmed_scope_epoch"] = confirmed_scope_epoch
        self.async_write_ha_state()

    @callback
    def _invalidate_write_baselines(self):
        """Keep last-known display values, but require new non-retained day evidence."""
        self._write_eligible_days.clear()
        if self._observation_codec is not None:
            self._observation = ObservationSnapshot.empty()
            self._observation_allow_retained = False
            return
        if self._scope is not None:
            self._scope.invalidate()
            return
        for day, plan in self._schedule.week.items():
            if plan is not None:
                self._schedule.freshness[day] = "cached"

    async def async_save_day(self, day, segments, expected, request_id, expected_device_identity, expected_copy_sources):
        """Validate known baseline and identity; send exactly one changed day."""
        if self._profile.readonly:
            raise ServiceValidationError("This thermostat has a read-only observation profile")
        if self._scope is not None:
            raise ServiceValidationError("This device requires an explicit complete program save")
        if expected_device_identity != self._device_identity:
            raise ServiceValidationError("Thermostat device identity changed; reload the card and review the schedule")
        if (not self.available or not self._identity_verified or not self._binding_complete
                or not mqtt.is_connected(self.hass)):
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
        eligible_days = self._effective_write_eligible_days()
        if day not in eligible_days:
            if self._profile.requires_midnight_week:
                raise ServiceValidationError("All seven days require fresh schedules beginning at midnight before saving")
            raise ServiceValidationError("Wait for a new report of this day's schedule before saving")
        if current != baseline:
            raise ServiceValidationError("The reported day changed since editing; review the conflict")
        if current == target:
            raise ServiceValidationError("Schedule is unchanged")
        # A copied target depends on every upstream reported source baseline,
        # even if the source's intended plan was a not-yet-saved local draft.
        seen_sources = {day}
        for source in expected_copy_sources:
            source_day = source["day"]
            if source_day in seen_sources:
                raise ServiceValidationError("Copy source weekdays must be distinct from each other and the target")
            seen_sources.add(source_day)
            try:
                source_baseline = adapter.normalize_plan(source["expected"], editor_grid=False)
            except ValueError as exc:
                raise ServiceValidationError(str(exc)) from exc
            if (source_day not in eligible_days
                    or self._schedule.week[source_day] != source_baseline):
                raise ServiceValidationError("Copied schedule source changed or is not fresh; review the target draft")

        await self._async_publish_plan(target, payload, request_id, "day", day)

    async def async_save_scope(self, scope_id, epoch, expected, desired, request_id, expected_device_identity):
        """Validate explicit full-scope review, then publish exactly one atomic program."""
        if self._profile.readonly:
            raise ServiceValidationError("This thermostat has a read-only observation profile")
        if self._scope is None or scope_id != SCOPE_ID:
            raise ServiceValidationError("This device does not support the requested program scope")
        if expected_device_identity != self._device_identity:
            raise ServiceValidationError("Thermostat device identity changed; review the schedule")
        if not self._effective_scope_eligible() or not mqtt.is_connected(self.hass):
            raise ServiceValidationError("Wait for a complete eligible program report")
        if self._pending_plan is not None:
            raise ServiceValidationError("A schedule save is already pending")
        if self._save_operation and self._save_operation["request_id"] == request_id:
            raise ServiceValidationError("Duplicate schedule save request")
        try:
            target, payload = self._scope.prepare(epoch, expected, desired)
        except ValueError as exc:
            raise ServiceValidationError(str(exc)) from exc
        await self._async_publish_plan(target, payload, request_id, "scope_id", SCOPE_ID)

    async def _async_publish_plan(self, target, payload, request_id, field, scope_name):
        attempts = self.hass.data.setdefault(DATA_PUBLISH_ATTEMPTS, {})
        key = self._identity.key
        if key in attempts:
            raise ServiceValidationError("A previous schedule publish is still in progress")
        attempt = object()
        attempts[key] = attempt

        @callback
        def on_timeout(_now):
            if self._save_attempt is attempt:
                self._cancel_timeout = None
                if self._report_policy is not None:
                    self._report_policy.reset()
                self._finish_save("error", error="Timed out waiting for a matching MQTT report")

        try:
            self._pending_plan = target
            self._save_attempt = attempt
            self._publish_succeeded = False
            self._matching_report = False
            self._save_operation = {"request_id": request_id, field: scope_name, "status": "pending"}
            self.async_write_ha_state()
            self._cancel_timeout = async_call_later(self.hass, SAVE_TIMEOUT, on_timeout)
            async with asyncio.timeout(10):
                await mqtt.async_publish(self.hass, self._command_topic, json.dumps(payload),
                                         qos=0, retain=False)
        except (Exception, asyncio.CancelledError) as exc:
            if self._save_attempt is attempt:
                if self._report_policy is not None:
                    self._report_policy.reset()
                self._finish_save("error", error="MQTT publish failed")
            if isinstance(exc, asyncio.CancelledError):
                raise
            raise HomeAssistantError("MQTT schedule publish failed") from exc
        finally:
            # Never release at entity unload or pending-operation failure: the
            # old coroutine may still dispatch. Only its own finally may release.
            if attempts.get(key) is attempt:
                del attempts[key]
        # A report can arrive before async_publish resolves. Accept it only
        # after transport success, and only while this same operation is pending.
        if self._save_attempt is attempt:
            self._publish_succeeded = True
            matching = (self._effective_scope_eligible() and self._scope.token == self._pending_plan
                        if self._scope is not None else
                        self._schedule.week[scope_name] == self._pending_plan)
            if (self._matching_report and matching and self.available and self._identity_verified):
                self._finish_save("confirmed", evidence="mqtt_report")

    @callback
    def _remove_save_state(self):
        if self._cancel_timeout:
            self._cancel_timeout()
            self._cancel_timeout = None
        self._pending_plan = None
        self._save_attempt = None

    @callback
    def _on_state(self, message):
        if self._observation_codec is not None:
            self._on_observation(message)
            return
        try:
            payload = (strict_json_loads(message.payload) if self._report_policy is not None or self._profile.readonly
                       else json.loads(message.payload))
        except (ValueError, TypeError, RecursionError):
            payload = None
        if not isinstance(payload, dict):
            if self._report_policy is not None:
                self._report_policy.reset()
                self._invalidate_write_baselines()
                self._finish_save("error", error="Invalid or ambiguous MQTT state report")
                self.async_write_ha_state()
            return
        blocked = self._report_policy is not None and self._publish_blocked()
        if blocked:
            # Reports while an old transport is unresolved are display-only.
            # Require a fresh telemetry barrier and report(s) after its release.
            self._report_policy.reset()
            self._invalidate_write_baselines()
        if self._scope is not None:
            direct = self._report_policy.observe_message(payload, message.retain,
                self.available and self._identity_verified and self._binding_complete
                and self._entry.data.get(CONF_STATIC_REPORT_POLICY) is True and not blocked)
            self._scope.observe(payload, direct=direct)
            if self._scope.codec is not None and self._profile.direct_report_keys.intersection(payload):
                if not self._scope.eligible:
                    self._report_policy.reset()
                if self._pending_plan is not None:
                    if not self._effective_scope_eligible() or self._scope.token != self._pending_plan:
                        self._finish_save("error", error="Complete eligible program report did not match the request")
                    else:
                        self._matching_report = True
                        if self._publish_succeeded:
                            self._finish_save("confirmed", evidence="mqtt_report")
            self.async_write_ha_state()
            return
        updates = self._schedule.adapter.decode_report(payload)
        eligible_before = bool(self._effective_write_eligible_days())
        direct = not message.retain
        policy_was_ready = self._report_policy.ready if self._report_policy is not None else False
        if self._report_policy is not None:
            direct = self._report_policy.observe_message(payload, message.retain,
                self.available and self._identity_verified and self._binding_complete
                and self._entry.data.get(CONF_STATIC_REPORT_POLICY) is True and not blocked)
        if not updates:
            if self._report_policy is not None and (blocked or policy_was_ready != self._report_policy.ready):
                self.async_write_ha_state()
            return
        for day, plan in updates.items():
            if plan is None or (message.retain and plan != self._schedule.week[day]):
                self._write_eligible_days.discard(day)
            if (plan is not None and self.available and self._identity_verified
                    and direct):
                self._write_eligible_days.add(day)
        self._schedule.apply_report(payload, retained=not direct)
        if (self._profile.requires_midnight_week and not self._effective_write_eligible_days()
                and (eligible_before or self._pending_plan is not None)):
            self._invalidate_write_baselines()
            self._finish_save("error", error="Midnight-aligned weekly schedule prerequisite was lost")
        if self._report_policy is not None and not self._report_policy.ready:
            self._invalidate_write_baselines()
        if self._pending_plan is not None and direct and self.available and self._identity_verified:
            day = self._save_operation["day"]
            # Only an explicit matching field from a later non-retained report
            # counts. The converter may optimistically echo; not physical proof.
            if day in updates:
                self._matching_report = updates[day] == self._pending_plan
                if self._matching_report and self._publish_succeeded:
                    self._finish_save("confirmed", evidence="mqtt_report")
        self.async_write_ha_state()

    @callback
    def _on_observation(self, message):
        """Parse only passive observed state; never publish or promote evidence."""
        if not (self.available and self._identity_verified and self._observation_version_verified):
            return
        try:
            payload = bounded_observation_json(message.payload)
            if not isinstance(payload, dict):
                raise ValueError("Invalid observation")
            claims = [payload[key] for key in ("ieeeAddr", "ieee_address") if key in payload]
            if "device" in payload:
                device = payload["device"]
                if not isinstance(device, dict):
                    self._observation_identity_quarantined = True
                    raise ValueError("Invalid observation device metadata")
                claims.extend(device[key] for key in ("ieeeAddr", "ieee_address") if key in device)
            if any(normalize_ieee(claim) != self._identity.ieee_address for claim in claims):
                self._observation_identity_quarantined = True
                raise ValueError("Observation identity mismatch")
            # A retained anonymous topic may belong to a prior occupant even
            # after entry reload, rename, or cache replay. Do not display it.
            if message.retain and (not claims or not self._observation_allow_retained):
                return
            if self._observation_identity_quarantined:
                if message.retain or not claims:
                    return
                self._observation_identity_quarantined = False
            if self._readonly_clock_invalid:
                return
            update = self._observation_codec.observe(payload, self._observation, retained=message.retain)
        except (TypeError, ValueError, RecursionError):
            self._observation = ObservationSnapshot.empty()
            self._observation_allow_retained = False
            self.async_write_ha_state()
            return
        if update is not None:
            if (self._profile.profile_id == "danfoss_ally_observation"
                    and update.observation and update.observation.get("reason") == "clock_invalid"):
                # Persist only our integration's historical fault flag, not
                # native payload, settings, or any device instruction.
                self._readonly_clock_invalid = True
                self.hass.config_entries.async_update_entry(self._entry, data={
                    **self._entry.data, "readonly_clock_invalid": True,
                })
            self._observation = update
            self.async_write_ha_state()

    def _parse_availability(self, message):
        payload = message.payload
        if payload in ("online", "offline"):
            return payload
        try:
            decoded = (bounded_observation_json(payload, limit=1024, max_nodes=64) if self._profile.readonly
                       else strict_json_loads(payload) if self._report_policy is not None else json.loads(payload))
            if isinstance(decoded, dict):
                payload = decoded.get("state")
            elif isinstance(decoded, str):
                payload = decoded
        except (TypeError, ValueError, RecursionError):
            pass
        if payload in ("online", "offline"):
            return payload
        # A malformed guarded availability report cannot establish that the
        # device or bridge remains online. Fail closed; require new proof.
        return "offline" if self._report_policy is not None or self._profile.readonly else None

    @callback
    def _on_availability(self, message):
        if (state := self._parse_availability(message)) is not None:
            self._device_available = state == "online"
            if not self._device_available:
                if self._report_policy is not None:
                    self._report_policy.reset()
                self._invalidate_write_baselines()
                self._finish_save("error", error="Thermostat became unavailable")
            self.async_write_ha_state()

    @callback
    def _request_binding(self, record, *, error=None, clear_schedule=False):
        """Invalidate the old generation synchronously before scheduling I/O."""
        if record is not None and record == self._desired_record:
            return
        renamed = record is not None and record.friendly_name != self._friendly_name
        if renamed:
            error = "Thermostat MQTT topic changed; wait for its current schedule"
            if self._profile.readonly:
                self._observation_identity_quarantined = True
        if error:
            if self._report_policy is not None:
                self._report_policy.reset(forget_config=record is None)
            self._invalidate_write_baselines()
            if clear_schedule:
                if self._observation_codec is not None:
                    self._observation = ObservationSnapshot.empty()
                elif self._scope is not None:
                    self._scope.invalidate(clear=True)
                else:
                    self._schedule = ScheduleState(self._schedule.adapter)
            self._finish_save("error", error=error)

        if record == self._desired_record:
            if record is None:
                self._identity_verified = False
                self._binding_complete = False
                self._identity_status = "unverified" if clear_schedule else "waiting_for_metadata"
                self.async_write_ha_state()
            return

        self._generation += 1
        if self._report_policy is not None:
            self._report_policy.reset()
        self._desired_record = record
        self._binding_complete = False
        self._identity_verified = record is not None
        self._identity_status = ("rebinding" if record else
                                 "unverified" if clear_schedule else "waiting_for_metadata")
        if record is not None:
            # Availability from a previously bound name is not evidence about
            # the newly bound name. Device availability is optional in Z2M.
            self._device_available = True
        self.async_write_ha_state()
        task = self.hass.async_create_task(
            self._async_bind(record, self._generation), "thermostat schedule MQTT binding")
        self._bind_tasks.add(task)
        task.add_done_callback(self._bind_tasks.discard)

    @callback
    def _unsubscribe_bound(self):
        for unsubscribe in self._bound_unsubscribers:
            unsubscribe()
        self._bound_unsubscribers.clear()

    async def _async_bind(self, record, generation):
        """Subscribe to the verified current topic; stale generations cannot act."""
        async with self._bind_lock:
            if self._removed or generation != self._generation:
                return
            self._unsubscribe_bound()
            if record is None:
                return

            def active():
                return (not self._removed and generation == self._generation
                        and self._identity_verified)

            @callback
            def on_state(message):
                if active():
                    self._on_state(message)

            @callback
            def on_availability(message):
                if active():
                    self._on_availability(message)

            subscribers = []
            try:
                subscribers.append(await mqtt.async_subscribe(
                    self.hass, record.availability_topic, on_availability, qos=0))
                if not active():
                    return
                subscribers.append(await mqtt.async_subscribe(
                    self.hass, record.state_topic, on_state, qos=0))
                if not active():
                    return
                self._bound_unsubscribers = subscribers
                subscribers = []
                self._binding_complete = True
                self._identity_status = "verified"
                self._persist_name(record.friendly_name)
            except Exception:
                if active():
                    self._identity_verified = False
                    self._binding_complete = False
                    self._identity_status = "unverified"
                    self._desired_record = None
                    self._invalidate_write_baselines()
                _LOGGER.exception("Unable to subscribe to verified thermostat schedule")
            finally:
                for unsubscribe in subscribers:
                    unsubscribe()
                if not self._removed and generation == self._generation:
                    self.async_write_ha_state()

    @callback
    def _persist_name(self, name):
        if name == self._friendly_name:
            return
        self._friendly_name = name
        self.hass.config_entries.async_update_entry(
            self._entry, data={**self._entry.data, CONF_FRIENDLY_NAME: name},
            title=f"{name} schedule")
        if self.registry_entry and self.registry_entry.device_id:
            dr.async_get(self.hass).async_update_device(self.registry_entry.device_id, name=name)

    @callback
    def _on_devices(self, message):
        if self._removed or (self._profile.readonly and not (self._mqtt_connected and self._bridge_available)):
            return
        try:
            payload = (bounded_observation_json(message.payload, limit=BRIDGE_LIMIT, max_nodes=150000)
                       if self._profile.readonly else strict_json_loads(message.payload)
                       if self._report_policy is not None else json.loads(message.payload))
        except (TypeError, ValueError, RecursionError):
            payload = None
        directory = DeviceDirectory(self._identity.base_topic, payload, MODELS)
        record = directory.resolve_ieee(self._identity.ieee_address)
        if record is None or not self._matches_profile(record):
            if self._profile.readonly:
                self._observation_identity_quarantined = True
            self._latest_record = None
            self._request_binding(None, error="Thermostat MQTT identity is missing, ambiguous or changed",
                                  clear_schedule=True)
            return
        self._latest_record = record
        if self._mqtt_connected and self._bridge_available:
            self._request_binding(record)
            if self._profile.readonly and not message.retain:
                self._observation_identity_quarantined = False

    @callback
    def _unsubscribe_observation_metadata(self):
        for unsubscribe in self._metadata_unsubscribers:
            unsubscribe()
        self._metadata_unsubscribers.clear()

    @callback
    def _refresh_observation_metadata(self):
        """Re-subscribe using only public HA MQTT APIs for broker retained replay."""
        self._metadata_refresh_needed = False
        self._metadata_generation += 1
        self._unsubscribe_observation_metadata()
        task = self.hass.async_create_task(
            self._async_subscribe_observation_metadata(self._metadata_generation),
            "thermostat passive metadata subscription")
        self._bind_tasks.add(task)
        task.add_done_callback(self._bind_tasks.discard)

    async def _async_subscribe_observation_metadata(self, generation):
        """The old subscription must not receive the new metadata generation."""
        async with self._metadata_lock:
            def active():
                return not self._removed and generation == self._metadata_generation

            @callback
            def on_info(message):
                if active():
                    self._on_bridge_info(message)

            @callback
            def on_devices(message):
                if active():
                    self._on_devices(message)

            if not active():
                return
            subscribers = []
            try:
                # HA 2026.2.3 tracks retained delivery per Subscription, and
                # queues broker SUBSCRIBE for every new public subscription,
                # even if other entities remain subscribed to the same topic.
                subscribers.append(await mqtt.async_subscribe(self.hass,
                    f"{self._identity.base_topic}/bridge/info", on_info, qos=0))
                if not active():
                    return
                subscribers.append(await mqtt.async_subscribe(self.hass,
                    self._devices_topic, on_devices, qos=0))
                if not active():
                    return
                self._metadata_unsubscribers = subscribers
                subscribers = []
            except Exception:
                if active():
                    self._metadata_generation += 1
                    self._metadata_refresh_needed = True
                    self._observation_version_verified = False
                    self._latest_record = None
                    self._request_binding(None, error="Metadata subscription unavailable", clear_schedule=True)
                _LOGGER.warning("Unable to subscribe to passive thermostat metadata")
            finally:
                for unsubscribe in subscribers:
                    unsubscribe()

    @callback
    def _on_bridge_info(self, message):
        if self._profile.readonly:
            if self._removed or not self._mqtt_connected:
                return
            try:
                payload = bounded_observation_json(message.payload, limit=BRIDGE_LIMIT, max_nodes=150000)
            except (TypeError, ValueError, RecursionError):
                payload = None
            verified = self._bridge_available and matches_observation_version(payload, self._identity.base_topic)
            if not verified or verified != self._observation_version_verified:
                if self._observation_version_verified or not verified:
                    self._observation_allow_retained = False
                self._observation = ObservationSnapshot.empty()
            self._observation_version_verified = verified
            self.async_write_ha_state()
            return
        if self._removed or self._report_policy is None or not self._mqtt_connected:
            return
        try:
            payload = strict_json_loads(message.payload)
        except (ValueError, TypeError, RecursionError):
            payload = None
        opted_in = self._entry.data.get(CONF_STATIC_REPORT_POLICY) is True
        changed = self._report_policy.observe_config(
            payload if opted_in else None,
            self._identity.base_topic, self._identity.ieee_address)
        compatible = self._report_policy.verified
        if not self._bridge_available:
            # Offline advertisements can contradict static consent, but
            # never establish positive provenance in the next online epoch.
            self._report_policy.reset(forget_config=True)
        if changed or not compatible:
            self._invalidate_write_baselines()
            self._finish_save("error", error="Zigbee2MQTT report provenance policy changed or is unverified")
            if opted_in and not compatible:
                # The owner's confirmed static policy contradicts the actual
                # advertised configuration. A later valid advertisement alone
                # cannot prove a process restart cleared retained replay.
                self.hass.config_entries.async_update_entry(self._entry, data={
                    **self._entry.data, CONF_STATIC_REPORT_POLICY: False,
                })
            self.async_write_ha_state()

    @callback
    def _on_bridge_availability(self, message):
        if self._removed:
            return
        if (state := self._parse_availability(message)) is not None:
            self._bridge_available = state == "online"
            if self._profile.readonly and (not self._bridge_available or self._desired_record is not None
                    or self._latest_record is not None or self._observation_version_verified
                    or self._metadata_refresh_needed):
                # Any new bridge status announcement after initial startup can precede replacement
                # metadata and a new process/version. Drop the old subscription
                # generation synchronously before accepting subsequent state.
                self._observation_version_verified = False
                self._latest_record = None
                if self._desired_record is not None:
                    self._request_binding(None, error="Bridge status changed", clear_schedule=True)
                self._invalidate_write_baselines()
                if not self._bridge_available:
                    self._metadata_refresh_needed = True
                elif self._mqtt_connected:
                    self._refresh_observation_metadata()
            if self._report_policy is not None:
                self._report_policy.reset(forget_config=not self._bridge_available)
                self._invalidate_write_baselines()
                self._finish_save("error", error="Zigbee2MQTT bridge state was reported again; refresh weekly evidence")
            if not self._bridge_available:
                self._latest_record = None
                self._request_binding(None, error="Zigbee2MQTT bridge became unavailable")
            elif self._mqtt_connected and self._latest_record is not None:
                self._request_binding(self._latest_record)
            self.async_write_ha_state()

    @callback
    def _on_connection(self, connected):
        if self._removed:
            return
        self._mqtt_connected = connected
        if not connected:
            if self._profile.readonly:
                self._observation_version_verified = False
                self._invalidate_write_baselines()
                self._metadata_refresh_needed = True
                self._metadata_generation += 1
                self._unsubscribe_observation_metadata()
            self._latest_record = None
            self._request_binding(None, error="MQTT connection lost")
        elif self._profile.readonly and self._metadata_refresh_needed and self._bridge_available:
            # A transport reconnect may precede the bridge's own online
            # message. Retain the pending refresh while that bridge is
            # offline: an early replay would be discarded and consume the
            # only retained metadata available to these subscriptions.
            self._refresh_observation_metadata()
        elif self._bridge_available and self._latest_record is not None:
            self._request_binding(self._latest_record)
        self.async_write_ha_state()

    async def async_added_to_hass(self):
        await super().async_added_to_hass()
        self._mqtt_connected = mqtt.is_connected(self.hass)
        sensors = self.hass.data[DOMAIN]
        sensors.add(self)
        self.async_on_remove(lambda: sensors.discard(self))
        self.async_on_remove(self._remove_save_state)
        self.async_on_remove(mqtt.async_subscribe_connection_status(self.hass, self._on_connection))
        self.async_on_remove(await mqtt.async_subscribe(
            self.hass, self._bridge_topic, self._on_bridge_availability, qos=0))
        if self._profile.readonly:
            await self._async_subscribe_observation_metadata(self._metadata_generation)
        else:
            if self._report_policy is not None:
                self.async_on_remove(await mqtt.async_subscribe(
                    self.hass, f"{self._identity.base_topic}/bridge/info", self._on_bridge_info, qos=0))
            self.async_on_remove(await mqtt.async_subscribe(
                self.hass, self._devices_topic, self._on_devices, qos=0))

    async def async_will_remove_from_hass(self):
        self._removed = True
        self._generation += 1
        self._metadata_generation += 1
        self._unsubscribe_observation_metadata()
        self._identity_verified = False
        self._binding_complete = False
        self._remove_save_state()
        tasks = list(self._bind_tasks)
        for task in tasks:
            task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
        self._unsubscribe_bound()
        await super().async_will_remove_from_hass()
