"""Read-only visible Gen2 MQTT fields, never a bank-attributed native week."""
from __future__ import annotations

from collections.abc import Mapping
import re

from .observation import ObservationSnapshot
from .schedule import DAYS

RAW_MODELS = frozenset({"TRV-ZBT", "TRV-ZBL"})
_GROUPS = frozenset({"1", "2", "3"})
_DAY_KEYS = {f"weekly_schedule_{day}": day for day in DAYS}
_TOKEN = re.compile(r"([0-9]{2}):([0-9]{2})/([0-9]{1,2}(?:\.[0-9]{1,2})?)")


def _events(raw: object) -> list[dict]:
    if not isinstance(raw, str):
        raise ValueError("Invalid reported Gen2 value")
    tokens = raw.split(" ")
    if not 1 <= len(tokens) <= 12:
        raise ValueError("Invalid reported Gen2 cardinality")
    result = []
    previous = -1
    for token in tokens:
        match = _TOKEN.fullmatch(token)
        if not match:
            raise ValueError("Invalid reported Gen2 token")
        hour, minute, temperature = int(match[1]), int(match[2]), float(match[3])
        start = hour * 60 + minute
        if hour > 23 or minute > 59 or start <= previous or not 5 <= temperature <= 30:
            raise ValueError("Invalid reported Gen2 time or temperature")
        result.append({"start_minute": start, "temperature": temperature})
        previous = start
    return result


class Gen2ObservationCodec:
    """Expose visible text per MQTT packet, without trusting bank association."""

    model = "SONOFF Gen2"
    capabilities = {"min_temperature": 5, "max_temperature": 30, "temperature_step": .01,
                    "time_step": 1, "max_segments": 12}

    @classmethod
    def matches_metadata(cls, item: Mapping[str, object]) -> bool:
        raw = item.get("model_id")
        definition = item.get("definition")
        if (not isinstance(raw, str) or raw not in RAW_MODELS
                or not isinstance(definition, Mapping) or definition.get("source") != "native"
                or definition.get("model") != raw):
            return False
        exposes = definition.get("exposes")
        if not isinstance(exposes, list):
            return False
        for key in ("schedule_group_to_edit", "schedule_active_group", *_DAY_KEYS):
            matches = [expose for expose in exposes if isinstance(expose, Mapping)
                       and expose.get("property") == key]
            if len(matches) != 1 or type(matches[0].get("access")) is not int or matches[0]["access"] != 7:
                return False
            if key in _DAY_KEYS:
                if matches[0].get("type") != "text":
                    return False
            else:
                values = matches[0].get("values")
                if (matches[0].get("type") != "enum" or not isinstance(values, list)
                        or len(values) != 3 or not all(isinstance(value, str) for value in values)
                        or set(values) != _GROUPS):
                    return False
        return True

    def observe(self, payload: dict, previous: ObservationSnapshot, *, retained: bool) -> ObservationSnapshot | None:
        present = _DAY_KEYS.keys() & payload.keys()
        if not present and not {"schedule_group_to_edit", "schedule_active_group"}.intersection(payload):
            return None
        hint = payload.get("schedule_group_to_edit")
        valid_hint = hint if isinstance(hint, str) and hint in _GROUPS else None
        days = {}
        # The default MQTT cache can merge day strings from other banks.
        # Do not merge prior packets, infer bank from active group, or build
        # week_schedule. Every visible event is explicitly unverified.
        for key in _DAY_KEYS:
            if key not in present:
                continue
            try:
                events = _events(payload[key])
                status = "cached"
            except ValueError:
                events, status = [], "invalid"
            days[_DAY_KEYS[key]] = {"status": status, "events": events,
                                    "prefix_unknown": bool(events and events[0]["start_minute"] != 0)}
        return ObservationSnapshot(dict.fromkeys(DAYS), {
            "kind": "bank_unverified", "status": "unverified",
            "bank_hint": valid_hint, "days": days,
        })
