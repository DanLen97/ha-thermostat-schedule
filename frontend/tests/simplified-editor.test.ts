// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../src/thermostat-schedule-card";
import type { ThermostatScheduleCard } from "../src/thermostat-schedule-card";
const entity="sensor.study_schedule";
const capabilities={min_temperature:4,max_temperature:35,max_segments:6,time_step:15,temperature_step:.5};
const monday=[{start_minute:0,temperature:16},{start_minute:360,temperature:20}];
const tuesday=[{start_minute:0,temperature:18},{start_minute:450,temperature:22.5}];
const schedule={monday,tuesday,wednesday:monday};
const identity="a".repeat(64), alternateIdentity="b".repeat(64);
const eligibleDays=["monday","tuesday","wednesday","thursday","friday","saturday","sunday"];
async function mount(quick=false,language="en"){
  const card=document.createElement("thermostat-schedule-card") as ThermostatScheduleCard;
  const callService=vi.fn(async(_domain:string,_service:string,_data:Record<string,unknown>)=>{});
  card.setConfig({entity,show_quick_selection:quick});
  const report=async(next:Record<string,unknown>=schedule, operation:unknown=null, options:{identity?:string|null;eligible?:string[]|null;state?:string;model?:string}={})=>{
    card.hass={language,config:{time_zone:"Europe/Vienna"},callService,states:{[entity]:{state:options.state??"ready",attributes:{model:options.model??"SONOFF TRVZB",capabilities,week_schedule:next,save_operation:operation,device_identity:options.identity===undefined?identity:options.identity,write_eligible_days:options.eligible===undefined?eligibleDays:options.eligible}}}};
    await card.updateComplete;
  };
  document.body.append(card);await report();
  const root=card.shadowRoot!;
  const click=async(selector:string)=>{root.querySelector<HTMLButtonElement>(selector)!.click();await card.updateComplete;};
  const day=(name:string)=>root.querySelector<HTMLButtonElement>('.day-chip[data-day="'+name+'"]')!;
  return {card,root,callService,report,click,day};
}
describe("simplified editor and intentional copy mode",()=>{
  beforeEach(()=>{vi.useFakeTimers({toFake:["Date"]});vi.setSystemTime(new Date("2026-01-06T11:15:00Z"));});
  afterEach(()=>{document.body.replaceChildren();vi.useRealTimers();});
  it("navigates normally without checkboxes; enters one pinned-source copy mode and finishes without writing",async()=>{
    const c=await mount(true);
    expect(c.root.querySelectorAll(".day-check,input[type=checkbox]")).toHaveLength(0);
    expect(c.root.querySelector(".quick-selection")).toBeNull();
    expect(c.root.querySelectorAll(".copy-day")).toHaveLength(1);
    expect(c.root.querySelector(".copy-day")?.textContent).toContain("Copy day");
    expect(c.root.querySelector(".apply-selected")).toBeNull();
    expect(c.day("tuesday").getAttribute("aria-pressed")).toBe("true");
    await c.click('.day-chip[data-day="monday"]');
    expect(c.day("monday").getAttribute("aria-pressed")).toBe("true");
    await c.click(".copy-day");
    expect(c.day("monday").getAttribute("data-copy-role")).toBe("source");
    expect(c.root.querySelector(".quick-selection")).not.toBeNull();
    expect(c.root.querySelector(".copy-review")).not.toBeNull();
    await c.click('.day-chip[data-day="tuesday"]');
    expect(c.day("monday").getAttribute("data-copy-role")).toBe("source");
    expect(c.day("tuesday").getAttribute("aria-pressed")).toBe("true");
    expect(c.root.querySelector(".interval-list")?.textContent).toContain("16");
    expect(c.root.querySelector(".copy-review")?.textContent).toContain("Tuesday");
    expect(c.root.querySelector(".copy-review")?.textContent).toContain("complete day plan");
    await c.click(".finish-copy");
    expect(c.root.querySelector(".copy-review")).toBeNull();
    expect(c.root.querySelector(".quick-selection")).toBeNull();
    expect(c.day("tuesday").getAttribute("aria-pressed")).toBe("false");
    expect(c.callService).not.toHaveBeenCalled();
  });
  it("only shows interval controls on focus, toggles focus, clips a slate hatch and preserves draft on navigation",async()=>{
    const c=await mount();
    expect(c.root.querySelector(".precision")).toBeNull();
    expect(c.root.querySelector(".segment-actions")).toBeNull();
    expect(c.root.querySelector(".selection-hatch")).toBeNull();
    const step=c.root.querySelector(".step")!;
    const originalPath=step.getAttribute("d");
    await c.click('.interval-edit:nth-child(2)');
    const hatch=c.root.querySelector<SVGRectElement>(".selection-hatch")!;
    expect(hatch.getAttribute("y")).toBe("10");
    expect(hatch.getAttribute("height")).toBe("100");
    expect(Number(hatch.getAttribute("x"))).toBeCloseTo(145.875,3);
    expect(Number(hatch.getAttribute("width"))).toBeCloseTo(246.125,3);
    expect(hatch.getAttribute("pointer-events")).toBe("none");
    const pattern=c.root.querySelector<SVGPatternElement>("pattern")!;
    expect(hatch.getAttribute("fill")).toBe("url(#"+pattern.id+")");
    expect(pattern.getAttribute("patternTransform")).toBe("rotate(45)");
    expect(c.root.querySelector(".hatch-line")?.getAttribute("stroke")).toBe("#617487");
    expect(c.root.querySelector(".hatch-line")?.getAttribute("stroke-opacity")).toBe("0.19");
    expect(c.root.querySelector(".hatch-line")?.getAttribute("stroke-width")).toBe("1.05");
    expect(c.root.querySelector(".step")?.getAttribute("d")).toBe(originalPath);
    expect(c.root.querySelector(".selected-step")).toBeNull();
    expect(c.root.querySelector(".precision")).not.toBeNull();
    expect(c.root.querySelector(".add-interval")).not.toBeNull();
    expect(c.root.querySelector(".remove-interval")).not.toBeNull();
    expect(c.root.querySelector(".discard")).toBeNull();
    const field=c.root.querySelector<HTMLInputElement>("input[type=number]")!;
    field.value="24";field.dispatchEvent(new Event("input"));await c.card.updateComplete;
    await c.click('.interval-edit:nth-child(2)');
    expect(c.root.querySelector(".selection-hatch")).toBeNull();
    expect(c.root.querySelector(".precision")).toBeNull();
    expect(c.root.querySelector(".segment-actions")).toBeNull();
    expect(c.root.querySelector(".interval-list")?.textContent).toContain("24");
    await c.click('.interval-edit:nth-child(2)');
    await c.click('.day-chip[data-day="monday"]');
    expect(c.root.querySelector(".precision")).toBeNull();
    await c.click('.day-chip[data-day="tuesday"]');
    expect(c.root.querySelector(".precision")).toBeNull();
    expect(c.root.querySelector(".interval-list")?.textContent).toContain("24");
    expect(c.callService).not.toHaveBeenCalled();
  });

  it("uses unique SVG hatch pattern ids when multiple cards select intervals",async()=>{
    const a=await mount(),b=await mount();
    await a.click('.interval-edit:nth-child(2)');
    await b.click('.interval-edit:nth-child(1)');
    const patternId=(c:typeof a)=>c.root.querySelector<SVGPatternElement>("pattern")!.id;
    expect(patternId(a)).not.toBe(patternId(b));
    expect(a.root.querySelector(".selection-hatch")?.getAttribute("fill")).toBe("url(#"+patternId(a)+")");
    expect(b.root.querySelector(".selection-hatch")?.getAttribute("fill")).toBe("url(#"+patternId(b)+")");
  });

  it("refreshes inline copy review for intentional source edits and blocks Save until applied or finished",async()=>{
    const c=await mount(true);
    await c.click(".copy-day");
    await c.click('.day-chip[data-day="monday"]');
    await c.click('.interval-edit:nth-child(2)');
    const field=c.root.querySelector<HTMLInputElement>("input[type=number]")!;
    field.value="24";field.dispatchEvent(new Event("input"));await c.card.updateComplete;
    const save=()=>c.root.querySelector<HTMLButtonElement>(".save")!;
    expect(save().disabled).toBe(true);
    await c.click(".copy-apply");
    expect(c.callService).not.toHaveBeenCalled();
    expect(save().disabled).toBe(false);
    expect(c.root.querySelector(".copy-review")?.textContent).toContain("match the source");
    expect(c.day("monday").getAttribute("data-status")).toBe("draft");
    field.value="25";field.dispatchEvent(new Event("input"));await c.card.updateComplete;
    expect(save().disabled).toBe(true);
    await c.click(".finish-copy");
    expect(save().disabled).toBe(true);
    expect(c.day("monday").getAttribute("aria-pressed")).toBe("false");
    await c.click('.day-chip[data-day="monday"]');
    expect(c.root.querySelector(".interval-list")?.textContent).toContain("24");
    await c.click('.day-chip[data-day="tuesday"]');
    expect(c.root.querySelector(".interval-list")?.textContent).toContain("25");
    expect(c.callService).not.toHaveBeenCalled();
  });


  it("blocks a copied draft after its source changes even after Finish, and re-review explicitly refreshes it",async()=>{
    const c=await mount();
    await c.click(".copy-day");
    await c.click('.day-chip[data-day="monday"]');
    await c.click(".copy-apply");
    await c.click(".finish-copy");
    expect(c.root.querySelector<HTMLButtonElement>(".save")!.disabled).toBe(false);
    const changedSource=[{start_minute:0,temperature:19},{start_minute:450,temperature:25}];
    await c.report({monday,tuesday:changedSource,wednesday:monday});
    expect(c.root.querySelector<HTMLButtonElement>(".save")!.disabled).toBe(true);
    expect(c.root.querySelector(".copy-conflict")?.textContent).toContain("Monday");
    await c.click(".save");
    expect(c.callService).not.toHaveBeenCalled();
    await c.click('.review-copy[data-day="monday"]');
    expect(c.day("tuesday").getAttribute("data-copy-role")).toBe("source");
    expect(c.day("monday").getAttribute("aria-pressed")).toBe("true");
    await c.click(".copy-apply");
    await c.click(".finish-copy");
    expect(c.root.querySelector<HTMLButtonElement>(".save")!.disabled).toBe(false);
    await c.click(".save");
    expect(c.callService).toHaveBeenCalledTimes(1);
    expect(c.callService.mock.calls[0][2]).toMatchObject({day:"monday",expected:monday,segments:changedSource});
  });

  it("requires re-review after an intentional source edit, or discards only the stale copied target",async()=>{
    const c=await mount();
    await c.click(".copy-day");
    await c.click('.day-chip[data-day="monday"]');
    await c.click(".copy-apply");
    await c.click('.interval-edit:nth-child(2)');
    const field=c.root.querySelector<HTMLInputElement>("input[type=number]")!;
    field.value="25";field.dispatchEvent(new Event("input"));await c.card.updateComplete;
    await c.click(".finish-copy");
    expect(c.root.querySelector<HTMLButtonElement>(".save")!.disabled).toBe(true);
    await c.click('.discard-copy-draft[data-day="monday"]');
    expect(c.root.querySelector(".copy-conflict")).toBeNull();
    expect(c.root.querySelector<HTMLButtonElement>(".save")!.disabled).toBe(false);
    await c.click(".save");
    expect(c.callService).toHaveBeenCalledTimes(1);
    expect(c.callService.mock.calls[0][2]).toMatchObject({day:"tuesday",expected:tuesday,segments:[{start_minute:0,temperature:18},{start_minute:450,temperature:25}]});
  });

  it("refreshes provenance only after our exact source confirmation, then submits the reviewed target",async()=>{
    const c=await mount();
    await c.click('.interval-edit:nth-child(2)');
    const field=c.root.querySelector<HTMLInputElement>("input[type=number]")!;
    field.value="24";field.dispatchEvent(new Event("input"));await c.card.updateComplete;
    await c.click(".copy-day");
    await c.click('.day-chip[data-day="wednesday"]');
    await c.click(".copy-apply");
    await c.click(".finish-copy");
    await c.click(".save");
    expect(c.callService).toHaveBeenCalledTimes(1);
    const first=c.callService.mock.calls[0][2];
    expect(first.day).toBe("tuesday");
    await c.report({monday,tuesday:first.segments,wednesday:monday},{request_id:first.request_id,day:"tuesday",status:"confirmed"});
    await c.card.updateComplete;
    expect(c.callService).toHaveBeenCalledTimes(2);
    expect(c.callService.mock.calls[1][2]).toMatchObject({day:"wednesday",expected:monday,segments:first.segments,expected_copy_sources:[{day:"tuesday",expected:first.segments}]});
  });

  it("stops a remaining copied day if the reviewed source changes mid-batch and uses the configured language",async()=>{
    const c=await mount(false,"de");
    await c.click('.day-chip[data-day="wednesday"]');
    // Wednesday's profile differs from Tuesday; make Monday differ too.
    const distinctMonday=[{start_minute:0,temperature:15},{start_minute:360,temperature:19}];
    await c.report({monday:distinctMonday,tuesday,wednesday:monday});
    await c.click(".copy-day");
    await c.click('.day-chip[data-day="monday"]');
    await c.click('.day-chip[data-day="tuesday"]');
    await c.click(".copy-apply");
    await c.click(".finish-copy");
    await c.click(".save");
    expect(c.callService).toHaveBeenCalledTimes(1);
    const first=c.callService.mock.calls[0][2];
    expect(first.day).toBe("monday");
    await c.report({monday:first.segments,tuesday,wednesday:[{start_minute:0,temperature:30}]},{request_id:first.request_id,day:"monday",status:"confirmed"});
    await c.card.updateComplete;
    await Promise.resolve();
    await c.card.updateComplete;
    expect(c.callService).toHaveBeenCalledTimes(1);
    expect(c.day("tuesday").getAttribute("data-status")).toBe("error");
    expect(c.root.textContent).toContain("Kopiervorlage geändert; Tagesentwurf erneut prüfen");
    expect(c.root.querySelector<HTMLButtonElement>(".save")!.disabled).toBe(true);
  });

  it("reconciles an exact late confirmation after a watchdog failure without auto-sending unsent days",async()=>{
    vi.useRealTimers();vi.useFakeTimers();vi.setSystemTime(new Date("2026-01-06T11:15:00Z"));
    const c=await mount();
    await c.click(".copy-day");
    await c.click('.day-chip[data-day="monday"]');
    await c.click('.day-chip[data-day="wednesday"]');
    await c.click(".copy-apply");await c.click(".finish-copy");await c.click(".save");
    const first=c.callService.mock.calls[0][2];
    expect(first.day).toBe("monday");
    await c.report(schedule,{request_id:first.request_id,day:"monday",status:"pending"});
    await vi.advanceTimersByTimeAsync(45001);await c.card.updateComplete;
    expect(c.day("monday").getAttribute("data-status")).toBe("error");
    await c.report({...schedule,monday:first.segments},{request_id:"wrong",day:"monday",status:"confirmed"});
    expect(c.day("monday").getAttribute("data-status")).toBe("error");
    expect(c.callService).toHaveBeenCalledTimes(1);
    await c.report({...schedule,monday:[{start_minute:0,temperature:35}]},{request_id:first.request_id,day:"monday",status:"confirmed"});
    expect(c.day("monday").getAttribute("data-status")).toBe("error");
    expect(c.callService).toHaveBeenCalledTimes(1);
    await c.report({...schedule,monday:first.segments},{request_id:first.request_id,day:"monday",status:"confirmed"});
    await c.card.updateComplete;
    expect(c.day("monday").getAttribute("data-status")).toBe("confirmed");
    expect(c.day("wednesday").getAttribute("data-status")).toBe("draft");
    expect(c.callService).toHaveBeenCalledTimes(1);
    expect(c.root.querySelector<HTMLButtonElement>(".save")!.disabled).toBe(false);
    await c.click(".save");
    expect(c.callService).toHaveBeenCalledTimes(2);
    expect(c.callService.mock.calls[1][2].day).toBe("wednesday");
  });

  it("never clears a newer edited draft or accepts another entity's late reply",async()=>{
    vi.useRealTimers();vi.useFakeTimers();vi.setSystemTime(new Date("2026-01-06T11:15:00Z"));
    const c=await mount();
    await c.click('.interval-edit:nth-child(2)');
    const field=c.root.querySelector<HTMLInputElement>("input[type=number]")!;
    field.value="24";field.dispatchEvent(new Event("input"));await c.card.updateComplete;
    await c.click(".save");
    const request=c.callService.mock.calls[0][2];
    await c.report(schedule,{request_id:request.request_id,day:"tuesday",status:"pending"});
    await vi.advanceTimersByTimeAsync(45001);await c.card.updateComplete;
    field.value="25";field.dispatchEvent(new Event("input"));await c.card.updateComplete;
    await c.report({...schedule,tuesday:request.segments},{request_id:request.request_id,day:"tuesday",status:"confirmed"});
    expect(c.root.querySelector<HTMLInputElement>("input[type=number]")!.value).toBe("25");
    expect(c.day("tuesday").getAttribute("data-status")).toBe("draft");
    expect(c.root.querySelector<HTMLButtonElement>(".save")!.disabled).toBe(true);
    c.card.setConfig({entity:"sensor.other_schedule"});
    await c.card.updateComplete;
    await c.report({...schedule,tuesday:request.segments},{request_id:request.request_id,day:"tuesday",status:"confirmed"});
    expect(c.root.textContent).toContain("Unavailable");
    expect(c.callService).toHaveBeenCalledTimes(1);
  });


  it("blocks Apply after a source report changes during target review, then explicitly reopens with the new source",async()=>{
    const c=await mount();
    await c.click(".copy-day");
    await c.click('.day-chip[data-day="monday"]');
    const changedSource=[{start_minute:0,temperature:19},{start_minute:450,temperature:25}];
    await c.report({monday,tuesday:changedSource,wednesday:monday});
    expect(c.root.querySelector<HTMLButtonElement>(".copy-apply")!.disabled).toBe(true);
    expect(c.root.querySelector(".copy-review")?.textContent).toContain("Schedule changed");
    await c.click(".copy-apply");
    expect(c.day("monday").getAttribute("data-status")).toBe("");
    expect(c.callService).not.toHaveBeenCalled();
    await c.click(".finish-copy");
    await c.click(".copy-day");
    await c.click('.day-chip[data-day="monday"]');
    await c.click(".copy-apply");
    expect(c.day("monday").getAttribute("data-status")).toBe("draft");
    expect(c.callService).not.toHaveBeenCalled();
  });

  it("ignores an otherwise exact abandoned reply after the configured entity changes",async()=>{
    vi.useRealTimers();vi.useFakeTimers();vi.setSystemTime(new Date("2026-01-06T11:15:00Z"));
    const c=await mount();
    await c.click('.interval-edit:nth-child(2)');
    const field=c.root.querySelector<HTMLInputElement>("input[type=number]")!;
    field.value="24";field.dispatchEvent(new Event("input"));await c.card.updateComplete;
    await c.click(".save");
    const request=c.callService.mock.calls[0][2];
    await c.report(schedule,{request_id:request.request_id,day:"tuesday",status:"pending"});
    await vi.advanceTimersByTimeAsync(45001);await c.card.updateComplete;
    const other="sensor.other_schedule";
    c.card.setConfig({entity:other});
    c.card.hass={...c.card.hass!,states:{[other]:{state:"ready",attributes:{capabilities,device_identity:alternateIdentity,write_eligible_days:eligibleDays,week_schedule:{...schedule,tuesday:request.segments},save_operation:{request_id:request.request_id,day:"tuesday",status:"confirmed"}}}}};
    await c.card.updateComplete;
    expect(c.day("tuesday").getAttribute("data-status")).toBe("");
    expect(c.root.querySelector(".save-status")?.textContent).toContain("No changes");
    expect(c.callService).toHaveBeenCalledTimes(1);
  });


  it("pins the configured device and blocks identical-baseline drafts when the entity ID is taken over",async()=>{
    const c=await mount();
    await c.click('.interval-edit:nth-child(2)');
    const field=c.root.querySelector<HTMLInputElement>("input[type=number]")!;
    field.value="24";field.dispatchEvent(new Event("input"));await c.card.updateComplete;
    expect(c.root.querySelector<HTMLButtonElement>(".save")!.disabled).toBe(false);
    await c.report(schedule,null,{identity:null,eligible:null,state:"unavailable"});
    await c.report(schedule,null,{identity:alternateIdentity,model:"Lidl Silvercrest 368308_2010"});
    expect(c.root.querySelector<HTMLButtonElement>(".save")!.disabled).toBe(true);
    expect(c.root.querySelector<HTMLButtonElement>(".copy-day")!.disabled).toBe(true);
    expect(c.root.textContent).toContain("Device identity changed");
    await c.click(".save");
    expect(c.callService).not.toHaveBeenCalled();
    await c.report(schedule,null,{identity});
    expect(c.root.querySelector<HTMLButtonElement>(".save")!.disabled).toBe(false);
    await c.click(".save");
    expect(c.callService).toHaveBeenCalledTimes(1);
    expect(c.callService.mock.calls[0][2]).toMatchObject({expected_device_identity:identity,day:"tuesday"});
  });

  it("keeps a known graph read-only if identity or eligibility is missing, then recovers the same draft",async()=>{
    const c=await mount();
    await c.click('.interval-edit:nth-child(2)');
    const field=c.root.querySelector<HTMLInputElement>("input[type=number]")!;
    field.value="24";field.dispatchEvent(new Event("input"));await c.card.updateComplete;
    await c.report(schedule,null,{identity:"invalid",eligible:eligibleDays});
    expect(c.root.querySelector<HTMLButtonElement>(".save")!.disabled).toBe(true);
    await c.report(schedule,null,{identity:null,eligible:null});
    expect(c.root.querySelector(".chart svg")).not.toBeNull();
    expect(c.root.querySelector<HTMLButtonElement>(".save")!.disabled).toBe(true);
    expect(c.root.querySelector<HTMLInputElement>("input[type=number]")?.disabled).toBe(true);
    expect(c.root.textContent).toContain("Device identity unavailable");
    await c.report(schedule,null,{identity,eligible:null});
    expect(c.root.querySelector<HTMLButtonElement>(".save")!.disabled).toBe(true);
    await c.report(schedule,null,{identity,eligible:eligibleDays});
    expect(c.root.querySelector<HTMLInputElement>("input[type=number]")?.value).toBe("24");
    expect(c.root.querySelector<HTMLButtonElement>(".save")!.disabled).toBe(false);
    expect(c.callService).not.toHaveBeenCalled();
  });

  it("does not submit or reconcile remaining days when the same entity ID switches identity mid-batch",async()=>{
    const c=await mount();
    await c.click(".copy-day");await c.click('.day-chip[data-day="monday"]');await c.click('.day-chip[data-day="wednesday"]');
    await c.click(".copy-apply");await c.click(".finish-copy");await c.click(".save");
    const first=c.callService.mock.calls[0][2];
    expect(first.expected_device_identity).toBe(identity);
    const operation={request_id:first.request_id,day:"monday",status:"confirmed"};
    await c.report({...schedule,monday:first.segments},operation,{identity:alternateIdentity});
    await Promise.resolve();await c.card.updateComplete;
    expect(c.callService).toHaveBeenCalledTimes(1);
    expect(c.day("monday").getAttribute("data-status")).not.toBe("confirmed");
    expect(c.root.querySelector<HTMLButtonElement>(".save")!.disabled).toBe(true);
    await c.report({...schedule,monday:first.segments},operation,{identity});
    await c.card.updateComplete;
    expect(c.day("monday").getAttribute("data-status")).toBe("confirmed");
    expect(c.callService).toHaveBeenCalledTimes(1);
    // The device identity was interrupted, so the remaining copied review
    // must be made explicit again even though the original token returned.
    expect(c.root.querySelector<HTMLButtonElement>(".save")!.disabled).toBe(true);
    await c.click('.review-copy[data-day="wednesday"]');
    await c.click(".copy-apply");await c.click(".finish-copy");
    await c.click(".save");
    expect(c.callService).toHaveBeenCalledTimes(2);
    expect(c.callService.mock.calls[1][2]).toMatchObject({expected_device_identity:identity,day:"wednesday",expected_copy_sources:[{day:"tuesday",expected:tuesday}]});
  });

  it("waits for fresh source eligibility before review, apply and copied-target Save even when the target is fresh",async()=>{
    const c=await mount();
    await c.report(schedule,null,{eligible:["monday","wednesday"]});
    expect(c.root.querySelector<HTMLButtonElement>(".copy-day")!.disabled).toBe(true);
    await c.report();
    await c.click(".copy-day");await c.click('.day-chip[data-day="monday"]');
    await c.report(schedule,null,{eligible:["monday"]});
    expect(c.root.querySelector<HTMLButtonElement>(".copy-apply")!.disabled).toBe(true);
    expect(c.root.querySelector(".copy-review")?.textContent).toContain("fresh source schedule");
    await c.report();
    await c.click(".copy-apply");await c.click(".finish-copy");
    expect(c.root.querySelector<HTMLButtonElement>(".save")!.disabled).toBe(false);
    await c.report(schedule,null,{eligible:["monday"]});
    expect(c.root.querySelector<HTMLButtonElement>(".save")!.disabled).toBe(true);
    await c.click(".save");expect(c.callService).not.toHaveBeenCalled();
    await c.report();
    expect(c.root.querySelector<HTMLButtonElement>(".save")!.disabled).toBe(true);
    await c.click('.review-copy[data-day="monday"]');
    await c.click(".copy-apply");await c.click(".finish-copy");
    expect(c.root.querySelector<HTMLButtonElement>(".save")!.disabled).toBe(false);
    await c.click(".save");
    expect(c.callService).toHaveBeenCalledTimes(1);
    expect(c.callService.mock.calls[0][2]).toMatchObject({day:"monday",expected_device_identity:identity,expected_copy_sources:[{day:"tuesday",expected:tuesday}]});
  });

  it("stops a copied target mid-batch when its source is no longer fresh",async()=>{
    const c=await mount();
    await c.click(".copy-day");await c.click('.day-chip[data-day="monday"]');await c.click('.day-chip[data-day="wednesday"]');
    await c.click(".copy-apply");await c.click(".finish-copy");await c.click(".save");
    const first=c.callService.mock.calls[0][2];
    await c.report({...schedule,monday:first.segments},{request_id:first.request_id,day:"monday",status:"confirmed"},{eligible:["monday","wednesday"]});
    await Promise.resolve();await c.card.updateComplete;
    expect(c.callService).toHaveBeenCalledTimes(1);
    expect(c.root.querySelector<HTMLButtonElement>(".save")!.disabled).toBe(true);
  });


  it("includes every unique recursive reviewed source baseline in the copied target command",async()=>{
    const c=await mount();
    const distinctMonday=[{start_minute:0,temperature:15},{start_minute:360,temperature:19}];
    await c.report({monday:distinctMonday,tuesday,wednesday:monday});
    await c.click('.day-chip[data-day="wednesday"]');
    await c.click(".copy-day");await c.click('.day-chip[data-day="tuesday"]');await c.click(".copy-apply");await c.click(".finish-copy");
    await c.click('.day-chip[data-day="tuesday"]');
    await c.click(".copy-day");await c.click('.day-chip[data-day="monday"]');await c.click(".copy-apply");await c.click(".finish-copy");
    await c.click(".save");
    expect(c.callService).toHaveBeenCalledTimes(1);
    expect(c.callService.mock.calls[0][2]).toMatchObject({
      day:"monday",expected:distinctMonday,segments:monday,expected_device_identity:identity,
      expected_copy_sources:[{day:"tuesday",expected:tuesday},{day:"wednesday",expected:monday}]
    });
  });

  it("latches a lost ancestor review through an otherwise fresh intermediate copied source",async()=>{
    const c=await mount();
    const distinctMonday=[{start_minute:0,temperature:15},{start_minute:360,temperature:19}];
    const week={monday:distinctMonday,tuesday,wednesday:monday};
    await c.report(week);
    await c.click('.day-chip[data-day="wednesday"]');
    await c.click(".copy-day");await c.click('.day-chip[data-day="tuesday"]');await c.click(".copy-apply");await c.click(".finish-copy");
    await c.click('.day-chip[data-day="tuesday"]');
    await c.click(".copy-day");await c.click('.day-chip[data-day="monday"]');await c.click(".copy-apply");await c.click(".finish-copy");
    await c.report(week,null,{eligible:["monday","tuesday"]});
    expect(c.root.querySelector<HTMLButtonElement>(".save")!.disabled).toBe(true);
    await c.report(week);
    expect(c.root.querySelector<HTMLButtonElement>(".save")!.disabled).toBe(true);
    expect(c.root.querySelector<HTMLButtonElement>('.review-copy[data-day="monday"]')!.disabled).toBe(true);
    expect(c.root.querySelector<HTMLButtonElement>('.review-copy[data-day="tuesday"]')!.disabled).toBe(false);
    await c.click('.review-copy[data-day="tuesday"]');await c.click(".copy-apply");await c.click(".finish-copy");
    expect(c.root.querySelector<HTMLButtonElement>(".save")!.disabled).toBe(true);
    await c.click('.review-copy[data-day="monday"]');await c.click(".copy-apply");await c.click(".finish-copy");
    expect(c.root.querySelector<HTMLButtonElement>(".save")!.disabled).toBe(false);
    expect(c.callService).not.toHaveBeenCalled();
  });


  it("latches a source freshness loss even when HA updates coalesce before a Lit render",async()=>{
    const c=await mount();
    await c.click(".copy-day");await c.click('.day-chip[data-day="monday"]');await c.click(".copy-apply");await c.click(".finish-copy");
    const fresh=c.card.hass!, state=fresh.states[entity];
    c.card.hass={...fresh,states:{[entity]:{...state,attributes:{...state.attributes,write_eligible_days:["monday"]}}}};
    c.card.hass=fresh;
    await c.card.updateComplete;
    expect(c.root.querySelector<HTMLButtonElement>(".save")!.disabled).toBe(true);
    expect(c.root.querySelector(".copy-conflict")?.textContent).toContain("needs review");
    expect(c.callService).not.toHaveBeenCalled();
  });


});