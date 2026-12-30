"""Passive E1 observations from pinned converter source/test; never MQTT writes.

Upstream zigbee-herdsman-converters v26.139.0 / 1bd47910 test/lumi.test.ts
factory example and src/lib/lumi.ts trv.stringifySchedule. All other examples
below are synthetic protocol boundary fixtures, not thermostat measurements.
"""
import unittest

from custom_components.thermostat_schedule.aqara_e1 import AqaraE1ObservationCodec
from custom_components.thermostat_schedule.observation import ObservationSnapshot

FACTORY_REPORT = "mon,tue,wed,thu,fri|8:00,24.0|18:00,17.0|23:00,22.0|8:00,22.0"


class TestAqaraE1Observation(unittest.TestCase):
    def test_factory_report_preserves_four_native_records_and_explicit_day_selection(self):
        codec = AqaraE1ObservationCodec()
        report = codec.observe({"schedule_settings": FACTORY_REPORT}, ObservationSnapshot.empty(), retained=False)
        self.assertEqual(report.observation, {
            "kind": "events", "status": "cached",
            "selected_days": ["monday", "tuesday", "wednesday", "thursday", "friday"],
            "events": [
                {"start_minute": 480, "temperature": 24, "day_offset": 0},
                {"start_minute": 1080, "temperature": 17, "day_offset": 0},
                {"start_minute": 1380, "temperature": 22, "day_offset": 0},
                {"start_minute": 480, "temperature": 22, "day_offset": 1},
            ],
        })
        self.assertEqual(report.week_schedule, {
            "monday": None, "tuesday": None, "wednesday": None, "thursday": None,
            "friday": None, "saturday": None, "sunday": None,
        })

    def test_unrelated_report_does_not_replace_visible_observation(self):
        codec = AqaraE1ObservationCodec()
        prior = codec.observe({"schedule_settings": FACTORY_REPORT}, ObservationSnapshot.empty(), retained=True)
        self.assertIsNone(codec.observe({"schedule": True, "preset": "auto", "occupied_heating_setpoint": 20},
                                        prior, retained=False))
        self.assertEqual(len(prior.observation["events"]), 4)

    def test_invalid_explicit_report_clears_previous_events(self):
        codec = AqaraE1ObservationCodec()
        prior = codec.observe({"schedule_settings": FACTORY_REPORT}, ObservationSnapshot.empty(), retained=True)
        for raw in (None, True, 19, [], {}, "", "mon|8:00,20", "mon|8:00,20|10:00,20|12:00,20|14:00,20|16:00,20"):
            with self.subTest(raw=raw):
                result = codec.observe({"schedule_settings": raw}, prior, retained=False)
                self.assertEqual(result.observation, {"kind": "events", "status": "invalid",
                                                      "selected_days": [], "events": []})
                self.assertEqual(result.week_schedule, ObservationSnapshot.empty().week_schedule)
        self.assertEqual(len(prior.observation["events"]), 4)

    def test_strict_membership_and_exact_ordered_event_validation(self):
        codec = AqaraE1ObservationCodec()
        for raw in (
            "mon,mon|8:00,20|10:00,20|12:00,20|14:00,20",
            "fri,mon|8:00,20|10:00,20|12:00,20|14:00,20",
            "Mon|8:00,20|10:00,20|12:00,20|14:00,20",
            "monday|8:00,20|10:00,20|12:00,20|14:00,20",
            "mon,fri,|8:00,20|10:00,20|12:00,20|14:00,20",
            "mon|24:00,20|2:00,20|4:00,20|6:00,20",
            "mon|8:60,20|10:00,20|12:00,20|14:00,20",
            "mon|8:0,20|10:00,20|12:00,20|14:00,20",
            "mon|8:00,NaN|10:00,20|12:00,20|14:00,20",
            "mon|8:00,inf|10:00,20|12:00,20|14:00,20",
            "mon|8:00,4.99|10:00,20|12:00,20|14:00,20",
            "mon|8:00,30.01|10:00,20|12:00,20|14:00,20",
            "mon|8:00,20.001|10:00,20|12:00,20|14:00,20",
            "mon|8:00,2e1|10:00,20|12:00,20|14:00,20",
            "mon|8:00,20 |10:00,20|12:00,20|14:00,20",
            "mon|8:00,20|8:00,20|12:00,20|14:00,20",
            "mon|8:00,20|8:59,20|12:00,20|14:00,20",
            "mon|8:00,20|18:00,20|23:00,20|8:01,20",
            "mon|8:00,20|2:00,20|1:00,20|8:00,20",
        ):
            with self.subTest(raw=raw):
                result = codec.observe({"schedule_settings": raw}, ObservationSnapshot.empty(), retained=False)
                self.assertEqual(result.observation, {"kind": "events", "status": "invalid",
                                                      "selected_days": [], "events": []})

    def test_native_empty_membership_and_following_day_offsets_keep_all_four_exact_temperatures(self):
        codec = AqaraE1ObservationCodec()
        raw = "|21:03,5.02|23:59,18.13|0:59,18.13|3:01,30.0"
        expected = {
            "kind": "events", "status": "cached", "selected_days": [],
            "events": [
                {"start_minute": 1263, "temperature": 5.02, "day_offset": 0},
                {"start_minute": 1439, "temperature": 18.13, "day_offset": 0},
                {"start_minute": 59, "temperature": 18.13, "day_offset": 1},
                {"start_minute": 181, "temperature": 30, "day_offset": 1},
            ],
        }
        for retained in (True, False):
            with self.subTest(retained=retained):
                result = codec.observe({"schedule_settings": raw, "schedule": True}, ObservationSnapshot.empty(), retained=retained)
                self.assertEqual(result.observation, expected)
                self.assertEqual(result.week_schedule, ObservationSnapshot.empty().week_schedule)

    def test_nonconsecutive_membership_no_padding_or_inferred_midnight(self):
        codec = AqaraE1ObservationCodec()
        raw = "mon,wed,sun|0:00,19.03|1:00,19.03|2:01,18.12|4:00,16.9"
        result = codec.observe({"schedule_settings": raw, "schedule": False}, ObservationSnapshot.empty(), retained=False)
        self.assertEqual(result.observation, {
            "kind": "events", "status": "cached", "selected_days": ["monday", "wednesday", "sunday"],
            "events": [
                {"start_minute": 0, "temperature": 19.03, "day_offset": 0},
                {"start_minute": 60, "temperature": 19.03, "day_offset": 0},
                {"start_minute": 121, "temperature": 18.12, "day_offset": 0},
                {"start_minute": 240, "temperature": 16.9, "day_offset": 0},
            ],
        })
        self.assertEqual(result.week_schedule, ObservationSnapshot.empty().week_schedule)

    def test_exact_native_definition_raw_model_and_exposure_required(self):
        codec = AqaraE1ObservationCodec()
        metadata = {
            "friendly_name": "Synthetic E1", "supported": True, "disabled": False,
            "interview_state": "SUCCESSFUL", "interviewing": False, "interview_completed": True,
            "model_id": "lumi.airrtc.agl001", "manufacturer": "LUMI",
            "definition": {"model": "SRTS-A01", "source": "native", "exposes": [
                {"property": "schedule_settings", "type": "text", "access": 7},
                {"property": "schedule", "type": "binary", "access": 7,
                 "value_on": True, "value_off": False},
            ]},
        }
        self.assertTrue(codec.matches_metadata(metadata))
        for change in ({"model_id": "lumi.airrtc.aeu005"}, {"model_id": None},
                       {"supported": False}, {"disabled": True}, {"interview_state": "FAILED"},
                       {"interviewing": True}, {"interview_completed": False},
                       {"friendly_name": "room/valve"}, {"friendly_name": ""}):
            with self.subTest(change=change):
                self.assertFalse(codec.matches_metadata({**metadata, **change}))
        definition = metadata["definition"]
        for change in ({"model": "WT-A03E"}, {"model": "srts-a01"}, {"source": "external"},
                       {"exposes": [{"property": "schedule_settings", "type": "text", "access": 3}]},
                       {"exposes": [{"property": "schedule", "type": "binary", "access": 7}]},
                       {"exposes": [{"property": "schedule_settings", "type": "numeric", "access": 7}]},
                       {"exposes": [{"property": "schedule_settings", "type": "text", "access": True}]},
                       {"exposes": definition["exposes"] + [definition["exposes"][0]]}):
            with self.subTest(change=change):
                self.assertFalse(codec.matches_metadata({**metadata, "definition": {**definition, **change}}))
