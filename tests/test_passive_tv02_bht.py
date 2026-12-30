"""Synthetic public passive-codec contract tests, no MQTT/HA I/O."""
from copy import deepcopy
import pytest

from custom_components.thermostat_schedule.observation import ObservationSnapshot
from custom_components.thermostat_schedule.passive_tv02 import Tv02ObservationCodec
from custom_components.thermostat_schedule.passive_bht import BhtObservationCodec
from custom_components.thermostat_schedule.schedule import DAYS

MODE_VALUES = ["mon_sun", "mon_fri+sat+sun", "separate"]
PROGRAM = {
    "weekdays_p1_hour": 0, "weekdays_p1_minute": 0, "weekdays_p1_temperature": 17,
    "weekdays_p2_hour": 6, "weekdays_p2_minute": 7, "weekdays_p2_temperature": 21.5,
    "weekdays_p3_hour": 9, "weekdays_p3_minute": 15, "weekdays_p3_temperature": 21.5,
    "weekdays_p4_hour": 20, "weekdays_p4_minute": 0, "weekdays_p4_temperature": 17,
    "saturday_p1_hour": 0, "saturday_p1_minute": 0, "saturday_p1_temperature": 18,
    "saturday_p2_hour": 7, "saturday_p2_minute": 0, "saturday_p2_temperature": 22,
    "saturday_p3_hour": 11, "saturday_p3_minute": 0, "saturday_p3_temperature": 20,
    "saturday_p4_hour": 22, "saturday_p4_minute": 0, "saturday_p4_temperature": 18,
    "sunday_p1_hour": 0, "sunday_p1_minute": 0, "sunday_p1_temperature": 17.5,
    "sunday_p2_hour": 8, "sunday_p2_minute": 0, "sunday_p2_temperature": 21,
    "sunday_p3_hour": 12, "sunday_p3_minute": 0, "sunday_p3_temperature": 19.5,
    "sunday_p4_hour": 23, "sunday_p4_minute": 59, "sunday_p4_temperature": 17.5,
}

TV02_FINGERPRINTS = (
    "sur6q7ko", "hue3yfsn", "e9ba97vf", "husqqvux", "lnbfnyxd",
    "fsow0qsk", "lllliz3p", "mudxchsu", "7yoranx2", "kds0pmmv",
    "py4cm3he", "wsbfwodu", "x9axofse", "lhzapfg9", "k1tumq4t",
)
TV02_ALIASES = {
    "TV01-ZB": "e9ba97vf", "ZTRV-ZX-TV01-MS": "7yoranx2",
    "ZTRV-ZX-TV02": "x9axofse", "HA-08_THERMO": "wsbfwodu",
    "TV06": "py4cm3he", "ETT-8": "lhzapfg9",
}
BHT_FINGERPRINTS = (
    "_TZE200_aoclfnxz", "_TZE200_ztvwu4nk", "_TZE204_5toc8efa",
    "_TZE200_5toc8efa", "_TZE200_ye5jkfsb", "_TZE204_aoclfnxz",
    "_TZE200_u9bfwha0", "_TZE204_u9bfwha0",
)


def metadata(model, manufacturer, exposes):
    return {"model_id": "TS0601", "manufacturer": manufacturer, "supported": True,
            "disabled": False, "interview_state": "SUCCESSFUL",
            "definition": {"model": model, "source": "native", "exposes": exposes}}


def tv02_metadata(model="TV02-Zigbee", maker="hue3yfsn"):
    # Shape captured from prepared converter 26.139.0 definition.
    return metadata(model, "_TZE200_" + maker, [
        {"property": "working_day", "type": "enum", "access": 3, "values": MODE_VALUES.copy()},
        {"property": "schedule", "type": "composite", "access": 2, "features": [
            {"property": "week_day", "type": "enum", "access": 2, "values": list(DAYS)},
            {"property": "schedule", "type": "text", "access": 2},
        ]},
        *[{"property": f"schedule_{day}", "type": "text", "access": 1} for day in DAYS],
    ])


def bht_metadata(model="BHT-002", maker="_TZE200_aoclfnxz"):
    features = []
    for key in PROGRAM:
        part = key.rsplit("_", 1)[1]
        lower, upper = {"hour": (0, 23), "minute": (0, 59), "temperature": (5, 35)}[part]
        features.append({"property": key, "type": "numeric", "access": 3,
                         "value_min": lower, "value_max": upper,
                         **({"value_step": 0.5} if part == "temperature" else {})})
    return metadata(model, maker, [{"property": "program", "type": "composite",
                                    "access": 3, "features": features}])


@pytest.mark.parametrize("maker", TV02_FINGERPRINTS)
def test_tv02_exact_native_base_fingerprint(maker):
    assert Tv02ObservationCodec.matches_metadata(tv02_metadata(maker=maker))


@pytest.mark.parametrize("alias,maker", TV02_ALIASES.items())
def test_tv02_only_fingerprinted_aliases(alias, maker):
    assert Tv02ObservationCodec.matches_metadata(tv02_metadata(alias, maker))
    assert not Tv02ObservationCodec.matches_metadata(tv02_metadata(alias, "hue3yfsn"))


