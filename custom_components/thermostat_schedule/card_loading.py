"""Opt-in policy for loading the bundled card as a frontend module."""
from __future__ import annotations

from dataclasses import dataclass, field
import hashlib
import logging
from pathlib import Path
from typing import TYPE_CHECKING
from uuid import uuid4

from homeassistant import const as ha_const
from homeassistant.components import frontend
from homeassistant.components.http import StaticPathConfig
from homeassistant.core import HomeAssistant, callback
from homeassistant.util.hass_dict import HassKey
from packaging.version import InvalidVersion, Version

from .const import CARD_URL, CONF_AUTO_LOAD_CARD, DOMAIN

if TYPE_CHECKING:
    from collections.abc import Sequence
    from homeassistant.config_entries import ConfigEntry

_LOGGER = logging.getLogger(__name__)

# Frontend 20261028.4 (shipped by Core 2026.11.0) is the first verified
# stable release to load extra modules after the scoped registry polyfill.
_MINIMUM = Version("2026.11.0")


def supports_auto_card_loading() -> bool:
    """Only enable automatic loading on verified stable release versions."""
    try:
        version = Version(ha_const.__version__)
    except InvalidVersion:
        return False
    return version >= _MINIMUM and not version.is_prerelease and not version.is_devrelease


def inherits_auto_card_loading(entries: Sequence[ConfigEntry]) -> bool:
    """Only a unanimous, explicit existing integration policy can be inherited."""
    return bool(entries) and all(
        entry.data.get(CONF_AUTO_LOAD_CARD) is True for entry in entries
    )


def _bundle_digest(path: Path) -> str:
    """Hash the installed bundle in an executor, not in the HA event loop."""
    return hashlib.sha256(path.read_bytes()).hexdigest()


@dataclass
class CardFrontend:
    """Track only our runtime module registration, never Lovelace resource storage."""

    url: str | None = None
    entries: set[str] = field(default_factory=set)
    registered: bool = False
    cleanup_pending: bool = False

    @callback
    def enforce_policy(self, hass: HomeAssistant) -> bool:
        """Fail closed if any existing configuration is manual or ambiguous."""
        eligible = (
            self.url is not None and supports_auto_card_loading()
            and not hass.config.safe_mode and not hass.config.recovery_mode
            and inherits_auto_card_loading(hass.config_entries.async_entries(DOMAIN))
        )
        if not eligible:
            self.entries.clear()
            self._remove_module(hass)
        return eligible

    @callback
    def add_entry(self, hass: HomeAssistant, entry: ConfigEntry) -> None:
        """Register once when the first opted-in entry is successfully loaded."""
        if not self.enforce_policy(hass) or self.url is None or entry.data.get(CONF_AUTO_LOAD_CARD) is not True:
            return
        self.entries.add(entry.entry_id)
        if self.registered:
            return
        # The public frontend API mutates its URL set before notifying clients;
        # an exception may leave the URL registered. Resolve any prior failed
        # removal before re-adding this runtime-owned URL.
        if self.cleanup_pending and not self._remove_module(hass):
            return
        self.cleanup_pending = True
        try:
            frontend.add_extra_js_url(hass, self.url)
        except Exception:
            if self._remove_module(hass):
                _LOGGER.warning(
                    "Automatic thermostat schedule card loading failed; reload the integration or restart Home Assistant, "
                    "then refresh the browser and check the card. Do not register a manual dashboard resource while "
                    "automatic loading is enabled.", exc_info=True,
                )
            else:
                _LOGGER.warning(
                    "Automatic thermostat schedule card loading failed and cleanup is uncertain; restart Home Assistant first, "
                    "then refresh the browser and check the card. Do not register a manual dashboard resource while "
                    "automatic loading is enabled.", exc_info=True,
                )
        else:
            self.registered = True
            self.cleanup_pending = False

    @callback
    def remove_entry(self, hass: HomeAssistant, entry: ConfigEntry) -> None:
        """Release our runtime module only after the last opted-in entry unloads."""
        self.entries.discard(entry.entry_id)
        if not self.entries:
            self._remove_module(hass)

    @callback
    def _remove_module(self, hass: HomeAssistant) -> bool:
        """Release only our reserved URL, retaining uncertainty on failure."""
        if (not self.registered and not self.cleanup_pending) or self.url is None:
            return True
        self.registered = False
        self.cleanup_pending = True
        try:
            frontend.remove_extra_js_url(hass, self.url)
        except Exception:
            _LOGGER.warning(
                "Could not stop loading thermostat schedule card automatically; restart Home Assistant first, then refresh "
                "the browser and check the card. Do not register a manual dashboard resource while automatic loading "
                "is enabled.", exc_info=True,
            )
            # The removal may have failed before or after altering the set.
            # Retry only on a later relevant lifecycle event.
            return False
        self.cleanup_pending = False
        return True


DATA_CARD_FRONTEND: HassKey[CardFrontend] = HassKey(f"{DOMAIN}_card_frontend")


async def async_setup_card_frontend(hass: HomeAssistant) -> None:
    """Serve the bundled asset once, independent of automatic loading preference."""
    card = CardFrontend()
    hass.data[DATA_CARD_FRONTEND] = card
    path = Path(__file__).parent / "frontend" / "thermostat-schedule-card.js"
    try:
        version = await hass.async_add_executor_job(_bundle_digest, path)
        await hass.http.async_register_static_paths([StaticPathConfig(CARD_URL, str(path), False)])
    except Exception:
        _LOGGER.warning(
            "Thermostat schedule card bundle is unavailable; check the integration installation and restart Home Assistant, "
            "then refresh the browser and check the card. If automatic loading was selected, do not register a manual "
            "dashboard resource while automatic loading is enabled.", exc_info=True,
        )
        return
    # HA's global URL set does not track ownership. A runtime-specific suffix
    # keeps our URL distinct from pre-existing user-managed resource URLs,
    # including versioned URLs. The content hash still invalidates old bundles.
    card.url = f"{CARD_URL}?auto={version}-{uuid4().hex}"
