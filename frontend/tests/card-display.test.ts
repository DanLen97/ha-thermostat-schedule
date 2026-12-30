// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../src/thermostat-schedule-card";
import { ThermostatScheduleCard } from "../src/thermostat-schedule-card";
import type { CardConfig, DisplayOption } from "../src/card-editor";

const entity="sensor.study_schedule";
const caps={min_temperature:4,max_temperature:35,max_segments:6,temperature_step:.5,time_step:15};
const monday=[{start_minute:0,temperature:16},{start_minute:360,temperature:20.5}];
const tuesday=[{start_minute:0,temperature:18},{start_minute:420,temperature:22}];
const fixture={
  language:"de",config:{time_zone:"Europe/Vienna"},
  states:{[entity]:{state:"ready",attributes:{friendly_name:"Arbeitszimmer",model:"SONOFF TRVZB",thermostat_schedule:true,capabilities:caps,week_schedule:{monday,tuesday},device_identity:"a".repeat(64),write_eligible_days:["monday","tuesday","wednesday","thursday","friday","saturday","sunday"]}}},
  callService:vi.fn(async()=>{})
};
async function mount(flags:Partial<CardConfig>={}) {
  const card=document.createElement("thermostat-schedule-card") as ThermostatScheduleCard;
  card.setConfig({entity,...flags});
  card.hass=fixture;
  document.body.append(card);
  await card.updateComplete;
  return {card,root:card.shadowRoot!};
}
const optional: Record<DisplayOption,string>= {
  show_title:".card-title",
  show_model:".device-model",
  show_legend:".legend",
  show_quick_selection:".quick-selection",
  show_day_preview:".day-preview",
};
describe("compact configurable production card",()=>{
  beforeEach(()=>{
    vi.useFakeTimers({toFake:["Date"]});
    vi.setSystemTime(new Date("2026-01-05T23:30:00Z")); // Tuesday in HA's timezone
    fixture.callService.mockClear();
  });
  afterEach(()=>{document.body.replaceChildren();vi.useRealTimers();});

  it("uses the minimal layout by default and exactly one Save without device, status or room controls",async()=>{
    const {root}=await mount();
    for(const selector of Object.values(optional)) expect(root.querySelector(selector)).toBeNull();
    expect(root.querySelectorAll(".day-chip")).toHaveLength(7);
    expect(root.querySelectorAll(".day-check")).toHaveLength(0);
    expect(root.querySelectorAll(".save")).toHaveLength(1);
    expect(root.querySelector("select")).toBeNull();
    expect(root.querySelector(".gear")).toBeNull();
    expect(root.querySelector(".selected-count")).toBeNull();
    expect(root.textContent).not.toContain("Arbeitszimmer");
    expect(root.textContent).not.toContain("SONOFF TRVZB");
  });

  it.each(Object.keys(optional) as DisplayOption[])("shows only the enabled optional element %s",async flag=>{
    const {card,root}=await mount({[flag]:true});
    expect(root.querySelector(".quick-selection")).toBeNull();
    root.querySelector<HTMLButtonElement>(".copy-day")!.click();
    await card.updateComplete;
    for(const [key,selector] of Object.entries(optional)) {
      if(key===flag) expect(root.querySelector(selector)).not.toBeNull();
      else expect(root.querySelector(selector)).toBeNull();
    }
  });

  it("shows meaningful title/model, color categories and distinct optional flags",async()=>{
    const {card,root}=await mount({show_title:true,show_model:true,show_legend:true,show_quick_selection:true,show_day_preview:true});
    expect(root.querySelector(".card-title")?.textContent).toContain("Arbeitszimmer");
    expect(root.querySelector(".device-model")?.textContent).toContain("SONOFF TRVZB");
    expect(root.querySelector(".legend")?.textContent).toContain("Absenkung");
    expect(root.querySelector(".legend")?.textContent).toContain("Komfort");
    expect(root.querySelectorAll(".quick-selection button")).toHaveLength(0);
    root.querySelector<HTMLButtonElement>(".copy-day")!.click();
    await card.updateComplete;
    expect(root.querySelectorAll(".quick-selection button")).toHaveLength(3);
    expect(root.querySelectorAll(".day-preview")).toHaveLength(7);
  });

  it("previews only known plans, allows day selection via preview area but never edits there",async()=>{
    const {card,root}=await mount({show_day_preview:true});
    const mon=root.querySelector('.day-tile [data-day="monday"]')!.closest(".day-tile")!;
    expect(mon.querySelector(".day-preview svg")).not.toBeNull();
    expect(mon.querySelector(".day-preview .temperature-handle")).toBeNull();
    expect(mon.querySelector(".day-preview .boundary-handle")).toBeNull();
    expect(mon.querySelector(".day-preview .interactive-chart")).toBeNull();
    const wed=root.querySelector('.day-tile [data-day="wednesday"]')!.closest(".day-tile")!;
    expect(wed.querySelector(".day-preview svg")).toBeNull();
    mon.querySelector(".day-preview")!.dispatchEvent(new MouseEvent("click",{bubbles:true}));
    await card.updateComplete;
    expect(mon.querySelector(".day-chip")?.getAttribute("aria-pressed")).toBe("true");
    expect(root.querySelector(".precision")).toBeNull();
    expect(root.querySelector<HTMLButtonElement>(".save")!.disabled).toBe(true);
    expect(root.querySelector('.day-chip[data-day="tuesday"]')!.getAttribute("aria-pressed")).toBe("false");
    expect(root.querySelector(".day-check")).toBeNull();
    expect(fixture.callService).not.toHaveBeenCalled();
  });

  it("quick selection selects groups independently of the active editor",async()=>{
    const {card,root}=await mount({show_quick_selection:true});
    expect(root.querySelector(".quick-selection")).toBeNull();
    root.querySelector<HTMLButtonElement>(".copy-day")!.click();
    await card.updateComplete;
    const checked=()=>[...root.querySelectorAll<HTMLButtonElement>('.day-chip[data-copy-role="target"][aria-pressed="true"]')].map(button=>button.dataset.day);
    const select=async(group:string)=>{
      root.querySelector<HTMLButtonElement>('.quick-selection button[data-group="'+group+'"]')!.click();
      await card.updateComplete;
    };
    await select("weekdays");
    expect(checked()).toEqual(["monday","wednesday","thursday","friday"]);
    await select("weekend");
    expect(checked()).toEqual(["saturday","sunday"]);
    await select("all");
    expect(checked()).toHaveLength(6);
    expect(root.querySelector('.day-chip[data-day="tuesday"]')!.getAttribute("aria-pressed")).toBe("true");
    expect(fixture.callService).not.toHaveBeenCalled();
  });

  it("initializes on the HA weekday of this card load and retains it across midnight updates",async()=>{
    const {card,root}=await mount();
    expect(root.querySelector('.day-chip[data-day="tuesday"]')!.getAttribute("aria-pressed")).toBe("true");
    vi.setSystemTime(new Date("2026-01-06T23:30:00Z"));
    card.hass={...fixture};
    await card.updateComplete;
    expect(root.querySelector('.day-chip[data-day="tuesday"]')!.getAttribute("aria-pressed")).toBe("true");
    const fresh=await mount();
    expect(fresh.root.querySelector('.day-chip[data-day="wednesday"]')!.getAttribute("aria-pressed")).toBe("true");
  });

  it("uses the native registered editor and changes card options without switching the thermostat or editing a schedule",async()=>{
    const {card,root}=await mount();
    const editor=ThermostatScheduleCard.getConfigElement() as HTMLElement & {hass:typeof fixture;setConfig(config:CardConfig):void;updateComplete:Promise<unknown>};
    editor.hass=fixture;editor.setConfig({entity});document.body.append(editor);
    editor.addEventListener("config-changed",event=>card.setConfig((event as CustomEvent).detail.config));
    await editor.updateComplete;
    expect(editor.shadowRoot?.querySelectorAll("input[role=switch]")).toHaveLength(5);
    editor.shadowRoot!.querySelector<HTMLInputElement>('input[name="show_day_preview"]')!.click();
    await editor.updateComplete;await card.updateComplete;
    expect(root.querySelectorAll(".day-preview")).toHaveLength(7);
    expect(root.querySelector(".card-title")).toBeNull();
    expect(fixture.callService).not.toHaveBeenCalled();
  });
});