@pytest.mark.parametrize("mutate", [
    lambda m: m.update(model_id="TS0602"),
    lambda m: m.update(manufacturer="_TZE200_unknown"),
    lambda m: m["definition"].update(model="TRV06-1"),
    lambda m: m["definition"].update(source="external"),
    lambda m: m["definition"]["exposes"][0].update(values=["separate"]),
    lambda m: m["definition"]["exposes"][1]["features"][0].update(access=3),
    lambda m: m["definition"]["exposes"][2].update(access=True),
    lambda m: m["definition"]["exposes"].append(m["definition"]["exposes"][2]),
    lambda m: m["definition"]["exposes"].pop(),
])
def test_tv02_bad_native_profile_not_accepted(mutate):
    item = tv02_metadata()
    mutate(item)
    assert not Tv02ObservationCodec.matches_metadata(item)


@pytest.mark.parametrize("maker", BHT_FINGERPRINTS)
def test_bht_exact_native_fingerprint(maker):
    assert BhtObservationCodec.matches_metadata(bht_metadata(maker=maker))


def test_bht_exact_alias_and_floor_probe_exclusion():
    assert BhtObservationCodec.matches_metadata(bht_metadata("BHT-002/BHT-006", "_TZE204_aoclfnxz"))
    assert not BhtObservationCodec.matches_metadata(bht_metadata("BHT-002/BHT-006"))
    assert not BhtObservationCodec.matches_metadata(bht_metadata(maker="_TZE284_ye5jkfsb"))


@pytest.mark.parametrize("mutate", [
    lambda m: m.update(model_id="TS0602"),
    lambda m: m["definition"].update(source="external"),
    lambda m: m["definition"]["exposes"][0].update(access=1),
    lambda m: m["definition"]["exposes"][0]["features"].pop(),
    lambda m: m["definition"]["exposes"][0]["features"].append(m["definition"]["exposes"][0]["features"][0]),
    lambda m: m["definition"]["exposes"][0]["features"][2].update(value_step=1),
    lambda m: m["definition"]["exposes"][0]["features"][0].update(value_min=False),
])
def test_bht_bad_native_exposure_refused(mutate):
    item = bht_metadata()
    mutate(item)
    assert not BhtObservationCodec.matches_metadata(item)


def test_tv02_reported_end_boundary_translation_and_single_slot():
    codec = Tv02ObservationCodec()
    snapshot = codec.observe({"working_day": "separate",
                              "schedule_monday": "04:00/20 24:00/22",
                              "schedule_sunday": "24:00/19.5"},
                             ObservationSnapshot.empty(), retained=False)
    assert snapshot.week_schedule["monday"] == [{"start_minute": 0, "temperature": 20},
                                                 {"start_minute": 240, "temperature": 22}]
    assert snapshot.week_schedule["sunday"] == [{"start_minute": 0, "temperature": 19.5}]
    assert snapshot.week_schedule["friday"] is None
    detail = snapshot.observation
    assert detail["kind"] == "days"
    assert detail["status"] == "cached"
    assert detail["days"]["monday"]["status"] == "cached"
    assert detail["source_days"] == {day: day for day in DAYS}
    assert detail["mode_hint"] == "separate"
    assert codec.capabilities["temperature_step"] == 0.1


@pytest.mark.parametrize("retained", [False, True])
def test_tv02_group_mode_observation_has_mapping_hint_but_no_active_week(retained):
    codec = Tv02ObservationCodec()
    seen = codec.observe({"working_day": "mon_fri+sat+sun",
                          "schedule_monday": "04:00/20 24:00/22",
                          "schedule_tuesday": "24:00/19"}, ObservationSnapshot.empty(), retained=retained)
    assert seen.observation["source_days"]["friday"] == "monday"
    assert seen.observation["source_days"]["sunday"] == "sunday"
    assert seen.observation["days"]["tuesday"]["events"] == [{"start_minute": 0, "temperature": 19}]
    assert seen.week_schedule == dict.fromkeys(DAYS)


def test_tv02_mode_loss_and_change_never_reuses_previous_data():
    codec = Tv02ObservationCodec()
    before = codec.observe({"working_day": "separate", "schedule_monday": "24:00/20"},
                           ObservationSnapshot.empty(), retained=False)
    previous = deepcopy(before)
    changed = codec.observe({"working_day": "mon_sun", "schedule_monday": "24:00/20"},
                            before, retained=False)
    assert before == previous
    assert changed.observation["days"] == {}
    assert changed.observation["source_days"] == {day: "monday" for day in DAYS}
    assert changed.week_schedule == dict.fromkeys(DAYS)
    after = codec.observe({"schedule_monday": "24:00/21"}, changed, retained=False)
    assert after.observation["days"]["monday"]["events"][0]["temperature"] == 21
    invalid = codec.observe({"working_day": "bogus", "schedule_monday": "24:00/20"},
                            after, retained=False)
    assert invalid.observation["status"] == "invalid"
    assert invalid.observation["mode_hint"] is None and "source_days" not in invalid.observation
    assert invalid.observation["days"] == {}
    assert invalid.week_schedule == dict.fromkeys(DAYS)


