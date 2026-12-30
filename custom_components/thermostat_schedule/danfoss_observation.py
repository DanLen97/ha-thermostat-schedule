"""Decode Danfoss Ally MQTT schedule observations only.

The pinned device converter and generic weekly schedule converter produce two
views of a response. Require both views to agree, but never treat matching
cached state as a physical read or device acknowledgement.
"""
from __future__ import annotations

from collections.abc import Mapping
from copy import deepcopy
from decimal import Decimal
from math import isfinite
import re

from .observation import ObservationSnapshot
from .schedule import DAYS

DAY_KEYS = {f"schedule_{day}": day for day in DAYS}
RAW_MODELS = frozenset({"eTRV0100", "eTRV0101", "eTRV0103"})
_TOKEN = re.compile(r"([0-9]{2}):([0-9]{2})/([0-9]+(?:\.[0-9]{1,2})?)")


def _event(minute: object, temperature: object, previous: int) -> dict:
    if type(minute) is not int or not 0 <= minute < 1440 or minute <= previous:
        raise ValueError("Invalid minute")
    if (type(temperature) not in (int, float)
            or not 5 <= temperature <= 35 or not isfinite(temperature)
            or Decimal(str(temperature)) % Decimal("0.01")):
        raise ValueError("Invalid temperature")
    return {"start_minute": minute, "temperature": float(temperature)}


def _text_events(text: object) -> list[dict]:
    if not isinstance(text, str):
        raise ValueError("Invalid schedule text")
    if text == "":
        return []
    tokens = text.split(" ")
    if not 1 <= len(tokens) <= 6:
        raise ValueError("Invalid record count")
    result = []
    previous = -1
    for token in tokens:
        match = _TOKEN.fullmatch(token)
        if not match or int(match[1]) > 23 or int(match[2]) > 59:
            raise ValueError("Invalid schedule token")
        event = _event(int(match[1]) * 60 + int(match[2]), float(match[3]), previous)
        result.append(event)
        previous = event["start_minute"]
    return result


def _structured_events(raw: object) -> list[dict]:
    if not isinstance(raw, list) or len(raw) > 6:
        raise ValueError("Invalid structured transition list")
    result = []
    previous = -1
    for item in raw:
        if not isinstance(item, dict) or set(item) != {"time", "heating_setpoint"}:
            raise ValueError("Non-heating or malformed transition")
        event = _event(item["time"], item["heating_setpoint"], previous)
        result.append(event)
        previous = event["start_minute"]
    return result


def clock_invalid_snapshot() -> ObservationSnapshot:
    """Historical fault: a passive cached report cannot prove program recovery."""
    return ObservationSnapshot(dict.fromkeys(DAYS),
        {"kind": "days", "status": "invalid", "days": {}, "reason": "clock_invalid"})


class DanfossObservationCodec:
    """Strict single-day paired reports; display-only, without MQTT operations."""

    model = "Danfoss 014G2461"

    @property
    def capabilities(self) -> dict[str, int | float]:
        return {"min_temperature": 5, "max_temperature": 35, "temperature_step": 0.01,
                "time_step": 1, "max_segments": 6}

    @classmethod
    def matches_metadata(cls, item: Mapping[str, object]) -> bool:
        definition = item.get("definition")
        raw_model = item.get("model_id")
        if (not isinstance(raw_model, str) or raw_model not in RAW_MODELS
                or not isinstance(definition, Mapping)
                or definition.get("source") != "native"
                or definition.get("model") != "014G2461"):
            return False
        exposes = definition.get("exposes")
        if not isinstance(exposes, list):
            return False
        for key in DAY_KEYS:
            entries = [entry for entry in exposes if isinstance(entry, Mapping)
                       and entry.get("property") == key]
            if (len(entries) != 1 or entries[0].get("type") != "text"
                    or type(entries[0].get("access")) is not int
                    or entries[0]["access"] != 7):
                return False
        return True

    def observe(self, payload: dict, previous: ObservationSnapshot, *,
                retained: bool) -> ObservationSnapshot | None:
        if previous.observation and previous.observation.get("reason") == "clock_invalid":
            return clock_invalid_snapshot()
        status_code = payload.get("system_status_code")
        if isinstance(status_code, str) and "invalid_clock_information" in status_code.split(","):
            # E10 may accompany program loss after power or firmware events.
            # It is not proof of empty storage; discard cached observations.
            return clock_invalid_snapshot()
        native = set(DAY_KEYS).intersection(payload)
        if not native and "weekly_schedule" not in payload:
            return None
        generic = payload.get("weekly_schedule")
        named_days = {DAY_KEYS[key] for key in native}
        if isinstance(generic, dict) and isinstance(generic.get("days"), list):
            named_days.update(day for day in generic["days"] if isinstance(day, str) and day in DAYS)
        week = deepcopy(previous.week_schedule)
        details = deepcopy((previous.observation or {}).get("days", {}))
        try:
            if len(native) != 1 or not isinstance(generic, dict) or set(generic) != {"days", "transitions"}:
                raise ValueError("Incomplete or ambiguous paired report")
            key = next(iter(native))
            day = DAY_KEYS[key]
            if generic["days"] != [day]:
                raise ValueError("Mismatched or non-single day")
            events = _text_events(payload[key])
            if events != _structured_events(generic["transitions"]):
                raise ValueError("Disagreeing paired report")
        except ValueError:
            status = "invalid"
            for day in named_days or DAYS:
                week[day] = None
                details[day] = {"status": status, "prefix_unknown": True, "events": []}
        else:
            status = "cached" if events else "empty"
            prefix_unknown = not events or events[0]["start_minute"] != 0
            week[day] = None if prefix_unknown else deepcopy(events)
            details[day] = {"status": status, "prefix_unknown": prefix_unknown, "events": events}
        # Retained and non-retained payloads may both contain converter/cache
        # replay; deliberately never promote either to fresh observed storage.
        return ObservationSnapshot(week_schedule=week,
                                   observation={"kind": "days", "status": status, "days": details})
