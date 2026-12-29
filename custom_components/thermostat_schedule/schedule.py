"""Shared schedule model and SONOFF adapter. No Home Assistant or MQTT I/O."""
from __future__ import annotations

from collections.abc import Mapping
from decimal import Decimal, InvalidOperation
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

class SonoffAdapter:
    """Decode TRVZB's documented weekly_schedule_<weekday> properties."""
    model = "SONOFF TRVZB"

    @property
    def capabilities(self) -> dict[str, int | float]:
        return {"min_temperature": 4, "max_temperature": 35, "temperature_step": 0.5,
                "time_step": 15, "max_segments": 6}

    def decode_day(self, raw: object) -> DayPlan | None:
        """Reject invalid or missing reports; never round valid off-grid times."""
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
            if not (Decimal("4") <= temperature <= Decimal("35")) or temperature % Decimal("0.5"):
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
