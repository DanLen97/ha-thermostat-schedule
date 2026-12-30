// @vitest-environment jsdom
import {describe,expect,it} from "vitest";
import "../src/thermostat-schedule-card";

describe("Native Heating Schedule branding",()=>{
  it("uses the display brand without changing the existing custom element and card registration identifiers",()=>{
    const cards=(window as Window & {customCards?:{type:string;name:string}[]}).customCards;
    expect(cards?.filter(card=>card.type==="thermostat-schedule-card")).toEqual([
      expect.objectContaining({type:"thermostat-schedule-card",name:"Native Heating Schedule"})
    ]);
    expect(customElements.get("thermostat-schedule-card")).toBeDefined();
    expect(customElements.get("thermostat-schedule-card-editor")).toBeDefined();
  });
});
