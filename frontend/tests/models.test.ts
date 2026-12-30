// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ThermostatScheduleCard } from "../src/thermostat-schedule-card";

const silver = "sensor.silver_native_schedule";
const sonoff = "sensor.sonoff_native_schedule";
const day = [{start_minute:0, temperature:17}, {start_minute:360, temperature:21.5}];
const common = { temperature_step:.5, time_step:15 };
const silverCaps = {...common, min_temperature:.5, max_temperature:29.5, max_segments:9};
const sonoffCaps = {...common, min_temperature:4, max_temperature:35, max_segments:6};

function fixture(silverOffline = false) {
  return {
    language:"en", config:{time_zone:"Europe/Vienna"},
    states:{
      [silver]: {
        state:silverOffline ? "unavailable" : "ready",
        attributes: {model:"Lidl Silvercrest 368308_2010", thermostat_schedule:true, capabilities:silverCaps, device_identity:"b".repeat(64), write_eligible_days:silverOffline ? [] : ["monday","tuesday","wednesday","thursday","friday","saturday","sunday"],
          ...(silverOffline ? {} : {week_schedule:{monday:day}})},
      },
      [sonoff]: {state:"ready", attributes:{model:"SONOFF TRVZB", thermostat_schedule:true, capabilities:sonoffCaps, week_schedule:{monday:day}, device_identity:"a".repeat(64), write_eligible_days:["monday","tuesday","wednesday","thursday","friday","saturday","sunday"]}},
    },
    callService:vi.fn(async () => {}),
  };
}
async function mount(entity:string) {
  const card = document.createElement("thermostat-schedule-card") as ThermostatScheduleCard;
  card.setConfig({entity});
  card.hass = fixture();
  document.body.append(card);
  await card.updateComplete;
  return card;
}

describe("shared model-agnostic card", () => {
  beforeEach(() => {
    vi.useFakeTimers({toFake:["Date"]});
    vi.setSystemTime(new Date("2026-01-05T12:00:00Z"));
  });
  afterEach(() => {document.body.replaceChildren(); vi.useRealTimers();});

  it("uses the same graph and interval labels for equivalent profiles, but the selected model's temperature limits", async () => {
    const silverCard = await mount(silver), sonoffCard = await mount(sonoff);
    const silverRoot = silverCard.shadowRoot!, sonoffRoot = sonoffCard.shadowRoot!;
    expect(silverRoot.querySelector("path.step")?.getAttribute("d")).toBeTruthy();
    expect(silverRoot.querySelector("path.step")?.getAttribute("d"))
      .toBe(sonoffRoot.querySelector("path.step")?.getAttribute("d"));
    expect(silverRoot.querySelector(".interval-list")?.textContent)
      .toBe(sonoffRoot.querySelector(".interval-list")?.textContent);
    silverRoot.querySelector<HTMLButtonElement>(".interval-edit")!.click();
    sonoffRoot.querySelector<HTMLButtonElement>(".interval-edit")!.click();
    await silverCard.updateComplete; await sonoffCard.updateComplete;
    const silverTemp = silverRoot.querySelector<HTMLInputElement>("input[type=number]")!;
    const sonoffTemp = sonoffRoot.querySelector<HTMLInputElement>("input[type=number]")!;
    expect([silverTemp.min,silverTemp.max,silverTemp.step]).toEqual(["0.5","29.5","0.5"]);
    expect([sonoffTemp.min,sonoffTemp.max,sonoffTemp.step]).toEqual(["4","35","0.5"]);
  });

  it("keeps unavailable schedule sensor eligible for card configuration", async () => {
    const hass = fixture(true);
    expect(ThermostatScheduleCard.getStubConfig(hass).entity).toBe(silver);
    const editor = ThermostatScheduleCard.getConfigElement() as HTMLElement & {hass:typeof hass;setConfig(config:{entity:string}):void;updateComplete:Promise<unknown>};
    editor.hass = hass;
    editor.setConfig({entity:sonoff});
    document.body.append(editor);
    await editor.updateComplete;
    expect([...editor.shadowRoot!.querySelectorAll<HTMLOptionElement>("option")].map(o=>o.value))
      .toContain(silver);
  });
  it("explains guarded Bosch readiness, blocks unknown policy and preserves legacy undefined status",async()=>{
    const card=await mount(sonoff);
    const hass=fixture(),base=hass.states[sonoff];
    const report=async(policy?:string)=>{
      card.hass={...hass,states:{...hass.states,[sonoff]:{...base,attributes:{...base.attributes,model:"Bosch BTH-RA",...(policy===undefined?{}:{report_policy_status:policy})}}}};
      await card.updateComplete;
    };
    await report("waiting_for_fresh_midnight_week");
    expect(card.shadowRoot?.querySelector(".freshness")?.textContent).toContain("Waiting for fresh device reports");
    expect(card.shadowRoot?.querySelector(".interval-edit")).toBeNull();
    await report("owner_confirmation_required");
    expect(card.shadowRoot?.querySelector(".freshness")?.textContent).toContain("Device owner: confirm setup");
    await report("future_unknown_policy");
    expect(card.shadowRoot?.querySelector(".interval-edit")).toBeNull();
    await report("ready");
    expect(card.shadowRoot?.querySelector(".interval-edit")).not.toBeNull();
    await report();
    expect(card.shadowRoot?.querySelector(".interval-edit")).not.toBeNull();
    expect(hass.callService).not.toHaveBeenCalled();
  });
});