def test_tv02_optimistic_composite_is_not_report_and_missing_mode_not_active_week():
    codec = Tv02ObservationCodec()
    empty = ObservationSnapshot.empty()
    assert codec.observe({"schedule": {"week_day": "monday", "schedule": "24:00/20"}}, empty, retained=False) is None
    named = codec.observe({"schedule_monday": "24:00/20"}, empty, retained=True)
    assert named.observation["days"]["monday"]["status"] == "cached"
    assert named.observation["mode_hint"] is None
    assert named.week_schedule == dict.fromkeys(DAYS)


@pytest.mark.parametrize("bad", [
    None, "", "00:00/20 24:00/21", "04:15/20 24:00/21", "04:30/20 04:10/21 24:00/20",
    "04:00/20 04:00/21 24:00/20", "04:00/20 23:50/21", "24:10/21",
    "24:00/31", "24:00/NaN", "24:00/19.25", "04:00/20  24:00/21",
])
def test_tv02_invalid_day_clears_previous_plan(bad):
    codec = Tv02ObservationCodec()
    initial = codec.observe({"working_day": "separate", "schedule_monday": "24:00/20",
                             "schedule_tuesday": "24:00/21"}, ObservationSnapshot.empty(), retained=False)
    invalid = codec.observe({"schedule_monday": bad}, initial, retained=False)
    assert invalid.week_schedule["monday"] is None
    assert invalid.observation["days"]["monday"]["status"] == "invalid"
    assert invalid.observation["days"]["monday"]["events"] == []
    assert invalid.week_schedule["tuesday"] == initial.week_schedule["tuesday"]
    assert initial.week_schedule["monday"][0]["temperature"] == 20


@pytest.mark.parametrize("retained", [True, False])
def test_bht_complete_exact_program_and_equal_adjacent_events(retained):
    codec = BhtObservationCodec()
    snapshot = codec.observe({"program": PROGRAM}, ObservationSnapshot.empty(), retained=retained)
    groups = snapshot.observation["groups"]
    assert snapshot.observation["kind"] == "groups"
    assert snapshot.observation["status"] == "cached"
    assert groups["weekdays"]["days"] == list(DAYS[:5])
    assert groups["weekdays"]["events"] == [
        {"start_minute": 0, "temperature": 17}, {"start_minute": 367, "temperature": 21.5},
        {"start_minute": 555, "temperature": 21.5}, {"start_minute": 1200, "temperature": 17},
    ]
    assert snapshot.week_schedule["friday"] == groups["weekdays"]["events"]
    assert snapshot.week_schedule["sunday"][-1] == {"start_minute": 1439, "temperature": 17.5}
    assert groups["weekdays"]["prefix_unknown"] is False


def test_bht_non_midnight_start_visible_event_only_not_invented_carry():
    codec = BhtObservationCodec()
    snapshot = codec.observe({"program": {**PROGRAM, "weekdays_p1_hour": 4}},
                             ObservationSnapshot.empty(), retained=False)
    group = snapshot.observation["groups"]["weekdays"]
    assert group["prefix_unknown"] is True
    assert group["events"][0] == {"start_minute": 240, "temperature": 17}
    assert all(snapshot.week_schedule[d] is None for d in DAYS[:5])
    assert snapshot.week_schedule["saturday"] is not None


@pytest.mark.parametrize("raw", [
    None, {}, {k: v for k, v in PROGRAM.items() if k != "sunday_p4_hour"},
    {**PROGRAM, "extra": 1}, {**PROGRAM, "weekdays_p1_hour": False},
    {**PROGRAM, "weekdays_p1_temperature": float("nan")},
    {**PROGRAM, "weekdays_p1_temperature": 10**1000},
    {**PROGRAM, "weekdays_p1_temperature": 17.2},
    {**PROGRAM, "weekdays_p2_hour": 0, "weekdays_p2_minute": 0},
])
def test_bht_incomplete_or_invalid_whole_program_discards_all_previous_data(raw):
    codec = BhtObservationCodec()
    valid = codec.observe({"program": PROGRAM}, ObservationSnapshot.empty(), retained=False)
    invalid = codec.observe({"program": raw}, valid, retained=False)
    assert invalid.week_schedule == dict.fromkeys(DAYS)
    assert invalid.observation["status"] == "invalid"
    assert all(group["events"] == [] for group in invalid.observation["groups"].values())
    assert codec.observe({"battery": 50}, valid, retained=False) is None


def test_tv02_visible_off_grid_temperature_is_not_rounded():
    seen = Tv02ObservationCodec().observe({"working_day": "separate", "schedule_wednesday": "24:00/19.3"},
                                           ObservationSnapshot.empty(), retained=False)
    assert seen.week_schedule["wednesday"] == [{"start_minute": 0, "temperature": 19.3}]
    assert seen.observation["status"] == "cached"
