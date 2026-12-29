// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../src/thermostat-schedule-card";
import type { ThermostatScheduleCard } from "../src/thermostat-schedule-card";

const entity = "sensor.study_schedule";
const capabilities = { min_temperature: 4, max_temperature: 35, temperature_step: 0.5, time_step: 15, max_segments: 6 };
const monday = [{ start_minute: 0, temperature: 16.5 }, { start_minute: 360, temperature: 21 }];
const tuesday = [{ start_minute: 0, temperature: 18 }, { start_minute: 450, temperature: 22.5 }];
function hass(schedule: Record<string, unknown>, state = "ready", timezone = "Europe/Vienna") {
  return {
    language: "en", config: { time_zone: timezone },
    states: { [entity]: { state, attributes: { model: "SONOFF TRVZB", friendly_name: "Study plan", capabilities, week_schedule: schedule } } }
  };
}
async function mount(schedule: Record<string, unknown>, state = "ready", timezone?: string) {
  const card = document.createElement("thermostat-schedule-card") as ThermostatScheduleCard;
  card.setConfig({ entity });
  card.hass = hass(schedule, state, timezone);
  document.body.append(card);
  await card.updateComplete;
  return card;
}
function root(card: ThermostatScheduleCard) { return card.shadowRoot!; }
function dayButtons(card: ThermostatScheduleCard) { return [...root(card).querySelectorAll<HTMLButtonElement>(".day-chip")]; }

