"""Shared passive observation snapshot and version validation.

No adapter/encoder or MQTT operation is provided by this interface.
"""
from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Protocol

from .schedule import DAYS
from .provenance import strict_json_loads


@dataclass(frozen=True)
class ObservationSnapshot:
    """Visible normalized MQTT data, never a current physical schedule proof."""

    week_schedule: dict[str, list[dict] | None]
    observation: dict | None

    @classmethod
    def empty(cls) -> ObservationSnapshot:
        """Represent missing or invalidated observation without invented data."""
        return cls(dict.fromkeys(DAYS), None)


class ObservationCodec(Protocol):
    """Pure parser of passive schedule data from an exact reviewed profile."""

    model: str
    capabilities: dict

    @classmethod
    def matches_metadata(cls, item: Mapping[str, object]) -> bool: ...

    def observe(
        self, payload: dict, previous: ObservationSnapshot, *, retained: bool
    ) -> ObservationSnapshot | None: ...


def matches_observation_version(payload: object, base: str) -> bool:
    """Check only the reviewed bridge contract; do not retain private config."""
    if not isinstance(payload, Mapping):
        return False
    converters = payload.get("zigbee_herdsman_converters")
    config = payload.get("config")
    if not isinstance(converters, Mapping) or not isinstance(config, Mapping):
        return False
    mqtt = config.get("mqtt")
    advanced = config.get("advanced")
    return (
        payload.get("version") == "2.14.4"
        and converters.get("version") == "26.139.0"
        and payload.get("restart_required") is False
        and isinstance(mqtt, Mapping)
        and mqtt.get("base_topic") == base
        and isinstance(advanced, Mapping)
        and advanced.get("output") in ("json", "attribute_and_json")
    )

# Bound untrusted MQTT payload and tree traversal before model parsing.
STATE_LIMIT = 64 * 1024
BRIDGE_LIMIT = 4 * 1024 * 1024


def bounded_observation_json(payload: object, *, limit: int = STATE_LIMIT,
                             max_nodes: int = 10000) -> object:
    """Strictly parse only bounded messages and reject excessively deep trees."""
    if not isinstance(payload, (str, bytes)) or len(payload) > limit:
        raise ValueError("Observation payload too large")
    if isinstance(payload, str) and len(payload.encode("utf-8")) > limit:
        raise ValueError("Observation payload too large")
    result = strict_json_loads(payload)
    pending = [(result, 0)]
    nodes = 0
    while pending:
        item, depth = pending.pop()
        nodes += 1
        if depth > 32 or nodes > max_nodes:
            raise ValueError("Observation payload too complex")
        if isinstance(item, (dict, list)):
            if len(item) + nodes > max_nodes:
                raise ValueError("Observation payload too complex")
            values = item.values() if isinstance(item, dict) else item
            pending.extend((value, depth + 1) for value in values)
            if len(pending) + nodes > max_nodes:
                raise ValueError("Observation payload too complex")
    return result
