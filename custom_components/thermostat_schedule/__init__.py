"""Native thermostat schedule integration."""
from __future__ import annotations
from pathlib import Path
from typing import TYPE_CHECKING

from homeassistant.helpers import config_validation as cv

from .adapters import MODELS
from .const import CARD_URL, DOMAIN, CONF_MODEL, DEFAULT_MODEL
from .services import async_setup_services

CONFIG_SCHEMA = cv.config_entry_only_config_schema(DOMAIN)

if TYPE_CHECKING:
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.typing import ConfigType

async def async_setup(hass: HomeAssistant, config: ConfigType) -> bool:
    """Register bundled static resource once, not once per device."""
    async_setup_services(hass)
    from homeassistant.components.http import StaticPathConfig
    path = Path(__file__).parent / "frontend" / "thermostat-schedule-card.js"
    if path.is_file():
        await hass.http.async_register_static_paths([StaticPathConfig(CARD_URL, str(path), False)])
    return True

async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Wait for the configured HA MQTT client before creating the sensor."""
    from homeassistant.components import mqtt
    from homeassistant.exceptions import ConfigEntryError, ConfigEntryNotReady
    model = entry.data.get(CONF_MODEL, DEFAULT_MODEL)
    if not isinstance(model, str) or model not in MODELS:
        raise ConfigEntryError("Unsupported Zigbee2MQTT thermostat model")
    if not await mqtt.async_wait_for_mqtt_client(hass):
        raise ConfigEntryNotReady("Home Assistant MQTT client is unavailable")
    await hass.config_entries.async_forward_entry_setups(entry, ["sensor"])
    return True

async def async_unload_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    return await hass.config_entries.async_unload_platforms(entry, ["sensor"])
