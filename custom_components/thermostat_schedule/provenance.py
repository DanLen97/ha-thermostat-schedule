"""Conservative observable report provenance for reviewed Zigbee2MQTT contracts.

Z2M 2.14.4 (11eb3b11ecf942e1668ffefa250dc039734e30c6), State.set
filters the *stored* cache, but returns the old/new merge to the publisher.
A schedule-free live device-state message after a verified filter policy is
therefore required before any later single-key report can count. This is
observed transport provenance, not physical acknowledgement or an atomic
snapshot of an independently modified Zigbee2MQTT configuration.
"""
from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
import json
from math import isfinite


def strict_json_loads(payload):
    """Reject ambiguous objects and non-finite JSON numbers at every level."""
    def object_pairs(pairs):
        result = {}
        for key, value in pairs:
            if key in result:
                raise ValueError("Duplicate JSON object key")
            result[key] = value
        return result

    def finite_float(value):
        number = float(value)
        if not isfinite(number):
            raise ValueError("Non-finite JSON number")
        return number

    def reject_constant(_value):
        raise ValueError("Non-finite JSON number")

    return json.loads(payload, object_pairs_hook=object_pairs,
                      parse_float=finite_float, parse_constant=reject_constant)


@dataclass
class DirectReportPolicy:
    keys: frozenset[str]
    verified: bool = False
    cleared: bool = False

    def reset(self, *, forget_config: bool = False) -> None:
        self.cleared = False
        if forget_config:
            self.verified = False

    @property
    def ready(self) -> bool:
        return self.verified and self.cleared

    def observe_config(self, raw: object, base: str, ieee: str) -> bool:
        """Keep only the verified policy bit; never store the config payload."""
        valid = self._config_is_safe(raw, base, ieee)
        changed = valid != self.verified
        if changed or not valid:
            self.reset(forget_config=True)
        self.verified = valid
        return changed

    def _config_is_safe(self, raw: object, base: str, ieee: str) -> bool:
        if (not isinstance(raw, Mapping) or raw.get("version") != "2.14.4"
                or raw.get("restart_required") is not False):
            return False
        converter = raw.get("zigbee_herdsman_converters")
        config = raw.get("config")
        if (not isinstance(converter, Mapping) or converter.get("version") != "26.139.0"
                or not isinstance(config, Mapping)):
            return False
        mqtt, advanced = config.get("mqtt"), config.get("advanced")
        devices, defaults = config.get("devices"), config.get("device_options")
        if (not isinstance(mqtt, Mapping) or mqtt.get("base_topic") != base
                or mqtt.get("force_disable_retain") is not False
                or not isinstance(advanced, Mapping) or advanced.get("cache_state") is not True
                or advanced.get("output") not in ("json", "attribute_and_json")
                or not isinstance(devices, Mapping) or not isinstance(defaults, Mapping)):
            return False
        device = devices.get(ieee)
        if not isinstance(device, Mapping):
            return False
        # The exact per-IEEE setting is opt-in. Z2M's effective device options
        # use shallow global defaults followed by the device options.
        filtered = device.get("filtered_cache")
        if not isinstance(filtered, list) or not all(isinstance(item, str) for item in filtered):
            return False
        allowed = self.keys | frozenset(f"^{key}$" for key in self.keys)
        if (not set(filtered) <= allowed
                or any(key not in filtered and f"^{key}$" not in filtered for key in self.keys)):
            return False
        options = {**defaults, **device}
        if (options.get("retain", False) is not False or options.get("optimistic") is not False
                or options.get("filtered_attributes", []) != []):
            return False
        for key in ("debounce", "throttle"):
            value = options.get(key, 0)
            if type(value) not in (int, float) or value != 0:
                return False
        return True

    def observe_message(self, payload: Mapping[str, object], retained: bool, active: bool) -> bool:
        """Allow only live, single-key reports after a normal device telemetry barrier."""
        present = self.keys.intersection(payload)
        if not active or not self.verified:
            return False
        if retained:
            if present:
                self.cleared = False
            return False
        if len(present) > 1:
            self.cleared = False
            return False
        if not present:
            # Empty/metadata-only packets are not evidence of ordinary device
            # state. At least one real telemetry value must be present.
            for field, low, high in (("battery", 0, 100), ("local_temperature", -100, 100),
                                     ("linkquality", 0, 255)):
                value = payload.get(field)
                if (type(value) in (int, float) and isfinite(value) and low <= value <= high):
                    self.cleared = True
                    break
            return False
        return self.ready
