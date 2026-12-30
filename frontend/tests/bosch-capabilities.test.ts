// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../src/thermostat-schedule-card";
import type { ThermostatScheduleCard } from "../src/thermostat-schedule-card";
import { moveBoundary, setTemperature } from "../src/segment-editing";

// A synthetic normalized Bosch fixture: no live HA or MQTT connection.
const entity = "sensor.bosch_schedule";
const identity = "a".repeat(64);
const eligibleDays = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
const capabilities = { min_temperature: 5, max_temperature: 30, temperature_step: 0.1, time_step: 1, max_segments: 10 };
const tenSegments = [
  { start_minute: 0, temperature: 17.1 },
  { start_minute: 183, temperature: 18.2 },
  { start_minute: 421, temperature: 19.3 },
  { start_minute: 537, temperature: 20.4 },
  { start_minute: 612, temperature: 21.5 },
  { start_minute: 735, temperature: 22.6 },
  { start_minute: 845, temperature: 23.7 },
  { start_minute: 975, temperature: 19.8 },
  { start_minute: 1127, temperature: 18.9 },
  { start_minute: 1379, temperature: 17.1 },
];
const offGrid = [
  { start_minute: 0, temperature: 17.1 },
  { start_minute: 367, temperature: 19.03 },
  { start_minute: 1207, temperature: 18.2 },
];
const shorterDay = [
  { start_minute: 0, temperature: 16.5 },
  { start_minute: 403, temperature: 21.2 },
  { start_minute: 1187, temperature: 18.4 },
];
const week = Object.fromEntries(eligibleDays.map(day => [day, day === "wednesday" ? tenSegments : day === "tuesday" ? offGrid : shorterDay]));

function createHass(
  callService: (domain: string, service: string, data: Record<string, unknown>) => Promise<unknown>,
  patch: Record<string, unknown> = {},
) {
  return {
    language: "en", config: { time_zone: "Europe/Vienna" }, callService,
    states: { [entity]: { state: "ready", attributes: {
      thermostat_schedule: true, model: "Bosch BTH-RA", friendly_name: "Synthetic Bosch schedule", capabilities,
      week_schedule: week, device_identity: identity, write_eligible_days: eligibleDays, ...patch,
    } } },
  };
}

async function mount() {
  const callService = vi.fn(async (_domain: string, _service: string, _data: Record<string, unknown>) => {});
  const card = document.createElement("thermostat-schedule-card") as ThermostatScheduleCard;
  card.setConfig({ entity });
  card.hass = createHass(callService);
  document.body.append(card);
  await card.updateComplete;
  return { card, callService };
}
function button(card: ThermostatScheduleCard, selector: string) {
  return card.shadowRoot!.querySelector<HTMLButtonElement>(selector)!;
}
function intervals(card: ThermostatScheduleCard) {
  return [...card.shadowRoot!.querySelectorAll<HTMLButtonElement>(".interval-edit")];
}
function input(card: ThermostatScheduleCard, type: string) {
  return card.shadowRoot!.querySelector<HTMLInputElement>(`input[type=${type}]`)!;
}
async function setInput(card: ThermostatScheduleCard, type: string, value: string) {
  const field = input(card, type);
  field.value = value;
  field.dispatchEvent(new Event("input"));
  await card.updateComplete;
}
async function click(card: ThermostatScheduleCard, selector: string) {
  button(card, selector).click();
  await card.updateComplete;
}

