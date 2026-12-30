"""Pure BRT-100-TRV complete-program codec (converter v26.139.0).

Only the reversible integer subset of the native program is accepted. A
program is twelve exact start slots in three fixed groups; the converter
emits DP101 (36 bytes) from the MQTT string. The codec performs no I/O and
does not establish report freshness, device identity binding or write approval.
"""
from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, replace
import re

from .schedule import DAYS, DayPlan

_BRT_MANUFACTURERS = frozenset({"_TZE200_b6wax7g0", "_TZE200_6y7kyjga", "_TZE200_qsoecqlk"})
_GROUPS = ("weekdays", "saturday", "sunday")
_SLOT = re.compile(r"([0-9]{2}):([0-9]{2})/([5-9]|[12][0-9]|3[0-4])°C")


@dataclass(frozen=True, slots=True)
class BrtSlot:
    """Exact native start minute and integer temperature in half-degree units."""

    start_minute: int
    temperature_half_degrees: int

    def __post_init__(self) -> None:
        if type(self.start_minute) is not int or not 0 <= self.start_minute < 1440:
            raise ValueError("Invalid native start minute")
        temperature = self.temperature_half_degrees
        if type(temperature) is not int or not 10 <= temperature <= 68 or temperature % 2:
            raise ValueError("Expected reversible integer temperature 5–34°C")


@dataclass(frozen=True, slots=True)
class BrtProgram:
    """Immutable full-scope CAS token, preserving all twelve raw start slots."""

    weekdays: tuple[BrtSlot, ...]
    saturday: tuple[BrtSlot, ...]
    sunday: tuple[BrtSlot, ...]

    def __post_init__(self) -> None:
        for group in (self.weekdays, self.saturday, self.sunday):
            if (type(group) is not tuple or len(group) != 4
                    or any(type(slot) is not BrtSlot for slot in group)):
                raise ValueError("Each native group requires four exact slots")
            if group[0].start_minute != 0 or any(
                left.start_minute >= right.start_minute
                for left, right in zip(group, group[1:])
            ):
                raise ValueError("Native group starts must increase from midnight")


class BrtProgramCodec:
    """Represent the complete, reversible BRT native program."""

    model = "Moes BRT-100-TRV"

    @property
    def capabilities(self) -> dict[str, int | float]:
        return {"min_temperature": 5, "max_temperature": 34, "temperature_step": 1,
                "time_step": 1, "min_segments": 4, "max_segments": 4}

    @staticmethod
    def matches_profile(definition_model: object, zigbee_model: object, manufacturer: object) -> bool:
        """Match exact pinned definition and Zigbee manufacturer fingerprint."""
        return (type(definition_model) is str and type(zigbee_model) is str
                and type(manufacturer) is str and zigbee_model == "TS0601"
                and ((definition_model == "BRT-100-TRV" and manufacturer in _BRT_MANUFACTURERS)
                     or (definition_model == "Powerswitch-ZK(W)" and manufacturer == "_TZE200_qsoecqlk")))

    def decode_report(self, payload: Mapping[str, object]) -> BrtProgram | None:
        """Return None for omission; reject a present invalid program."""
        if not isinstance(payload, Mapping):
            raise ValueError("Expected reported state object")
        if "programming_mode" not in payload:
            return None
        return self.decode_program(payload["programming_mode"])

    def decode_program(self, raw: object) -> BrtProgram:
        """Decode the canonical report, not a permissive converter input."""
        if type(raw) is not str:
            raise ValueError("Expected complete native program string")
        records = raw.split("  ")
        if len(records) != 12:
            raise ValueError("Expected exactly twelve native start slots")
        slots: list[BrtSlot] = []
        for record in records:
            match = _SLOT.fullmatch(record)
            if match is None:
                raise ValueError("Invalid or nonreversible native slot")
            hour, minute, temperature = map(int, match.groups())
            if hour > 23 or minute > 59:
                raise ValueError("Invalid native time")
            slots.append(BrtSlot(hour * 60 + minute, temperature * 2))
        return BrtProgram(tuple(slots[:4]), tuple(slots[4:8]), tuple(slots[8:]))

    def encode_program(self, token: BrtProgram) -> dict[str, str]:
        """Emit only the complete program; preserve every validated slot."""
        if type(token) is not BrtProgram:
            raise ValueError("Expected validated complete program")
        return {"programming_mode": "  ".join(
            f"{slot.start_minute // 60:02d}:{slot.start_minute % 60:02d}/"
            f"{slot.temperature_half_degrees // 2}°C"
            for group in _GROUPS for slot in getattr(token, group)
        )}

    @staticmethod
    def _decode_group_plan(plan: object) -> tuple[BrtSlot, ...]:
        if type(plan) is not list or len(plan) != 4:
            raise ValueError("Expected complete four-slot group")
        slots: list[BrtSlot] = []
        for segment in plan:
            if type(segment) is not dict or set(segment) != {"start_minute", "temperature"}:
                raise ValueError("Invalid group segment")
            temperature = segment["temperature"]
            if (type(temperature) not in (int, float)
                    or not 5 <= temperature <= 34 or temperature % 1):
                raise ValueError("Expected reversible integer temperature 5-34°C")
            slots.append(BrtSlot(segment["start_minute"], int(temperature * 2)))
        return tuple(slots)

    def decode_scope_plan(self, raw: object) -> BrtProgram:
        """Validate all three complete normalized groups, never raw MQTT fields."""
        if type(raw) is not dict or set(raw) != set(_GROUPS):
            raise ValueError("Expected all three native program groups")
        return BrtProgram(*(self._decode_group_plan(raw[group]) for group in _GROUPS))

    def scope_plan(self, token: BrtProgram) -> dict[str, DayPlan]:
        """Project the exact three group plans for explicit review and CAS."""
        if type(token) is not BrtProgram:
            raise ValueError("Expected validated complete program")
        return {
            group: [
                {"start_minute": slot.start_minute, "temperature": float(slot.temperature_half_degrees // 2)}
                for slot in getattr(token, group)
            ]
            for group in _GROUPS
        }

    def replace_group(self, token: BrtProgram, group: str, plan: object) -> BrtProgram:
        """Create a new entire program from one explicit four-slot group edit."""
        if type(token) is not BrtProgram or group not in _GROUPS:
            raise ValueError("Expected complete four-slot group edit")
        return replace(token, **{group: self._decode_group_plan(plan)})

    def week_plan(self, token: BrtProgram) -> dict[str, DayPlan]:
        """Project fixed shared groups without merging or dropping native slots."""
        if type(token) is not BrtProgram:
            raise ValueError("Expected validated complete program")
        return {
            day: [
                {"start_minute": slot.start_minute, "temperature": float(slot.temperature_half_degrees // 2)}
                for slot in (getattr(token, day) if day in ("saturday", "sunday") else token.weekdays)
            ]
            for day in DAYS
        }
