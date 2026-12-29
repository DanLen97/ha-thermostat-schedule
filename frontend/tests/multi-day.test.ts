import { describe, expect, it, vi } from "vitest";
import {
  WEEKDAYS, toggleDay, selectGroup, equivalentPlan, replacePlans,
  changedDays, saveChangedDays, type Drafts, type Week, type Plan, type Weekday, type DayDraft,
} from "../src/multi-day";

const COOL: Plan = [{ start_minute: 0, temperature: 18 }];
const WARM: Plan = [
  { start_minute: 0, temperature: 18 },
  { start_minute: 360, temperature: 21 },
];
const HOT: Plan = [{ start_minute: 0, temperature: 23 }];
const reported: Week = { monday: COOL, tuesday: HOT, wednesday: COOL, thursday: WARM };

describe("weekday selections", () => {
  it("toggles checkboxes independently and orders selected groups in calendar order", () => {
    const initial = new Set(["friday", "monday"] as const);
    expect([...toggleDay(initial, "wednesday")]).toEqual(["monday", "wednesday", "friday"]);
    expect([...initial]).toEqual(["friday", "monday"]);
    expect([...toggleDay(initial, "monday")]).toEqual(["friday"]);
    expect([...selectGroup("weekdays")]).toEqual(WEEKDAYS.slice(0, 5));
    expect([...selectGroup("weekend")]).toEqual(WEEKDAYS.slice(5));
    expect([...selectGroup("all")]).toEqual(WEEKDAYS);
  });
});

describe("whole-plan replacement and semantic diff", () => {
  it("ignores redundant intervals, without rounding off-grid transitions", () => {
    expect(equivalentPlan(WARM, [
      { start_minute: 0, temperature: 18 },
      { start_minute: 15, temperature: 18 },
      { start_minute: 360, temperature: 21 },
    ])).toBe(true);
    expect(equivalentPlan(WARM, [
      { start_minute: 0, temperature: 18 },
      { start_minute: 361, temperature: 21 },
    ])).toBe(false);
    expect(equivalentPlan(undefined, undefined)).toBe(false);
  });

  it("previews complete replacements and creates independent immutable per-day drafts only for known destinations", () => {
    const original: Drafts = { tuesday: { baseline: HOT, plan: COOL } };
    const source = WARM.map(segment => ({ ...segment }));
    const result = replacePlans(original, reported, source, ["tuesday", "monday", "sunday"]);
    expect(result.unknownDays).toEqual(["sunday"]);
    expect(result.replacedDays).toEqual(["monday", "tuesday"]);
    expect(result.drafts).toEqual({
      monday: { baseline: COOL, plan: WARM },
      tuesday: { baseline: HOT, plan: WARM },
    });
    expect(original.tuesday?.plan).toEqual(COOL);
    expect(result.drafts.tuesday?.baseline).not.toBe(HOT);
    expect(result.drafts.monday?.plan).not.toBe(source);
    expect(result.drafts.monday?.plan).not.toBe(result.drafts.tuesday?.plan);
    expect(result.drafts.monday?.plan[0]).not.toBe(result.drafts.tuesday?.plan[0]);
    source[0].temperature = 30;
    expect(result.drafts.monday?.plan[0].temperature).toBe(18);
  });

  it("filters equivalent no-op drafts and does not modify non-selected days", () => {
    const unchanged = { baseline: WARM, plan: WARM };
    const result = replacePlans({ thursday: unchanged }, reported, WARM, ["monday", "thursday"]);
    expect(result.replacedDays).toEqual(["monday"]);
    expect(changedDays(result.drafts)).toEqual(["monday"]);
    expect(result.drafts.thursday).toEqual(unchanged);
  });
});

describe("explicit sequential save", () => {
  it("submits only changed days, never publishes in parallel, retains failed and unsent drafts, retries only unresolved", async () => {
    const { drafts } = replacePlans({}, reported, WARM, ["monday", "tuesday", "wednesday", "thursday"]);
    const events: string[] = [];
    const submit = vi.fn(async (day: Weekday, draft: DayDraft) => {
      events.push("start " + day);
      await Promise.resolve();
      events.push("end " + day);
      expect(draft.plan).toEqual(WARM);
      return day === "tuesday" ? { status: "error", error: "timeout" } as const : { status: "confirmed" } as const;
    });
    const first = await saveChangedDays(drafts, day => reported[day], submit);
    expect(events).toEqual(["start monday", "end monday", "start tuesday", "end tuesday"]);
    expect(first.confirmed).toEqual(["monday"]);
    expect(first.failure).toEqual({ day: "tuesday", status: "error", error: "timeout" });
    expect(changedDays(first.remaining)).toEqual(["tuesday", "wednesday"]);
    expect(drafts.monday).toBeDefined();
    const retry = vi.fn(async (_day: Weekday, _draft: DayDraft) => ({ status: "confirmed" } as const));
    const second = await saveChangedDays(first.remaining, day => reported[day], retry);
    expect(retry.mock.calls.map(call => call[0])).toEqual(["tuesday", "wednesday"]);
    expect(second.confirmed).toEqual(["tuesday", "wednesday"]);
    expect(changedDays(second.remaining)).toEqual([]);
  });

  it("does not start any writes if an existing conflict is known", async () => {
    const { drafts } = replacePlans({}, reported, WARM, ["monday", "tuesday"]);
    const submit = vi.fn(async () => ({ status: "confirmed" } as const));
    const result = await saveChangedDays(drafts, day => day === "tuesday" ? undefined : reported[day], submit);
    expect(submit).not.toHaveBeenCalled();
    expect(result.failure).toMatchObject({ day: "tuesday", status: "conflict" });
    expect(changedDays(result.remaining)).toEqual(["monday", "tuesday"]);
  });

  it("rechecks reported baseline for each day, refuses conflicts and preserves unresolved drafts", async () => {
    const { drafts } = replacePlans({}, reported, WARM, ["monday", "tuesday"]);
    const submit = vi.fn(async () => ({ status: "confirmed" } as const));
    const result = await saveChangedDays(drafts, day =>
      day === "tuesday" && submit.mock.calls.length > 0 ? undefined : reported[day], submit);
    expect(submit).toHaveBeenCalledTimes(1);
    expect(result.confirmed).toEqual(["monday"]);
    expect(result.failure).toMatchObject({ day: "tuesday", status: "conflict" });
    expect(changedDays(result.remaining)).toEqual(["tuesday"]);
  });

  it("treats a rejected transport promise as unresolved, not confirmed", async () => {
    const { drafts } = replacePlans({}, reported, WARM, ["monday", "tuesday"]);
    const submit = vi.fn(async () => { throw new Error("offline"); });
    const result = await saveChangedDays(drafts, day => reported[day], submit);
    expect(result.confirmed).toEqual([]);
    expect(result.failure).toMatchObject({ day: "monday", status: "error", error: "offline" });
    expect(changedDays(result.remaining)).toEqual(["monday", "tuesday"]);
    expect(submit).toHaveBeenCalledTimes(1);
  });
});
