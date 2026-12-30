"""Shared passive observation snapshot and version validation.

No adapter/encoder or MQTT operation is provided by this interface.
"""
from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Protocol

from .schedule import DAYS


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
