// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import "../src/thermostat-schedule-card";
import type { ThermostatScheduleCard } from "../src/thermostat-schedule-card";

const entity="sensor.example_schedule";
const allDays=["monday","tuesday","wednesday","thursday","friday","saturday","sunday"];
const reported=[{start_minute:0,temperature:16},{start_minute:360,temperature:21}];
const defaults={
  model:"Example read-only model",thermostat_schedule:true,device_identity:"a".repeat(64),write_mode:"readonly",observation_version_status:"ready",
  write_eligible_days:[],save_operation:null,week_schedule:Object.fromEntries(allDays.map(day=>[day,null])),
  capabilities:{min_temperature:5,max_temperature:35,max_segments:6,time_step:1,temperature_step:.01}
};
const callService=vi.fn(async()=>{});
function hass(attributes:Record<string,unknown>,language="en",state="ready"){
  return {language,config:{time_zone:"Europe/Vienna"},states:{[entity]:{state,attributes:{...defaults,...attributes}}},callService};
}
async function mount(observation:unknown,attributes:Record<string,unknown>={},language="en"){
  const card=document.createElement("thermostat-schedule-card") as ThermostatScheduleCard;
  card.setConfig({entity});
  card.hass=hass({...attributes,observation},language);
  document.body.append(card);
  await card.updateComplete;
  return {card,root:card.shadowRoot!};
}
function assertReadOnly(root:ShadowRoot){
  expect(root.querySelector(".observation-badge")?.textContent).toMatch(/Read-only|Nur Lesen/);
  expect(root.querySelector(".save,.copy-day,.boundary-handle,.temperature-handle,.interval-edit,.precision,.segment-actions,.interactive-chart")).toBeNull();
  expect(callService).not.toHaveBeenCalled();
}
afterEach(()=>{document.body.replaceChildren();callService.mockClear();vi.useRealTimers();});
describe("read-only observation card",()=>{
  it("shows a clear read-only badge and no mutation controls even with tampered eligibility",async()=>{
    const {root}=await mount(null,{write_eligible_days:allDays,week_schedule:{monday:reported}});
    assertReadOnly(root);
    expect(root.querySelector(".chart")).toBeNull();
    expect(root.textContent).toContain("No reported schedule");
  });
  it("renders Aqara's four reported events in packet order, including next day and empty membership",async()=>{
    const observations={kind:"events",status:"cached",selected_days:["monday","thursday"],events:[
      {start_minute:480,temperature:20,day_offset:0},{start_minute:1200,temperature:18,day_offset:0},
      {start_minute:120,temperature:16,day_offset:1},{start_minute:480,temperature:20,day_offset:1}
    ]};
    const {card,root}=await mount(observations);
    assertReadOnly(root);
    expect(root.querySelector(".chart,.current-time-marker")).toBeNull();
    expect([...root.querySelectorAll(".reported-event")].map(x=>x.textContent?.trim().replace(/\s+/g," "))).toEqual([
      "1 · 08:00 · 20 °C","2 · 20:00 · 18 °C","3 · 02:00 (+1 day) · 16 °C","4 · 08:00 (+1 day) · 20 °C"
    ]);
    expect(root.textContent).toContain("Monday, Thursday");
    expect(root.textContent).toContain("not verified effective output");
    card.hass=hass({observation:{...observations,selected_days:[]}});
    await card.updateComplete;
    expect(root.textContent).toContain("No reported member days");
    expect(root.querySelectorAll(".reported-event")).toHaveLength(4);
  });

  it("uses a graph only for reported midnight-aligned days and lists a non-midnight prefix as unknown",async()=>{
    vi.useFakeTimers({toFake:["Date"]});vi.setSystemTime(new Date("2026-01-05T07:30:00Z")); // Monday
    const observation={kind:"days",status:"cached",days:{
      monday:{status:"cached",events:reported,prefix_unknown:false},
      tuesday:{status:"cached",events:[{start_minute:300,temperature:18},{start_minute:720,temperature:21}],prefix_unknown:true}
    }};
    const {card,root}=await mount(observation);
    assertReadOnly(root);
    expect(root.querySelectorAll(".day-chip")).toHaveLength(7);
    expect(root.querySelector(".chart .step")).not.toBeNull();
    expect(root.querySelector(".current-time-marker")).toBeNull();
    root.querySelector<HTMLButtonElement>('[data-day="tuesday"]')!.click();await card.updateComplete;
    expect(root.querySelector(".chart")).toBeNull();
    expect(root.textContent).toContain("Unknown before 05:00");
    expect(root.querySelectorAll(".reported-event")).toHaveLength(2);
    root.querySelector<HTMLButtonElement>('[data-day="wednesday"]')!.click();await card.updateComplete;
    expect(root.querySelector(".chart,.reported-event")).toBeNull();
    expect(root.textContent).toContain("No reported schedule");
    expect(callService).not.toHaveBeenCalled();
  });

  it("shows TV02 reported grouping as hint only and never substitutes another named day",async()=>{
    vi.useFakeTimers({toFake:["Date"]});vi.setSystemTime(new Date("2026-01-06T07:30:00Z")); // Tuesday
    const source_days={monday:"monday",tuesday:"monday",wednesday:"monday",thursday:"monday",friday:"monday",saturday:"saturday",sunday:"sunday"};
    const monday={status:"cached",events:reported,prefix_unknown:false};
    const tuesday={status:"cached",events:[{start_minute:0,temperature:29.3}],prefix_unknown:false};
    const observation={kind:"days",status:"cached",mode_hint:"mon_fri+sat+sun",source_days,days:{monday,tuesday}};
    const caps={min_temperature:5,max_temperature:30,max_segments:10,time_step:10,temperature_step:.1};
    const {card,root}=await mount(observation,{capabilities:caps});
    assertReadOnly(root);
    expect(root.querySelectorAll(".day-chip")).toHaveLength(7);
    expect(root.querySelector('[data-day="tuesday"]')?.getAttribute("aria-pressed")).toBe("true");
    expect(root.textContent).toContain("Mon–Fri");
    expect(root.textContent).toContain("Reported mode");
    expect(root.querySelector(".chart .step")).not.toBeNull();
    expect(root.querySelector(".chart")?.textContent).toContain("29.3°");
    root.querySelector<HTMLButtonElement>('[data-day="wednesday"]')!.click();await card.updateComplete;
    expect(root.querySelector(".chart")).toBeNull();
    root.querySelector<HTMLButtonElement>('[data-day="saturday"]')!.click();await card.updateComplete;
    expect(root.querySelector(".chart")).toBeNull();
    const all=Object.fromEntries(allDays.map(day=>[day,"monday"]));
    card.hass=hass({observation:{...observation,mode_hint:"mon_sun",source_days:all},capabilities:caps});
    await card.updateComplete;
    expect(root.querySelectorAll(".day-chip")).toHaveLength(7);
    expect(root.textContent).toContain("Mon–Sun");
    expect(root.querySelector(".chart .step")).toBeNull();
    root.querySelector<HTMLButtonElement>('[data-day="monday"]')!.click();await card.updateComplete;
    expect(root.querySelector(".chart .step")).not.toBeNull();
    card.hass=hass({observation:{...observation,mode_hint:"mon_sun",source_days},capabilities:caps});
    await card.updateComplete;
    expect(root.querySelector(".chart,.reported-event")).toBeNull();
  });

  it("renders BHT as three reported groups and never extrapolates a non-midnight program",async()=>{
    vi.useFakeTimers({toFake:["Date"]});vi.setSystemTime(new Date("2026-01-06T07:30:00Z")); // Tuesday
    const events=[{start_minute:0,temperature:16},{start_minute:360,temperature:16},{start_minute:420,temperature:21},{start_minute:1200,temperature:17}];
    const observation={kind:"groups",status:"cached",groups:{
      weekdays:{days:allDays.slice(0,5),status:"cached",events,prefix_unknown:false},
      saturday:{days:["saturday"],status:"cached",events:[{start_minute:120,temperature:16},...events.slice(1)],prefix_unknown:true},
      sunday:{days:["sunday"],status:"invalid",events:[],prefix_unknown:false}
    }};
    const {card,root}=await mount(observation,{capabilities:{min_temperature:5,max_temperature:35,max_segments:4,time_step:1,temperature_step:.5}});
    assertReadOnly(root);
    expect(root.querySelectorAll(".day-chip")).toHaveLength(3);
    expect(root.textContent).toContain("Mon–Fri");
    expect(root.querySelector(".chart .step")).not.toBeNull();
    expect(root.querySelectorAll(".interval-list li")).toHaveLength(4);
    root.querySelector<HTMLButtonElement>('[data-day="saturday"]')!.click();await card.updateComplete;
    expect(root.querySelector(".chart")).toBeNull();expect(root.textContent).toContain("Unknown before 02:00");
    root.querySelector<HTMLButtonElement>('[data-day="sunday"]')!.click();await card.updateComplete;
    expect(root.querySelector(".chart,.reported-event")).toBeNull();
    expect(root.textContent).toContain("Invalid reported schedule");
  });

  it("shows SONOFF Gen2 packet events without attributing them to a physical bank",async()=>{
    vi.useFakeTimers({toFake:["Date"]});vi.setSystemTime(new Date("2026-01-05T07:30:00Z"));
    const observation={kind:"bank_unverified",status:"unverified",bank_hint:"2",days:{
      monday:{status:"cached",events:[{start_minute:0,temperature:16.23},{start_minute:361,temperature:21.75}],prefix_unknown:false}
    }};
    const {card,root}=await mount(observation,{capabilities:{min_temperature:5,max_temperature:30,max_segments:12,time_step:1,temperature_step:.01}});
    assertReadOnly(root);
    expect(root.querySelector(".chart,.current-time-marker,select")).toBeNull();
    expect(root.textContent).toContain("Program attribution unverified");
    expect(root.textContent).toContain("Reported selection hint:");
    expect(root.textContent).toContain("16.23 °C");
    expect(root.querySelectorAll(".reported-event")).toHaveLength(2);
    card.hass=hass({observation:{...observation,bank_hint:null},capabilities:{min_temperature:5,max_temperature:30,max_segments:12,time_step:1,temperature_step:.01}});
    await card.updateComplete;
    expect(root.querySelectorAll(".reported-event")).toHaveLength(2);
    expect(root.textContent).not.toContain("active bank");
  });
  it("rejects malformed or contradictory data rather than drawing a synthetic schedule",async()=>{
    vi.useFakeTimers({toFake:["Date"]});vi.setSystemTime(new Date("2026-01-05T07:30:00Z"));
    const {card,root}=await mount({kind:"days",status:"cached",days:{monday:{status:"cached",events:[{start_minute:300,temperature:21}],prefix_unknown:false}}});
    assertReadOnly(root);
    expect(root.querySelector(".chart,.reported-event")).toBeNull();
    card.hass=hass({observation:{kind:"events",status:"cached",selected_days:["monday"],events:[{start_minute:0,temperature:21,day_offset:0}]}});
    await card.updateComplete;
    expect(root.querySelector(".chart,.reported-event")).toBeNull();
    card.hass=hass({observation:{kind:"days",status:"cached",days:{monday:{status:"cached",events:reported,prefix_unknown:false}}},device_identity:"b".repeat(64)});
    await card.updateComplete;
    expect(root.querySelector(".chart,.reported-event")).toBeNull();
  });
  it("latches a read-only transition even if HA coalesces new writable state before rendering",async()=>{
    vi.useFakeTimers({toFake:["Date"]});vi.setSystemTime(new Date("2026-01-05T07:30:00Z"));
    const card=document.createElement("thermostat-schedule-card") as ThermostatScheduleCard;
    card.setConfig({entity});
    const writable={write_mode:"day",write_eligible_days:allDays,week_schedule:{monday:reported}};
    card.hass=hass(writable);document.body.append(card);await card.updateComplete;
    const root=card.shadowRoot!;
    expect(root.querySelector(".save")).not.toBeNull();
    card.hass=hass({observation:null});
    card.hass=hass(writable);
    await card.updateComplete;
    assertReadOnly(root);
    expect(root.querySelector(".chart")).toBeNull();
  });

  it("preserves prior valid Danfoss day observations when a later day reports empty or invalid",async()=>{
    vi.useFakeTimers({toFake:["Date"]});vi.setSystemTime(new Date("2026-01-05T07:30:00Z"));
    const observation={kind:"days",status:"empty",days:{
      monday:{status:"cached",events:reported,prefix_unknown:false},
      tuesday:{status:"empty",events:[],prefix_unknown:true},
      wednesday:{status:"invalid",events:[],prefix_unknown:true}
    }};
    const {card,root}=await mount(observation);
    assertReadOnly(root);
    expect(root.querySelector(".chart .step")).not.toBeNull();
    root.querySelector<HTMLButtonElement>('[data-day="tuesday"]')!.click();await card.updateComplete;
    expect(root.querySelector(".chart,.reported-event")).toBeNull();
    expect(root.textContent).toContain("Reported empty schedule");
    root.querySelector<HTMLButtonElement>('[data-day="wednesday"]')!.click();await card.updateComplete;
    expect(root.textContent).toContain("Invalid reported schedule");
  });

  it("uses localized read-only options and exposes exact values without edit affordances",async()=>{
    vi.useFakeTimers({toFake:["Date"]});vi.setSystemTime(new Date("2026-01-05T07:30:00Z"));
    const observation={kind:"days",status:"cached",days:{monday:{status:"cached",events:[{start_minute:0,temperature:16.5},{start_minute:361,temperature:21.25}],prefix_unknown:false}}};
    const {card,root}=await mount(observation,{},"de");
    card.setConfig({entity,show_title:true,show_model:true,show_legend:true,show_quick_selection:true,show_day_preview:true});
    await card.updateComplete;
    assertReadOnly(root);
    expect(root.querySelector(".device-model")).not.toBeNull();
    expect(root.querySelector(".legend")).not.toBeNull();
    expect(root.querySelectorAll(".day-preview .mini-chart")).toHaveLength(1);
    expect(root.querySelector(".quick-selection")).toBeNull();
    expect(root.querySelector(".reported-values")?.textContent).toContain("06:01 · 21,25 °C");
    expect(root.querySelector(".reported-values button")).toBeNull();
  });

  it("does not display otherwise valid reports if the pinned bridge status is missing or waiting",async()=>{
    vi.useFakeTimers({toFake:["Date"]});vi.setSystemTime(new Date("2026-01-05T07:30:00Z"));
    const observation={kind:"days",status:"cached",days:{monday:{status:"cached",events:reported,prefix_unknown:false}}};
    const {card,root}=await mount(observation,{observation_version_status:"waiting_for_pinned_bridge"});
    assertReadOnly(root);
    expect(root.querySelector(".chart,.reported-values")).toBeNull();
    expect(root.textContent).toContain("Waiting for the reviewed Zigbee2MQTT bridge version");
    card.hass=hass({observation,observation_version_status:undefined});
    await card.updateComplete;
    expect(root.querySelector(".chart,.reported-values")).toBeNull();
    card.hass=hass({observation});
    await card.updateComplete;
    expect(root.querySelector(".chart .step")).not.toBeNull();
  });

  it("does not round native off-grid TV02 reports or infer a graph from malformed capability metadata",async()=>{
    vi.useFakeTimers({toFake:["Date"]});vi.setSystemTime(new Date("2026-01-05T07:30:00Z"));
    const observation={kind:"days",status:"cached",mode_hint:"separate",source_days:Object.fromEntries(allDays.map(day=>[day,day])),days:{
      monday:{status:"cached",events:[{start_minute:0,temperature:16},{start_minute:361,temperature:21}],prefix_unknown:false}
    }};
    const capabilities={min_temperature:5,max_temperature:30,max_segments:10,time_step:10,temperature_step:.1};
    const {card,root}=await mount(observation,{capabilities});
    assertReadOnly(root);expect(root.querySelector(".chart,.reported-values")).toBeNull();
    expect(root.textContent).toContain("Invalid reported schedule");
    card.hass=hass({observation:{...observation,days:{monday:{status:"cached",events:reported,prefix_unknown:false}}},capabilities:{...capabilities,temperature_step:0}});
    await card.updateComplete;
    expect(root.querySelector(".chart,.reported-values")).toBeNull();
  });

  it("shows a clock-invalid Danfoss report as blocked even if an old cached day is present",async()=>{
    vi.useFakeTimers({toFake:["Date"]});vi.setSystemTime(new Date("2026-01-05T07:30:00Z"));
    const {card,root}=await mount({kind:"days",status:"cached",days:{monday:{status:"cached",events:reported,prefix_unknown:false}}});
    expect(root.querySelector(".chart .step")).not.toBeNull();
    card.hass=hass({observation:{kind:"days",status:"invalid",reason:"clock_invalid",days:{monday:{status:"cached",events:reported,prefix_unknown:false}}}});
    await card.updateComplete;
    assertReadOnly(root);
    expect(root.querySelector(".chart,.reported-values,.reported-event")).toBeNull();
    expect(root.textContent).toContain("Invalid device clock reported");
    expect(root.textContent).toContain("not confirmed empty");
  });

  it("distinguishes an invalid Aqara event report from an absent report without rendering values",async()=>{
    const invalid={kind:"events",status:"invalid",events:[],selected_days:[]};
    const {card,root}=await mount(invalid);
    assertReadOnly(root);
    expect(root.querySelector(".chart,.reported-event")).toBeNull();
    expect(root.querySelector(".empty")?.textContent).toContain("Invalid reported schedule");
    card.hass=hass({observation:invalid},"de");
    await card.updateComplete;
    expect(root.querySelector(".empty")?.textContent).toContain("Ungültiger gemeldeter Zeitplan");
    card.hass=hass({observation:null});
    await card.updateComplete;
    expect(root.querySelector(".empty")?.textContent).toContain("No reported schedule");
  });

});
