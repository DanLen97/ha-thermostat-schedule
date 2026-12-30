"""Native Danfoss Ally passive schedule observation contract."""
import pytest

from custom_components.thermostat_schedule.danfoss_observation import DanfossObservationCodec
from custom_components.thermostat_schedule.observation import ObservationSnapshot
from custom_components.thermostat_schedule.schedule import DAYS


def test_paired_nonmidnight_observation_preserves_events_without_inventing_prefix():
    codec = DanfossObservationCodec()
    previous = ObservationSnapshot.empty()
    observed = codec.observe({
        "schedule_monday": "06:01/21.55 22:00/17",
        "weekly_schedule": {"days": ["monday"], "transitions": [
            {"time": 361, "heating_setpoint": 21.55},
            {"time": 1320, "heating_setpoint": 17},
        ]},
    }, previous, retained=False)
    assert observed is not None
    assert observed.week_schedule["monday"] is None
    assert observed.observation == {"kind": "days", "status": "cached", "days": {
        "monday": {"status": "cached", "prefix_unknown": True, "events": [
            {"start_minute": 361, "temperature": 21.55},
            {"start_minute": 1320, "temperature": 17.0},
        ]},
    }}
    assert previous.week_schedule["monday"] is None
    assert previous.observation is None


def paired(day="monday", text="00:00/19.5 06:01/22 06:02/22", transitions=None):
    if transitions is None:
        transitions = [
            {"time": 0, "heating_setpoint": 19.5},
            {"time": 361, "heating_setpoint": 22.0},
            {"time": 362, "heating_setpoint": 22.0},
        ]
    return {f"schedule_{day}": text,
            "weekly_schedule": {"days": [day], "transitions": transitions}}


def test_complete_midnight_day_is_cached_even_if_nonretained_and_no_boundary_lost():
    codec = DanfossObservationCodec()
    expected = [
        {"start_minute": 0, "temperature": 19.5},
        {"start_minute": 361, "temperature": 22.0},
        {"start_minute": 362, "temperature": 22.0},
    ]
    live = codec.observe(paired(), ObservationSnapshot.empty(), retained=False)
    retained = codec.observe(paired(), ObservationSnapshot.empty(), retained=True)
    assert live == retained
    assert live.week_schedule["monday"] == expected
    assert live.observation["days"]["monday"] == {
        "status": "cached", "prefix_unknown": False, "events": expected,
    }
    assert not hasattr(codec, "encode_day")
    assert not hasattr(codec, "read_requests")


def test_empty_is_not_missing_or_invalid_and_other_day_survives():
    codec = DanfossObservationCodec()
    old = codec.observe(paired(), ObservationSnapshot.empty(), retained=False)
    old = codec.observe(paired(day="tuesday"), old, retained=False)
    assert codec.observe({"battery": 75}, old, retained=False) is None
    empty = codec.observe(paired(text="", transitions=[]), old, retained=False)
    assert empty.week_schedule["monday"] is None
    assert empty.observation["days"]["monday"] == {
        "status": "empty", "prefix_unknown": True, "events": [],
    }
    assert empty.week_schedule["tuesday"] == old.week_schedule["tuesday"]
    assert old.observation["days"]["monday"]["status"] == "cached"
    invalid = codec.observe({"schedule_monday": ""}, old, retained=False)
    assert invalid.observation["days"]["monday"]["status"] == "invalid"
    assert invalid.week_schedule["monday"] is None
    assert invalid.observation["days"]["tuesday"]["status"] == "cached"


def test_invalid_clock_clears_all_cached_plans_without_claiming_empty_or_restoring():
    codec = DanfossObservationCodec()
    old = codec.observe(paired(), ObservationSnapshot.empty(), retained=False)
    old = codec.observe(paired(day="tuesday"), old, retained=False)
    cleared = codec.observe({
        **paired(day="friday"),
        "system_status_code": "low_battery,invalid_clock_information",
    }, old, retained=False)
    assert all(value is None for value in cleared.week_schedule.values())
    assert cleared.observation is None
    assert codec.observe({"system_status_code": "ok"}, cleared, retained=False) is None
    assert old.week_schedule["monday"] is not None
    new = codec.observe(paired(day="friday"), cleared, retained=False)
    assert new.week_schedule["friday"] is not None
    assert new.week_schedule["monday"] is None


def test_mixed_or_unknown_day_report_invalidates_relevant_cache_not_unrelated_day():
    codec = DanfossObservationCodec()
    old = codec.observe(paired(), ObservationSnapshot.empty(), retained=False)
    old = codec.observe(paired(day="tuesday"), old, retained=False)
    old = codec.observe(paired(day="wednesday"), old, retained=False)
    mixed = paired()
    mixed["schedule_tuesday"] = mixed["schedule_monday"]
    invalid = codec.observe(mixed, old, retained=False)
    assert invalid.week_schedule["monday"] is None
    assert invalid.week_schedule["tuesday"] is None
    assert invalid.week_schedule["wednesday"] == old.week_schedule["wednesday"]
    assert invalid.observation["days"]["wednesday"]["status"] == "cached"
    # If only an unknown/away day or unclassifiable generic schedule exists,
    # no cached day can be identified as the one that remains trustworthy.
    unknown = codec.observe({"weekly_schedule": {"days": ["away_or_vacation"], "transitions": []}},
                            old, retained=True)
    assert all(value is None for value in unknown.week_schedule.values())
    assert all(day["status"] == "invalid" for day in unknown.observation["days"].values())


