"""Passive reported event sequence for Aqara E1, without a write contract.

Reviewed Zigbee2MQTT converter v26.139.0 / 1bd47910,
lib/lumi.ts trv.decodeSchedule, stringifySchedule and validateSchedule.
Only the exposed text is observable: the converter discards native flags and
other bytes. See docs/research/aqara-e1-selected-days-audit.md.
"""
from __future__ import annotations

import re
from collections.abc import Mapping

from .observation import ObservationSnapshot
from .schedule import DAYS


class AqaraE1ObservationCodec:
    """No daily schedule projection: the event semantics are not proven."""

    model = "Aqara E1 SRTS-A01"
    # Reported wire granularity, not a verified writable temperature grid.
    capabilities = {"min_temperature": 5, "max_temperature": 30,
                    "temperature_step": 0.01, "time_step": 1, "max_segments": 4}

    @classmethod
    def matches_metadata(cls, item: Mapping[str, object]) -> bool:
        """Require the pinned native definition, exact Zigbee model and text expose."""
        if (item.get("supported") is not True or item.get("disabled") is not False
                or item.get("interview_state") != "SUCCESSFUL"
                or item.get("interviewing", False) is not False
                or item.get("interview_completed", True) is not True
                or item.get("model_id") != "lumi.airrtc.agl001"):
            return False
        name = item.get("friendly_name")
        if (not isinstance(name, str) or not name or name.strip() != name
                or any(c in name for c in "/+#") or any(ord(c) < 32 or ord(c) == 127 for c in name)):
            return False
        definition = item.get("definition")
        if (not isinstance(definition, Mapping) or definition.get("model") != "SRTS-A01"
                or definition.get("source") != "native"):
            return False
        exposes = definition.get("exposes")
        if not isinstance(exposes, list):
            return False
        matches = [expose for expose in exposes if isinstance(expose, Mapping)
                   and expose.get("property") == "schedule_settings"]
        return (len(matches) == 1 and matches[0].get("type") == "text"
                and type(matches[0].get("access")) is int and matches[0]["access"] == 7)

    def observe(self, payload: dict, previous: ObservationSnapshot, *, retained: bool) -> ObservationSnapshot | None:
        # Both retained and live messages are cached/unverified observations:
        # a non-retained state publication can also contain converter/cache data.
        if "schedule_settings" not in payload:
            return None
        raw = payload["schedule_settings"]
        if not isinstance(raw, str) or raw.count("|") != 4:
            return self._invalid()
        membership, *records = raw.split("|")
        tokens = membership.split(",") if membership else []
        days = [day for day in DAYS if day[:3] in tokens]
        if [day[:3] for day in days] != tokens:
            return self._invalid()
        events = []
        previous_minute = None
        day_offset = 0
        elapsed = 0
        for record in records:
            match = re.fullmatch(r"([0-9]{1,2}):([0-9]{2}),([0-9]{1,2})(?:\.([0-9]{1,2}))?", record)
            if match is None:
                return self._invalid()
            hour, minute, whole = map(int, match.groups()[:3])
            cents = whole * 100 + int((match.group(4) or "").ljust(2, "0"))
            if hour > 23 or minute > 59 or not 500 <= cents <= 3000:
                return self._invalid()
            clock = hour * 60 + minute
            if previous_minute is not None:
                duration = (clock - previous_minute) % 1440
                elapsed += duration
                if duration < 60 or elapsed > 1440:
                    return self._invalid()
                # Relative day offset follows record order only. The original
                # binary next-day bit is not available in MQTT. The fourth
                # temperature is a reported field, not a proven effective target.
                if clock < previous_minute:
                    day_offset += 1
            events.append({"start_minute": clock, "temperature": cents / 100, "day_offset": day_offset})
            previous_minute = clock
        return ObservationSnapshot(dict.fromkeys(DAYS), {
            "kind": "events", "status": "cached", "selected_days": days, "events": events,
        })

    @staticmethod
    def _invalid() -> ObservationSnapshot:
        return ObservationSnapshot(dict.fromkeys(DAYS), {
            "kind": "events", "status": "invalid", "selected_days": [], "events": [],
        })
