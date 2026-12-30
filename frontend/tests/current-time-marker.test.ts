// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../src/thermostat-schedule-card";
import type { ThermostatScheduleCard } from "../src/thermostat-schedule-card";

const entity = "sensor.study_schedule";
const capabilities = {min_temperature:4,max_temperature:35,max_segments:6,time_step:15,temperature_step:.5};
const monday = [{start_minute:0,temperature:17},{start_minute:360,temperature:21}];
const tuesday = [{start_minute:0,temperature:18},{start_minute:450,temperature:22.5}];
const week = {monday,tuesday,sunday:monday};
const callService = vi.fn(async()=>{});
function hass(timeZone = "Europe/Vienna") {
  return {language:"en",config:{time_zone:timeZone},
    states:{[entity]:{state:"ready",attributes:{capabilities,week_schedule:week,thermostat_schedule:true,device_identity:"a".repeat(64),write_eligible_days:["monday","tuesday","wednesday","thursday","friday","saturday","sunday"]}}},
    callService};
}
async function mount(timeZone?:string,showPreviews=true) {
  const card = document.createElement("thermostat-schedule-card") as ThermostatScheduleCard;
  card.setConfig({entity,show_day_preview:showPreviews});
  card.hass=hass(timeZone);
  document.body.append(card);
  await card.updateComplete;
  return card;
}
function marker(card:ThermostatScheduleCard) {
  return card.shadowRoot!.querySelector<SVGLineElement>(".chart svg line.current-time-marker");
}
async function selectDay(card:ThermostatScheduleCard,day:string) {
  card.shadowRoot!.querySelector<HTMLButtonElement>('.day-chip[data-day="'+day+'"]')!.click();
  await card.updateComplete;
}
describe("current-time marker",()=>{
  beforeEach(()=>{
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-05T11:07:45Z")); // Monday 12:07 in Vienna
    callService.mockClear();
  });
  afterEach(()=>{
    document.body.replaceChildren();
    vi.useRealTimers();
  });
  it("shows a noninteractive marker at the exact HA local minute of today's selected main chart",async()=>{
    const card=await mount();
    const line=marker(card)!;
    expect(line).not.toBeNull();
    expect(line.closest("svg")).toBe(card.shadowRoot!.querySelector(".chart svg"));
    expect(Number(line.getAttribute("x1"))).toBeCloseTo(214.7403,4);
    expect(line.getAttribute("x2")).toBe(line.getAttribute("x1"));
    expect(line.getAttribute("y1")).toBe("10");
    expect(line.getAttribute("y2")).toBe("110");
    expect(line.getAttribute("pointer-events")).toBe("none");
    const triangle=line.parentElement!.querySelector(".now-triangle")!;
    expect(triangle.getAttribute("pointer-events")).toBe("none");
    expect(line.parentElement!.querySelectorAll(".now-triangle")).toHaveLength(1);
    expect(line.parentElement!.querySelector(".now-tick")).toBeNull();
    expect(line.closest("svg")?.getAttribute("aria-label")).toContain("Current time 12:07");
    expect(card.shadowRoot!.querySelectorAll(".current-time-marker")).toHaveLength(1);
    expect(card.shadowRoot!.querySelector(".day-preview .current-time-marker")).toBeNull();
    await selectDay(card,"tuesday");
    expect(marker(card)).toBeNull();
    await selectDay(card,"monday");
    expect(marker(card)).not.toBeNull();
    expect(callService).not.toHaveBeenCalled();
  });
  it("automatically moves at the next minute boundary without touching an existing draft",async()=>{
    const card=await mount();
    const root=card.shadowRoot!;
    root.querySelectorAll<HTMLButtonElement>(".interval-edit")[1].click();
    await card.updateComplete;
    const field = root.querySelector<HTMLInputElement>("input[type=number]")!;
    field.value="23";
    field.dispatchEvent(new Event("input"));
    await card.updateComplete;
    expect(root.querySelector<HTMLButtonElement>(".save")!.disabled).toBe(false);
    await vi.advanceTimersByTimeAsync(14000);
    await card.updateComplete;
    expect(Number(marker(card)!.getAttribute("x1"))).toBeCloseTo(214.7403,4);
    await vi.advanceTimersByTimeAsync(1000);
    await card.updateComplete;
    expect(Number(marker(card)!.getAttribute("x1"))).toBeCloseTo(214.9889,4);
    expect(marker(card)!.closest("svg")?.getAttribute("aria-label")).toContain("Current time 12:08");
    expect(root.querySelector<HTMLInputElement>("input[type=number]")!.value).toBe("23");
    expect(root.querySelector<HTMLButtonElement>(".save")!.disabled).toBe(false);
    expect(callService).not.toHaveBeenCalled();
  });

  it("keeps the active weekday at HA midnight, removes the old marker and shows the new day at zero",async()=>{
    vi.setSystemTime(new Date("2026-01-05T22:59:50Z"));
    const card=await mount();
    const root=card.shadowRoot!;
    expect(root.querySelector('.day-chip[data-day="monday"]')?.getAttribute("aria-pressed")).toBe("true");
    expect(Number(marker(card)!.getAttribute("x1"))).toBeCloseTo(391.7514,4);
    await vi.advanceTimersByTimeAsync(10000);
    await card.updateComplete;
    expect(root.querySelector('.day-chip[data-day="monday"]')?.getAttribute("aria-pressed")).toBe("true");
    expect(marker(card)).toBeNull();
    await selectDay(card,"tuesday");
    expect(marker(card)?.getAttribute("x1")).toBe("34");
    expect(marker(card)?.closest("svg")?.getAttribute("aria-label")).toContain("Current time 00:00");
    expect(callService).not.toHaveBeenCalled();
  });

  it("shows a newly current day at midnight when it was selected in advance",async()=>{
    vi.setSystemTime(new Date("2026-01-05T22:59:50Z"));
    const card=await mount();
    await selectDay(card,"tuesday");
    expect(marker(card)).toBeNull();
    await vi.advanceTimersByTimeAsync(10000);
    await card.updateComplete;
    expect(marker(card)?.getAttribute("x1")).toBe("34");
    expect(card.shadowRoot!.querySelector('.day-chip[data-day="tuesday"]')?.getAttribute("aria-pressed")).toBe("true");
  });

  it("cleans up the minute timer when disconnected and resumes immediately on reattach",async()=>{
    const before=vi.getTimerCount();
    const card=await mount();
    expect(vi.getTimerCount()).toBe(before+1);
    card.remove();
    expect(vi.getTimerCount()).toBe(before);
    await vi.advanceTimersByTimeAsync(120000);
    document.body.append(card);
    await card.updateComplete;
    expect(marker(card)?.closest("svg")?.getAttribute("aria-label")).toContain("Current time 12:09");
    expect(vi.getTimerCount()).toBe(before+1);
  });

  it("refreshes immediately after visibility returns, even if the browser skipped clock ticks",async()=>{
    const hidden=vi.spyOn(document,"hidden","get").mockReturnValue(false);
    try {
      const card=await mount();
      hidden.mockReturnValue(true);
      document.dispatchEvent(new Event("visibilitychange"));
      expect(vi.getTimerCount()).toBe(0);
      vi.setSystemTime(new Date("2026-01-05T11:31:03Z"));
      hidden.mockReturnValue(false);
      document.dispatchEvent(new Event("visibilitychange"));
      await card.updateComplete;
      expect(marker(card)?.closest("svg")?.getAttribute("aria-label")).toContain("Current time 12:31");
      expect(vi.getTimerCount()).toBe(1);
    } finally {hidden.mockRestore();}
  });

  it("uses the current HA timezone and falls back to browser-local weekday/minute for invalid or missing zones",async()=>{
    const card=await mount();
    card.hass=hass("America/New_York");
    await card.updateComplete;
    expect(Number(marker(card)!.getAttribute("x1"))).toBeCloseTo(125.2403,4);
    expect(marker(card)?.closest("svg")?.getAttribute("aria-label")).toContain("Current time 06:07");
    const fallback=await mount("Invalid/Timezone");
    const now=new Date();
    const localDay=["sunday","monday","tuesday","wednesday","thursday","friday","saturday"][now.getDay()];
    const localTime=String(now.getHours()).padStart(2,"0")+":"+String(now.getMinutes()).padStart(2,"0");
    expect(fallback.shadowRoot!.querySelector('.day-chip[data-day="'+localDay+'"]')?.getAttribute("aria-pressed")).toBe("true");
    expect(marker(fallback)?.closest("svg")?.getAttribute("aria-label")).toContain("Current time "+localTime);
    fallback.hass={...hass(),config:{}};
    await fallback.updateComplete;
    expect(marker(fallback)?.closest("svg")?.getAttribute("aria-label")).toContain("Current time "+localTime);
  });

  it("jumps over the HA daylight-saving transition and localizes the accessible time",async()=>{
    vi.setSystemTime(new Date("2026-03-29T00:59:50Z")); // Sunday 01:59:50 in Vienna
    const card=await mount();
    card.hass={...hass(),language:"de"};
    await card.updateComplete;
    expect(marker(card)?.closest("svg")?.getAttribute("aria-label")).toContain("Aktuelle Uhrzeit 01:59");
    await vi.advanceTimersByTimeAsync(10000);
    await card.updateComplete;
    expect(marker(card)?.closest("svg")?.getAttribute("aria-label")).toContain("Aktuelle Uhrzeit 03:00");
    expect(Number(marker(card)!.getAttribute("x1"))).toBeCloseTo(78.75,4);
  });

  it("does not display a marker when today's main plan is unknown or unavailable",async()=>{
    const card=await mount();
    const state=card.hass!.states[entity];
    card.hass={...hass(),states:{[entity]:{...state,attributes:{...state.attributes,week_schedule:{tuesday}}}}};
    await card.updateComplete;
    expect(marker(card)).toBeNull();
    expect(card.shadowRoot!.querySelector(".chart svg")).toBeNull();
    expect(card.shadowRoot!.querySelector(".day-preview .mini-chart")).not.toBeNull();
    card.hass={...hass(),states:{[entity]:{...state,state:"unavailable"}}};
    await card.updateComplete;
    expect(marker(card)).toBeNull();
    expect(callService).not.toHaveBeenCalled();
  });

});