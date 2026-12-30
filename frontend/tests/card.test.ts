// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../src/thermostat-schedule-card";
import type { ThermostatScheduleCard } from "../src/thermostat-schedule-card";

const entity = "sensor.study_schedule";
const deviceIdentity = "a".repeat(64);
const eligibleDays = ["monday","tuesday","wednesday","thursday","friday","saturday","sunday"];
const capabilities = { min_temperature: 4, max_temperature: 35, temperature_step: 0.5, time_step: 15, max_segments: 6 };
const monday = [{ start_minute: 0, temperature: 16.5 }, { start_minute: 360, temperature: 21 }];
const tuesday = [{ start_minute: 0, temperature: 18 }, { start_minute: 450, temperature: 22.5 }];
function hass(schedule: Record<string, unknown>, state = "ready", timezone = "Europe/Vienna") {
  return {
    language: "en", config: { time_zone: timezone },
    states: { [entity]: { state, attributes: { model: "SONOFF TRVZB", friendly_name: "Study plan", capabilities, week_schedule: schedule, device_identity: deviceIdentity, write_eligible_days: state === "unavailable" ? [] : eligibleDays } } }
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

describe("native schedule card", () => {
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
    expect(root(card).querySelector("svg.interactive-chart")).toBeNull();
    expect(root(card).querySelector(".interval-list")?.textContent).toContain("22.5");
    expect(root(card).querySelector(".interval-list")?.textContent).toContain("07:30");
    expect(root(card).querySelectorAll("input:not([type=checkbox])")).toHaveLength(0);
    expect(root(card).querySelector<HTMLButtonElement>(".save")?.disabled).toBe(true);
    expect(root(card).querySelectorAll("select")).toHaveLength(0);
  });

  it("edits a selected interval locally, then saves exactly one normalized day", async () => {
    const card = await mount({ monday, tuesday });
    const callService = vi.fn(async () => {});
    card.hass = { ...hass({ monday, tuesday }), callService };
    await card.updateComplete;
    const save = () => root(card).querySelector<HTMLButtonElement>(".save")!;
    expect(save().disabled).toBe(true);
    root(card).querySelectorAll<HTMLButtonElement>(".interval-edit")[1].click();
    await card.updateComplete;
    const time = root(card).querySelector<HTMLInputElement>("input[type=time]")!;
    const temp = root(card).querySelector<HTMLInputElement>("input[type=number]")!;
    expect(time.value).toBe("07:30");
    expect(temp.value).toBe("22.5");
    time.value = "07:45";
    time.dispatchEvent(new Event("input"));
    temp.value = "23";
    temp.dispatchEvent(new Event("input"));
    await card.updateComplete;
    expect(callService).not.toHaveBeenCalled();
    expect(tuesday[1]).toEqual({start_minute:450, temperature:22.5});
    expect(root(card).querySelector(".interval-list")?.textContent).toContain("07:45");
    expect(save().disabled).toBe(false);
    save().click();
    await card.updateComplete;
    expect(callService).toHaveBeenCalledTimes(1);
    expect(callService).toHaveBeenCalledWith("thermostat_schedule", "save_day", {
      entity_id: entity, day: "tuesday", expected: tuesday, expected_device_identity: deviceIdentity,
      segments: [{start_minute:0, temperature:18}, {start_minute:465,temperature:23}],
      request_id: expect.any(String)
    });
    expect(save().disabled).toBe(true);
    expect(root(card).querySelector(".save-status")?.textContent).toContain("Waiting");
  });
  async function editable(schedule: Record<string, unknown> = { monday, tuesday }, quickSelection=false) {
    const card = await mount(schedule);
    if (quickSelection) card.setConfig({entity,show_quick_selection:true});
    const callService = vi.fn(async (_domain: string, _service: string, _data: Record<string, unknown>) => {});
    const report = async (next = schedule, operation: unknown = null, status = "ready") => {
      const current = hass(next,status);
      card.hass = {...current,callService, states:{[entity]:{...current.states[entity],attributes:{...current.states[entity].attributes,save_operation:operation}}}};
      await card.updateComplete;
      await card.updateComplete;
    };
    await report();
    const choose = async (index: number) => {
      root(card).querySelectorAll<HTMLButtonElement>(".interval-edit")[index].click();
      await card.updateComplete;
    };
    const field = (type:string) => root(card).querySelector<HTMLInputElement>("input[type="+type+"]")!;
    const set = async (type:string,value:string) => {
      const input = field(type);
      input.value = value;
      input.dispatchEvent(new Event("input"));
      await card.updateComplete;
    };
    const save = () => root(card).querySelector<HTMLButtonElement>(".save")!;
    const status = () => root(card).querySelector(".save-status")?.textContent ?? "";
    const discard = async () => {
      root(card).querySelector<HTMLButtonElement>(".discard")!.click();
      await card.updateComplete;
    };
    return {card,callService,report,choose,set,field,save,status,discard};
  }

  function pointer(target: Element, type: string, x: number, y: number) {
    const event = new MouseEvent(type,{bubbles:true,composed:true,cancelable:true,clientX:x,clientY:y,button:0});
    Object.defineProperty(event,"pointerId",{value:1});
    Object.defineProperty(event,"isPrimary",{value:true});
    target.dispatchEvent(event);
  }
  async function drag(c: Awaited<ReturnType<typeof editable>>, selector: string, dx: number, dy: number, cancel=false) {
    const graph=root(c.card).querySelector<SVGSVGElement>("svg")!;
    graph.getBoundingClientRect=()=>({x:0,y:0,left:0,right:400,top:0,bottom:139,width:400,height:139,toJSON:()=>({})});
    const handle=root(c.card).querySelector(selector)!;
    expect(handle).not.toBeNull();
    pointer(handle,"pointerdown",100,50);
    await c.card.updateComplete;
    pointer(graph,"pointermove",100+dx,50+dy);
    await c.card.updateComplete;
    pointer(graph,cancel?"pointercancel":"pointerup",100+dx,50+dy);
    await c.card.updateComplete;
  }

  it("drags boundary and setpoint independently, snaps/clamps, and only saves the resulting draft explicitly", async () => {
    const c=await editable();
    expect(root(c.card).querySelectorAll(".boundary-handle")).toHaveLength(1);
    expect(root(c.card).querySelector("svg.interactive-chart")).not.toBeNull();
    expect(root(c.card).querySelectorAll(".temperature-handle")).toHaveLength(2);
    await drag(c,'.boundary-handle[data-index="1"]',20,0);
    expect(c.field("time").value).toBe("08:45");
    expect(c.field("number").value).toBe("22.5");
    expect(root(c.card).querySelector(".interval-list")?.textContent).toContain("08:45");
    await drag(c,'.temperature-handle[data-index="1"]',0,-1000);
    expect(c.field("number").value).toBe("35");
    expect(c.field("time").value).toBe("08:45");
    await drag(c,'.boundary-handle[data-index="1"]',-1000,0);
    expect(c.field("time").value).toBe("00:15");
    expect(c.callService).not.toHaveBeenCalled();
    c.save().click();
    await c.card.updateComplete;
    expect(c.callService).toHaveBeenCalledTimes(1);
    expect(c.callService.mock.calls[0][2].segments).toEqual([{start_minute:0,temperature:18},{start_minute:15,temperature:35}]);
    expect(root(c.card).querySelector(".temperature-handle")).toBeNull();
  });

  it("adds/deletes selected intervals, indicates count, and prevents deleting the final interval or exceeding max",async()=>{
    const c=await editable({tuesday:[{start_minute:0,temperature:20}]});
    const button=(selector:string)=>root(c.card).querySelector<HTMLButtonElement>(selector)!;
    expect(button(".remove-interval")).toBeNull();
    const count=()=>root(c.card).querySelectorAll(".interval-edit").length;
    expect(count()).toBe(1);
    await c.choose(0);
    expect(button(".remove-interval").disabled).toBe(true);
    expect(button(".add-interval").title).toContain("1 / 6");
    button(".add-interval").click();
    await c.card.updateComplete;
    expect(c.field("time").value).toBe("12:00");
    expect(c.field("number").value).toBe("20");
    expect(count()).toBe(2);
    expect(button(".add-interval").title).toContain("2 / 6");
    await c.set("number","22.5");
    expect(root(c.card).querySelector(".interval-list")?.textContent).toContain("22.5");
    for(let i=0;i<4;i++){button(".add-interval").click();await c.card.updateComplete;}
    expect(button(".add-interval").disabled).toBe(true);
    expect(count()).toBe(6);
    expect(button(".add-interval").title).toContain("6 / 6");
    await c.choose(0);
    button(".remove-interval").click();
    await c.card.updateComplete;
    expect(c.field("time").value).toBe("00:00");
    expect(c.field("number").value).toBe("22.5");
    expect(count()).toBe(5);
    expect(button(".add-interval").title).toContain("5 / 6");
    expect(c.callService).not.toHaveBeenCalled();
    await c.discard();
    expect(count()).toBe(1);
    expect(button(".add-interval")).toBeNull();
  });

  it("returning a dragged boundary to its starting point restores the original coordinate",async()=>{
    const c=await editable({tuesday:[{start_minute:0,temperature:18},{start_minute:427,temperature:22.5}]});
    const graph=root(c.card).querySelector<SVGSVGElement>("svg")!;
    graph.getBoundingClientRect=()=>({x:0,y:0,left:0,right:400,top:0,bottom:139,width:400,height:139,toJSON:()=>({})});
    const handle=root(c.card).querySelector('.boundary-handle[data-index="1"]')!;
    pointer(handle,"pointerdown",100,50);
    await c.card.updateComplete;
    pointer(graph,"pointermove",120,50);
    await c.card.updateComplete;
    expect(c.field("time").value).not.toBe("07:07");
    expect(c.save().disabled).toBe(true);
    pointer(graph,"pointermove",100,50);
    await c.card.updateComplete;
    pointer(graph,"pointerup",100,50);
    await c.card.updateComplete;
    expect(c.field("time").value).toBe("07:07");
    expect(c.callService).not.toHaveBeenCalled();
  });

  it("cancels a gesture when HA removes the active graph, restoring the prior draft",async()=>{
    const c=await editable();
    await c.choose(1);
    await c.set("number","23");
    const graph=root(c.card).querySelector<SVGSVGElement>("svg")!;
    graph.getBoundingClientRect=()=>({x:0,y:0,left:0,right:400,top:0,bottom:139,width:400,height:139,toJSON:()=>({})});
    pointer(root(c.card).querySelector('.boundary-handle[data-index="1"]')!,"pointerdown",100,50);
    await c.card.updateComplete;
    pointer(graph,"pointermove",120,50);
    await c.card.updateComplete;
    expect(c.field("time").value).toBe("08:45");
    expect(c.save().disabled).toBe(true);
    await c.report({monday,tuesday},null,"unavailable");
    expect(root(c.card).querySelector("svg")).toBeNull();
    await c.report();
    expect(c.field("time").value).toBe("07:30");
    expect(c.field("number").value).toBe("23");
    expect(c.field("time").disabled).toBe(false);
    expect(c.save().disabled).toBe(false);
    expect(c.callService).not.toHaveBeenCalled();
  });

  it("cleans up an interrupted gesture on card disconnect",async()=>{
    const c=await editable();
    await c.choose(1);
    await c.set("number","23");
    const graph=root(c.card).querySelector<SVGSVGElement>("svg")!;
    graph.getBoundingClientRect=()=>({x:0,y:0,left:0,right:400,top:0,bottom:139,width:400,height:139,toJSON:()=>({})});
    pointer(root(c.card).querySelector('.boundary-handle[data-index="1"]')!,"pointerdown",100,50);
    await c.card.updateComplete;
    pointer(graph,"pointermove",120,50);
    await c.card.updateComplete;
    c.card.remove();
    document.body.append(c.card);
    await c.card.updateComplete;
    expect(c.field("time").value).toBe("07:30");
    expect(c.field("number").value).toBe("23");
    expect(c.save().disabled).toBe(false);
  });

  it("keeps the chart axis stable throughout a temperature gesture, then fits the new temperature on release",async()=>{
    const c=await editable();
    const graph=root(c.card).querySelector<SVGSVGElement>("svg")!;
    graph.getBoundingClientRect=()=>({x:0,y:0,left:0,right:400,top:0,bottom:139,width:400,height:139,toJSON:()=>({})});
    const axis=()=>[...graph.querySelectorAll("g>line.grid")].slice(0,3).map(line=>line.nextElementSibling?.textContent);
    const original=axis();
    pointer(root(c.card).querySelector('.temperature-handle[data-index="1"]')!,"pointerdown",100,50);
    await c.card.updateComplete;
    pointer(graph,"pointermove",100,-1000);
    await c.card.updateComplete;
    expect(c.field("number").value).toBe("35");
    expect(axis()).toEqual(original);
    const handle=root(c.card).querySelector('.temperature-handle[data-index="1"] .handle-dot')!;
    expect(Number(handle.getAttribute("cy"))).toBeGreaterThanOrEqual(10);
    pointer(graph,"pointerup",100,-1000);
    await c.card.updateComplete;
    expect(axis()).not.toEqual(original);
    expect(c.callService).not.toHaveBeenCalled();
  });

  it("cancels a pointer gesture without changing the prior draft",async()=>{
    const c=await editable();
    await c.choose(1);
    await c.set("number","23");
    await drag(c,'.boundary-handle[data-index="1"]',20,0,true);
    expect(c.field("time").value).toBe("07:30");
    expect(c.field("number").value).toBe("23");
    expect(c.callService).not.toHaveBeenCalled();
  });

  it("preserves off-grid data and prevents invalid, unchanged and unordered day saves", async () => {
    const offGrid = [{start_minute:0,temperature:18.1},{start_minute:427,temperature:22.5}];
    const c = await editable({tuesday:offGrid});
    await c.choose(0);
    expect(c.field("time").disabled).toBe(true);
    expect(c.field("number").value).toBe("18.1");
    expect(c.save().disabled).toBe(true);
    await c.set("number","18.5");
    expect(c.save().disabled).toBe(true); // second interval is still off-grid
    await c.choose(1);
    expect(c.field("time").value).toBe("07:07");
    await c.set("time","00:00");
    expect(c.save().disabled).toBe(true);
    await c.set("time","07:15");
    await c.set("number","35.5");
    expect(c.save().disabled).toBe(true);
    await c.set("number","22.3");
    expect(c.save().disabled).toBe(true);
    await c.set("number","22.5");
    expect(c.save().disabled).toBe(false);
    await c.discard();
    expect(c.callService).not.toHaveBeenCalled();
    expect(root(c.card).querySelector(".interval-list")?.textContent).toContain("07:07");
    expect(c.save().disabled).toBe(true);
  });

  it("waits for the matching request report and shows evidence, never transport acceptance", async () => {
    const c = await editable();
    // Graph is editable through its interval hit targets.
    root(c.card).querySelectorAll(".editable-segment")[1].dispatchEvent(new MouseEvent("click",{bubbles:true}));
    await c.card.updateComplete;
    await c.set("number","24");
    c.save().click();
    c.save().click();
    await c.card.updateComplete;
    expect(c.callService).toHaveBeenCalledTimes(1);
    const request_id = c.callService.mock.calls[0][2].request_id;
    const updated = [{start_minute:0,temperature:18},{start_minute:450,temperature:24}];
    await c.report({monday,tuesday:updated},{request_id:"other",day:"tuesday",status:"confirmed"});
    expect(c.status()).toContain("Waiting");
    await c.report({monday,tuesday:updated},{request_id,day:"tuesday",status:"confirmed",evidence:"mqtt_report"});
    expect(c.status()).toContain("Matching report confirmed");
    expect(root(c.card).querySelector(".save-status")?.getAttribute("title")).toContain("does not independently prove physical application");
    expect(root(c.card).querySelector(".discard")).toBeNull();
    expect(c.save().disabled).toBe(true);
  });

  it("accepts a matching report after equal temperatures merge adjacent intervals", async () => {
    const initial = [{start_minute:0,temperature:17},{start_minute:360,temperature:21}];
    const c = await editable({tuesday:initial});
    await c.choose(1);
    await c.set("number","17");
    expect(c.save().disabled).toBe(false);
    c.save().click();
    await c.card.updateComplete;
    const request_id = c.callService.mock.calls[0][2].request_id;
    await c.report({tuesday:[{start_minute:0,temperature:17}]},{request_id,day:"tuesday",status:"confirmed",evidence:"mqtt_report"});
    expect(c.status()).toContain("Matching report confirmed");
    expect(root(c.card).querySelector(".discard")).toBeNull();
    expect(c.save().disabled).toBe(true);
  });

  it("does not save a changed boundary between equal-temperature intervals", async () => {
    const sameTemp = [{start_minute:0,temperature:17},{start_minute:360,temperature:17}];
    const c = await editable({tuesday:sameTemp});
    await c.choose(1);
    await c.set("time","08:00");
    expect(c.save().disabled).toBe(true);
    c.save().click();
    expect(c.callService).not.toHaveBeenCalled();
  });

  it("preserves failed edits through an error, offline state, and weekday navigation", async () => {
    const c = await editable();
    await c.choose(1);
    await c.set("number","24");
    c.save().click();
    await c.card.updateComplete;
    const request_id = c.callService.mock.calls[0][2].request_id;
    await c.report({monday,tuesday},{request_id,day:"tuesday",status:"error",error:"Timed out"});
    expect(c.status()).toContain("Error");
    expect(root(c.card).textContent).toContain("Timed out");
    expect(c.field("number").value).toBe("24");
    expect(c.save().disabled).toBe(false);
    await c.report({monday,tuesday},null,"unavailable");
    expect(c.save().disabled).toBe(true);
    expect(root(c.card).querySelector("svg")).toBeNull();
    await c.report();
    dayButtons(c.card)[0].click();
    await c.card.updateComplete;
    expect(c.save().disabled).toBe(false); // one Save covers all explicitly edited drafts
    expect(root(c.card).textContent).toContain("Draft for Tuesday");
    dayButtons(c.card)[1].click();
    await c.card.updateComplete;
    expect(c.field("number")).toBeNull();
    await c.choose(1);
    expect(c.field("number").value).toBe("24");
    c.save().click();
    await c.card.updateComplete;
    expect(c.callService).toHaveBeenCalledTimes(2);
    expect(c.callService.mock.calls[1][2].request_id).not.toBe(request_id);
  });

  it("normal day navigation and copy target taps are separate; finishing without applying leaves drafts unchanged", async () => {
    const c = await editable({monday,tuesday},true);
    expect(root(c.card).querySelector(".day-check")).toBeNull();
    dayButtons(c.card)[0].click();
    await c.card.updateComplete;
    expect(dayButtons(c.card)[0].getAttribute("aria-pressed")).toBe("true");
    expect(root(c.card).querySelector(".interval-list")?.textContent).toContain("16.5");
    root(c.card).querySelector<HTMLButtonElement>(".copy-day")!.click();
    await c.card.updateComplete;
    expect(dayButtons(c.card)[0].getAttribute("data-copy-role")).toBe("source");
    dayButtons(c.card)[1].click();
    await c.card.updateComplete;
    expect(dayButtons(c.card)[1].getAttribute("aria-pressed")).toBe("true");
    expect(root(c.card).querySelector(".interval-list")?.textContent).toContain("16.5");
    root(c.card).querySelector<HTMLButtonElement>('.quick-selection [data-group="all"]')!.click();
    await c.card.updateComplete;
    expect(root(c.card).querySelector(".copy-review")?.textContent).toContain("complete day plan");
    root(c.card).querySelector<HTMLButtonElement>(".finish-copy")!.click();
    await c.card.updateComplete;
    expect(c.save().disabled).toBe(true);
    expect(c.callService).not.toHaveBeenCalled();
  });

  it("copies only reviewed destinations as local drafts, never changes unknown plans, and discards all unsaved copies", async () => {
    const c = await editable({monday,tuesday},true);
    root(c.card).querySelector<HTMLButtonElement>(".copy-day")!.click();
    await c.card.updateComplete;
    root(c.card).querySelector<HTMLButtonElement>('.quick-selection [data-group="weekdays"]')!.click();
    await c.card.updateComplete;
    expect(root(c.card).querySelector(".copy-review")?.textContent).toContain("Wednesday");
    root(c.card).querySelector<HTMLButtonElement>(".copy-apply")!.click();
    await c.card.updateComplete;
    expect(c.callService).not.toHaveBeenCalled();
    root(c.card).querySelector<HTMLButtonElement>(".finish-copy")!.click();
    await c.card.updateComplete;
    dayButtons(c.card)[0].click();
    await c.card.updateComplete;
    expect(root(c.card).querySelector(".interval-list")?.textContent).toContain("22.5");
    expect(c.save().disabled).toBe(false);
    dayButtons(c.card)[2].click();
    await c.card.updateComplete;
    expect(root(c.card).textContent).toContain("No reported schedule");
    await c.discard();
    dayButtons(c.card)[0].click();
    await c.card.updateComplete;
    expect(root(c.card).querySelector(".interval-list")?.textContent).toContain("16.5");
    expect(c.callService).not.toHaveBeenCalled();
  });

  it("applies selected day edits only after explicit complete replacement confirmation and saves sequentially", async () => {
    const c = await editable({monday,tuesday,wednesday:monday});
    await c.choose(1);
    await c.set("number","24");
    root(c.card).querySelector<HTMLButtonElement>(".copy-day")!.click();
    await c.card.updateComplete;
    const target = (day: string) => root(c.card).querySelector<HTMLButtonElement>('.day-chip[data-day="'+day+'"]')!;
    target("monday").click();
    target("wednesday").click();
    await c.card.updateComplete;
    expect(c.save().disabled).toBe(true); // copy needs explicit review and application
    expect(root(c.card).querySelector(".copy-review")?.textContent).toContain("Monday");
    expect(root(c.card).querySelector(".copy-review")?.textContent).toContain("Wednesday");
    root(c.card).querySelector<HTMLButtonElement>(".copy-apply")!.click();
    await c.card.updateComplete;
    expect(c.callService).not.toHaveBeenCalled();
    c.save().click();
    c.save().click();
    await c.card.updateComplete;
    expect(c.callService).toHaveBeenCalledTimes(1);
    const first = c.callService.mock.calls[0][2];
    expect(first.day).toBe("monday");
    const updated = first.segments;
    await c.report({monday:updated,tuesday,wednesday:monday},{request_id:"other",day:"monday",status:"confirmed"});
    expect(c.callService).toHaveBeenCalledTimes(1);
    await c.report({monday:updated,tuesday,wednesday:monday},{request_id:first.request_id,day:"monday",status:"confirmed"});
    await c.card.updateComplete;
    expect(c.callService).toHaveBeenCalledTimes(2);
    const second = c.callService.mock.calls[1][2];
    expect(second.day).toBe("tuesday");
    await c.report({monday:updated,tuesday,wednesday:monday},{request_id:second.request_id,day:"tuesday",status:"error",error:"Timeout"});
    await c.card.updateComplete;
    expect(c.callService).toHaveBeenCalledTimes(2);
    expect(c.status()).toContain("Error");
    expect(root(c.card).querySelector('.day-chip[data-day="monday"]')?.getAttribute("data-status")).toBe("confirmed");
    expect(root(c.card).querySelector('.day-chip[data-day="wednesday"]')?.getAttribute("data-status")).toBe("draft");
    root(c.card).querySelector<HTMLButtonElement>(".finish-copy")!.click();
    await c.card.updateComplete;
    c.save().click();
    await c.card.updateComplete;
    expect(c.callService).toHaveBeenCalledTimes(3);
    const retry = c.callService.mock.calls[2][2];
    expect(retry.day).toBe("tuesday");
    expect(retry.request_id).not.toBe(second.request_id);
    await c.report({monday:updated,tuesday:retry.segments,wednesday:monday},{request_id:retry.request_id,day:"tuesday",status:"confirmed"});
    expect(c.callService).toHaveBeenCalledTimes(4);
    const third = c.callService.mock.calls[3][2];
    expect(third.day).toBe("wednesday");
    await c.report({monday:updated,tuesday:retry.segments,wednesday:third.segments},{request_id:third.request_id,day:"wednesday",status:"confirmed"});
    expect(c.callService).toHaveBeenCalledTimes(4);
    expect(c.save().disabled).toBe(true);
  });

  it("selected drag edits remain local until applying the complete plan, with finishing preserving other drafts", async () => {
    const c=await editable();
    root(c.card).querySelector<HTMLButtonElement>(".copy-day")!.click();
    await c.card.updateComplete;
    dayButtons(c.card)[0].click();
    await c.card.updateComplete;
    await drag(c,'.boundary-handle[data-index="1"]',20,0);
    const changedTime=c.field("time").value;
    expect(changedTime).not.toBe("07:30");
    root(c.card).querySelector<HTMLButtonElement>(".finish-copy")!.click();
    await c.card.updateComplete;
    dayButtons(c.card)[0].click();
    await c.card.updateComplete;
    expect(root(c.card).querySelector(".interval-list")?.textContent).toContain("06:00");
    dayButtons(c.card)[1].click();
    await c.card.updateComplete;
    expect(c.field("time")).toBeNull();
    await c.choose(1);
    expect(c.field("time").value).toBe(changedTime);
    root(c.card).querySelector<HTMLButtonElement>(".copy-day")!.click();
    await c.card.updateComplete;
    dayButtons(c.card)[0].click();
    await c.card.updateComplete;
    root(c.card).querySelector<HTMLButtonElement>(".copy-apply")!.click();
    await c.card.updateComplete;
    root(c.card).querySelector<HTMLButtonElement>(".finish-copy")!.click();
    await c.card.updateComplete;
    dayButtons(c.card)[0].click();
    await c.card.updateComplete;
    expect(root(c.card).querySelector(".interval-list")?.textContent).toContain(changedTime);
    expect(c.callService).not.toHaveBeenCalled();
  });

  it("does not apply a copy if the report changed while the copy mode was open", async () => {
    const c=await editable();
    root(c.card).querySelector<HTMLButtonElement>(".copy-day")!.click();
    await c.card.updateComplete;
    root(c.card).querySelector<HTMLButtonElement>('.day-chip[data-day="monday"]')!.click();
    await c.card.updateComplete;
    await c.report({monday:[{start_minute:0,temperature:30}],tuesday});
    expect(root(c.card).querySelector<HTMLButtonElement>(".copy-apply")!.disabled).toBe(true);
    expect(root(c.card).querySelector(".copy-review")?.textContent).toContain("Schedule changed");
    root(c.card).querySelector<HTMLButtonElement>(".finish-copy")!.click();
    await c.card.updateComplete;
    expect(c.save().disabled).toBe(true);
    expect(c.callService).not.toHaveBeenCalled();
  });

  it("late confirmation after entity selection changes cannot send remaining days to either device", async () => {
    const c=await editable();
    await c.choose(1);
    await c.set("number","24");
    root(c.card).querySelector<HTMLButtonElement>(".copy-day")!.click();
    await c.card.updateComplete;
    root(c.card).querySelector<HTMLButtonElement>('.day-chip[data-day="monday"]')!.click();
    await c.card.updateComplete;
    root(c.card).querySelector<HTMLButtonElement>(".copy-apply")!.click();
    await c.card.updateComplete;
    c.save().click();
    await c.card.updateComplete;
    const first=c.callService.mock.calls[0][2];
    expect(first.day).toBe("monday");
    c.card.setConfig({entity:"sensor.other_schedule"});
    await c.report({monday:first.segments,tuesday},{request_id:first.request_id,day:"monday",status:"confirmed"});
    expect(c.callService).toHaveBeenCalledTimes(1);
    expect(root(c.card).textContent).toContain("Unavailable");
  });

  it("blocks a whole batch before saving if a copied destination's report conflicts", async () => {
    const c = await editable();
    await c.choose(1);
    await c.set("number","24");
    root(c.card).querySelector<HTMLButtonElement>(".copy-day")!.click();
    await c.card.updateComplete;
    root(c.card).querySelector<HTMLButtonElement>('.day-chip[data-day="monday"]')!.click();
    await c.card.updateComplete;
    root(c.card).querySelector<HTMLButtonElement>(".copy-apply")!.click();
    await c.card.updateComplete;
    await c.report({monday:[{start_minute:0,temperature:30}],tuesday});
    expect(c.save().disabled).toBe(true);
    c.save().click();
    expect(c.callService).not.toHaveBeenCalled();
  });

  it("keeps a local draft but blocks saving until fresh-day eligibility returns", async () => {
    const c = await editable();
    await c.choose(1);
    await c.set("number","24");
    const eligibility = async (days:string[]) => {
      const current = c.card.hass!;
      c.card.hass = {...current, states:{[entity]:{...current.states[entity],attributes:{...current.states[entity].attributes,write_eligible_days:days}}}};
      await c.card.updateComplete;
    };
    await eligibility(["monday"]);
    expect(c.save().disabled).toBe(true);
    expect(root(c.card).textContent).toContain("Waiting for fresh schedule");
    expect(c.field("number").value).toBe("24");
    c.save().click();
    expect(c.callService).not.toHaveBeenCalled();
    await eligibility(["monday","tuesday"]);
    expect(c.save().disabled).toBe(false);
    c.save().click();
    await c.card.updateComplete;
    expect(c.callService).toHaveBeenCalledTimes(1);
  });

  it("blocks writing if a new report conflicts with the original draft baseline", async () => {
    const c = await editable();
    await c.choose(1);
    await c.set("number","25");
    await c.report({monday,tuesday:[{start_minute:0,temperature:19},{start_minute:450,temperature:23}]});
    expect(root(c.card).textContent).toContain("Reported schedule changed");
    expect(c.field("number").value).toBe("25");
    expect(c.save().disabled).toBe(true);
    await c.discard();
    expect(root(c.card).querySelector(".interval-list")?.textContent).toContain("23");
    expect(c.callService).not.toHaveBeenCalled();
  });

  it("recovers a draft when there is no confirmation or when the service rejects", async () => {
    vi.useRealTimers();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-05T23:30:00Z"));
    const c = await editable();
    await c.choose(1);
    await c.set("number","24");
    c.save().click();
    await c.card.updateComplete;
    await vi.advanceTimersByTimeAsync(45001);
    await c.card.updateComplete;
    expect(c.status()).toContain("Error");
    expect(root(c.card).textContent).toContain("No confirmation received");
    expect(c.field("number").value).toBe("24");
    expect(c.save().disabled).toBe(false);
    c.callService.mockRejectedValueOnce(new Error("Service unavailable"));
    c.save().click();
    await c.card.updateComplete;
    await c.card.updateComplete;
    expect(root(c.card).textContent).toContain("Service unavailable");
    expect(c.field("number").value).toBe("24");
  });

  it("allows local recovery after a watchdog error while the backend still reports pending", async () => {
    vi.useRealTimers();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-05T23:30:00Z"));
    const c=await editable();
    await c.choose(1);
    await c.set("number","24");
    root(c.card).querySelector<HTMLButtonElement>(".copy-day")!.click();
    await c.card.updateComplete;
    root(c.card).querySelector<HTMLButtonElement>('.day-chip[data-day="monday"]')!.click();
    await c.card.updateComplete;
    root(c.card).querySelector<HTMLButtonElement>(".copy-apply")!.click();
    await c.card.updateComplete;
    c.save().click();
    await c.card.updateComplete;
    const first=c.callService.mock.calls[0][2];
    await c.report({monday,tuesday},{request_id:first.request_id,day:"monday",status:"pending"});
    await vi.advanceTimersByTimeAsync(45001);
    await c.card.updateComplete;
    expect(c.status()).toContain("Error");
    expect(root(c.card).querySelector('.day-chip[data-day="monday"]')?.getAttribute("data-status")).toBe("error");
    expect(root(c.card).querySelector('.day-chip[data-day="tuesday"]')?.getAttribute("data-status")).toBe("draft");
    expect(c.save().disabled).toBe(true);
    c.save().click();
    expect(c.callService).toHaveBeenCalledTimes(1);
    const discard=root(c.card).querySelector<HTMLButtonElement>(".discard")!;
    expect(discard.disabled).toBe(false);
    await c.discard();
    expect(c.callService).toHaveBeenCalledTimes(1);
    expect(root(c.card).querySelector(".discard")).toBeNull();
    expect(c.save().disabled).toBe(true);
    await c.choose(1);
    await c.set("number","25");
    expect(c.save().disabled).toBe(true); // even a new local draft cannot publish
    await c.report({monday,tuesday},{request_id:first.request_id,day:"monday",status:"error",error:"timeout"});
    expect(c.save().disabled).toBe(false);
    expect(c.callService).toHaveBeenCalledTimes(1); // never auto retry
    c.save().click();
    await c.card.updateComplete;
    expect(c.callService).toHaveBeenCalledTimes(2);
    expect(c.callService.mock.calls[1][2].day).toBe("tuesday");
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
    expect(root(card).querySelector("svg.interactive-chart")).toBeNull();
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
    expect(root(card).querySelector("svg.interactive-chart")).toBeNull();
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
