"""Native thermostat schedule integration."""
from __future__ import annotations
from typing import TYPE_CHECKING

from homeassistant.helpers import config_validation as cv

from .adapters import MODELS
from .card_loading import DATA_CARD_FRONTEND, async_setup_card_frontend
from .const import DOMAIN, CONF_MODEL, DEFAULT_MODEL, CONF_BASE_TOPIC, CONF_IEEE_ADDRESS, CONF_FRIENDLY_NAME
from .identity import DeviceIdentity, bases_overlap, valid_topic_path
from .services import async_setup_services
from .migration import async_migrate_entry

CONFIG_SCHEMA = cv.config_entry_only_config_schema(DOMAIN)

if TYPE_CHECKING:
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.typing import ConfigType

async def async_setup(hass: HomeAssistant, config: ConfigType) -> bool:
    """Register bundled static resource once, not once per device."""
    async_setup_services(hass)
    await async_setup_card_frontend(hass)
    return True

async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Wait for the configured HA MQTT client before creating the sensor."""
    hass.data[DATA_CARD_FRONTEND].enforce_policy(hass)
    from homeassistant.components import mqtt
    from homeassistant.exceptions import ConfigEntryError, ConfigEntryNotReady
    model = entry.data.get(CONF_MODEL, DEFAULT_MODEL)
    if not isinstance(model, str) or model not in MODELS:
        raise ConfigEntryError("Unsupported Zigbee2MQTT thermostat model")
    if not MODELS[model].matches_config(entry.data):
        raise ConfigEntryError("Thermostat schedule contract is unsupported or unverified")
    try:
        identity = DeviceIdentity(entry.data[CONF_BASE_TOPIC], entry.data[CONF_IEEE_ADDRESS])
        if not valid_topic_path(entry.data[CONF_FRIENDLY_NAME]):
            raise ValueError("Invalid friendly name")
    except (KeyError, ValueError) as exc:
        raise ConfigEntryError("Invalid Zigbee2MQTT thermostat identity") from exc
    if any(other.entry_id != entry.entry_id and identity.matches(
            other.data.get(CONF_BASE_TOPIC), other.data.get(CONF_IEEE_ADDRESS))
           for other in hass.config_entries.async_entries(DOMAIN)):
        raise ConfigEntryError("Duplicate Zigbee2MQTT thermostat identity")
    if any(other.entry_id != entry.entry_id and bases_overlap(identity.base_topic, other.data.get(CONF_BASE_TOPIC))
           for other in hass.config_entries.async_entries(DOMAIN)):
        raise ConfigEntryError("Overlapping Zigbee2MQTT base topics are ambiguous")
    if not await mqtt.async_wait_for_mqtt_client(hass):
        raise ConfigEntryNotReady("Home Assistant MQTT client is unavailable")
    await hass.config_entries.async_forward_entry_setups(entry, ["sensor"])
    # HA's forward helper returns None even when platform setup fails. Require
    # a real loaded schedule sensor before registering any frontend module.
    if any(sensor.registry_entry and sensor.registry_entry.config_entry_id == entry.entry_id
           for sensor in hass.data[DOMAIN]):
        hass.data[DATA_CARD_FRONTEND].add_entry(hass, entry)
    return True

async def async_unload_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    if not await hass.config_entries.async_unload_platforms(entry, ["sensor"]):
        return False
    hass.data[DATA_CARD_FRONTEND].remove_entry(hass, entry)
    return True
