"""Reviewed Bosch BTH-RA midnight-aligned subset (independent daily writes)."""
from __future__ import annotations

from collections.abc import Mapping
from decimal import Decimal
from math import isfinite
import re

from .schedule import DAYS, DayPlan


class BoschAdapter:
    """Decode weekly_schedule_<day>; never invent a midnight temperature.

    Contract: zigbee-herdsman-converters v26.139.0 boschThermostatExtend
    .raWeeklySchedule; non-midnight days depend on the previous day and
    are deliberately not representable by this independent-day adapter.
    """

    model = "Bosch BTH-RA"

    @property
    def capabilities(self) -> dict[str, int | float]:
        return {"min_temperature": 5, "max_temperature": 30, "temperature_step": 0.1,
                "time_step": 1, "max_segments": 10}

    def normalize_plan(self, raw: object, *, editor_grid: bool) -> DayPlan:
        if not isinstance(raw, list) or not 1 <= len(raw) <= 10:
            raise ValueError("Invalid number of schedule segments")
        result: DayPlan = []
        previous = -1
        for segment in raw:
            if not isinstance(segment, dict) or set(segment) != {"start_minute", "temperature"}:
                raise ValueError("Invalid schedule segment")
            start, temperature = segment["start_minute"], segment["temperature"]
            if (type(start) is not int or not 0 <= start < 1440
                    or start <= previous or (previous == -1 and start != 0)):
                raise ValueError("Invalid schedule time boundary")
            if (type(temperature) not in (int, float)
                    or not 5 <= temperature <= 30 or not isfinite(temperature)
                    or Decimal(str(temperature)) % (Decimal("0.1") if editor_grid else Decimal("0.01"))):
                raise ValueError("Invalid schedule temperature")
            previous = start
            if not result or result[-1]["temperature"] != temperature:
                result.append({"start_minute": start, "temperature": float(temperature)})
        return result

    def decode_day(self, raw: object) -> DayPlan | None:
        if not isinstance(raw, str):
            return None
        values = raw.split()
        if not 1 <= len(values) <= 10:
            return None
        plan: DayPlan = []
        for value in values:
            match = re.fullmatch(r"([0-9]{2}):([0-9]{2})/([0-9]+(?:\.[0-9]{1,2})?)", value)
            if not match:
                return None
            hour, minute = int(match[1]), int(match[2])
            if hour > 23 or minute > 59:
                return None
            plan.append({"start_minute": hour * 60 + minute, "temperature": float(match[3])})
        try:
            return self.normalize_plan(plan, editor_grid=False)
        except ValueError:
            return None

    def decode_report(self, payload: Mapping[str, object]) -> dict[str, DayPlan | None]:
        return {day: self.decode_day(payload[f"weekly_schedule_{day}"])
                for day in DAYS if f"weekly_schedule_{day}" in payload}

    def encode_day(self, day: str, plan: DayPlan) -> dict[str, str]:
        if day not in DAYS:
            raise ValueError("Invalid weekday")
        normalized = self.normalize_plan(plan, editor_grid=True)
        return {f"weekly_schedule_{day}": " ".join(
            f"{segment['start_minute'] // 60:02d}:{segment['start_minute'] % 60:02d}/{segment['temperature']:g}"
            for segment in normalized)}