describe("Bosch-compatible normalized schedule UI", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-01-07T11:15:00Z")); // Wednesday in Vienna
  });
  afterEach(() => {
    document.body.replaceChildren();
    vi.useRealTimers();
  });

  it("uses the minute/tenth-degree grid without rounding untouched hundredths and clamps to the model's bounds", () => {
    const report = [
      { start_minute: 0, temperature: 17.1 },
      { start_minute: 367, temperature: 19.03 },
      { start_minute: 421, temperature: 19.3 },
    ];
    const moved = moveBoundary(report, 2, 423.4, capabilities);
    expect(moved).toEqual([report[0], report[1], { start_minute: 423, temperature: 19.3 }]);
    expect(setTemperature(moved!, 2, 19.36, capabilities)).toEqual([
      report[0], report[1], { start_minute: 423, temperature: 19.4 },
    ]);
    expect(setTemperature(report, 2, 4.9, capabilities)?.[2].temperature).toBe(5);
    expect(setTemperature(report, 2, 30.1, capabilities)?.[2].temperature).toBe(30);
    expect(report[1].temperature).toBe(19.03);
  });

  it("allows ten segments and exposes exact minute and tenth-degree editing limits", async () => {
    const { card, callService } = await mount();
    expect(intervals(card)).toHaveLength(10);
    intervals(card)[2].click();
    await card.updateComplete;
    expect(input(card, "time").value).toBe("07:01");
    expect(input(card, "time").step).toBe("60");
    expect(input(card, "number").step).toBe("0.1");
    expect(input(card, "number").min).toBe("5");
    expect(input(card, "number").max).toBe("30");
    expect(button(card, ".add-interval").disabled).toBe(true);
    await click(card, ".remove-interval");
    expect(intervals(card)).toHaveLength(9);
    await click(card, ".add-interval");
    expect(intervals(card)).toHaveLength(10);
    expect(button(card, ".add-interval").disabled).toBe(true);
    await click(card, ".discard");
    expect(intervals(card)).toHaveLength(10);
    intervals(card)[2].click();
    await card.updateComplete;
    await setInput(card, "time", "07:03");
    await setInput(card, "number", "19.4");
    expect(input(card, "time").value).toBe("07:03");
    expect(button(card, ".save").disabled).toBe(false);
    for (const invalid of ["4.9", "30.1", "19.44"]) {
      await setInput(card, "number", invalid);
      expect(button(card, ".save").disabled).toBe(true);
    }
    for (const valid of ["5", "30", "19.4"]) {
      await setInput(card, "number", valid);
      expect(button(card, ".save").disabled).toBe(false);
    }
    expect(callService).not.toHaveBeenCalled();
  });

  it("keeps off-grid reported hundredths visible and uses the exact original CAS baseline when the user corrects them", async () => {
    const { card, callService } = await mount();
    await click(card, '.day-chip[data-day="tuesday"]');
    expect(intervals(card)[1].textContent).toContain("19.03");
    intervals(card)[1].click();
    await card.updateComplete;
    expect(input(card, "time").value).toBe("06:07");
    expect(input(card, "number").value).toBe("19.03");
    await setInput(card, "time", "06:08");
    expect(input(card, "number").value).toBe("19.03");
    expect(button(card, ".save").disabled).toBe(true);
    await setInput(card, "number", "19.1");
    expect(button(card, ".save").disabled).toBe(false);
    expect(callService).not.toHaveBeenCalled();
    await click(card, ".save");
    const desired = [offGrid[0], { start_minute: 368, temperature: 19.1 }, offGrid[2]];
    expect(callService).toHaveBeenCalledTimes(1);
    expect(callService).toHaveBeenCalledWith("thermostat_schedule", "save_day", {
      entity_id: entity, expected_device_identity: identity, day: "tuesday",
      expected: offGrid, segments: desired, request_id: expect.any(String),
    });
    const requestId = callService.mock.calls[0][2].request_id;
    card.hass = createHass(callService, {
      week_schedule: { ...week, tuesday: desired },
      save_operation: { request_id: requestId, day: "tuesday", status: "confirmed", evidence: "synthetic report" },
    });
    await card.updateComplete;
    expect(button(card, ".save").disabled).toBe(true);
  });

  it("blocks writes when the entire week is ineligible and requires a fresh explicit copy review after eligibility returns", async () => {
    const { card, callService } = await mount();
    await click(card, ".copy-day");
    await click(card, '.day-chip[data-day="thursday"]');
    await click(card, ".copy-apply");
    await click(card, ".finish-copy");
    await click(card, '.day-chip[data-day="thursday"]');
    expect(intervals(card)).toHaveLength(10);
    expect(button(card, ".save").disabled).toBe(false);
    card.hass = createHass(callService, { write_eligible_days: [] });
    await card.updateComplete;
    expect(button(card, ".save").disabled).toBe(true);
    expect(button(card, ".copy-day").disabled).toBe(true);
    expect(card.shadowRoot!.textContent).toContain("Waiting for fresh schedule");
    card.hass = createHass(callService);
    await card.updateComplete;
    expect(button(card, ".save").disabled).toBe(true);
    expect(callService).not.toHaveBeenCalled();
    await click(card, '.review-copy[data-day="thursday"]');
    await click(card, ".copy-apply");
    await click(card, ".finish-copy");
    await click(card, '.day-chip[data-day="thursday"]');
    expect(button(card, ".save").disabled).toBe(false);
    expect(callService).not.toHaveBeenCalled();
    // A replacement device with the same entity and identical reports cannot unlock this draft.
    card.hass = createHass(callService, { device_identity: "b".repeat(64) });
    await card.updateComplete;
    expect(button(card, ".save").disabled).toBe(true);
    button(card, ".save").click();
    expect(callService).not.toHaveBeenCalled();
    card.hass = createHass(callService);
    await card.updateComplete;
    expect(button(card, ".save").disabled).toBe(true);
    await click(card, '.review-copy[data-day="thursday"]');
    await click(card, ".copy-apply");
    await click(card, ".finish-copy");
    await click(card, '.day-chip[data-day="thursday"]');
    expect(button(card, ".save").disabled).toBe(false);
    await click(card, ".save");
    expect(callService).toHaveBeenCalledTimes(1);
    expect(callService).toHaveBeenCalledWith("thermostat_schedule", "save_day", {
      entity_id: entity, expected_device_identity: identity, day: "thursday",
      expected: shorterDay, segments: tenSegments, request_id: expect.any(String),
      expected_copy_sources: [{ day: "wednesday", expected: tenSegments }],
    });
    const requestId = callService.mock.calls[0][2].request_id;
    card.hass = createHass(callService, {
      week_schedule: { ...week, thursday: tenSegments },
      save_operation: { request_id: requestId, day: "thursday", status: "confirmed", evidence: "synthetic report" },
    });
    await card.updateComplete;
    expect(button(card, ".save").disabled).toBe(true);
  });
});
