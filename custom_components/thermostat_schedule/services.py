"""Authenticated native schedule save service."""
from __future__ import annotations

import voluptuous as vol
from homeassistant.auth.permissions.const import POLICY_CONTROL
from homeassistant.core import HomeAssistant, ServiceCall, callback
from homeassistant.exceptions import ServiceValidationError, Unauthorized, UnknownUser
from homeassistant.helpers import config_validation as cv

from .const import DOMAIN
from .schedule import DAYS
from .scope import SCOPE_ID

SAVE_DAY_SCHEMA = vol.Schema({
    vol.Required("entity_id"): cv.entity_id,
    vol.Required("expected_device_identity"): vol.All(str, vol.Match(r"[0-9a-f]{64}\Z")),
    vol.Required("day"): vol.In(DAYS),
    vol.Required("segments"): list,
    vol.Required("expected"): list,
    vol.Optional("expected_copy_sources", default=list): vol.All(list, vol.Length(max=6), [{
        vol.Required("day"): vol.In(DAYS),
        vol.Required("expected"): list,
    }]),
    vol.Required("request_id"): vol.All(str, vol.Length(min=1, max=128)),
})
SAVE_SCOPE_SCHEMA = vol.Schema({
    vol.Required("entity_id"): cv.entity_id,
    vol.Required("expected_device_identity"): vol.All(str, vol.Match(r"[0-9a-f]{64}\Z")),
    vol.Required("scope_id"): vol.In((SCOPE_ID,)),
    vol.Required("expected_scope_epoch"): vol.All(str, vol.Match(r"[0-9a-f]{64}\Z")),
    vol.Required("expected"): dict,
    vol.Required("desired"): dict,
    vol.Required("request_id"): vol.All(str, vol.Length(min=1, max=128)),
})


@callback
def async_setup_services(hass: HomeAssistant) -> None:
    """Register once and address the exact loaded schedule sensor."""
    sensors = hass.data.setdefault(DOMAIN, set())

    async def authorized_sensor(call: ServiceCall):
        entity_id = call.data["entity_id"]
        if not call.context.user_id:
            raise Unauthorized(context=call.context, entity_id=entity_id)
        user = await hass.auth.async_get_user(call.context.user_id)
        if user is None:
            raise UnknownUser(context=call.context)
        if not user.is_active or not user.permissions.check_entity(entity_id, POLICY_CONTROL):
            raise Unauthorized(context=call.context, entity_id=entity_id, permission=POLICY_CONTROL)
        sensor = next((entity for entity in sensors if entity.entity_id == entity_id), None)
        if sensor is None:
            raise ServiceValidationError("Select an available native schedule sensor")
        return sensor

    async def async_save_day(call: ServiceCall) -> None:
        sensor = await authorized_sensor(call)
        await sensor.async_save_day(
            call.data["day"], call.data["segments"], call.data["expected"], call.data["request_id"],
            call.data["expected_device_identity"], call.data["expected_copy_sources"])

    async def async_save_scope(call: ServiceCall) -> None:
        sensor = await authorized_sensor(call)
        await sensor.async_save_scope(
            call.data["scope_id"], call.data["expected_scope_epoch"], call.data["expected"],
            call.data["desired"], call.data["request_id"], call.data["expected_device_identity"])

    hass.services.async_register(DOMAIN, "save_day", async_save_day, schema=SAVE_DAY_SCHEMA)
    hass.services.async_register(DOMAIN, "save_scope", async_save_scope, schema=SAVE_SCOPE_SCHEMA)
