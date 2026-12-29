// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { ThermostatScheduleCardEditor, DISPLAY_OPTIONS, type CardConfig } from "../src/card-editor";

const tag = "thermostat-schedule-native-editor-test";
customElements.define(tag, ThermostatScheduleCardEditor);
const sonoff = "sensor.study_schedule";
const silvercrest = "sensor.bath_schedule";
const missing = "sensor.old_schedule";
const capabilities = {min_temperature:4,max_temperature:35,max_segments:6,time_step:15,temperature_step:0.5};
const hass = {
  language:"en",
  states:{
    [sonoff]:{state:"ready",attributes:{friendly_name:"Study schedule",model:"SONOFF TRVZB",capabilities,week_schedule:{}}},
    [silvercrest]:{state:"unavailable",attributes:{friendly_name:"Bathroom schedule",capabilities,thermostat_schedule:true}},
    "sensor.invalid":{state:"ready",attributes:{thermostat_schedule:true}},
    "sensor.temperature":{state:"20",attributes:{capabilities}},
    "climate.sonoff":{state:"heat",attributes:{capabilities,thermostat_schedule:true}}
  }
};
async function mount(config: CardConfig = {entity:sonoff}) {
  const editor = document.createElement(tag) as ThermostatScheduleCardEditor;
  editor.hass = hass;
  editor.setConfig(config);
  const event = vi.fn<(event: Event) => void>();
  const host=document.createElement("div");
  host.addEventListener("config-changed",event);
  host.append(editor);
  document.body.append(host);
  await editor.updateComplete;
  return {editor,event,root:editor.shadowRoot!};
}
const flags = ["show_title","show_model","show_legend","show_quick_selection","show_day_preview"] as const;

describe("native thermostat schedule editor",()=>{
  afterEach(()=>document.body.replaceChildren());

  it("binds one schedule sensor and offers exactly five independent opt-in switches",async()=>{
    const {root,event}=await mount();
    expect(DISPLAY_OPTIONS.map(option=>option.key)).toEqual(flags);
    const select=root.querySelector("select")!;
    expect(select.value).toBe(sonoff);
    expect([...select.options].map(option=>option.value)).toEqual(["",silvercrest,sonoff]);
    const switches=[...root.querySelectorAll<HTMLInputElement>("input[role=switch]")];
    expect(switches.map(input=>input.name)).toEqual(flags);
    expect(switches.every(input=>!input.checked)).toBe(true);
    expect(switches.every(input=>!!input.labels?.[0]?.textContent?.trim())).toBe(true);
    expect(event).not.toHaveBeenCalled();
  });

  it.each(flags)("changes only %s without dropping configuration",async key=>{
    const config={entity:sonoff,type:"custom:thermostat-schedule-card",extra:"preserved"} as const;
    const {editor,root,event}=await mount(config);
    root.querySelector<HTMLInputElement>("input[name="+key+"]")!.click();
    await editor.updateComplete;
    expect(event).toHaveBeenCalledTimes(1);
    const emitted=event.mock.calls[0][0] as CustomEvent<{config:CardConfig}>;
    expect(emitted.bubbles).toBe(true);
    expect(emitted.composed).toBe(true);
    expect(emitted.detail.config).toMatchObject({...config,[key]:true});
    for(const other of flags.filter(flag=>flag!==key)) {
      expect(emitted.detail.config[other] ?? false).toBe(false);
      expect(root.querySelector<HTMLInputElement>("input[name="+other+"]")!.checked).toBe(false);
    }
    expect(config).not.toHaveProperty(key);
    root.querySelector<HTMLInputElement>("input[name="+key+"]")!.click();
    await editor.updateComplete;
    expect((event.mock.calls[1][0] as CustomEvent).detail.config[key]).toBe(false);
  });

  it("preserves configured options when selecting a different thermostat",async()=>{
    const {editor,root,event}=await mount({entity:sonoff,show_title:true,show_day_preview:true});
    const select=root.querySelector("select")!;
    select.value=silvercrest;
    select.dispatchEvent(new Event("change",{bubbles:true}));
    await editor.updateComplete;
    expect(event).toHaveBeenCalledTimes(1);
    expect((event.mock.calls[0][0] as CustomEvent).detail.config).toMatchObject({entity:silvercrest,show_title:true,show_day_preview:true});
    expect(root.querySelector<HTMLInputElement>("input[name=show_title]")!.checked).toBe(true);
    expect(root.querySelector<HTMLInputElement>("input[name=show_day_preview]")!.checked).toBe(true);
  });

  it("retains a configured device even if unavailable without attributes; uses German labels",async()=>{
    const {editor,root,event}=await mount({entity:missing,show_model:true});
    editor.hass={language:"de",states:{[missing]:{state:"unavailable",attributes:{}}}};
    await editor.updateComplete;
    const select=root.querySelector("select")!;
    expect(select.value).toBe(missing);
    expect([...select.options].map(option=>option.value)).toEqual(["",missing]);
    expect(root.textContent).toContain("Gerätemodell");
    expect(root.textContent).toContain("Kartentitel");
    expect(root.textContent).toContain("Schnellauswahl");
    expect(root.querySelector<HTMLInputElement>("input[name=show_model]")!.checked).toBe(true);
    expect(event).not.toHaveBeenCalled();
  });

  it("accepts replacement HA configuration without dispatching a synthetic edit",async()=>{
    const {editor,root,event}=await mount({entity:sonoff,show_legend:true});
    editor.setConfig({entity:silvercrest,show_day_preview:true});
    await editor.updateComplete;
    expect(root.querySelector("select")!.value).toBe(silvercrest);
    expect(root.querySelector<HTMLInputElement>("input[name=show_legend]")!.checked).toBe(false);
    expect(root.querySelector<HTMLInputElement>("input[name=show_day_preview]")!.checked).toBe(true);
    expect(event).not.toHaveBeenCalled();
  });
});
