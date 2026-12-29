"""Preserve registered dashboards/devices when upgrading legacy IEEE-only IDs."""
from __future__ import annotations

import logging

from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.helpers import device_registry as dr, entity_registry as er

from .const import DOMAIN, CONF_BASE_TOPIC, CONF_IEEE_ADDRESS, CONF_MODEL, DEFAULT_MODEL
from .identity import DeviceIdentity

_LOGGER = logging.getLogger(__name__)


async def async_migrate_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Update old entry and registry keys in place, never merge conflicting records."""
    if entry.version == 2:
        return True
    if entry.version != 1:
        return False

    try:
        identity = DeviceIdentity(entry.data[CONF_BASE_TOPIC], entry.data[CONF_IEEE_ADDRESS])
    except (KeyError, ValueError):
        _LOGGER.error("Cannot migrate invalid thermostat identity")
        return False

    legacy_key, key = identity.ieee_address, identity.key
    if any(other.entry_id != entry.entry_id and (
            other.unique_id == key or identity.matches(
                other.data.get(CONF_BASE_TOPIC), other.data.get(CONF_IEEE_ADDRESS)))
           for other in hass.config_entries.async_entries(DOMAIN)):
        _LOGGER.error("Cannot migrate a duplicate thermostat identity")
        return False

    entities = er.async_get(hass)
    legacy_entity_id = entities.async_get_entity_id("sensor", DOMAIN, f"{legacy_key}_native_schedule")
    new_entity_id = entities.async_get_entity_id("sensor", DOMAIN, f"{key}_native_schedule")
    legacy_entity = entities.async_get(legacy_entity_id) if legacy_entity_id else None
    new_entity = entities.async_get(new_entity_id) if new_entity_id else None
    if ((legacy_entity and legacy_entity.config_entry_id != entry.entry_id)
            or (new_entity and new_entity.config_entry_id != entry.entry_id)
            or (legacy_entity and new_entity and legacy_entity.id != new_entity.id)):
        _LOGGER.error("Cannot migrate ambiguous schedule entity registry identities")
        return False

    devices = dr.async_get(hass)
    legacy_identifier, identifier = (DOMAIN, legacy_key), (DOMAIN, key)
    legacy_device = devices.async_get_device(identifiers={legacy_identifier})
    new_device = devices.async_get_device(identifiers={identifier})
    if ((legacy_device and legacy_device.config_entries != {entry.entry_id})
            or (new_device and entry.entry_id not in new_device.config_entries)
            or (legacy_device and new_device and legacy_device.id != new_device.id)
            or (legacy_entity and legacy_device and legacy_entity.device_id != legacy_device.id)):
        _LOGGER.error("Cannot migrate ambiguous thermostat device registry identities")
        return False

    # All checks are complete before modifying anything. These registry
    # updates retain the original HA entity/device IDs, names, and options.
    if legacy_device:
        devices.async_update_device(legacy_device.id,
            new_identifiers=(legacy_device.identifiers - {legacy_identifier}) | {identifier})
    if legacy_entity:
        entities.async_update_entity(legacy_entity.entity_id, new_unique_id=f"{key}_native_schedule")
    hass.config_entries.async_update_entry(entry, unique_id=key, version=2, data={
        **entry.data,
        CONF_IEEE_ADDRESS: identity.ieee_address,
        CONF_MODEL: entry.data.get(CONF_MODEL, DEFAULT_MODEL),
    })
    return True
