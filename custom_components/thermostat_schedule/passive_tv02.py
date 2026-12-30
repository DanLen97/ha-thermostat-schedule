"""Passive TV02-Zigbee native named-day reports (ZHC 26.139.0).

The mode is only a cached reported hint, not proof of the active physical bank.
No setter, read request, padding or reconstruction is provided.
"""
from __future__ import annotations

from collections.abc import Mapping
from copy import deepcopy
import re

from .observation import ObservationSnapshot
from .schedule import DAYS

_BASE_MANUFACTURERS = frozenset("_TZE200_" + suffix for suffix in (
    "sur6q7ko", "hue3yfsn", "e9ba97vf", "husqqvux", "lnbfnyxd",
    "fsow0qsk", "lllliz3p", "mudxchsu", "7yoranx2", "kds0pmmv",
    "py4cm3he", "wsbfwodu", "x9axofse", "lhzapfg9", "k1tumq4t",
))
_ALIASES = {
    "TV01-ZB": "_TZE200_e9ba97vf", "ZTRV-ZX-TV01-MS": "_TZE200_7yoranx2",
    "ZTRV-ZX-TV02": "_TZE200_x9axofse", "HA-08_THERMO": "_TZE200_wsbfwodu",
    "TV06": "_TZE200_py4cm3he", "ETT-8": "_TZE200_lhzapfg9",
}
_MODES = frozenset({"mon_sun", "mon_fri+sat+sun", "separate"})
_DAY_PROPERTIES = {f"schedule_{day}": day for day in DAYS}
_PERIOD = re.compile(r"([0-9]{2}):([0-9]{2})/([0-9]{1,2}(?:\.[0-9])?)")


def _property(exposes, name, kind, access):
    if not isinstance(exposes, list):
        return None
    matches = [item for item in exposes if isinstance(item, Mapping)
               and item.get("property") == name]
    if len(matches) != 1:
        return None
    item = matches[0]
    return item if item.get("type") == kind and type(item.get("access")) is int and item["access"] == access else None


def _enum(expose, expected):
    if expose is None:
        return False
    values = expose.get("values")
    return (isinstance(values, list) and all(type(value) is str for value in values)
            and len(values) == len(expected) and set(values) == set(expected))


def _source_days(mode):
    if mode == "mon_sun":
        return dict.fromkeys(DAYS, "monday")
    if mode == "mon_fri+sat+sun":
        return {day: "monday" if day in DAYS[:5] else day for day in DAYS}
    return {day: day for day in DAYS}


def _day_events(raw):
    """Convert visible end boundaries to starts, with no hidden tail proof."""
    if type(raw) is not str:
        raise ValueError("Invalid reported day")
    parts = raw.split(" ")
    if not 1 <= len(parts) <= 10:
        raise ValueError("Invalid visible period count")
    result = []
    start = 0
    for part in parts:
        match = _PERIOD.fullmatch(part)
        if not match:
            raise ValueError("Invalid period")
        hour, minute = int(match[1]), int(match[2])
        temperature = float(match[3])
        end = hour * 60 + minute
        # The report converter uses tenths of a degree; keep observed
        # non-half-degree values exactly rather than interpreting as writable.
        if (hour > 24 or minute >= 60 or minute % 10 or
                not start < end <= 1440 or not 5 <= temperature <= 30):
            raise ValueError("Invalid reported period boundary or temperature")
        result.append({"start_minute": start, "temperature": temperature})
        start = end
    if start != 1440:
        raise ValueError("Incomplete end-boundary day")
    return result


class Tv02ObservationCodec:
    """Expose named schedule reports and optional reported mode interpretation."""

    model = "Tuya TV02-Zigbee / Moes TV01"
    capabilities = {"min_temperature": 5, "max_temperature": 30, "temperature_step": 0.5,
                    "time_step": 10, "min_segments": 1, "max_segments": 10}

    @classmethod
    def matches_metadata(cls, item: Mapping[str, object]) -> bool:
        definition = item.get("definition")
        if (item.get("model_id") != "TS0601" or not isinstance(definition, Mapping)
                or definition.get("source") != "native"):
            return False
        maker, model = item.get("manufacturer"), definition.get("model")
        if not isinstance(maker, str) or not isinstance(model, str):
            return False
        if not ((model == "TV02-Zigbee" and maker in _BASE_MANUFACTURERS)
                or _ALIASES.get(model) == maker):
            return False
        exposes = definition.get("exposes")
        mode = _property(exposes, "working_day", "enum", 3)
        composite = _property(exposes, "schedule", "composite", 2)
        if not _enum(mode, _MODES) or composite is None:
            return False
        features = composite.get("features")
        return (isinstance(features, list) and len(features) == 2
                and _enum(_property(features, "week_day", "enum", 2), DAYS)
                and _property(features, "schedule", "text", 2) is not None
                and all(_property(exposes, key, "text", 1) is not None for key in _DAY_PROPERTIES))

    def observe(self, payload: dict, previous: ObservationSnapshot, *, retained: bool) -> ObservationSnapshot | None:
        day_fields = _DAY_PROPERTIES.keys() & payload.keys()
        if "working_day" not in payload and not day_fields:
            # The SET-only composite is never a named-day report.
            return None
        old = previous.observation if previous.observation and previous.observation.get("kind") == "days" else None
        old_mode = old.get("mode_hint") if old else None
        mode = old_mode
        details = deepcopy(old["days"]) if old else {}
        if "working_day" in payload:
            mode = payload["working_day"]
            if type(mode) is not str or mode not in _MODES:
                # A contradictory mode makes both mapping and previous day
                # observations unknown. Do not mix in that packet's cached data.
                return ObservationSnapshot(dict.fromkeys(DAYS), {"kind": "days", "status": "invalid", "days": {}})
            if old is not None and mode != old_mode:
                details = {}
                day_fields = set()
        for key in day_fields:
            day = _DAY_PROPERTIES[key]
            try:
                events = _day_events(payload[key])
                status = "cached"
            except ValueError:
                events, status = [], "invalid"
            details[day] = {"status": status, "events": events, "prefix_unknown": False}

        observation = {"kind": "days", "status": "invalid" if any(
            report["status"] == "invalid" for report in details.values()) else "cached", "days": details}
        week = dict.fromkeys(DAYS)
        if mode in _MODES:
            observation["mode_hint"] = mode
            observation["source_days"] = _source_days(mode)
            if mode == "separate":
                # Only reported named days in separate mode have a visible
                # midnight-to-midnight plan. Grouped mode is a hint only;
                # never reconstruct other days from Monday here.
                for day, report in details.items():
                    if report["status"] == "cached":
                        week[day] = deepcopy(report["events"])
        return ObservationSnapshot(week, observation)
