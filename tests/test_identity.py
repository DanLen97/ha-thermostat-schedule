"""Public metadata-directory contract, without Home Assistant or MQTT."""
import unittest

from custom_components.thermostat_schedule.identity import (
    DeviceIdentity, DeviceDirectory, normalize_ieee, valid_topic_path,
)

SONOFF = "TRVZB"
SILVERCREST = "368308_2010"
MODELS = {SONOFF, SILVERCREST}
A = "0x00124b0012345678"
B = "0x00124b0012345679"
C = "0x00124b0012345680"


def device(ieee, name, model):
    return {"ieee_address": ieee, "friendly_name": name,
            "definition": {"model": model} if model else None}


class TestDeviceDirectory(unittest.TestCase):
    def directory(self, devices, base="zigbee2mqtt"):
        return DeviceDirectory(base, devices, MODELS)

    def test_exact_instance_and_canonical_ieee_identity(self):
        self.assertEqual(normalize_ieee(A.upper()), A)
        self.assertIsNone(normalize_ieee("not-an-address"))
        first = DeviceIdentity("building/A", A.upper())
        second = DeviceIdentity("building/a", A)
        self.assertNotEqual(first, second)
        self.assertNotEqual(first.key, second.key)
        self.assertEqual(first, DeviceIdentity("building/A", A))
        self.assertEqual(first.key, DeviceIdentity("building/A", A).key)
        self.assertEqual(first.command_topic, "building/A/" + A + "/set")

    def test_supported_models_injected_and_exact_names(self):
        directory = self.directory([
            device(A, "Room A", SONOFF), device(B, "Room B", SILVERCREST),
            device(C, "unsupported", "other")], base="site/zone")
        self.assertEqual([record.identity.ieee_address for record in directory.supported], [A, B])
        record = directory.resolve_friendly("Room A")
        self.assertEqual(record.identity, DeviceIdentity("site/zone", A))
        self.assertEqual(record.model_id, SONOFF)
        self.assertEqual(record.state_topic, "site/zone/Room A")
        self.assertEqual(record.availability_topic, "site/zone/Room A/availability")
        self.assertEqual(directory.resolve_ieee(B.upper()).model_id, SILVERCREST)
        self.assertIsNone(directory.resolve_friendly("room a"))
        self.assertIsNone(directory.resolve_ieee(C))
        self.assertEqual(directory.resolve_ieee(C, require_supported=False).model_id, "other")
        self.assertIsNone(DeviceDirectory("site/zone", [device(A, "Room A", SONOFF)], {SILVERCREST}).resolve_ieee(A))

    def test_rename_keeps_identity_and_resolves_current_topic(self):
        before = self.directory([device(A, "Old room", SONOFF)]).resolve_ieee(A)
        after = self.directory([device(A, "New room", SONOFF)]).resolve_ieee(A)
        self.assertEqual(before.identity, after.identity)
        self.assertNotEqual(before.state_topic, after.state_topic)
        self.assertEqual(before.identity.command_topic, after.identity.command_topic)
        self.assertIsNone(self.directory([device(A, "New room", SONOFF)]).resolve_friendly("Old room"))

    def test_duplicate_ieee_or_name_rejects_all_matching_records_even_unsupported(self):
        for devices in (
            [device(A, "office", SONOFF), device(A.upper(), "other name", "other")],
            [device(A, "office", SONOFF), device(B, "office", "other")],
            [device(A, "office", SONOFF), device(A, "office", SONOFF)],
            [device(A, "office", SONOFF), device(None, "office", None)],
            [device(A, "office", SONOFF), device(A, None, None)],
        ):
            with self.subTest(devices=devices):
                directory = self.directory(devices)
                self.assertIsNone(directory.resolve_ieee(A))
                self.assertIsNone(directory.resolve_friendly("office"))
                self.assertEqual(directory.supported, ())

    def test_ieee_like_friendly_name_collision(self):
        directory = self.directory([device(A, B.upper(), SONOFF), device(B, "other", SILVERCREST)])
        self.assertIsNone(directory.resolve_ieee(A))
        self.assertIsNone(directory.resolve_ieee(B))
        self.assertIsNone(directory.resolve_target(B))
        self.assertEqual(directory.supported, ())
        own_name = self.directory([device(A, A, SONOFF)])
        self.assertEqual(own_name.resolve_target(A), own_name.resolve_ieee(A))

    def test_nested_names_cannot_overlap_other_device_channels(self):
        for name in ("room/availability", "room/set", A + "/set"):
            with self.subTest(name=name):
                directory = self.directory([device(A, "room", SONOFF), device(B, name, "other")])
                self.assertIsNone(directory.resolve_ieee(A))
                self.assertEqual(directory.supported, ())
        self.assertEqual(self.directory([device(A, "bridge/devices", SONOFF)]).supported, ())

    def test_same_ieee_on_distinct_bases_and_name_order(self):
        left = self.directory([device(A, "Zulu", SONOFF), device(B, "Alpha", SONOFF)], "site/left")
        right = self.directory([device(A, "Zulu", SONOFF)], "site/right")
        self.assertEqual([record.friendly_name for record in left.supported], ["Alpha", "Zulu"])
        self.assertNotEqual(left.resolve_target(A).identity.key, right.resolve_target(A).identity.key)
        self.assertEqual(left.resolve_target("Zulu"), left.resolve_ieee(A))

    def test_incomplete_metadata_cannot_resolve_to_a_command_target(self):
        for payload in (None, {}, [device(A, None, SONOFF)], [device(A, "room", None)]):
            with self.subTest(payload=payload):
                directory = self.directory(payload)
                self.assertEqual(directory.supported, ())
                self.assertIsNone(directory.resolve_ieee(A))

    def test_topic_path_validation_preserves_case_and_spaces(self):
        self.assertTrue(valid_topic_path("Site/Room A"))
        for path in ("", " ", "/a", "a/", "a//b", "a/#", "a/+",
                     "a\x00b", " a", "a "):
            with self.subTest(path=path):
                self.assertFalse(valid_topic_path(path))
        directory = self.directory([device(A, "unsafe/#", SONOFF)])
        self.assertEqual(directory.supported, ())
        with self.assertRaises(ValueError):
            DeviceIdentity("site/#", A)
        with self.assertRaises(ValueError):
            DeviceIdentity("site", "bad-ieee")


if __name__ == "__main__":
    unittest.main()
