"""Tests of the normalized, read-only reported schedule contract."""
import unittest
from custom_components.thermostat_schedule.schedule import SonoffAdapter, ScheduleState

class TestSonoff(unittest.TestCase):
    def setUp(self):
        self.adapter = SonoffAdapter()
        self.state = ScheduleState(self.adapter)

    def test_documented_transition_and_full_day(self):
        self.assertEqual(self.adapter.decode_day("00:00/17 06:00/21.5 22:00/17"), [
            {"start_minute": 0, "temperature": 17},
            {"start_minute": 360, "temperature": 21.5},
            {"start_minute": 1320, "temperature": 17},
        ])

    def test_unknown_missing_invalid_and_partial_reports(self):
        self.assertTrue(all(x is None for x in self.state.week.values()))
        self.state.apply_report({"weekly_schedule_monday": "00:00/19"})
        self.state.apply_report({"weekly_schedule_tuesday": "00:00/20"})
        self.assertEqual(self.state.week["monday"][0]["temperature"], 19)
        self.assertEqual(self.state.week["tuesday"][0]["temperature"], 20)
        self.assertIsNone(self.state.week["wednesday"])
        self.state.apply_report({"weekly_schedule_monday": "06:00/20"})
        self.assertIsNone(self.state.week["monday"])
        self.assertEqual(self.state.week["tuesday"][0]["temperature"], 20)

    def test_exact_duplicate_transitions_are_collapsed(self):
        self.assertEqual(self.adapter.decode_day("00:00/19 04:00/25 23:00/19 23:00/19 23:00/19 23:00/19"), [
            {"start_minute": 0, "temperature": 19},
            {"start_minute": 240, "temperature": 25},
            {"start_minute": 1380, "temperature": 19},
        ])

    def test_invalid_transitions(self):
        for day in ("", "00:00/20 00:00/22", "00:00/36", "00:00/20.123",
                    "00:00/nan", "00:00/20 24:00/19", "00:00/20 05:00/18 04:00/19",
                    "00:00/20 01:00/21 02:00/20 03:00/21 04:00/20 05:00/21 06:00/20"):
            with self.subTest(day=day):
                self.assertIsNone(self.adapter.decode_day(day))

    def test_off_grid_and_equivalent_segments_not_rounded(self):
        self.assertEqual(self.adapter.decode_day("00:00/19 01:13/19 02:31/20.13"), [
            {"start_minute": 0, "temperature": 19},
            {"start_minute": 151, "temperature": 20.13},
        ])

    def test_capabilities(self):
        self.assertEqual(self.adapter.capabilities, {
            "min_temperature": 4, "max_temperature": 35, "temperature_step": 0.5,
            "time_step": 15, "max_segments": 6,
        })

    def test_non_retained_startup_cache_is_unverified(self):
        self.state.apply_report({"weekly_schedule_sunday": "00:00/20"})
        self.assertEqual(self.state.freshness["sunday"], "cached")
        self.state.apply_report({"weekly_schedule_sunday": "00:00/20.5"})
        self.assertEqual(self.state.freshness["sunday"], "reported")

    def test_retained_and_fresh_tracking(self):
        self.state.apply_report({"weekly_schedule_monday": "00:00/20"}, retained=True)
        self.assertEqual(self.state.freshness["monday"], "cached")
        self.state.apply_report({"local_temperature": 21}, retained=False)
        self.assertEqual(self.state.freshness["monday"], "cached")
        self.state.apply_report({"weekly_schedule_monday": "00:00/20", "local_temperature": 22}, retained=False)
        self.assertEqual(self.state.freshness["monday"], "cached")
        self.state.apply_report({"weekly_schedule_monday": "00:00/20.5"}, retained=False)
        self.assertEqual(self.state.freshness["monday"], "reported")

if __name__ == "__main__":
    unittest.main()
