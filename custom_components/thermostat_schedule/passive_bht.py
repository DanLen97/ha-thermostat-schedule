"""Passive exact BHT-002/BHT-006 composite report, ZHC 26.139.0.

DP101 is not a schedule on _TZE284_ye5jkfsb; exclude even where the
old converter incorrectly advertises it. No encoder or MQTT I/O.
"""
from __future__ import annotations

from collections.abc import Mapping
from copy import deepcopy
from math import isfinite

from .observation import ObservationSnapshot
from .schedule import DAYS

_MANUFACTURERS = frozenset({
    "_TZE200_aoclfnxz", "_TZE200_ztvwu4nk", "_TZE204_5toc8efa", "_TZE200_5toc8efa",
    "_TZE200_ye5jkfsb", "_TZE204_aoclfnxz", "_TZE200_u9bfwha0", "_TZE204_u9bfwha0",
})
_GROUPS = {"weekdays": DAYS[:5], "saturday": ("saturday",), "sunday": ("sunday",)}
_FIELDS = {f"{group}_p{index}_{part}": part for group in _GROUPS
           for index in range(1, 5) for part in ("hour", "minute", "temperature")}
_LIMITS = {"hour": (0, 23), "minute": (0, 59), "temperature": (5, 35)}


def _numeric_equal(value, expected):
    return type(value) in (int, float) and value == expected


def _decode_program(raw):
    """All 36 visible fields required; no cache merge, fake defaults or sorting."""
    if not isinstance(raw, Mapping) or set(raw) != set(_FIELDS):
        raise ValueError("Incomplete reported program")
    groups = {}
    for group in _GROUPS:
        events = []
        previous_start = -1
        for index in range(1, 5):
            prefix = f"{group}_p{index}_"
            hour, minute, temperature = (raw[prefix + part] for part in ("hour", "minute", "temperature"))
            if (type(hour) is not int or not 0 <= hour < 24 or type(minute) is not int or not 0 <= minute < 60
                    or type(temperature) not in (int, float) or not 5 <= temperature <= 35
                    or not isfinite(temperature) or temperature * 2 % 1):
                raise ValueError("Invalid exact slot")
            start = hour * 60 + minute
            if start <= previous_start:
                raise ValueError("Unknown duplicate or unsorted transition")
            events.append({"start_minute": start, "temperature": temperature})
            previous_start = start
        groups[group] = events
    return groups


class BhtObservationCodec:
    """Expose exact visible program slots, without asserting a physical schedule."""

    model = "Moes BHT-002 / BHT-006"
    capabilities = {"min_temperature": 5, "max_temperature": 35, "temperature_step": 0.5,
                    "time_step": 1, "min_segments": 4, "max_segments": 4}

    @classmethod
    def matches_metadata(cls, item: Mapping[str, object]) -> bool:
        definition = item.get("definition")
        if (item.get("model_id") != "TS0601" or not isinstance(definition, Mapping)
                or definition.get("source") != "native"):
            return False
        maker, model = item.get("manufacturer"), definition.get("model")
        if not isinstance(maker, str) or not isinstance(model, str):
            return False
        if not ((model == "BHT-002" and maker in _MANUFACTURERS)
                or (model == "BHT-002/BHT-006" and maker == "_TZE204_aoclfnxz")):
            return False
        exposes = definition.get("exposes")
        if not isinstance(exposes, list):
            return False
        matches = [item for item in exposes if isinstance(item, Mapping) and item.get("property") == "program"]
        if len(matches) != 1:
            return False
        program = matches[0]
        if program.get("type") != "composite" or type(program.get("access")) is not int or program["access"] != 3:
            return False
        features = program.get("features")
        if not isinstance(features, list) or len(features) != len(_FIELDS):
            return False
        seen = set()
        for feature in features:
            if not isinstance(feature, Mapping):
                return False
            key = feature.get("property")
            if (not isinstance(key, str) or key not in _FIELDS or key in seen or feature.get("type") != "numeric"
                    or type(feature.get("access")) is not int or feature["access"] != 3):
                return False
            part = _FIELDS[key]
            lo, hi = _LIMITS[part]
            if (not _numeric_equal(feature.get("value_min"), lo) or not _numeric_equal(feature.get("value_max"), hi)
                    or (part == "temperature" and not _numeric_equal(feature.get("value_step"), 0.5))):
                return False
            seen.add(key)
        return seen == set(_FIELDS)

    def observe(self, payload: dict, previous: ObservationSnapshot, *, retained: bool) -> ObservationSnapshot | None:
        if "program" not in payload:
            return None
        try:
            visible = _decode_program(payload["program"])
            status = "cached"
        except ValueError:
            visible, status = {}, "invalid"
        groups = {}
        week = dict.fromkeys(DAYS)
        for group, days in _GROUPS.items():
            events = visible.get(group, [])
            # Native before-first-start semantics are unverified. Show
            # explicit events but never fill an unreported midnight prefix.
            prefix_unknown = not events or events[0]["start_minute"] != 0
            groups[group] = {"days": list(days), "status": status, "events": events,
                             "prefix_unknown": prefix_unknown}
            if not prefix_unknown:
                for day in days:
                    week[day] = deepcopy(events)
        return ObservationSnapshot(week, {"kind": "groups", "status": status, "groups": groups})
