"""Model registry for exact Zigbee2MQTT definition IDs and schedule adapters."""
from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass

from .bosch import BoschAdapter
from .brt import BrtProgramCodec
from .schedule import DAYS, ScheduleAdapter, SonoffAdapter
from .silvercrest import SilvercrestAdapter


@dataclass(frozen=True)
class ModelDefinition:
    manufacturer: str
    adapter: type[ScheduleAdapter] | None
    profile_id: str | None = None
    contract_revision: int | None = None
    raw_model_ids: frozenset[str] = frozenset()
    requires_midnight_week: bool = False
    direct_report_keys: frozenset[str] = frozenset()
    scope_codec: type[BrtProgramCodec] | None = None

    def matches_metadata(self, item: Mapping[str, object]) -> bool:
        """Legacy models have existing audited contracts; new profiles require exact exposure."""
        if not self.raw_model_ids:
            return True
        if (item.get("supported") is not True or item.get("disabled") is not False
                or item.get("interview_state") != "SUCCESSFUL"
                or item.get("interviewing", False) is not False
                or item.get("interview_completed", True) is not True):
            return False
        name = item.get("friendly_name")
        if not isinstance(name, str) or "/" in name:
            return False
        raw_model = item.get("model_id")
        if not isinstance(raw_model, str) or raw_model not in self.raw_model_ids:
            return False
        definition = item.get("definition")
        if not isinstance(definition, Mapping) or definition.get("source") != "native":
            return False
        exposes = definition.get("exposes")
        if not isinstance(exposes, list):
            return False
        if self.scope_codec is not None:
            if not self.scope_codec.matches_profile(definition.get("model"), raw_model, item.get("manufacturer")):
                return False
            matches = [expose for expose in exposes if isinstance(expose, Mapping)
                       and expose.get("property") == "programming_mode"]
            return (len(matches) == 1 and matches[0].get("type") == "text"
                    and type(matches[0].get("access")) is int and matches[0]["access"] == 3)
        for day in DAYS:
            matches = [expose for expose in exposes if isinstance(expose, Mapping)
                       and expose.get("property") == f"weekly_schedule_{day}"]
            if (len(matches) != 1 or matches[0].get("type") != "text"
                    or type(matches[0].get("access")) is not int or matches[0]["access"] != 7):
                return False
        return True

    def matches_config(self, data: Mapping[str, object]) -> bool:
        return (data.get("profile_id") == self.profile_id
                and data.get("contract_revision") == self.contract_revision
                and (self.contract_revision is None or type(data.get("contract_revision")) is int)
                and (self.scope_codec is None or self.scope_codec.matches_profile(
                    data.get("model"), "TS0601", data.get("profile_fingerprint"))))


_BRT_PROFILE = ModelDefinition("Moes", None, profile_id="brt_100_trv_integer_program",
    contract_revision=1, raw_model_ids=frozenset({"TS0601"}),
    direct_report_keys=frozenset({"programming_mode"}), scope_codec=BrtProgramCodec)

MODELS: dict[str, ModelDefinition] = {
    "BRT-100-TRV": _BRT_PROFILE,
    "Powerswitch-ZK(W)": _BRT_PROFILE,
    "TRVZB": ModelDefinition("SONOFF", SonoffAdapter),
    "368308_2010": ModelDefinition("Lidl", SilvercrestAdapter),
    "BTH-RA": ModelDefinition("Bosch", BoschAdapter, profile_id="bosch_bth_ra_midnight",
        contract_revision=1, raw_model_ids=frozenset({"RBSH-TRV0-ZB-EU", "RBSH-TRV1-ZB-EU"}),
        requires_midnight_week=True,
        direct_report_keys=frozenset(f"weekly_schedule_{day}" for day in DAYS)),
}
