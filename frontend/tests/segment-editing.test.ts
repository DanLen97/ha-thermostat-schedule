import { describe, expect, it } from "vitest";
import { moveBoundary, setTemperature, insertSegment, deleteSegment } from "../src/segment-editing";
const limits = {min_temperature:4,max_temperature:35,max_segments:6,temperature_step:0.5,time_step:15};
const day = [{start_minute:0,temperature:17},{start_minute:360,temperature:21},{start_minute:1200,temperature:18}];
const one = [{start_minute:0,temperature:20}];
const times = (plan: readonly {start_minute:number}[] | undefined) => plan?.map(segment=>segment.start_minute);

describe("immutable draft graph edits",()=>{
  it("snaps boundary movement to quarter hours and clamps between neighbors",()=>{
    expect(times(moveBoundary(day,1,374,limits))).toEqual([0,375,1200]);
    expect(times(moveBoundary(day,1,-200,limits))).toEqual([0,15,1200]);
    expect(times(moveBoundary(day,1,1440,limits))).toEqual([0,1185,1200]);
    expect(times(moveBoundary(day,2,1440,limits))).toEqual([0,360,1425]);
    expect(moveBoundary(day,0,120,limits)).toBeUndefined();
    expect(times(day)).toEqual([0,360,1200]);
  });
  it("does not round untouched reported off-grid boundaries and rejects a blocked grid",()=>{
    const offGrid = [{start_minute:0,temperature:20},{start_minute:427,temperature:21},{start_minute:440,temperature:22},{start_minute:449,temperature:20}];
    expect(times(moveBoundary(offGrid,2,435,limits))).toEqual([0,427,435,449]);
    const noGrid = [{start_minute:0,temperature:20},{start_minute:431,temperature:21},{start_minute:435,temperature:22},{start_minute:439,temperature:20}];
    // There is a legal 435 boundary between 431 and 439 even without a 15-minute gap.
    expect(times(moveBoundary(noGrid,2,441,limits))).toEqual([0,431,435,439]);
    const blocked = [{start_minute:0,temperature:20},{start_minute:431,temperature:21},{start_minute:433,temperature:22},{start_minute:434,temperature:20}];
    expect(moveBoundary(blocked,2,433,limits)).toBeUndefined();
  });
  it("rounds/clamps temperatures but leaves all times and other setpoints unchanged",()=>{
    expect(setTemperature(day,1,21.26,limits)).toEqual([{start_minute:0,temperature:17},{start_minute:360,temperature:21.5},{start_minute:1200,temperature:18}]);
    expect(setTemperature(day,0,-10,limits)?.[0].temperature).toBe(4);
    expect(setTemperature(day,2,99,limits)?.[2].temperature).toBe(35);
    expect(setTemperature(day,2,NaN,limits)).toBeUndefined();
    expect(day[1].temperature).toBe(21);
  });
  it("splits an interval on a valid boundary, defaults to existing setpoint and keeps complete coverage",()=>{
    expect(insertSegment(one,0,limits)).toEqual([{start_minute:0,temperature:20},{start_minute:720,temperature:20}]);
    expect(insertSegment(day,0,limits,47,19.7)).toEqual([{start_minute:0,temperature:17},{start_minute:45,temperature:19.5},...day.slice(1)]);
    expect(times(insertSegment(day,2,limits,1500))).toEqual([0,360,1200,1425]);
    expect(times(day)).toEqual([0,360,1200]);
  });
  it("cannot insert into an interval with no unused grid point or exceed max segments",()=>{
    const narrow=[{start_minute:0,temperature:20},{start_minute:15,temperature:21}];
    expect(insertSegment(narrow,0,limits)).toBeUndefined();
    expect(insertSegment(day,1,{...limits,max_segments:3})).toBeUndefined();
    const last=[{start_minute:0,temperature:20},{start_minute:1425,temperature:21}];
    expect(insertSegment(last,1,limits)).toBeUndefined();
  });
  it("deletes a noninitial interval by extending its predecessor and preserves midnight when deleting the first",()=>{
    expect(deleteSegment(day,1,limits)).toEqual([day[0],day[2]]);
    expect(deleteSegment(day,2,limits)).toEqual(day.slice(0,2));
    expect(deleteSegment(day,0,limits)).toEqual([{start_minute:0,temperature:21},day[2]]);
    expect(deleteSegment(one,0,limits)).toBeUndefined();
    expect(times(day)).toEqual([0,360,1200]);
  });
  it("refuses invalid baselines, missing grid steps, and out-of-range indices",()=>{
    expect(moveBoundary([{start_minute:15,temperature:20}],0,60,limits)).toBeUndefined();
    expect(setTemperature(day,4,22,limits)).toBeUndefined();
    expect(setTemperature(day,1,22,{...limits,temperature_step:undefined})).toBeUndefined();
    expect(insertSegment(day,1,{...limits,time_step:0})).toBeUndefined();
    expect(deleteSegment(day,-1,limits)).toBeUndefined();
  });
});
