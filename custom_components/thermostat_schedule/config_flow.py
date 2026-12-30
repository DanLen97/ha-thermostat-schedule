"""Discover native schedules using exact Zigbee2MQTT device metadata."""
from __future__ import annotations

import asyncio

import voluptuous as vol
from homeassistant import config_entries
from homeassistant.components import mqtt
from homeassistant.core import callback
from homeassistant.util.hass_dict import HassKey

from .adapters import MODELS
from .card_loading import inherits_auto_card_loading, supports_auto_card_loading
from .const import DOMAIN, CONF_BASE_TOPIC, CONF_FRIENDLY_NAME, CONF_IEEE_ADDRESS, CONF_MODEL, DEFAULT_BASE_TOPIC, CONF_AUTO_LOAD_CARD, CONF_STATIC_REPORT_POLICY
from .identity import DeviceDirectory, DeviceRecord, bases_overlap, valid_topic_path
from .observation import bounded_observation_json

MANUAL = "__manual__"
CONF_DEVICE = "device"
_PENDING_CARD_POLICY: HassKey[dict[str, bool]] = HassKey(f"{DOMAIN}_pending_card_policy")


class ThermostatScheduleConfigFlow(config_entries.ConfigFlow, domain=DOMAIN):
    VERSION = 2
    _auto_load_offered = False
    _auto_load_choice: bool | None = None

    def _card_policy(self) -> bool | None:
        """Read completed entries or a choice currently being persisted by HA."""
        pending = self.hass.data.setdefault(_PENDING_CARD_POLICY, {})
        active = {flow["flow_id"] for flow in self.hass.config_entries.flow.async_progress_by_handler(DOMAIN)}
        for flow_id in list(pending):
            if flow_id not in active:
                pending.pop(flow_id)
        entries = self._async_current_entries()
        if entries:
            return inherits_auto_card_loading(entries)
        if pending:
            return all(pending.values())
        return None

    def _card_policy_conflicts(self, policy: bool | None) -> bool:
        """A previously displayed checkbox choice must never silently change."""
        return (self._auto_load_choice is not None
                and policy is not None and policy != self._auto_load_choice)

    def _overlapping_base(self, base: str) -> bool:
        return any(bases_overlap(base, entry.data.get(CONF_BASE_TOPIC))
                   for entry in self._async_current_entries())

    async def async_step_user(self, user_input=None):
        errors: dict[str, str] = {}
        if user_input is not None:
            base = user_input[CONF_BASE_TOPIC]
            self._auto_load_choice = (
                user_input.get(CONF_AUTO_LOAD_CARD) is True if self._auto_load_offered else None
            )
            if self._card_policy_conflicts(self._card_policy()):
                return self.async_abort(reason="card_loading_policy_changed")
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
        fields = {
            vol.Required(CONF_BASE_TOPIC, default=DEFAULT_BASE_TOPIC): str,
            vol.Optional(CONF_FRIENDLY_NAME, default=""): str,
        }
        self._auto_load_offered = supports_auto_card_loading() and self._card_policy() is None
        if self._auto_load_offered:
            fields[vol.Optional(CONF_AUTO_LOAD_CARD, default=False)] = bool
        schema = vol.Schema(fields)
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
                if (record and old_record and record.model_id == old_record.model_id
                        and record.profile_id == old_record.profile_id
                        and record.contract_revision == old_record.contract_revision
                        and record.profile_fingerprint == old_record.profile_fingerprint):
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

    async def async_step_provenance(self, user_input=None):
        if user_input is not None:
            original = self._provenance_record
            if not await mqtt.async_wait_for_mqtt_client(self.hass):
                return self.async_abort(reason="device_not_found")
            directory = await self._discover(original.identity.base_topic)
            record = directory.resolve_ieee(original.identity.ieee_address)
            if (record is None or record.model_id != original.model_id
                    or record.profile_id != original.profile_id
                    or record.contract_revision != original.contract_revision
                    or record.profile_fingerprint != original.profile_fingerprint):
                return self.async_abort(reason="device_not_found")
            return await self._create_device(record,
                confirmed_policy=user_input.get(CONF_STATIC_REPORT_POLICY) is True)
        return self.async_show_form(step_id="provenance",
            data_schema=vol.Schema({vol.Optional(CONF_STATIC_REPORT_POLICY, default=False): bool}))

    async def async_step_readonly(self, user_input=None):
        """Explicit acknowledgement; this never opts in to writes."""
        if user_input is not None:
            if user_input.get("confirm_readonly") is not True:
                return self.async_abort(reason="readonly_declined")
            original = self._readonly_record
            if not await mqtt.async_wait_for_mqtt_client(self.hass):
                return self.async_abort(reason="device_not_found")
            directory = await self._discover(original.identity.base_topic)
            record = directory.resolve_ieee(original.identity.ieee_address)
            if (record is None or record.model_id != original.model_id
                    or record.profile_id != original.profile_id
                    or record.contract_revision != original.contract_revision
                    or record.profile_fingerprint != original.profile_fingerprint
                    or not MODELS[record.model_id].readonly):
                return self.async_abort(reason="device_not_found")
            return await self._create_device(record, confirmed_readonly=True)
        return self.async_show_form(step_id="readonly",
            data_schema=vol.Schema({vol.Required("confirm_readonly", default=False): bool}))

    async def async_step_reconfigure(self, user_input=None):
        entry = self._get_reconfigure_entry()
        definition = MODELS.get(entry.data.get(CONF_MODEL))
        if not definition or not definition.direct_report_keys:
            return self.async_abort(reason="reconfigure_not_supported")
        if user_input is not None:
            return self.async_update_reload_and_abort(entry, data_updates={
                CONF_STATIC_REPORT_POLICY: user_input.get(CONF_STATIC_REPORT_POLICY) is True,
            })
        return self.async_show_form(step_id="reconfigure",
            data_schema=vol.Schema({vol.Optional(CONF_STATIC_REPORT_POLICY,
                default=entry.data.get(CONF_STATIC_REPORT_POLICY) is True): bool}))

    async def _create_device(self, record: DeviceRecord, *, confirmed_policy=None, confirmed_readonly=False):
        identity = record.identity
        if self._duplicate_identity(identity):
            return self.async_abort(reason="already_configured")
        if self._overlapping_base(identity.base_topic):
            return self.async_abort(reason="overlapping_base")
        if MODELS[record.model_id].readonly and not confirmed_readonly:
            self._readonly_record = record
            return await self.async_step_readonly()
        if MODELS[record.model_id].direct_report_keys and confirmed_policy is None:
            self._provenance_record = record
            return await self.async_step_provenance()
        await self.async_set_unique_id(identity.key)
        self._abort_if_unique_id_configured()
        if self._duplicate_identity(identity):
            return self.async_abort(reason="already_configured")
        if self._overlapping_base(identity.base_topic):
            return self.async_abort(reason="overlapping_base")
        policy = self._card_policy()
        if self._card_policy_conflicts(policy):
            return self.async_abort(reason="card_loading_policy_changed")
        auto_load = supports_auto_card_loading() and (
            policy if policy is not None else self._auto_load_choice is True
        )
        # HA persists the CREATE_ENTRY result after this method returns. Keep
        # the policy of an in-progress final result until persistence/abort so
        # another overlapping first flow cannot commit a conflicting choice.
        if not self._async_current_entries():
            self.hass.data.setdefault(_PENDING_CARD_POLICY, {})[self.flow_id] = auto_load
        return self.async_create_entry(
            title=f"{record.friendly_name} schedule",
            data={CONF_BASE_TOPIC: identity.base_topic, CONF_FRIENDLY_NAME: record.friendly_name,
                  CONF_IEEE_ADDRESS: identity.ieee_address, CONF_MODEL: record.model_id,
                  CONF_AUTO_LOAD_CARD: auto_load,
                  **({"profile_id": record.profile_id, "contract_revision": record.contract_revision}
                     if record.profile_id else {}),
                  **({"profile_fingerprint": record.profile_fingerprint}
                     if record.profile_fingerprint is not None else {}),
                  **({"confirm_readonly": True} if MODELS[record.model_id].readonly else {}),
                  **({CONF_STATIC_REPORT_POLICY: confirmed_policy is True}
                     if MODELS[record.model_id].direct_report_keys else {})},
        )

    async def _discover(self, base: str) -> DeviceDirectory:
        """Observe one bridge/device list; no MQTT commands or guessed topics."""
        future = asyncio.get_running_loop().create_future()

        @callback
        def on_devices(message):
            try:
                payload = bounded_observation_json(message.payload, limit=16 * 1024 * 1024, max_nodes=500000)
            except (TypeError, ValueError, RecursionError):
                if not future.done():
                    future.set_result([])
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
