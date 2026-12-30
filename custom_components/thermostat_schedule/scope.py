"""Whole-program reported state and exact CAS, independent of HA transport."""
from __future__ import annotations

from collections.abc import Mapping
from secrets import token_hex

from .brt import BrtProgram, BrtProgramCodec
from .schedule import DAYS, DayPlan

SCOPE_ID = "program"
SCOPE_GROUPS = {"weekdays": DAYS[:5], "saturday": ("saturday",), "sunday": ("sunday",)}


class ProgramScope:
    """Track one complete native program; never merge partial reports."""

    def __init__(self) -> None:
        self.codec = BrtProgramCodec()
        self.token: BrtProgram | None = None
        self.epoch: str | None = None
        self.eligible = False

    def _rotate_epoch(self) -> None:
        self.epoch = token_hex(32) if self.token is not None else None

    @property
    def plan(self) -> dict[str, DayPlan] | None:
        return self.codec.scope_plan(self.token) if self.token is not None else None

    @property
    def week(self) -> dict[str, DayPlan | None]:
        if self.token is None:
            return dict.fromkeys(DAYS)
        return self.codec.week_plan(self.token)

    def invalidate(self, *, clear: bool = False) -> None:
        """Invalidate the reviewed scope even if the previous values later return."""
        if clear:
            self.token = None
        self.eligible = False
        self._rotate_epoch()

    def observe(self, payload: Mapping[str, object], *, direct: bool) -> None:
        """Only a complete, policy-proven report can establish write eligibility."""
        try:
            token = self.codec.decode_report(payload)
        except ValueError:
            self.invalidate(clear=True)
            return
        if token is None:
            return
        changed = token != self.token or direct != self.eligible
        self.token = token
        self.eligible = direct
        if changed:
            self._rotate_epoch()

    def prepare(self, epoch: str, expected: object, desired: object) -> tuple[BrtProgram, dict[str, str]]:
        """Compare every raw slot and the opaque review epoch before encoding."""
        if not self.eligible or self.token is None or self.epoch != epoch:
            raise ValueError("The reported program is not eligible or its review epoch has changed")
        baseline = self.codec.decode_scope_plan(expected)
        target = self.codec.decode_scope_plan(desired)
        if baseline != self.token:
            raise ValueError("The reported program has changed since review")
        if target == baseline:
            raise ValueError("The program is unchanged")
        return target, self.codec.encode_program(target)
