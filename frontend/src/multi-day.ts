/** Immutable draft/selection operations for the normalized thermostat schedule.
 * This module knows nothing about Home Assistant, MQTT, UI controls or models.
 */
export const WEEKDAYS = [
  "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday",
] as const;
export type Weekday = typeof WEEKDAYS[number];
export interface Segment { start_minute: number; temperature: number }
export type Plan = readonly Segment[];
export type Week = Partial<Record<Weekday, Plan | null>>;
export interface DayDraft { baseline: Plan; plan: Plan }
export type Drafts = Partial<Record<Weekday, DayDraft>>;
export type DayGroup = "weekdays" | "weekend" | "all";

export function toggleDay(selected: ReadonlySet<Weekday>, day: Weekday): Set<Weekday> {
  const toggled = new Set(selected);
  if (toggled.has(day)) toggled.delete(day);
  else toggled.add(day);
  return new Set(WEEKDAYS.filter(candidate => toggled.has(candidate)));
}

export function selectGroup(group: DayGroup): Set<Weekday> {
  return new Set(group === "weekdays" ? WEEKDAYS.slice(0, 5)
    : group === "weekend" ? WEEKDAYS.slice(5) : WEEKDAYS);
}

function normalized(plan: Plan): Plan {
  return plan.filter((segment, i) => i === 0 || segment.temperature !== plan[i - 1].temperature);
}

/** Equivalent heating profiles compare equal, even if redundant transitions differ.
 * Missing/empty plans are unknown, never equivalent to valid plans.
 */
export function equivalentPlan(a: Plan | null | undefined, b: Plan | null | undefined): boolean {
  if (!a?.length || !b?.length) return false;
  const left = normalized(a), right = normalized(b);
  return left.length === right.length && left.every((segment, i) =>
    segment.start_minute === right[i].start_minute && segment.temperature === right[i].temperature);
}

function clonePlan(plan: Plan): Plan {
  return plan.map(segment => ({ ...segment }));
}

function cloneDraft(draft: DayDraft): DayDraft {
  return { baseline: clonePlan(draft.baseline), plan: clonePlan(draft.plan) };
}

export interface Replacement {
  drafts: Drafts;
  replacedDays: Weekday[];
  unknownDays: Weekday[];
}

/** Compute the prospective whole-plan replacement without mutating state.
 * Call with a validated source plan, and ask the user to confirm the displayed
 * affected destinations before adopting the returned drafts.
 * Unknown destinations cannot be safely overwritten; preserve existing drafts.
 */
export function replacePlans(
  drafts: Drafts, reported: Week, source: Plan, targets: Iterable<Weekday>,
): Replacement {
  const selected = new Set(targets);
  const next = { ...drafts };
  const replacedDays: Weekday[] = [], unknownDays: Weekday[] = [];
  if (!source.length) return { drafts: next, replacedDays, unknownDays };
  for (const day of WEEKDAYS) {
    if (!selected.has(day)) continue;
    const known = reported[day];
    if (!known?.length) {
      unknownDays.push(day);
      continue;
    }
    const existing = drafts[day];
    if (equivalentPlan(existing?.plan ?? known, source)) continue;
    next[day] = { baseline: clonePlan(existing?.baseline ?? known), plan: clonePlan(source) };
    replacedDays.push(day);
  }
  return { drafts: next, replacedDays, unknownDays };
}

export function changedDays(drafts: Drafts): Weekday[] {
  return WEEKDAYS.filter(day => drafts[day] && !equivalentPlan(drafts[day]?.baseline, drafts[day]?.plan));
}

export type DaySaveResult = { status: "confirmed" } | { status: "error"; error: string };
export type SaveDay = (day: Weekday, draft: DayDraft) => Promise<DaySaveResult>;
export interface SaveBatchResult {
  confirmed: Weekday[];
  remaining: Drafts;
  failure?: { day: Weekday; status: "error" | "conflict"; error: string };
}

/** Run only from an explicit Save action with validated drafts and a locked UI.
 * saveDay MUST await a matching terminal operation report, not service acceptance.
 * Stop on first failure to avoid overlap with an uncertain pending save, retain
 * unresolved and unsent drafts, and re-check the baseline before every day.
 */
export async function saveChangedDays(
  drafts: Drafts,
  reportedDay: (day: Weekday) => Plan | null | undefined,
  saveDay: SaveDay,
): Promise<SaveBatchResult> {
  const days = changedDays(drafts);
  const remaining: Drafts = {};
  for (const day of days) remaining[day] = cloneDraft(drafts[day]!);
  const confirmed: Weekday[] = [];
  function conflict(day: Weekday): SaveBatchResult {
    return { confirmed, remaining, failure: {
      day, status: "conflict", error: "Reported schedule changed or is unavailable",
    } };
  }
  for (const day of days) {
    if (!equivalentPlan(reportedDay(day), remaining[day]!.baseline)) return conflict(day);
  }
  for (const day of days) {
    const draft = remaining[day]!;
    if (!equivalentPlan(reportedDay(day), draft.baseline)) {
      return conflict(day);
    }
    try {
      const result = await saveDay(day, cloneDraft(draft));
      if (result.status === "error") {
        return { confirmed, remaining, failure: { day, status: "error", error: result.error } };
      }
      confirmed.push(day);
      delete remaining[day];
    } catch (error) {
      return { confirmed, remaining, failure: {
        day, status: "error", error: error instanceof Error ? error.message : String(error),
      } };
    }
  }
  return { confirmed, remaining };
}
