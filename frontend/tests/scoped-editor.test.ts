// @vitest-environment jsdom
import { afterEach,beforeEach,describe,expect,it,vi } from "vitest";
import "../src/thermostat-schedule-card";
import type {ThermostatScheduleCard} from "../src/thermostat-schedule-card";
const entity="sensor.program_schedule",identity="a".repeat(64),epoch="b".repeat(64);
const weekdays=[{start_minute:0,temperature:16},{start_minute:363,temperature:16},{start_minute:480,temperature:21},{start_minute:1320,temperature:17}];
const saturday=[{start_minute:0,temperature:18},{start_minute:450,temperature:22},{start_minute:900,temperature:19},{start_minute:1300,temperature:17}];
const sunday=saturday.map(x=>({...x,temperature:x.temperature-.5}));
const program={weekdays,saturday,sunday};
const attributes={model:"BHT-002",thermostat_schedule:true,device_identity:identity,write_mode:"scope",scope_id:"program",scope_epoch:epoch,scope_write_eligible:true,scope_groups:{weekdays:["monday","tuesday","wednesday","thursday","friday"],saturday:["saturday"],sunday:["sunday"]},scope_program:program,write_eligible_days:[],capabilities:{min_temperature:5,max_temperature:35,temperature_step:.5,time_step:1,max_segments:4,min_segments:4},save_operation:null};
async function mount(language="en"){
 const card=document.createElement("thermostat-schedule-card") as ThermostatScheduleCard;
 const callService=vi.fn(async(_domain:string,_service:string,_data:Record<string,unknown>)=>{});
 card.setConfig({entity,show_quick_selection:true,show_day_preview:true});
 const report=async(overrides:Record<string,unknown>={},state="ready")=>{
   card.hass={language,config:{time_zone:"Europe/Vienna"},callService,states:{[entity]:{state,attributes:{...attributes,...overrides}}}};
   await card.updateComplete;
 };
 document.body.append(card);await report();
 const root=card.shadowRoot!;
 const click=async(selector:string)=>{root.querySelector<HTMLButtonElement>(selector)!.click();await card.updateComplete;};
 const input=async(selector:string,value:string)=>{const el=root.querySelector<HTMLInputElement>(selector)!;el.value=value;el.dispatchEvent(new Event("input"));await card.updateComplete;};
 return {card,root,callService,report,click,input};
}
describe("complete shared program",()=>{
 beforeEach(()=>{vi.useFakeTimers({toFake:["Date"]});vi.setSystemTime(new Date("2026-01-06T11:15:00Z"));});
 afterEach(()=>{document.body.replaceChildren();vi.useRealTimers();});
 it("represents the shared weekdays as one group, shows four exact slots and no copy or cardinality editing",async()=>{
   const c=await mount();
   expect([...c.root.querySelectorAll(".day-chip")].map(x=>x.getAttribute("data-day"))).toEqual(["monday","saturday","sunday"]);
   expect(c.root.querySelector('.day-chip[data-day="monday"]')?.getAttribute("aria-pressed")).toBe("true");
   expect(c.root.querySelector('.day-chip[data-day="monday"]')?.textContent).toContain("Mon–Fri");
   expect(c.root.querySelectorAll(".interval-edit")).toHaveLength(4);
   expect(c.root.querySelector(".current-time-marker")).not.toBeNull();
   expect(c.root.querySelector(".copy-day")).toBeNull();
   await c.click(".interval-edit:nth-child(2)");
   expect(c.root.querySelector<HTMLInputElement>('input[type=time]')?.value).toBe("06:03");
   expect(c.root.querySelector<HTMLInputElement>('input[type=time]')?.step).toBe("60");
   expect(c.root.querySelector(".add-interval,.remove-interval")).toBeNull();
   await c.click('.day-chip[data-day="saturday"]');
   expect(c.root.querySelector(".current-time-marker")).toBeNull();
   expect(c.callService).not.toHaveBeenCalled();
 });
  it("submits a single full-scope save with unchanged exact groups and only accepts a matching complete report",async()=>{
    const c=await mount();
    await c.click(".interval-edit:nth-child(2)");
    await c.input("input[type=time]","06:04");
    await c.input("input[type=number]","16"); // adjacent equal slots must remain distinct
    expect(c.callService).not.toHaveBeenCalled();
    const review=c.root.querySelector(".scope-review")!;
    expect(review.textContent).toContain("Mon–Fri");
    expect(review.textContent).toContain("Saturday");
    expect(review.textContent).toContain("Sunday");
    expect(review.textContent).toContain("all three groups");
    await c.click(".save");
    expect(c.callService).toHaveBeenCalledTimes(1);
    const call=c.callService.mock.calls[0];
    const desired={...program,weekdays:weekdays.map((s,i)=>i===1?{...s,start_minute:364}:s)};
    expect(call).toEqual(["thermostat_schedule","save_scope",{entity_id:entity,expected_device_identity:identity,scope_id:"program",expected_scope_epoch:epoch,expected:program,desired,request_id:expect.any(String)}]);
    const request_id=call[2].request_id;
    await c.report({save_operation:{request_id:"different-request",scope_id:"program",status:"confirmed",evidence:"mqtt_report",confirmed_scope_epoch:"c".repeat(64)},scope_program:{...desired,sunday:[...sunday.slice(0,3),{start_minute:1300,temperature:18}]},scope_epoch:"c".repeat(64)});
    expect(c.root.querySelector(".save-status")?.getAttribute("data-status")).not.toBe("confirmed");
    await c.report({save_operation:{request_id,scope_id:"program",status:"confirmed",evidence:"mqtt_report",confirmed_scope_epoch:"d".repeat(64)},scope_program:desired,scope_epoch:"d".repeat(64)});
    expect(c.root.querySelector(".save-status")?.getAttribute("data-status")).toBe("confirmed");
    expect(c.root.querySelector(".discard")).toBeNull();
    expect(c.callService).toHaveBeenCalledTimes(1);
  });
  it("latches a transient eligibility/epoch loss and demands explicit review before any write, preserving an externally changed untouched group",async()=>{
    const c=await mount();
    await c.click(".interval-edit:nth-child(2)");
    await c.input("input[type=number]","18");
    const save=()=>c.root.querySelector<HTMLButtonElement>(".save")!;
    expect(save().disabled).toBe(false);
    // Two HA updates in one render tick, including otherwise identical plan.
    const unavailable=c.report({scope_write_eligible:false});
    const restored=c.report();
    await Promise.all([unavailable,restored]);
    expect(save().disabled).toBe(true);
    await c.click(".save");expect(c.callService).not.toHaveBeenCalled();
    const newer={...program,sunday:sunday.map((s,i)=>i===1?{...s,temperature:23}:s)};
    await c.report({scope_epoch:"c".repeat(64),scope_program:newer});
    expect(c.root.querySelector(".scope-review")?.textContent).toContain("Current:");
    expect(c.root.querySelector(".scope-review")?.textContent).toContain("07:30 23°");
    await c.click(".review-scope");
    expect(save().disabled).toBe(false);
    await c.click(".save");
    expect(c.callService.mock.calls[0][2]).toMatchObject({expected_scope_epoch:"c".repeat(64),expected:newer,desired:{...newer,weekdays:weekdays.map((s,i)=>i===1?{...s,temperature:18}:s)}});
  });
  it("fails closed for missing scope mode or malformed exact program and never falls back to daily saves",async()=>{
    const c=await mount();
    await c.click(".interval-edit:nth-child(2)");
    await c.input("input[type=number]","18");
    await c.report({write_mode:undefined,scope_program:null,write_eligible_days:["monday"],week_schedule:{monday:weekdays}});
    expect(c.root.querySelector<HTMLButtonElement>(".save")?.disabled).toBe(true);
    expect(c.root.querySelectorAll(".day-chip")).toHaveLength(3);
    await c.click(".save");expect(c.callService).not.toHaveBeenCalled();
    await c.report();
    expect(c.root.querySelector<HTMLButtonElement>(".save")?.disabled).toBe(true);
    await c.click(".review-scope");expect(c.root.querySelector<HTMLButtonElement>(".save")?.disabled).toBe(false);
    await c.report({device_identity:"d".repeat(64)});
    expect(c.root.querySelector<HTMLButtonElement>(".review-scope")?.disabled).toBe(true);
    await c.click(".save");expect(c.callService).not.toHaveBeenCalled();
  });
  it("keeps local drafts after error and timeout, requires explicit retry and ignores wrong request",async()=>{
    vi.useRealTimers();vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-06T11:15:00Z"));
    const c=await mount();
    await c.click(".interval-edit:nth-child(2)");
    await c.input("input[type=number]","18");
    await c.click(".save");
    const first=c.callService.mock.calls[0][2].request_id;
    await c.report({save_operation:{request_id:first,scope_id:"program",status:"error",error:"rejected"}});
    expect(c.root.querySelector(".scope-review")?.textContent).toContain("06:03 18°");
    expect(c.root.querySelector(".save-status")?.getAttribute("data-status")).toBe("error");
    expect(c.callService).toHaveBeenCalledTimes(1);
    await c.click(".save");
    const second=c.callService.mock.calls[1][2].request_id;
    const desired=c.callService.mock.calls[1][2].desired;
    await c.report({scope_program:desired,save_operation:{request_id:first,scope_id:"program",status:"confirmed",evidence:"mqtt_report",confirmed_scope_epoch:epoch}});
    expect(c.root.querySelector(".save-status")?.getAttribute("data-status")).toBe("pending");
    await c.report({scope_program:desired,save_operation:{request_id:second,scope_id:"program",status:"pending"}});
    expect(c.root.querySelector(".save-status")?.getAttribute("data-status")).toBe("pending");
    await vi.advanceTimersByTimeAsync(45001);await c.card.updateComplete;
    expect(c.root.querySelector(".save-status")?.getAttribute("data-status")).toBe("error");
    expect(c.root.querySelector(".scope-review")?.textContent).toContain("06:03 18°");
    expect(c.root.querySelector<HTMLButtonElement>(".save")?.disabled).toBe(true);
    expect(c.callService).toHaveBeenCalledTimes(2);
  });
  it("does not accept an exact ack after an observed temporary replacement identity",async()=>{
    const c=await mount();await c.click(".interval-edit:nth-child(2)");await c.input("input[type=number]","18");await c.click(".save");
    const {request_id,desired}=c.callService.mock.calls[0][2];
    const changed=c.report({device_identity:"d".repeat(64)});
    const restored=c.report({scope_program:desired,scope_epoch:"c".repeat(64),save_operation:{request_id,scope_id:"program",status:"confirmed",evidence:"mqtt_report",confirmed_scope_epoch:"c".repeat(64)}});
    await Promise.all([changed,restored]);
    expect(c.root.querySelector(".save-status")?.getAttribute("data-status")).not.toBe("confirmed");
    expect(c.root.querySelector(".discard")).not.toBeNull();
    expect(c.root.querySelector<HTMLButtonElement>(".save")?.disabled).toBe(true);
    expect(c.callService).toHaveBeenCalledTimes(1);
  });
  it("requires reselect when the same identity switches daily/scope write modes",async()=>{
    const c=await mount();
    await c.card.updateComplete;
    await c.report({write_mode:"day",write_eligible_days:["monday"],scope_program:null});
    await c.report();
    expect(c.root.querySelector(".interval-edit")).toBeNull();
    expect(c.root.querySelector(".save")?.hasAttribute("disabled")).toBe(true);
  });
  it("rejects malformed or contradictory native group metadata before any edit, including on first load",async()=>{
    const c=await mount();
    const bad=[{scope_groups:{...attributes.scope_groups,weekdays:["monday"]}},{scope_program:{...program,weekdays:weekdays.slice(0,3)}},{scope_program:{...program,weekdays:[{start_minute:1,temperature:16},...weekdays.slice(1)]}},{scope_program:{...program,weekdays:weekdays.map((s,i)=>i===1?{...s,start_minute:0}:s)}},{scope_program:{...program,sunday:sunday.map((s,i)=>i===1?{...s,temperature:18.25}:s)}},{scope_epoch:null},{write_eligible_days:["monday"]},{save_operation:{status:"pending"}}];
    for(const override of bad){
      await c.report(override);
      expect(c.root.querySelector(".interval-edit")).toBeNull();
      expect(c.root.querySelector<HTMLButtonElement>(".save")?.disabled??true).toBe(true);
    }
    expect(c.callService).not.toHaveBeenCalled();
  });
  it("blocks invalid slot edits and never normalizes equal-temperature starts",async()=>{
    const c=await mount();await c.click(".interval-edit:nth-child(2)");
    await c.input("input[type=time]","08:00");
    expect(c.root.querySelector<HTMLButtonElement>(".save")?.disabled).toBe(true);
    await c.input("input[type=time]","06:03");
    expect(c.root.querySelector<HTMLButtonElement>(".save")?.disabled).toBe(true);
    await c.input("input[type=number]","16.25");
    expect(c.root.querySelector<HTMLButtonElement>(".save")?.disabled).toBe(true);
    await c.input("input[type=number]","16.5");
    expect(c.root.querySelector<HTMLButtonElement>(".save")?.disabled).toBe(false);
    expect(c.callService).not.toHaveBeenCalled();
  });
  it("routes an enlarged boundary hit overlapping a visible short-interval temperature dot to the visible handle",async()=>{
    const c=await mount();const short={...program,weekdays:weekdays.map((s,i)=>i===1?{...s,start_minute:406}:s)};
    await c.report({scope_program:short});
    const graph=c.root.querySelector<SVGSVGElement>("svg.interactive-chart")!;
    graph.getBoundingClientRect=()=>({x:0,y:0,left:0,right:400,top:0,bottom:139,width:400,height:139,toJSON:()=>({})});
    const dot=c.root.querySelector<SVGCircleElement>('.temperature-handle[data-index="1"] .handle-dot')!;
    const x=Number(dot.getAttribute("cx")),y=Number(dot.getAttribute("cy"));
    const overlapping=[...graph.querySelectorAll<SVGRectElement>("rect.handle-hit")].find(r=>x>Number(r.getAttribute("x")) && x<Number(r.getAttribute("x"))+Number(r.getAttribute("width")) && y>Number(r.getAttribute("y")) && y<Number(r.getAttribute("y"))+Number(r.getAttribute("height")))!;
    expect(overlapping).toBeDefined();
    const pointer=(target:Element,type:string,clientX:number,clientY:number)=>{
      const event=new MouseEvent(type,{bubbles:true,cancelable:true,button:0,clientX,clientY});
      Object.defineProperties(event,{pointerId:{value:1},isPrimary:{value:true}});
      target.dispatchEvent(event);
    };
    pointer(overlapping,"pointerdown",x,y);await c.card.updateComplete;
    pointer(graph,"pointermove",x,y-12.5);await c.card.updateComplete;
    pointer(graph,"pointerup",x,y-12.5);await c.card.updateComplete;
    expect(c.root.querySelector<HTMLInputElement>("input[type=time]")?.value).toBe("06:46");
    expect(c.root.querySelector<HTMLInputElement>("input[type=number]")?.value).toBe("17");
    expect(c.callService).not.toHaveBeenCalled();
  });
  it("uses the BRT integer capability profile for exact slots and refuses fractional baselines or edits",async()=>{
    const c=await mount();
    const brtCaps={min_temperature:5,max_temperature:34,temperature_step:1,time_step:1,min_segments:4,max_segments:4};
    const brtProgram={...program,sunday:saturday.map(s=>({...s,temperature:s.temperature-1}))};
    await c.report({model:"BRT-100-TRV",capabilities:brtCaps,scope_program:brtProgram});
    await c.click(".interval-edit:nth-child(2)");
    const input=c.root.querySelector<HTMLInputElement>("input[type=number]")!;
    expect(input.step).toBe("1");expect(input.min).toBe("5");expect(input.max).toBe("34");
    await c.input("input[type=number]","16.5");
    expect(c.root.querySelector<HTMLButtonElement>(".save")?.disabled).toBe(true);
    await c.input("input[type=number]","17");
    expect(c.root.querySelector<HTMLButtonElement>(".save")?.disabled).toBe(false);
    await c.click(".discard");
    await c.report({model:"BRT-100-TRV",capabilities:brtCaps,scope_program:{...brtProgram,sunday}});
    expect(c.root.querySelector(".interval-edit")).toBeNull();
    expect(c.callService).not.toHaveBeenCalled();
    await c.report({model:"BRT-100-TRV",capabilities:brtCaps,scope_program:brtProgram});
    await c.click(".interval-edit:nth-child(2)");await c.input("input[type=number]","17");await c.click(".save");
    expect(c.callService.mock.calls[0][2]).toMatchObject({expected:brtProgram,desired:{...brtProgram,weekdays:weekdays.map((s,i)=>i===1?{...s,temperature:17}:s)}});
  });
  it("explains guarded report policy in the existing status area and blocks contradictory or unknown status",async()=>{
    const c=await mount();
    for(const [status,message] of [
      ["owner_confirmation_required","Device owner: confirm setup in integration settings"],
      ["waiting_for_verified_bridge_policy","Waiting for verified Zigbee2MQTT settings"],
      ["waiting_for_schedule_free_telemetry","Waiting for fresh device reports"],
      ["waiting_for_fresh_program","Waiting for fresh device reports"],
      ["unrecognized_status","Schedule write protection not verified"]
    ]){
      await c.report({report_policy_status:status});
      expect(c.root.querySelector(".freshness")?.textContent).toContain(message);
      expect(c.root.querySelector(".interval-edit")).toBeNull();
      expect(c.root.querySelector<HTMLButtonElement>(".save")?.disabled).toBe(true);
    }
    await c.report({scope_program:null,report_policy_status:"owner_confirmation_required"});
    expect(c.root.querySelector(".empty")?.textContent).toContain("Device owner: confirm setup");
    await c.report({report_policy_status:"ready"});
    expect(c.root.querySelector(".interval-edit")).not.toBeNull();
    expect(c.callService).not.toHaveBeenCalled();
  });
  it("localizes guarded readiness without adding a separate settings action",async()=>{
    const c=await mount("de");
    await c.report({scope_program:null,report_policy_status:"owner_confirmation_required"});
    expect(c.root.querySelector(".empty")?.textContent).toContain("Gerätebesitzer: Einrichtung in den Integrationseinstellungen bestätigen");
    await c.report({report_policy_status:"waiting_for_verified_bridge_policy"});
    expect(c.root.querySelector(".freshness")?.textContent).toContain("Warte auf geprüfte Zigbee2MQTT-Einstellungen");
    expect(c.callService).not.toHaveBeenCalled();
  });
  it("never confirms an old terminal operation after the program changes and returns under a new epoch",async()=>{
    const c=await mount();await c.click(".interval-edit:nth-child(2)");await c.input("input[type=number]","18");await c.click(".save");
    const {request_id,desired}=c.callService.mock.calls[0][2];
    const oldEpoch="c".repeat(64),newerEpoch="d".repeat(64),returnedEpoch="e".repeat(64);
    const oldOperation={request_id,scope_id:"program",status:"confirmed",evidence:"mqtt_report",confirmed_scope_epoch:oldEpoch};
    // The operation is terminal for a prior epoch, but a different program
    // already arrived. It then returns to desired with no new confirmation.
    await c.report({scope_epoch:newerEpoch,scope_program:program,save_operation:oldOperation});
    await c.report({scope_epoch:returnedEpoch,scope_program:desired,save_operation:oldOperation});
    expect(c.root.querySelector(".save-status")?.getAttribute("data-status")).not.toBe("confirmed");
    expect(c.root.querySelector(".discard")).not.toBeNull();
    expect(c.root.querySelector<HTMLButtonElement>(".save")?.disabled).toBe(true);
    expect(c.root.querySelector(".review-scope")).not.toBeNull();
    await c.click(".save");expect(c.callService).toHaveBeenCalledTimes(1);
    await c.click(".review-scope");
    expect(c.root.querySelector(".scope-review")).toBeNull();
    expect(c.root.querySelector(".save-status")?.getAttribute("data-status")).not.toBe("confirmed");
    expect(c.callService).toHaveBeenCalledTimes(1);
  });
  it("does not revive a previously valid confirmation badge when equal values return at a different epoch",async()=>{
    const c=await mount();await c.click(".interval-edit:nth-child(2)");await c.input("input[type=number]","18");await c.click(".save");
    const {request_id,desired}=c.callService.mock.calls[0][2];
    const epoch="c".repeat(64),op={request_id,scope_id:"program",status:"confirmed",evidence:"mqtt_report",confirmed_scope_epoch:epoch};
    await c.report({scope_epoch:epoch,scope_program:desired,save_operation:op});
    expect(c.root.querySelector(".save-status")?.getAttribute("data-status")).toBe("confirmed");
    await c.report({scope_epoch:"d".repeat(64),scope_program:program,save_operation:op});
    await c.report({scope_epoch:"e".repeat(64),scope_program:desired,save_operation:op});
    expect(c.root.querySelector(".save-status")?.getAttribute("data-status")).not.toBe("confirmed");
    expect(c.callService).toHaveBeenCalledTimes(1);
  });
  it("fails closed on missing acknowledgement epoch, wrong evidence or coalesced stale terminal updates",async()=>{
    for(const invalid of [{confirmed_scope_epoch:undefined,evidence:"mqtt_report"},{confirmed_scope_epoch:"c".repeat(64),evidence:"transport"},{confirmed_scope_epoch:"b".repeat(64),evidence:"mqtt_report"}]){
      const c=await mount();await c.click(".interval-edit:nth-child(2)");await c.input("input[type=number]","18");await c.click(".save");
      const {request_id,desired}=c.callService.mock.calls[0][2],confirmedEpoch="c".repeat(64);
      const bad=c.report({scope_epoch:confirmedEpoch,scope_program:desired,save_operation:{request_id,scope_id:"program",status:"confirmed",...invalid}});
      const later=c.report({scope_epoch:confirmedEpoch,scope_program:desired,save_operation:{request_id,scope_id:"program",status:"confirmed",evidence:"mqtt_report",confirmed_scope_epoch:confirmedEpoch}});
      await Promise.all([bad,later]);
      expect(c.root.querySelector(".save-status")?.getAttribute("data-status")).not.toBe("confirmed");
      expect(c.root.querySelector(".review-scope")).not.toBeNull();
      expect(c.root.querySelector(".discard")).not.toBeNull();
      expect(c.callService).toHaveBeenCalledTimes(1);
      c.card.remove();
    }
  });
});
