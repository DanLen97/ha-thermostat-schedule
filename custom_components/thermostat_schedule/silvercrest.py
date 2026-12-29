"""Translate Silvercrest 368308_2010 end-time schedules.

Zigbee2MQTT legacy.zs_thermostat reports 9 flat temperature fields and eight
end-times. The setter expects a nested weekday object. The ninth interval
ends implicitly at midnight.
"""
from __future__ import annotations

from collections.abc import Mapping
from decimal import Decimal
import re

from .schedule import DAYS, DayPlan


class SilvercrestAdapter:
    """Decode and encode the Lidl Silvercrest's native schedule."""

    model = "Lidl Silvercrest 368308_2010"

    @property
    def capabilities(self) -> dict[str, int | float]:
        return {
            "min_temperature": 0.5,
            "max_temperature": 29.5,
            "temperature_step": 0.5,
            "time_step": 15,
            "max_segments": 9,
        }

    @staticmethod
    def _temperature(value: object, *, report: bool) -> float:
        if type(value) not in (int, float):
            if not report or not isinstance(value, str) or not re.fullmatch(r"[0-9]+(?:\.[0-9]+)?", value):
                raise ValueError("Invalid temperature")
        temperature = Decimal(str(value))
        if (not temperature.is_finite()
                or not Decimal("0.5") <= temperature <= Decimal("29.5")
                or temperature % Decimal("0.5")):
            raise ValueError("Invalid temperature")
        return float(temperature)

    @staticmethod
    def _end_minute(hour: object, minute: object) -> int:
        if (not isinstance(hour, str) or not re.fullmatch(r"(?:[01][0-9]|2[0-4])", hour)
                or minute not in ("00", "15", "30", "45")):
            raise ValueError("Invalid end time")
        result = int(hour) * 60 + int(minute)
        if result > 1440:
            raise ValueError("Invalid end time")
        return result

    def decode_day(self, day: str, payload: Mapping[str, object]) -> DayPlan | None:
        """Read a complete active day, stopping at its first midnight boundary."""
        if day not in DAYS:
            return None
        plan: DayPlan = []
        start = 0
        try:
            for index in range(1, 10):
                temperature = self._temperature(payload[f"{day}_temp_{index}"], report=True)
                end = (self._end_minute(payload[f"{day}_hour_{index}"], payload[f"{day}_minute_{index}"])
                       if index < 9 else 1440)
                if end <= start:
                    raise ValueError("End times must increase before midnight")
                if not plan or plan[-1]["temperature"] != temperature:
                    plan.append({"start_minute": start, "temperature": temperature})
                if end == 1440:
                    return plan
                start = end
        except (ValueError, KeyError):
            return None
        return None

    def decode_report(self, payload: Mapping[str, object]) -> dict[str, DayPlan | None]:
        """Only report weekdays for which the converter supplied native fields."""
        result: dict[str, DayPlan | None] = {}
        for day in DAYS:
            keys = {f"{day}_temp_{i}" for i in range(1, 10)}
            keys.update(f"{day}_{part}_{i}" for part in ("hour", "minute") for i in range(1, 9))
            if keys.intersection(payload):
                result[day] = self.decode_day(day, payload)
        return result


    def normalize_plan(self, raw: object, *, editor_grid: bool) -> DayPlan:
        """Validate explicit active intervals, then collapse equal neighbors.

        The Silvercrest stores quarter-hours and half-degrees natively, so
        those constraints apply even when validating a reported plan.
        """
        if not isinstance(raw, list) or not 1 <= len(raw) <= 9:
            raise ValueError("Invalid number of schedule segments")
        result: DayPlan = []
        previous = -1
        for segment in raw:
            if not isinstance(segment, dict) or set(segment) != {"start_minute", "temperature"}:
                raise ValueError("Invalid schedule segment")
            start = segment["start_minute"]
            if (type(start) is not int or not 0 <= start < 1440 or start % 15
                    or start <= previous or (previous == -1 and start != 0)):
                raise ValueError("Invalid schedule time boundary")
            temperature = self._temperature(segment["temperature"], report=False)
            if not result or result[-1]["temperature"] != temperature:
                result.append({"start_minute": start, "temperature": temperature})
            previous = start
        return result

    def encode_day(self, day: str, plan: DayPlan) -> dict[str, dict[str, str | float]]:
        """Build the nested, complete native weekday command.

        The converter serializes nine temperatures and eight end boundaries.
        This adapter requires positive-length, strictly ordered intervals:
        split existing intervals without changing their temperatures until
        there are nine; never create overlapping or backwards end times.
        """
        if day not in DAYS:
            raise ValueError("Invalid weekday")
        intervals = self.normalize_plan(plan, editor_grid=True)
        while len(intervals) < 9:
            ends = [segment["start_minute"] for segment in intervals[1:]] + [1440]
            index = max(
                range(len(intervals)),
                key=lambda i: ends[i] - intervals[i]["start_minute"],
            )
            segment = intervals[index]
            length = ends[index] - segment["start_minute"]
            # There are 96 quarter-hours in a day, so a splittable interval
            # necessarily exists while there are fewer than nine segments.
            middle = segment["start_minute"] + (length // 30) * 15
            intervals.insert(index + 1, {
                "start_minute": middle,
                "temperature": segment["temperature"],
            })
        result: dict[str, str | float] = {}
        for i, segment in enumerate(intervals, 1):
            result[f"{day}_temp_{i}"] = segment["temperature"]
            if i < 9:
                end = intervals[i]["start_minute"]
                result[f"{day}_hour_{i}"] = f"{end // 60:02d}"
                result[f"{day}_minute_{i}"] = f"{end % 60:02d}"
        return {day: result}

