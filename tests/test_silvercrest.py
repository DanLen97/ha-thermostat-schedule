"""Behavior tests for the Silvercrest native report and write adapter."""
import unittest

from custom_components.thermostat_schedule.schedule import ScheduleState
from custom_components.thermostat_schedule.silvercrest import SilvercrestAdapter


def flat_report(day="monday"):
    # Synthetic actual converter format: 9 temperatures, 8 end times.
    report = {}
    for i, (temp, end) in enumerate(
        [("17.0", "06:00"), ("21.5", "22:00"), ("17.0", "24:00"),
         ("2.0", "03:00"), ("2.0", "03:15"), ("2.0", "03:30"),
         ("2.0", "03:45"), ("2.0", "04:00"), ("2.0", None)], 1
    ):
        report[f"{day}_temp_{i}"] = temp
        if end:
            hour, minute = end.split(":")
            report[f"{day}_hour_{i}"] = hour
            report[f"{day}_minute_{i}"] = minute
    return report


class TestSilvercrest(unittest.TestCase):
    def setUp(self):
        self.adapter = SilvercrestAdapter()

    def test_reads_flat_end_times_and_ignores_inactive_tail(self):
        report = flat_report()
        # Even a malformed / backwards tail is unused after the first midnight.
        report["monday_temp_4"] = "invalid"
        self.assertEqual(self.adapter.decode_report(report), {"monday": [
            {"start_minute": 0, "temperature": 17},
            {"start_minute": 360, "temperature": 21.5},
            {"start_minute": 1320, "temperature": 17},
        ]})


    def test_write_contains_exactly_nine_temperatures_and_eight_end_times(self):
        plan = [
            {"start_minute": 0, "temperature": 17},
            {"start_minute": 360, "temperature": 21.5},
            {"start_minute": 1320, "temperature": 17},
        ]
        payload = self.adapter.encode_day("monday", plan)
        self.assertEqual(list(payload), ["monday"])
        native = payload["monday"]
        self.assertEqual(set(native), {
            *(f"monday_temp_{i}" for i in range(1, 10)),
            *(f"monday_hour_{i}" for i in range(1, 9)),
            *(f"monday_minute_{i}" for i in range(1, 9)),
        })
        bounds = [int(native[f"monday_hour_{i}"]) * 60 + int(native[f"monday_minute_{i}"])
                  for i in range(1, 9)]
        self.assertEqual(len(set(bounds)), 8)
        self.assertEqual(sorted(bounds), bounds)
        self.assertTrue(all(0 < end < 1440 and end % 15 == 0 for end in bounds))
        self.assertIn(360, bounds)
        self.assertIn(1320, bounds)
        self.assertEqual(self.adapter.decode_report(native), {"monday": plan})

    def test_partial_and_invalid_reports_do_not_fabricate_schedule(self):
        state = ScheduleState(self.adapter)
        state.apply_report(flat_report("tuesday"))
        self.assertEqual(self.adapter.decode_report({"local_temperature": 20}), {})
        self.assertEqual(self.adapter.decode_report({"monday_temp_1": "17.0"}), {"monday": None})
        for key, invalid in (
            ("monday_temp_1", "nan"),
            ("monday_temp_1", True),
            ("monday_temp_1", 29.6),
            ("monday_temp_1", 0),
            ("monday_temp_1", 20.25),
            ("monday_hour_1", "24"),
            ("monday_hour_1", "00"),  # first boundary must be positive
            ("monday_hour_1", "25"),
            ("monday_minute_1", "20"),
            ("monday_hour_2", "05"),  # backwards
            ("monday_hour_2", "06"),  # duplicate boundary
            ("monday_temp_2", None),
            ("monday_minute_1", True),
        ):
            report = flat_report()
            if key == "monday_hour_1" and invalid == "24":
                report["monday_minute_1"] = "15"
            report[key] = invalid
            with self.subTest(key=key, invalid=invalid):
                self.assertEqual(self.adapter.decode_report(report), {"monday": None})
        missing = flat_report()
        del missing["monday_temp_2"]
        state.apply_report(missing)
        self.assertIsNone(state.week["monday"])
        self.assertEqual(state.week["tuesday"][1]["temperature"], 21.5)
        active = {k: v for k, v in flat_report().items() if int(k.rsplit("_", 1)[-1]) <= 3}
        self.assertEqual(self.adapter.decode_report(active), self.adapter.decode_report(flat_report()))

    def test_ninth_temperature_implies_end_of_day(self):
        native = {}
        expected = []
        for i in range(1, 10):
            temperature = 18 if i % 2 else 21
            native[f"sunday_temp_{i}"] = str(temperature)
            expected.append({"start_minute": (i - 1) * 15, "temperature": temperature})
            if i < 9:
                native[f"sunday_hour_{i}"] = f"{i // 4:02d}"
                native[f"sunday_minute_{i}"] = f"{(i % 4) * 15:02d}"
        self.assertEqual(self.adapter.decode_report(native), {"sunday": expected})
        self.assertEqual(self.adapter.decode_report(self.adapter.encode_day("sunday", expected)["sunday"]),
                         {"sunday": expected})
        del native["sunday_temp_9"]
        self.assertEqual(self.adapter.decode_report(native), {"sunday": None})

    def test_constant_plan_and_temperature_limits(self):
        for temp in (0.5, 29.5):
            plan = [{"start_minute": 0, "temperature": temp}]
            payload = self.adapter.encode_day("friday", plan)["friday"]
            self.assertEqual(self.adapter.decode_report(payload), {"friday": plan})

    def test_normalization_rejects_bad_user_edits(self):
        for plan in (
            [], None,
            [{"start_minute": 1, "temperature": 17}],
            [{"start_minute": 0, "temperature": "17"}],
            [{"start_minute": 0, "temperature": 17.1}],
            [{"start_minute": 0, "temperature": float("nan")}],
            [{"start_minute": 0, "temperature": float("inf")}],
            [{"start_minute": False, "temperature": 17}],
            [{"start_minute": 0, "temperature": True}],
            [{"start_minute": 0, "temperature": 17}, {"start_minute": 31, "temperature": 21}],
            [{"start_minute": 0, "temperature": 17}, {"start_minute": 0, "temperature": 21}],
            [{"start_minute": 0, "temperature": 17}, {"start_minute": 1440, "temperature": 21}],
            [{"start_minute": i * 15, "temperature": 17 + (i % 2)} for i in range(10)],
        ):
            with self.subTest(plan=plan):
                with self.assertRaises(ValueError):
                    self.adapter.encode_day("monday", plan)
        with self.assertRaises(ValueError):
            self.adapter.encode_day("not-a-day", [{"start_minute": 0, "temperature": 17}])
        self.assertEqual(self.adapter.capabilities, {
            "min_temperature": 0.5, "max_temperature": 29.5, "temperature_step": 0.5,
            "time_step": 15, "max_segments": 9,
        })
        self.assertEqual(self.adapter.normalize_plan([
            {"start_minute": 0, "temperature": 18},
            {"start_minute": 15, "temperature": 18},
        ], editor_grid=True), [{"start_minute": 0, "temperature": 18}])

if __name__ == "__main__":
    unittest.main()

