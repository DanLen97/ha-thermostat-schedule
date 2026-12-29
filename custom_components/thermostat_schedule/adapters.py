"""Model registry for exact Zigbee2MQTT definition IDs and schedule adapters."""
from __future__ import annotations

from dataclasses import dataclass
import re

from .schedule import ScheduleAdapter, SonoffAdapter
from .silvercrest import SilvercrestAdapter


@dataclass(frozen=True)
class ModelDefinition:
    manufacturer: str
    adapter: type[ScheduleAdapter]


MODELS: dict[str, ModelDefinition] = {
    "TRVZB": ModelDefinition("SONOFF", SonoffAdapter),
    "368308_2010": ModelDefinition("Lidl", SilvercrestAdapter),
}


def supported_device(device: object) -> tuple[str, str] | None:
    """Return canonical IEEE identity and exact supported definition model."""
    if not isinstance(device, dict):
        return None
    definition = device.get("definition")
    ieee = device.get("ieee_address")
    if not isinstance(definition, dict) or not isinstance(ieee, str):
        return None
    model = definition.get("model")
    if (not isinstance(model, str) or model not in MODELS
            or not re.fullmatch(r"0x[0-9a-fA-F]{16}", ieee)):
        return None
    return ieee.lower(), model


def device_ieee(device: dict) -> str | None:
    """Canonical identity for duplicate and substitution checks."""
    ieee = device.get("ieee_address")
    return ieee.lower() if isinstance(ieee, str) else None
