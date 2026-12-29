"""Shared schedule model and SONOFF adapter. No Home Assistant or MQTT I/O."""
from __future__ import annotations

from collections.abc import Mapping
from decimal import Decimal, InvalidOperation
from math import isfinite
import re
from typing import Protocol, TypedDict

DAYS = ("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday")

class Segment(TypedDict):
    start_minute: int
    temperature: float

DayPlan = list[Segment]

class ScheduleAdapter(Protocol):
    """Model capabilities and interpretation of reported values."""
    model: str
    @property
    def capabilities(self) -> dict[str, int | float]: ...
    def decode_report(self, payload: Mapping[str, object]) -> dict[str, DayPlan | None]: ...
    def normalize_plan(self, raw: object, *, editor_grid: bool) -> DayPlan: ...
    def encode_day(self, day: str, plan: DayPlan) -> Mapping[str, object]: ...

class SonoffAdapter:
    """Decode TRVZB's documented weekly_schedule_<weekday> properties."""
    model = "SONOFF TRVZB"

    @property
    def capabilities(self) -> dict[str, int | float]:
        return {"min_temperature": 4, "max_temperature": 35, "temperature_step": 0.5,
                "time_step": 15, "max_segments": 6}

    def normalize_plan(self, raw: object, *, editor_grid: bool) -> DayPlan:
        """Validate explicit input without coercion or rounding, then merge equal intervals."""
        caps = self.capabilities
        if not isinstance(raw, list) or not 1 <= len(raw) <= caps["max_segments"]:
            raise ValueError("Invalid number of schedule segments")
        result: DayPlan = []
        previous = -1
        for segment in raw:
            if not isinstance(segment, dict) or set(segment) != {"start_minute", "temperature"}:
                raise ValueError("Invalid schedule segment")
            start, temperature = segment["start_minute"], segment["temperature"]
            if (type(start) is not int or not 0 <= start < 1440
                    or start <= previous or (previous == -1 and start != 0)
                    or (editor_grid and start % caps["time_step"])):
                raise ValueError("Invalid schedule time boundary")
            if (type(temperature) not in (int, float)
                    or not caps["min_temperature"] <= temperature <= caps["max_temperature"]
                    or not isfinite(temperature)
                    or Decimal(str(temperature)) % (Decimal("0.5") if editor_grid else Decimal("0.01"))):
                raise ValueError("Invalid schedule temperature")
            previous = start
            if not result or result[-1]["temperature"] != temperature:
                result.append({"start_minute": start, "temperature": float(temperature)})
        return result

    def encode_day(self, day: str, plan: DayPlan) -> dict[str, str]:
        """Serialize only the requested day to the documented SONOFF format."""
        if day not in DAYS:
            raise ValueError("Invalid weekday")
        normalized = self.normalize_plan(plan, editor_grid=True)
        return {f"weekly_schedule_{day}": " ".join(
            f"{segment['start_minute'] // 60:02d}:{segment['start_minute'] % 60:02d}/{segment['temperature']:g}"
            for segment in normalized)}

    def decode_day(self, raw: object) -> DayPlan | None:
        """Preserve reported minute and centidegree values without rounding.

        Zigbee2MQTT reports heatSetpoint / 100 directly, while its setter
        accepts half-degree increments only. Off-grid values remain known
        but must be explicitly corrected before writing a day.
        """
        if not isinstance(raw, str):
            return None
        values = raw.split()
        if not 1 <= len(values) <= self.capabilities["max_segments"]:
            return None
        segments: DayPlan = []
        previous = -1
        previous_temperature = None
        for token in values:
            match = re.fullmatch(r"([0-9]{2}):([0-9]{2})/([0-9]+(?:\.[0-9]+)?)", token)
            if match is None:
                return None
            hour, minute = int(match[1]), int(match[2])
            if hour > 23 or minute > 59:
                return None
            start = hour * 60 + minute
            if (previous < 0 and start != 0) or start < previous:
                return None
            try:
                temperature = Decimal(match[3])
            except InvalidOperation:
                return None
            if not (Decimal("4") <= temperature <= Decimal("35")) or temperature % Decimal("0.01"):
                return None
            if start == previous:
                if temperature != previous_temperature:
                    return None
                continue
            previous = start
            previous_temperature = temperature
            if not segments or segments[-1]["temperature"] != float(temperature):
                segments.append({"start_minute": start, "temperature": float(temperature)})
        return segments

    def decode_report(self, payload: Mapping[str, object]) -> dict[str, DayPlan | None]:
        return {day: self.decode_day(payload[f"weekly_schedule_{day}"])
                for day in DAYS if f"weekly_schedule_{day}" in payload}

class ScheduleState:
    """Merge each reported day without overwriting omitted days."""
    def __init__(self, adapter: ScheduleAdapter):
        self.adapter = adapter
        self.week: dict[str, DayPlan | None] = {day: None for day in DAYS}
        self.freshness = {day: "unknown" for day in DAYS}

    def apply_report(self, payload: Mapping[str, object], retained: bool = False) -> bool:
        updates = self.adapter.decode_report(payload)
        for day, plan in updates.items():
            previous = self.week[day]
            self.week[day] = plan
            if plan is None:
                self.freshness[day] = "unknown"
            elif retained or previous is None:
                self.freshness[day] = "cached"
            elif plan != previous:
                self.freshness[day] = "reported"
            # A non-retained state can include unchanged cached schedule fields
            # alongside an unrelated device update. Never upgrade those fields.
        return bool(updates)
