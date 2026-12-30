"""Resolve Zigbee2MQTT metadata to stable identities and unambiguous topics.

This pure directory interprets one reported bridge/devices snapshot. It does
not establish freshness, online availability, permissions, or write eligibility.
"""
from __future__ import annotations

from collections import defaultdict
from collections.abc import Collection, Mapping
from dataclasses import dataclass
import re

from .adapters import ModelDefinition


def normalize_ieee(value: object) -> str | None:
    """Canonicalize the 64-bit address, never infer or truncate an identity."""
    if isinstance(value, str) and re.fullmatch(r"0[xX][0-9a-fA-F]{16}", value):
        return value.lower()
    return None


def valid_topic_path(value: object) -> bool:
    """Allow exact nested topics but no wildcards, controls, or empty levels."""
    return (
        isinstance(value, str)
        and bool(value)
        and value.strip() == value
        and not any(c in value for c in "#+")
        and not any(ord(c) < 32 or ord(c) == 127 for c in value)
        and all(value.split("/"))
    )


def bases_overlap(first: str, second: object) -> bool:
    """Different nested base namespaces must not contain one another."""
    return isinstance(second, str) and first != second and (
        first.startswith(second + "/") or second.startswith(first + "/")
    )


@dataclass(frozen=True)
class DeviceIdentity:
    """A device belongs to an exact Zigbee2MQTT base topic and IEEE address."""

    base_topic: str
    ieee_address: str

    def __post_init__(self):
        if not valid_topic_path(self.base_topic):
            raise ValueError("Invalid Zigbee2MQTT base topic")
        ieee = normalize_ieee(self.ieee_address)
        if ieee is None:
            raise ValueError("Invalid Zigbee IEEE address")
        object.__setattr__(self, "ieee_address", ieee)

    def matches(self, base_topic: object, ieee_address: object) -> bool:
        """Compare persisted identity data, independent of registry key version."""
        return self.base_topic == base_topic and self.ieee_address == normalize_ieee(ieee_address)

    @property
    def key(self) -> str:
        """Unambiguous registry key, independent of the current friendly name."""
        return f"{len(self.base_topic)}:{self.base_topic}:{self.ieee_address}"

    @property
    def command_topic(self) -> str:
        return f"{self.base_topic}/{self.ieee_address}/set"


@dataclass(frozen=True)
class DeviceRecord:
    """A uniquely resolvable metadata record; model may be unknown."""

    identity: DeviceIdentity
    friendly_name: str
    model_id: str | None
    profile_id: str | None = None
    contract_revision: int | None = None
    supported: bool = False
    profile_fingerprint: str | None = None

    @property
    def state_topic(self) -> str:
        return f"{self.identity.base_topic}/{self.friendly_name}"

    @property
    def availability_topic(self) -> str:
        return f"{self.state_topic}/availability"


@dataclass(frozen=True)
class _Row:
    ieee: str | None
    name: str | None
    model: str | None
    profile_id: str | None
    contract_revision: int | None
    supported: bool
    profile_fingerprint: str | None


class DeviceDirectory:
    """Index all claims first, then offer supported unambiguous devices.

    Unsupported and incomplete records still claim their valid names/IEEE
    addresses. An ambiguous claim cannot be resolved just because one
    claimant happens to be supported.
    """

    def __init__(self, base_topic: str, payload: object, supported_models: Collection[str] | Mapping[str, ModelDefinition]):
        if not valid_topic_path(base_topic):
            raise ValueError("Invalid Zigbee2MQTT base topic")
        self.base_topic = base_topic
        self._supported_models = frozenset(supported_models)
        rows: list[_Row] = []
        if isinstance(payload, list):
            for item in payload:
                if not isinstance(item, Mapping):
                    continue
                ieee = normalize_ieee(item.get("ieee_address"))
                raw_name = item.get("friendly_name")
                name = raw_name if valid_topic_path(raw_name) else None
                definition = item.get("definition")
                raw_model = definition.get("model") if isinstance(definition, Mapping) else None
                model = raw_model if isinstance(raw_model, str) and raw_model else None
                profile_id = revision = fingerprint = None
                supported = model in self._supported_models
                if supported and isinstance(supported_models, Mapping):
                    profile = supported_models[model]
                    supported = profile.matches_metadata(item)
                    if supported:
                        profile_id, revision = profile.profile_id, profile.contract_revision
                        if profile.readonly:
                            fingerprint = profile.observation_fingerprint(item)
                        elif profile.scope_codec is not None:
                            fingerprint = item["manufacturer"]
                rows.append(_Row(ieee, name, model, profile_id, revision, supported, fingerprint))

        # A friendly name resembling another IEEE address can conflict with
        # address-based command routing. Names also claim their data/control
        # topics so a nested name cannot overlap a different device channel.
        claims: dict[tuple[str, str], set[int]] = defaultdict(set)
        row_claims: list[set[tuple[str, str]]] = []
        for index, row in enumerate(rows):
            keys: set[tuple[str, str]] = set()
            if row.ieee is not None:
                keys.add(("address", row.ieee))
            if row.name is not None:
                keys.add(("name", row.name))
                if (alias := normalize_ieee(row.name)) is not None:
                    keys.add(("address", alias))
            for prefix in (row.ieee, row.name):
                if prefix is not None:
                    for suffix in ("", "/availability", "/set", "/get"):
                        keys.add(("topic", prefix + suffix))
            row_claims.append(keys)
            for key in keys:
                claims[key].add(index)

        records: list[DeviceRecord] = []
        for index, row in enumerate(rows):
            if (row.ieee is None or row.name is None
                    or row.name == "bridge" or row.name.startswith("bridge/")
                    or any(len(claims[key]) != 1 for key in row_claims[index])):
                continue
            records.append(DeviceRecord(DeviceIdentity(base_topic, row.ieee), row.name, row.model,
                                        row.profile_id, row.contract_revision, row.supported,
                                        row.profile_fingerprint))
        self._by_ieee = {record.identity.ieee_address: record for record in records}
        self._by_name = {record.friendly_name: record for record in records}

    @property
    def supported(self) -> tuple[DeviceRecord, ...]:
        """Supported discoverable devices, stable ordering for selection."""
        return tuple(sorted(
            (record for record in self._by_ieee.values()
             if record.supported),
            key=lambda record: (record.friendly_name.casefold(), record.friendly_name,
                                record.identity.ieee_address),
        ))

    def _supported_record(self, record: DeviceRecord | None,
                          require_supported: bool) -> DeviceRecord | None:
        if record is None or (require_supported and not record.supported):
            return None
        return record

    def resolve_ieee(self, value: object, *, require_supported: bool = True) -> DeviceRecord | None:
        """Resolve the current record by stable address, not historic name."""
        ieee = normalize_ieee(value)
        return self._supported_record(self._by_ieee.get(ieee), require_supported)

    def resolve_friendly(self, value: object, *, require_supported: bool = True) -> DeviceRecord | None:
        """Resolve a friendly name literally, without case folding or trimming."""
        if not isinstance(value, str):
            return None
        return self._supported_record(self._by_name.get(value), require_supported)

    def resolve_target(self, value: object, *, require_supported: bool = True) -> DeviceRecord | None:
        """Treat address-shaped explicit input as an address, never guess a fallback."""
        if normalize_ieee(value) is not None:
            return self.resolve_ieee(value, require_supported=require_supported)
        return self.resolve_friendly(value, require_supported=require_supported)