describe("read-only native schedule card", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-01-05T23:30:00Z")); // Mon UTC, Tue Vienna
  });
  afterEach(() => {
    document.body.replaceChildren();
    vi.useRealTimers();
  });

  it("binds one sensor, picks the current HA weekday, and displays its exact temperatures", async () => {
    const card = await mount({ monday, tuesday });
    const buttons = dayButtons(card);
    expect(buttons).toHaveLength(7);
    expect(buttons[1].getAttribute("aria-pressed")).toBe("true");
    expect(root(card).querySelector("svg[role='img']")).not.toBeNull();
    expect(root(card).querySelector(".interval-list")?.textContent).toContain("22.5");
    expect(root(card).querySelector(".interval-list")?.textContent).toContain("07:30");
    expect(root(card).querySelectorAll("input")).toHaveLength(0);
    expect(root(card).textContent).not.toContain("Save");
    expect(root(card).querySelectorAll("select")).toHaveLength(0);
  });

  it("uses whole-day chips for navigation and preserves choice when HA reports updated state", async () => {
    const card = await mount({ monday, tuesday });
    dayButtons(card)[0].click();
    await card.updateComplete;
    expect(dayButtons(card)[0].getAttribute("aria-pressed")).toBe("true");
    expect(root(card).querySelector(".interval-list")?.textContent).toContain("16.5");
    card.hass = hass({ monday: [{ start_minute: 0, temperature: 19 }], tuesday });
    await card.updateComplete;
    expect(dayButtons(card)[0].getAttribute("aria-pressed")).toBe("true");
    expect(root(card).querySelector(".interval-list")?.textContent).toContain("19");
  });

  it("renders unknown days honestly and never fabricates a graph", async () => {
    const card = await mount({ monday, tuesday: null });
    expect(root(card).querySelector("svg[role='img']")).toBeNull();
    expect(root(card).textContent).toContain("No reported schedule");
    dayButtons(card)[0].click();
    await card.updateComplete;
    expect(root(card).querySelector("svg[role='img']")).not.toBeNull();
  });

  it.each([
    [{ start_minute: 15, temperature: 20 }],
    [{ start_minute: 0, temperature: 20 }, { start_minute: 0, temperature: 21 }],
    [{ start_minute: 0, temperature: "20" }],
    [{ start_minute: 0, temperature: 99 }],
    []
  ].map(plan => ({plan})))("rejects malformed or out-of-range reports without fabricating a chart: %j", async ({plan}) => {
    const card = await mount({ tuesday: plan });
    expect(root(card).querySelector("svg[role='img']")).toBeNull();
    expect(root(card).textContent).toContain("No reported schedule");
  });

  it("preserves legitimate off-grid boundaries from read-only reports", async () => {
    const card = await mount({ tuesday: [{ start_minute: 0, temperature: 17 }, { start_minute: 427, temperature: 22 }] });
    expect(root(card).querySelector(".interval-list")?.textContent).toContain("07:07");
  });

  it("distinguishes a cached schedule from a live report without claiming device confirmation", async () => {
    const card = await mount({ tuesday });
    const cached = hass({ tuesday });
    card.hass = { ...cached, states: { [entity]: { ...cached.states[entity], attributes: { ...cached.states[entity].attributes, schedule_freshness: { tuesday: "cached" } } } } };
    await card.updateComplete;
    expect(root(card).querySelector(".freshness")?.textContent).toContain("Cached");
    expect(root(card).querySelector("svg[role='img']")).not.toBeNull();
  });
  it("labels unavailable data rather than representing stale schedule as current", async () => {
    const card = await mount({ tuesday }, "unavailable");
    expect(root(card).querySelector("svg[role='img']")).toBeNull();
    expect(root(card).textContent).toContain("Unavailable");
  });

  it("retains the configured schedule sensor when HA removes its attributes offline", async () => {
    const card = await mount({ tuesday });
    const ctor = customElements.get("thermostat-schedule-card") as typeof ThermostatScheduleCard;
    const editor = ctor.getConfigElement() as HTMLElement & { hass: unknown; setConfig(config: unknown): void; updateComplete: Promise<boolean> };
    editor.hass = hass({ tuesday });
    editor.setConfig({ type: "custom:thermostat-schedule-card", entity });
    document.body.append(editor);
    await editor.updateComplete;
    const offline = {
      language: "en", config: { time_zone: "Europe/Vienna" },
      states: { [entity]: { state: "unavailable", attributes: {} }, "sensor.unrelated": { state: "unavailable", attributes: {} }, "sensor.temperature": { state: "19", attributes: { unit_of_measurement: "°C" } } }
    };
    card.hass = offline;
    editor.hass = offline;
    await Promise.all([card.updateComplete, editor.updateComplete]);
    const select = editor.shadowRoot!.querySelector("select")!;
    expect(select.value).toBe(entity);
    expect([...select.options].map(option => option.value)).toEqual(["", entity]);
    expect(root(card).querySelector("svg[role='img']")).toBeNull();
    expect(root(card).textContent).toContain("Unavailable");
    expect(ctor.getStubConfig(offline, [], []).entity).toBe("");
  });
  it("discovers offline schedule sensors from invariant model and capability attributes only", async () => {
    const offline = {
      language: "en", states: {
        [entity]: { state: "unavailable", attributes: { model: "SONOFF TRVZB", capabilities, friendly_name: "Study plan" } },
        "sensor.unrelated": { state: "unavailable", attributes: { model: "SONOFF TRVZB" } },
        "sensor.other_model": { state: "unavailable", attributes: { model: "Other model", capabilities } },
        "climate.sonoff": { state: "unavailable", attributes: { model: "SONOFF TRVZB", capabilities } }
      }
    };
    const ctor = customElements.get("thermostat-schedule-card") as typeof ThermostatScheduleCard;
    expect(ctor.getStubConfig(offline, [], []).entity).toBe(entity);
    const editor = ctor.getConfigElement() as HTMLElement & { hass: unknown; setConfig(config: unknown): void; updateComplete: Promise<boolean> };
    editor.hass = offline;
    editor.setConfig({ entity: "" });
    document.body.append(editor);
    await editor.updateComplete;
    const select = editor.shadowRoot!.querySelector("select")!;
    expect([...select.options].map(option => option.value)).toEqual(["", entity]);
  });
  it("rejects a missing entity configuration and exposes a native card editor", async () => {
    const card = document.createElement("thermostat-schedule-card") as ThermostatScheduleCard;
    expect(() => card.setConfig({ entity: "" })).toThrow(/entity/i);
    const ctor = customElements.get("thermostat-schedule-card") as typeof ThermostatScheduleCard;
    expect(ctor.getStubConfig(hass({ monday }), [], []).entity).toBe(entity);
    const editor = ctor.getConfigElement() as HTMLElement & { hass: unknown; setConfig(config: unknown): void; updateComplete: Promise<boolean> };
    editor.hass = hass({ monday });
    editor.setConfig({ type: "custom:thermostat-schedule-card", entity });
    document.body.append(editor);
    await editor.updateComplete;
    expect(editor.shadowRoot?.querySelector("select")?.textContent).toContain("Study plan");
  });
});