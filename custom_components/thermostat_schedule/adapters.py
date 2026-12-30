"""Model registry for exact Zigbee2MQTT definition IDs and schedule adapters."""
from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
import json

from .bosch import BoschAdapter
from .observation import ObservationCodec
from .gen2_observation import Gen2ObservationCodec
from .danfoss_observation import DanfossObservationCodec
from .passive_tv02 import Tv02ObservationCodec
from .passive_bht import BhtObservationCodec
from .aqara_e1 import AqaraE1ObservationCodec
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
    observation_codec: type[ObservationCodec] | None = None

    def __post_init__(self):
        if self.observation_codec is not None and (
            self.adapter is not None or self.scope_codec is not None or self.direct_report_keys
            or not self.raw_model_ids or self.profile_id is None or self.contract_revision is None
        ):
            raise ValueError("Read-only profile cannot have a writable contract")

    @property
    def readonly(self) -> bool:
        return self.observation_codec is not None

    def observation_fingerprint(self, item: Mapping[str, object]) -> str | None:
        raw = item.get("model_id")
        manufacturer = item.get("manufacturer")
        if not isinstance(raw, str) or (manufacturer is not None and not isinstance(manufacturer, str)):
            return None
        return json.dumps([raw, manufacturer], separators=(",", ":"))

    def _matches_observation_config(self, data: Mapping[str, object]) -> bool:
        if data.get("confirm_readonly") is not True:
            return False
        try:
            fingerprint = json.loads(data.get("profile_fingerprint"))
        except (ValueError, TypeError):
            return False
        return (isinstance(fingerprint, list) and len(fingerprint) == 2
                and isinstance(fingerprint[0], str) and fingerprint[0] in self.raw_model_ids
                and (fingerprint[1] is None or isinstance(fingerprint[1], str)))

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
        if self.observation_codec is not None:
            return (self.observation_fingerprint(item) is not None
                    and self.observation_codec.matches_metadata(item))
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
                and (self._matches_observation_config(data) if self.readonly else data.get("confirm_readonly") is not True)
                and (self.scope_codec is None or self.scope_codec.matches_profile(
                    data.get("model"), "TS0601", data.get("profile_fingerprint"))))


_BRT_PROFILE = ModelDefinition("Moes", None, profile_id="brt_100_trv_integer_program",
    contract_revision=1, raw_model_ids=frozenset({"TS0601"}),
    direct_report_keys=frozenset({"programming_mode"}), scope_codec=BrtProgramCodec)

_GEN2_OBSERVATION = ModelDefinition("SONOFF", None, profile_id="sonoff_gen2_observation",
    contract_revision=1, raw_model_ids=frozenset({"TRV-ZBT", "TRV-ZBL"}),
    observation_codec=Gen2ObservationCodec)
_DANFOSS_OBSERVATION = ModelDefinition("Danfoss", None, profile_id="danfoss_ally_observation",
    contract_revision=1, raw_model_ids=frozenset({"eTRV0100", "eTRV0101", "eTRV0103"}),
    observation_codec=DanfossObservationCodec)
_TV02_OBSERVATION = ModelDefinition("Tuya", None, profile_id="tv02_observation",
    contract_revision=1, raw_model_ids=frozenset({"TS0601"}),
    observation_codec=Tv02ObservationCodec)
_BHT_OBSERVATION = ModelDefinition("Moes", None, profile_id="bht_program_observation",
    contract_revision=1, raw_model_ids=frozenset({"TS0601"}),
    observation_codec=BhtObservationCodec)
_AQARA_OBSERVATION = ModelDefinition("Aqara", None, profile_id="aqara_e1_observation",
    contract_revision=1, raw_model_ids=frozenset({"lumi.airrtc.agl001"}),
    observation_codec=AqaraE1ObservationCodec)

MODELS: dict[str, ModelDefinition] = {
    "TRV-ZBT": _GEN2_OBSERVATION,
    "TRV-ZBL": _GEN2_OBSERVATION,
    "014G2461": _DANFOSS_OBSERVATION,
    "TV02-Zigbee": _TV02_OBSERVATION,
    "TV01-ZB": _TV02_OBSERVATION,
    "ZTRV-ZX-TV01-MS": _TV02_OBSERVATION,
    "ZTRV-ZX-TV02": _TV02_OBSERVATION,
    "HA-08_THERMO": _TV02_OBSERVATION,
    "TV06": _TV02_OBSERVATION,
    "ETT-8": _TV02_OBSERVATION,
    "BHT-002": _BHT_OBSERVATION,
    "BHT-002/BHT-006": _BHT_OBSERVATION,
    "SRTS-A01": _AQARA_OBSERVATION,
    "BRT-100-TRV": _BRT_PROFILE,
    "Powerswitch-ZK(W)": _BRT_PROFILE,
    "TRVZB": ModelDefinition("SONOFF", SonoffAdapter),
    "368308_2010": ModelDefinition("Lidl", SilvercrestAdapter),
    "BTH-RA": ModelDefinition("Bosch", BoschAdapter, profile_id="bosch_bth_ra_midnight",
        contract_revision=1, raw_model_ids=frozenset({"RBSH-TRV0-ZB-EU", "RBSH-TRV1-ZB-EU"}),
        requires_midnight_week=True,
        direct_report_keys=frozenset(f"weekly_schedule_{day}" for day in DAYS)),
}