def test_exact_native_model_expose_signature_and_no_alias_promotion():
    codec = DanfossObservationCodec()
    for raw in ("eTRV0100", "eTRV0101", "eTRV0103"):
        metadata = {"model_id": raw, "definition": {"model": "014G2461", "source": "native",
                    "exposes": [{"property": f"schedule_{day}", "type": "text", "access": 7}
                                for day in DAYS]}}
        assert codec.matches_metadata(metadata)
    assert not codec.matches_metadata({**metadata, "model_id": "TRV001"})
    assert not codec.matches_metadata({**metadata, "model_id": "TRV003"})
    assert not codec.matches_metadata({**metadata, "model_id": "eT093WRO"})
    assert not codec.matches_metadata({**metadata, "model_id": "eT093WRG"})
    definition = metadata["definition"]
    for alias in ("014G2463", "UK7004240", "701721"):
        assert not codec.matches_metadata({**metadata, "definition": {**definition, "model": alias}})
    assert not codec.matches_metadata({**metadata, "definition": {**definition, "source": "external"}})
    assert not codec.matches_metadata({**metadata, "definition": {key: value for key, value in definition.items()
                                                                  if key != "source"}})
    entries = definition["exposes"]
    for changed in (
        entries[:-1], [*entries, entries[0]],
        [{**entries[0], "type": "numeric"}, *entries[1:]],
        [{**entries[0], "access": 3}, *entries[1:]],
        [{**entries[0], "access": True}, *entries[1:]],
    ):
        assert not codec.matches_metadata({**metadata, "definition": {**definition, "exposes": changed}})


@pytest.mark.parametrize("mutate", [
    lambda payload: payload.pop("weekly_schedule"),
    lambda payload: payload.pop("schedule_monday"),
    lambda payload: payload["weekly_schedule"].update(days=["monday", "tuesday"]),
    lambda payload: payload["weekly_schedule"].update(days=["monday", "away_or_vacation"]),
    lambda payload: payload["weekly_schedule"]["transitions"][0].update(cooling_setpoint=20),
    lambda payload: payload["weekly_schedule"]["transitions"][0].update(heating_setpoint=19),
    lambda payload: payload["weekly_schedule"]["transitions"][0].update(time=True),
    lambda payload: payload["weekly_schedule"]["transitions"][0].update(heating_setpoint=True),
    lambda payload: payload["weekly_schedule"]["transitions"][0].update(heating_setpoint=float("nan")),
    lambda payload: payload["weekly_schedule"]["transitions"][1].update(time=0),
    lambda payload: payload.update(schedule_monday="00:00/19.5 06:00/22"),
    lambda payload: payload.update(schedule_monday=""),
    lambda payload: payload.update(schedule_monday="00:00/19.5 24:00/22"),
    lambda payload: payload.update(schedule_monday="00:00/4.99"),
    lambda payload: payload.update(schedule_monday="00:00/35.01"),
    lambda payload: payload.update(schedule_monday="00:00/19.001"),
    lambda payload: payload.update(schedule_monday="00:00/19.5  06:01/22 06:02/22"),
    lambda payload: payload.update(schedule_monday="00:00/19.5 01:00/20 02:00/20 03:00/20 04:00/20 05:00/20 06:00/20"),
])
def test_malformed_mismatched_or_non_heat_report_never_displays_day(mutate):
    codec = DanfossObservationCodec()
    old = codec.observe(paired(), ObservationSnapshot.empty(), retained=False)
    report = paired()
    mutate(report)
    invalid = codec.observe(report, old, retained=False)
    assert invalid.week_schedule["monday"] is None
    assert invalid.observation["days"]["monday"] == {
        "status": "invalid", "prefix_unknown": True, "events": [],
    }
    assert old.week_schedule["monday"] is not None

def test_adjacent_cached_day_never_implies_pre_midnight_carry():
    codec = DanfossObservationCodec()
    old = codec.observe(paired(day="sunday"), ObservationSnapshot.empty(), retained=True)
    observed = codec.observe(paired(text="06:01/21.55", transitions=[
        {"time": 361, "heating_setpoint": 21.55},
    ]), old, retained=False)
    assert observed.week_schedule["sunday"] == old.week_schedule["sunday"]
    assert observed.week_schedule["monday"] is None
    assert observed.observation["days"]["monday"] == {
        "status": "cached", "prefix_unknown": True,
        "events": [{"start_minute": 361, "temperature": 21.55}],
    }
