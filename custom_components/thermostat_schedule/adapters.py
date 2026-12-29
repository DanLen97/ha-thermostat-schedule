"""Model registry for exact Zigbee2MQTT definition IDs and schedule adapters."""
from __future__ import annotations

from dataclasses import dataclass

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
