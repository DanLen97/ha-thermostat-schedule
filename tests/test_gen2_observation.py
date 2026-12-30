"""Native Gen2 schedule text is never a verified bank snapshot."""
import json
from pathlib import Path

import pytest

from custom_components.thermostat_schedule.gen2_observation import Gen2ObservationCodec
from custom_components.thermostat_schedule.observation import ObservationSnapshot
from custom_components.thermostat_schedule.schedule import DAYS

FIXTURES = json.loads((Path(__file__).parents[1] / "docs/research/sonoff-gen2-fixtures.json").read_text())


def metadata(model="TRV-ZBT"):
    return {"model_id": model, "definition": {"model": model, "source": "native", "exposes": [
        {"type": "enum", "property": key, "access": 7, "values": ["1", "2", "3"]}
        for key in ("schedule_group_to_edit", "schedule_active_group")
    ] + [{"type": "text", "property": f"weekly_schedule_{day}", "access": 7} for day in DAYS]}}


@pytest.mark.parametrize("model", ["TRV-ZBT", "TRV-ZBL"])
def test_exact_native_model_and_documented_exposes(model):
    assert Gen2ObservationCodec.matches_metadata(metadata(model))
    row = metadata(model)
    row["model_id"] = "TRVZB"
    assert not Gen2ObservationCodec.matches_metadata(row)
    row = metadata(model)
    row["definition"]["exposes"][0]["values"] = ["1", "2", "3", "4"]
    assert not Gen2ObservationCodec.matches_metadata(row)
    row = metadata(model)
    row["definition"]["exposes"].append(row["definition"]["exposes"][0])
    assert not Gen2ObservationCodec.matches_metadata(row)


@pytest.mark.parametrize("model", ["TRV-ZBT", "TRV-ZBL"])
def test_pinned_actual_converter_reports_are_unverified(model):
    codec = Gen2ObservationCodec()
    packet = FIXTURES["models"][model]["reports"]["monday_thursday"]["mqtt_report"]
    result = codec.observe(packet, ObservationSnapshot.empty(), retained=False)
    assert result.observation["kind"] == "bank_unverified"
    assert result.observation["status"] == "unverified"
    assert result.observation["bank_hint"] == "2"
    assert set(result.observation["days"]) == {"monday", "thursday"}
    assert all(value is None for value in result.week_schedule.values())
    assert result.observation["days"]["monday"]["events"][1] == {"start_minute": 367, "temperature": 21.5}
    assert codec.observe({"battery": 90}, result, retained=False) is None
    packet = {"schedule_group_to_edit": "3", "weekly_schedule_sunday": "00:00/18 06:07/21.03"}
    second = codec.observe(packet, result, retained=True)
    assert set(second.observation["days"]) == {"sunday"}
    assert second.observation["days"]["sunday"]["events"][-1]["temperature"] == 21.03
    assert second.observation["bank_hint"] == "3"
    assert all(value is None for value in second.week_schedule.values())
    third = codec.observe({"schedule_group_to_edit": "2"}, second, retained=False)
    assert third.observation["days"] == {}
    assert third.observation["bank_hint"] == "2"


@pytest.mark.parametrize("raw", ["", "00:00/18 06:07/20 06:07/21", "00:00/18 24:00/21", "00:00/4", 1, None])
def test_bad_native_value_never_becomes_schedule(raw):
    result = Gen2ObservationCodec().observe({"schedule_group_to_edit": "1", "weekly_schedule_monday": raw},
                                           ObservationSnapshot.empty(), retained=False)
    assert result.observation["days"]["monday"]["status"] == "invalid"
    assert result.observation["days"]["monday"]["events"] == []
    assert all(value is None for value in result.week_schedule.values())


def test_no_bank_inference_from_previous_packet_or_status():
    codec = Gen2ObservationCodec()
    first = codec.observe({"schedule_group_to_edit": "2", "weekly_schedule_monday": "00:00/18"},
                          ObservationSnapshot.empty(), retained=False)
    next_value = codec.observe({"weekly_schedule_tuesday": "06:00/20"}, first, retained=False)
    assert next_value.observation["bank_hint"] is None
    assert next_value.observation["days"]["tuesday"]["prefix_unknown"] is True
    assert set(next_value.observation["days"]) == {"tuesday"}
    assert codec.observe({"weekly_schedule_status":"success"}, next_value, retained=False) is None
    active = codec.observe({"schedule_active_group":"3"}, next_value, retained=False)
    assert active.observation["bank_hint"] is None
    assert active.observation["days"] == {}
