import { css, html, LitElement, nothing, svg } from "lit";
import { moveBoundary, setTemperature, insertSegment, deleteSegment } from "./segment-editing";
import { ThermostatScheduleCardEditor, candidateScheduleEntities, displayOptions, type CardConfig } from "./card-editor";
import { toggleDay, selectGroup, equivalentPlan, replacePlans, saveChangedDays, type DayGroup, type Drafts, type DayDraft, type DaySaveResult } from "./multi-day";

const DAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"] as const;
type Day = typeof DAYS[number];
type Attributes = Record<string, unknown>;
interface EntityState { state: string; attributes: Attributes }
interface HomeAssistant { language?: string; config?: { time_zone?: string }; states: Record<string, EntityState>; callService?(domain: string, service: string, data: Record<string, unknown>): Promise<unknown> }
interface Segment { start_minute: number; temperature: number }
interface Capabilities { min_temperature: number; max_temperature: number; max_segments: number; temperature_step?: number; time_step?: number }
interface DraftField { time: string; temperature: string }
interface Draft { day: Day; baseline: Segment[]; fields: DraftField[]; selected: number; requestId?: string; phase: "draft" | "pending" | "error"; error?: string }
type CardDrafts = Partial<Record<Day, Draft>>;
type Confirmation = {day: Day; plan: Segment[]; evidence?: string};
interface CopyDialog { source: Day; plan: Segment[]; reports: Partial<Record<Day,Segment[]>>; targets: Set<Day>; fixed: boolean }
interface PendingSave { requestId: string; day: Day; entity: string; plan: Segment[]; resolve: (result: DaySaveResult) => void }
interface SaveOperation { request_id: string; day: Day; status: "pending" | "confirmed" | "error"; error?: string; evidence?: string }
type DragKind = "boundary" | "temperature";
interface DragContext {
  kind: DragKind; pointerId: number; index: number; day: Day; base: Segment[];
  reported: Segment[]; limits: Capabilities; startX: number; startY: number;
  pixelsPerMinute: number; pixelsPerDegree: number;
  previousDraft?: Draft; previousConfirmation?: Confirmation;
  low: number; high: number; graph: SVGSVGElement; moved: boolean;
}
const SAVE_TIMEOUT_MS = 45000;
const samePlan = equivalentPlan;
function fieldsFor(plan: readonly Segment[]): DraftField[] {
  return plan.map(s => ({time: minuteLabel(s.start_minute), temperature: String(s.temperature)}));
}
function draftPlan(draft: Draft): Segment[] | undefined {
  const values: Segment[] = [];
  for (const field of draft.fields) {
    if (!/^\d{2}:\d{2}$/.test(field.time) || !field.temperature.trim()) return undefined;
    const [hour,minute] = field.time.split(":").map(Number);
    const temp = Number(field.temperature);
    if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || !Number.isFinite(temp)) return undefined;
    values.push({start_minute: hour*60+minute, temperature: temp});
  }
  return values;
}
function isValidDraft(draft: Draft, limits: Capabilities | undefined) {
  const plan = draftPlan(draft);
  if (!limits?.time_step || !limits.temperature_step || !plan || !readPlan(plan, limits)) return false;
  return plan.every(s => s.start_minute % limits.time_step! === 0 && Math.abs(s.temperature / limits.temperature_step! - Math.round(s.temperature / limits.temperature_step!)) < 1e-8);
}
function writeEligible(attributes: Attributes | undefined, day: Day) {
  if (!attributes || !Object.hasOwn(attributes, "write_eligible_days")) return true;
  const eligible = attributes.write_eligible_days;
  return Array.isArray(eligible) && eligible.includes(day);
}
function saveOperation(value: unknown): SaveOperation | undefined {
  if (!isRecord(value) || typeof value.request_id !== "string" || !DAYS.includes(value.day as Day)
      || !["pending","confirmed","error"].includes(String(value.status))) return undefined;
  return value as unknown as SaveOperation;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function capabilities(value: unknown): Capabilities | undefined {
  if (!isRecord(value)) return undefined;
  const {min_temperature, max_temperature, max_segments, temperature_step, time_step} = value;
  if (typeof min_temperature !== "number" || !Number.isFinite(min_temperature)
    || typeof max_temperature !== "number" || !Number.isFinite(max_temperature)
    || max_temperature < min_temperature || typeof max_segments !== "number"
    || !Number.isInteger(max_segments) || max_segments < 1) return undefined;
  return { min_temperature, max_temperature, max_segments, temperature_step: typeof temperature_step === "number" && Number.isFinite(temperature_step) && temperature_step > 0 ? temperature_step : undefined, time_step: typeof time_step === "number" && Number.isInteger(time_step) && time_step > 0 ? time_step : undefined };
}
function readPlan(value: unknown, limits: Capabilities | undefined): Segment[] | undefined {
  if (!limits || !Array.isArray(value) || !value.length || value.length > limits.max_segments) return undefined;
  const segments: Segment[] = [];
  let previous = -1;
  for (const segment of value) {
    if (!isRecord(segment)) return undefined;
    const {start_minute, temperature} = segment;
    if (typeof start_minute !== "number" || !Number.isInteger(start_minute)
      || start_minute < 0 || start_minute >= 1440 || start_minute <= previous
      || typeof temperature !== "number" || !Number.isFinite(temperature)
      || temperature < limits.min_temperature || temperature > limits.max_temperature) return undefined;
    if (previous === -1 && start_minute !== 0) return undefined;
    segments.push({start_minute, temperature});
    previous = start_minute;
  }
  return segments;
}
function currentTime(hass?: HomeAssistant): {day: Day; minute: number} {
  const now = new Date();
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      weekday:"long", hour:"numeric", minute:"numeric", hourCycle:"h23", timeZone:hass?.config?.time_zone
    }).formatToParts(now);
    const part = (type:string) => parts.find(value=>value.type===type)?.value;
    const weekday = part("weekday")?.toLowerCase() as Day;
    const hour = Number(part("hour")), minute = Number(part("minute"));
    if (DAYS.includes(weekday) && Number.isInteger(hour) && hour >= 0 && hour < 24
        && Number.isInteger(minute) && minute >= 0 && minute < 60) return {day:weekday,minute:hour*60+minute};
  } catch { /* fall back to browser time zone */ }
  return {day:DAYS[(now.getDay()+6)%7],minute:now.getHours()*60+now.getMinutes()};
}
function currentDay(hass?: HomeAssistant): Day {
  return currentTime(hass).day;
}
function label(day: Day, locale: string, weekday: "short" | "long") {
  return new Intl.DateTimeFormat(locale, {weekday, timeZone:"UTC"}).format(new Date(Date.UTC(2024,0,DAYS.indexOf(day)+1)));
}
function minuteLabel(minute: number) {
  return String(Math.floor(minute / 60)).padStart(2, "0") + ":" + String(minute % 60).padStart(2,"0");
}
// The same temperature bands are used in both the editor and optional previews/legend.
const TEMPERATURE_BANDS = [
  {max:18,color:"#68a9d8",de:"Absenkung",en:"Setback",range:"<18°C"},
  {max:20,color:"#86bcb0",de:"Mittel",en:"Moderate",range:"18–<20°C"},
  {max:22,color:"#e7b45a",de:"Komfort",en:"Comfort",range:"20–<22°C"},
  {max:Infinity,color:"#e78a53",de:"Warm",en:"Warm",range:"≥22°C"}
] as const;
function temperatureColor(temp: number) {
  return TEMPERATURE_BANDS.find(band=>temp < band.max)?.color ?? TEMPERATURE_BANDS[TEMPERATURE_BANDS.length-1].color;
}

export class ThermostatScheduleCard extends LitElement {
  static properties = { hass:{attribute:false}, _config:{state:true}, _selectedDay:{state:true},
    _drafts:{state:true}, _confirmations:{state:true}, _checkedDays:{state:true}, _copyDialog:{state:true}, _batch:{state:true} };
  declare hass?: HomeAssistant;
  private declare _config?: CardConfig;
  private declare _selectedDay?: Day;
  private _drafts: CardDrafts = {};
  private _confirmations: Partial<Record<Day,Confirmation>> = {};
  private _checkedDays?: Set<Day>;
  private _copyDialog?: CopyDialog;
  private _batch = false;
  private batchGeneration = 0;
  private pending?: PendingSave;
  // The backend can remain pending after our local watchdog has settled.
  // Allow local recovery, but never start another service write until it clears.
  private abandonedPending?: {requestId: string; day: Day};
  private watchdog?: ReturnType<typeof setTimeout>;
  private drag?: DragContext;
  private clockTimer?: ReturnType<typeof setTimeout>;

  private get chosen(): Day { return this._selectedDay ?? currentDay(this.hass); }
  private get checked(): ReadonlySet<Day> { return this._checkedDays ?? new Set([this.chosen]); }
  private get state(): EntityState | undefined { return this._config ? this.hass?.states[this._config.entity] : undefined; }
  private get backendPending(): boolean { return saveOperation(this.state?.attributes.save_operation)?.status === "pending"; }
  private get busy(): boolean {
    const operation = saveOperation(this.state?.attributes.save_operation);
    const abandoned = operation?.request_id === this.abandonedPending?.requestId && operation?.day === this.abandonedPending?.day;
    return this._batch || (operation?.status === "pending" && !abandoned);
  }
  private report(day: Day): Segment[] | undefined {
    const state = this.state;
    const week = state?.attributes.week_schedule;
    return state?.state !== "unavailable" && isRecord(week) ? readPlan(week[day], capabilities(state?.attributes.capabilities)) : undefined;
  }
  private putDraft(day: Day, draft?: Draft) {
    const next = {...this._drafts};
    if (draft) next[day] = draft;
    else delete next[day];
    this._drafts = next;
  }
  private putConfirmation(day: Day, confirmation?: Confirmation) {
    const next = {...this._confirmations};
    if (confirmation) next[day] = confirmation;
    else delete next[day];
    this._confirmations = next;
  }
  private clearWatchdog() {
    if (this.watchdog !== undefined) clearTimeout(this.watchdog);
    this.watchdog = undefined;
  }
  protected willUpdate() {
    // Resolve the initial day once per configured card, not on subsequent HA updates.
    if (!this._selectedDay && this.hass) this._selectedDay = currentDay(this.hass);
    if (this.drag) {
      const reported = this.report(this.drag.day);
      const limits = capabilities(this.state?.attributes.capabilities);
      if (!this.canMutate(this.drag.day) || !reported || !limits?.time_step || !limits.temperature_step
          || !samePlan(reported,this.drag.reported)) this.finishDrag(undefined,true);
    }
    const pending = this.pending;
    if (!pending || this._config?.entity !== pending.entity) return;
    const operation = saveOperation(this.state?.attributes.save_operation);
    if (operation?.request_id !== pending.requestId || operation.day !== pending.day) return;
    if (operation.status === "confirmed") {
      const reported = this.report(pending.day);
      if (!reported || !samePlan(reported,pending.plan)) return;
      this.putConfirmation(pending.day,{day:pending.day,plan:reported,evidence:operation.evidence});
      this.putDraft(pending.day);
      this.settle(pending.requestId,{status:"confirmed"});
    } else if (operation.status === "error") this.fail(pending.requestId, operation.error ?? "Save failed");
  }
  connectedCallback() {
    super.connectedCallback();
    this.ownerDocument.addEventListener("visibilitychange",this.refreshClock);
    this.refreshClock();
  }
  private clearClockTimer() {
    if (this.clockTimer !== undefined) clearTimeout(this.clockTimer);
    this.clockTimer = undefined;
  }
  private refreshClock = () => {
    this.clearClockTimer();
    if (!this.isConnected || this.ownerDocument.hidden) return;
    this.requestUpdate();
    // Wall-clock aligned rather than adding minutes: throttled tabs, jumps in
    // system time and changes to HA's timezone are resolved from Date on render.
    this.clockTimer = setTimeout(this.refreshClock,60000-Date.now()%60000);
  };
  disconnectedCallback() {
    this.clearClockTimer();
    this.ownerDocument.removeEventListener("visibilitychange",this.refreshClock);
    if (this.drag) this.finishDrag(undefined,true);
    if (this.pending) this.fail(this.pending.requestId,"Card disconnected");
    super.disconnectedCallback();
  }
  private settle(requestId: string, result: DaySaveResult) {
    const pending = this.pending;
    if (!pending || pending.requestId !== requestId) return;
    this.pending = undefined;
    this.clearWatchdog();
    pending.resolve(result);
  }
  private fail(requestId: string, error: string) {
    const pending = this.pending;
    if (!pending || pending.requestId !== requestId) return;
    this.abandonedPending = {requestId,day:pending.day};
    const draft = this._drafts[pending.day];
    if (draft) this.putDraft(pending.day,{...draft,phase:"error",error});
    this.settle(requestId,{status:"error",error});
  }
  private chooseDay(day: Day) {
    if (this.drag) this.finishDrag(undefined, true);
    if (!this._checkedDays) this._checkedDays = new Set([this.chosen]);
    this._selectedDay = day;
  }
  private toggleChecked(day: Day) {
    if (this.busy || this.drag || this._copyDialog) return;
    this._checkedDays = toggleDay(this.checked,day);
  }
  // Ticket #8 can expose group selection through its independent optional toggle.
  private selectCheckedGroup(group: DayGroup) {
    if (!this.busy && !this.drag && !this._copyDialog) this._checkedDays = selectGroup(group);
  }
  private edit(day: Day, plan: Segment[], index: number) {
    if (!this.canMutate(day)) return;
    const draft = this._drafts[day];
    this.putDraft(day,draft ? {...draft,selected:index} :
      {day,baseline:plan.map(s=>({...s})),fields:fieldsFor(plan),selected:index,phase:"draft"});
    this.putConfirmation(day);
  }
  private canMutate(day: Day) {
    const state = this.state;
    return !!state && state.state !== "unavailable" && !!this.hass?.callService
      && day === this.chosen && !this.busy && !this._copyDialog;
  }
  private replaceDraftPlan(day: Day, reported: Segment[], plan: Segment[], selected: number) {
    if (!this.canMutate(day)) return;
    this.edit(day, reported, selected);
    const draft = this._drafts[day];
    if (draft) this.putDraft(day,{...draft,fields:fieldsFor(plan),selected,phase:"draft",error:undefined});
  }
  private beginDrag(event: PointerEvent, kind: DragKind, index: number, day: Day, plan: Segment[], reported: Segment[], limits: Capabilities, low: number, high: number) {
    if (event.button !== 0 || event.isPrimary === false || this.drag || !this.canMutate(day)) return;
    const graph = (event.currentTarget as SVGElement).closest("svg");
    if (!graph) return;
    const rect = graph.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    event.preventDefault();
    event.stopPropagation();
    // Track relative movement from the original point; the graph can resize or
    // relayout as the draft changes without accumulating snap/rounding errors.
    const scale = Math.min(rect.width/400,rect.height/139);
    this.drag = {
      kind, pointerId:event.pointerId, index, day, base:plan, reported, limits,
      startX:event.clientX, startY:event.clientY,
      pixelsPerMinute:(392-34)*scale/1440, pixelsPerDegree:(110-10)*scale/(high-low),
      previousDraft:this._drafts[day], previousConfirmation:this._confirmations[day], low, high, graph, moved:false
    };
    this.edit(day, reported, index);
    try { graph.setPointerCapture?.(event.pointerId); } catch { /* synthetic/unavailable capture */ }
  }
  private moveDrag(event: PointerEvent) {
    const drag = this.drag;
    if (!drag || event.pointerId !== drag.pointerId) return;
    if (!this.canMutate(drag.day)) return;
    event.preventDefault();
    const dx = event.clientX-drag.startX, dy = event.clientY-drag.startY;
    if ((drag.kind === "boundary" ? dx : dy) === 0) {
      // A click without movement must not silently round an off-grid report.
      if (drag.moved) this.replaceDraftPlan(drag.day,drag.reported,drag.base,drag.index);
      return;
    }
    drag.moved = true;
    const segment = drag.base[drag.index];
    const plan = drag.kind === "boundary"
      ? moveBoundary(drag.base,drag.index,segment.start_minute+dx/drag.pixelsPerMinute,drag.limits)
      : setTemperature(drag.base,drag.index,segment.temperature-dy/drag.pixelsPerDegree,drag.limits);
    if (plan) this.replaceDraftPlan(drag.day,drag.reported,plan,drag.index);
  }
  private finishDrag(event?: PointerEvent, cancel = false) {
    const drag = this.drag;
    if (!drag || (event && event.pointerId !== drag.pointerId)) return;
    this.drag = undefined;
    if (cancel && this._drafts[drag.day]?.phase !== "pending") {
      this.putDraft(drag.day,drag.previousDraft);
      this.putConfirmation(drag.day,drag.previousConfirmation);
    }
    try { if (drag.graph.hasPointerCapture?.(drag.pointerId)) drag.graph.releasePointerCapture(drag.pointerId); } catch { /* already released */ }
    this.requestUpdate();
  }
  private changeField(field: keyof DraftField, value: string) {
    const draft = this._drafts[this.chosen];
    if (!draft || this.busy || this.drag || this._copyDialog) return;
    this.putDraft(draft.day,{...draft,phase:"draft",error:undefined,fields:draft.fields.map((s,i)=>i === draft.selected ? {...s,[field]:value} : s)});
  }
  private discard() {
    if (this.busy) return;
    if (this.drag) this.finishDrag();
    this._drafts = {};
    this._confirmations = {};
    this._copyDialog = undefined;
  }
  private draftChanges(): Day[] {
    return DAYS.filter(day => {
      const draft = this._drafts[day];
      return !!draft && !samePlan(draftPlan(draft),draft.baseline);
    });
  }
  private sourcePlan(day: Day): Segment[] | undefined {
    const draft = this._drafts[day];
    const plan = draft ? draftPlan(draft) : this.report(day);
    const limits = capabilities(this.state?.attributes.capabilities);
    if (!plan || !this.report(day)) return undefined;
    const candidate: Draft = {day,baseline:plan,fields:fieldsFor(plan),selected:0,phase:"draft"};
    return isValidDraft(candidate,limits) ? plan : undefined;
  }
  private openCopy(fixed = false) {
    if (this.busy || this.drag || this._copyDialog) return;
    const source = this.chosen, plan = this.sourcePlan(source);
    if (!plan) return;
    this._copyDialog = {source,plan:plan.map(s=>({...s})),reports:Object.fromEntries(DAYS.map(day=>[day,this.report(day)])),fixed,
      targets:fixed ? new Set([...this.checked].filter(day=>day!==source)) : new Set()};
  }
  private chooseCopyTarget(day: Day) {
    const dialog = this._copyDialog;
    if (!dialog || dialog.fixed || this.busy || day === dialog.source) return;
    this._copyDialog = {...dialog,targets:toggleDay(dialog.targets,day)};
  }
  private chooseCopyGroup(group: DayGroup) {
    const dialog = this._copyDialog;
    if (!dialog || dialog.fixed || this.busy) return;
    this._copyDialog = {...dialog,targets:new Set([...selectGroup(group)].filter(day=>day!==dialog.source))};
  }
  private copyPreview() {
    const dialog = this._copyDialog;
    if (!dialog) return undefined;
    const drafts: Drafts = {};
    for (const day of DAYS) {
      const draft = this._drafts[day];
      if (draft) drafts[day] = {baseline:draft.baseline,plan:draftPlan(draft) ?? []};
    }
    const week = Object.fromEntries(DAYS.map(day=>[day,this.report(day)]));
    return replacePlans(drafts,week,dialog.plan,dialog.targets);
  }
  private copyStale(): boolean {
    const dialog = this._copyDialog;
    if (!dialog) return false;
    if (!samePlan(this.sourcePlan(dialog.source),dialog.plan)) return true;
    return [dialog.source,...dialog.targets].some(day => {
      const previous = dialog.reports[day], current = this.report(day);
      return (previous || current) ? !samePlan(previous,current) : false;
    });
  }
  private applyCopy() {
    if (this.busy || !this._copyDialog || this.copyStale()) return;
    const preview = this.copyPreview();
    if (!preview?.replacedDays.length) return;
    const next = {...this._drafts};
    for (const day of preview.replacedDays) {
      const draft = preview.drafts[day]!;
      next[day] = {day,baseline:draft.baseline.map(s=>({...s})),fields:fieldsFor(draft.plan),selected:0,phase:"draft"};
      this.putConfirmation(day);
    }
    this._drafts = next;
    this._copyDialog = undefined;
  }
  private validatedBatch(): Drafts | undefined {
    const state = this.state, limits = capabilities(state?.attributes.capabilities);
    if (!state || state.state === "unavailable" || !this.hass?.callService || this.backendPending) return undefined;
    const drafts: Drafts = {};
    const changed = this.draftChanges();
    if (!changed.length) return undefined;
    for (const day of changed) {
      const draft = this._drafts[day]!;
      if (!writeEligible(state.attributes,day) || !isValidDraft(draft,limits) || !samePlan(this.report(day),draft.baseline)) return undefined;
      drafts[day] = {baseline:draft.baseline,plan:draftPlan(draft)!};
    }
    return drafts;
  }
  private submitDay(day: Day, draft: DayDraft, entity: string, generation: number): Promise<DaySaveResult> {
    const state = this.state;
    if (generation !== this.batchGeneration || !this.isConnected || this._config?.entity !== entity || !state ||
      !this.hass?.callService || !writeEligible(state.attributes,day) || saveOperation(state.attributes.save_operation)?.status === "pending")
      return Promise.resolve({status:"error",error:"Device is not ready for the next day"});
    const existing = this._drafts[day];
    if (!existing || !isValidDraft(existing,capabilities(state.attributes.capabilities))) return Promise.resolve({status:"error",error:"Invalid schedule"});
    const requestId = globalThis.crypto?.randomUUID?.() ?? Date.now().toString(36) + "-" + Math.random().toString(36).slice(2);
    return new Promise<DaySaveResult>(resolve => {
      const plan = draft.plan.map(s=>({...s}));
      this.pending = {requestId,day,entity,plan,resolve};
      this.putDraft(day,{...existing,requestId,phase:"pending",error:undefined});
      this.watchdog = setTimeout(() => this.fail(requestId, this.hass?.language?.startsWith("de") ? "Keine Bestätigung erhalten. Zeitplan überprüfen." : "No confirmation received. Check the reported schedule."), SAVE_TIMEOUT_MS);
      try {
        this.hass!.callService!("thermostat_schedule","save_day",{entity_id:entity,day,expected:draft.baseline,segments:plan,request_id:requestId})
          .catch(error=>this.fail(requestId,error instanceof Error ? error.message : String(error)));
      } catch (error) { this.fail(requestId,error instanceof Error ? error.message : String(error)); }
    });
  }
  private async save() {
    const entity = this._config?.entity;
    if (this.drag || this.busy || this._copyDialog || !entity) return;
    const drafts = this.validatedBatch();
    if (!drafts) return;
    const generation = ++this.batchGeneration;
    this.abandonedPending = undefined;
    this._batch = true;
    const result = await saveChangedDays(drafts,
      day => generation === this.batchGeneration && this.isConnected && this._config?.entity === entity ? this.report(day) : undefined,
      (day,draft) => this.submitDay(day,draft,entity,generation));
    if (generation !== this.batchGeneration) return;
    if (result.failure) {
      const draft = this._drafts[result.failure.day];
      if (draft) this.putDraft(draft.day,{...draft,phase:"error",error:result.failure.error});
    }
    this._batch = false;
  }

  static getConfigElement() { return document.createElement("thermostat-schedule-card-editor"); }
  static getStubConfig(hass?: HomeAssistant, _entities?: string[], _fallback?: string[]): CardConfig {
    return {entity:candidateScheduleEntities(hass)[0] ?? ""};
  }
  setConfig(config: CardConfig) {
    if (!config || typeof config.entity !== "string" || !config.entity.startsWith("sensor.") || config.entity.length === 7)
      throw new Error("A thermostat schedule sensor entity is required");
    if (config.entity !== this._config?.entity) {
      if (this.drag) this.finishDrag();
      this._selectedDay = undefined;
      this._checkedDays = undefined;
      this.batchGeneration++;
      if (this.pending) this.fail(this.pending.requestId,"Device changed");
      this.abandonedPending = undefined;
      this._batch = false;
      this._drafts = {};
      this._confirmations = {};
      this._copyDialog = undefined;
    }
    this._config = {...config};
  }
  getCardSize() { return 3; }
  getGridOptions() { return {columns:12, rows:"auto", min_columns:6}; }

  protected render() {
    const locale = this.hass?.language || "en";
    const options = displayOptions(this._config);
    const german = locale.startsWith("de");
    const chosen = this.chosen;
    const now = currentTime(this.hass);
    const currentMinute = chosen === now.day ? now.minute : undefined;
    const state = this.state;
    const unavailable = !state || state.state === "unavailable";
    const limits = capabilities(state?.attributes.capabilities);
    const days = Object.fromEntries(DAYS.map(day => [day,this.report(day)])) as Record<Day, Segment[] | undefined>;
    const reported = days[chosen];
    const active = this._drafts[chosen];
    const proposed = active && draftPlan(active);
    const plan = reported ? (active && readPlan(proposed, limits) || reported) : undefined;
    const busy = this.busy;
    const conflict = !!active && !!reported && !samePlan(reported, active.baseline) && active.phase !== "pending";
    const valid = !!active && isValidDraft(active, limits);
    const changed = this.draftChanges();
    const pendingDrafts = DAYS.filter(day=>this._drafts[day]);
    const conflictDays = changed.filter(day=>!samePlan(days[day],this._drafts[day]?.baseline));
    const ineligibleDays = changed.filter(day=>!writeEligible(state?.attributes,day));
    const invalidDays = changed.filter(day=>!isValidDraft(this._drafts[day]!,limits));
    const canEdit = !!reported && !busy && !this._copyDialog && !!limits?.time_step && !!limits.temperature_step && !!this.hass?.callService;
    const editablePlan = active ? readPlan(proposed,limits) : reported;
    const selected = Math.min(active?.selected ?? 0,(editablePlan?.length ?? 1)-1);
    const canManipulate = canEdit && !!editablePlan && !!limits;
    const added = canManipulate && !this.drag ? insertSegment(editablePlan!,selected,limits!) : undefined;
    const removed = canManipulate && !this.drag ? deleteSegment(editablePlan!,selected,limits!) : undefined;
    const eligible = writeEligible(state?.attributes,chosen);
    const canSave = !this.drag && !busy && !this._copyDialog && !!this.validatedBatch();
    const confirmed = !!this._confirmations[chosen] && samePlan(reported,this._confirmations[chosen]?.plan);
    const failed = DAYS.find(day=>this._drafts[day]?.phase === "error");
    const text = (de:string,en:string) => german ? de : en;
    const freshness = state?.attributes.schedule_freshness;
    const cached = isRecord(freshness) && freshness[chosen] === "cached";
    const canCopy = canEdit && !this.drag && !!this.sourcePlan(chosen);
    const checkedTargets = [...this.checked].filter(day=>day!==chosen);
    const dialog = this._copyDialog, preview = this.copyPreview(), copyStale = this.copyStale();
    const dayNames = (list: readonly Day[]) => list.map(day=>label(day,locale,"long")).join(", ");
    const previewPlans = Object.fromEntries(DAYS.map(day => {
      const known = days[day], draft = this._drafts[day];
      return [day, known ? (draft && readPlan(draftPlan(draft),limits) || known) : undefined];
    })) as Record<Day,Segment[]|undefined>;
    const allPreviewTemps = Object.values(previewPlans).flatMap(plan=>plan?.map(segment=>segment.temperature) ?? []);
    const previewLow = allPreviewTemps.length ? Math.floor(Math.min(...allPreviewTemps))-1 : 0;
    const previewHigh = allPreviewTemps.length ? Math.ceil(Math.max(...allPreviewTemps))+1 : 1;
    const quickGroups: {group:DayGroup;de:string;en:string}[] = [
      {group:"weekdays",de:"Mo–Fr",en:"Mon–Fri"},
      {group:"weekend",de:"Sa–So",en:"Sat–Sun"},
      {group:"all",de:"Alle",en:"All"}
    ];
    const groupSelected = (group:DayGroup) => {
      const set = selectGroup(group);
      return set.size === this.checked.size && [...set].every(day=>this.checked.has(day));
    };
    const dayStatus = (day: Day) => {
      const draft = this._drafts[day];
      if (draft?.phase === "pending") return "pending";
      if (draft?.phase === "error") return "error";
      if (changed.includes(day)) return "draft";
      if (this._confirmations[day] && samePlan(days[day],this._confirmations[day]?.plan)) return "confirmed";
      return "";
    };
    return html`<ha-card>
      ${options.show_title || options.show_model ? html`<header class="card-heading">
        ${options.show_title ? html`<h2 class="card-title">${state?.attributes.friendly_name ?? this._config?.entity ?? text("Zeitplan","Schedule")}</h2>` : nothing}
        ${options.show_model ? html`<div class="device-model">${typeof state?.attributes.model === "string" ? state.attributes.model : text("Gerätemodell unbekannt","Unknown device model")}</div>` : nothing}
      </header>` : nothing}
      ${options.show_quick_selection ? html`<div class="quick-selection" role="group" aria-label=${text("Schnellauswahl","Quick selection")}>
        ${quickGroups.map(({group,de,en})=>html`<button type="button" data-group=${group} aria-pressed=${String(groupSelected(group))} ?disabled=${busy || !!this.drag || !!dialog} @click=${()=>this.selectCheckedGroup(group)}>${german ? de : en}</button>`)}
      </div>` : nothing}
      ${options.show_legend ? html`<div class="legend" aria-label=${text("Temperaturlegende","Temperature legend")}>
        ${TEMPERATURE_BANDS.map(band=>html`<span title=${band.range}><i aria-hidden="true" style=${"background:"+band.color}></i>${german ? band.de : band.en}</span>`)}
      </div>` : nothing}
      <div class=${options.show_day_preview ? "days has-previews" : "days"} role="group" aria-label=${german ? "Wochentag auswählen" : "Choose weekday"}>
        ${DAYS.map(day => {
          const status = dayStatus(day);
          const badge = status === "pending" ? "…" : status === "confirmed" ? "✓" : status === "error" ? "!" : status === "draft" ? "•" : "";
          return html`<div class="day-tile" @click=${()=>this.chooseDay(day)}>
            <button type="button" class="day-chip" data-day=${day} data-status=${status} aria-pressed=${String(day===chosen)}
              title=${label(day,locale,"long") + (status ? " · "+status : "")}>
              ${label(day,locale,options.show_day_preview ? "long" : "short")}${badge ? html`<span class="day-badge" aria-hidden="true">${badge}</span>` : nothing}
            </button>
            <input class="day-check" type="checkbox" data-day=${day} aria-label=${text("Auswählen","Select")+" "+label(day,locale,"long")}
              .checked=${this.checked.has(day)} ?disabled=${busy || !!this.drag || !!dialog} @click=${(event:Event)=>{event.stopPropagation(); this.toggleChecked(day);}}>
            ${options.show_day_preview ? html`<div class="day-preview" aria-hidden="true" title=${previewPlans[day] ? "" : text("Kein gemeldeter Zeitplan","No reported schedule")}>
              ${previewPlans[day] ? this.miniPreview(previewPlans[day]!,previewLow,previewHigh) : html`<span class="preview-unknown">–</span>`}
            </div>` : nothing}
          </div>`;
        })}
      </div>
      ${unavailable ? html`<p class="empty" role="status">${german ? "Nicht verfügbar" : "Unavailable"}</p>`
        : plan ? html`${this.chart(plan, days, label(chosen,locale,"long"), locale, canEdit && reported ? (index) => this.edit(chosen, reported, index) : undefined, active?.selected,
          canManipulate && reported ? (event,kind,index,low,high) => this.beginDrag(event,kind,index,chosen,editablePlan!,reported,limits!,low,high) : undefined,currentMinute)}${!eligible ? html`<p class="freshness" role="status">${text("Warte auf aktuellen Zeitplan","Waiting for fresh schedule")}</p>` : cached ? html`<p class="freshness" role="status">${german ? "Zwischengespeicherter Zeitplan" : "Cached schedule"}</p>` : nothing}`
        : html`<p class="empty" role="status">${german ? "Kein gemeldeter Zeitplan" : "No reported schedule"}</p>`}
      ${reported && limits && (canEdit || active) ? html`<div class="segment-actions" role="group" aria-label=${text("Intervalle verwalten","Manage intervals")}>
        <span class="segment-count">${active?.fields.length ?? reported.length} / ${limits.max_segments} ${text("Intervalle","intervals")}</span>
        <button type="button" class="add-interval" ?disabled=${!added} @click=${() => {if (added) this.replaceDraftPlan(chosen,reported,added,selected+1);}}>${text("+ Intervall","+ Interval")}</button>
        <button type="button" class="remove-interval" ?disabled=${!removed} @click=${() => {if (removed) this.replaceDraftPlan(chosen,reported,removed,Math.min(selected,removed.length-1));}}>${text("Entfernen","Remove")}</button>
        <button type="button" class="copy-days" ?disabled=${!canCopy} @click=${()=>this.openCopy()}>${text("Tage kopieren","Copy days")}</button>
        ${checkedTargets.length ? html`<button type="button" class="apply-selected" ?disabled=${!canCopy} @click=${()=>this.openCopy(true)}>${text("Auf Auswahl übertragen","Apply to selected days")}</button>` : nothing}
      </div>` : nothing}
      ${!active && changed.length ? html`<p class="feedback" role="status">${text("Entwurf für", "Draft for")} ${dayNames(changed)} <button type="button" @click=${()=>this.chooseDay(changed[0])}>${text("Öffnen","Open")}</button></p>` : nothing}
      ${active && reported ? html`<div class="precision">
        <label>${text("Startzeit","Start time")}<input type="time" step=${(limits?.time_step ?? 15)*60} .value=${active.fields[active.selected].time} ?disabled=${busy || !!dialog || !!this.drag || active.selected === 0} @input=${(e:Event)=>this.changeField("time",(e.target as HTMLInputElement).value)}></label>
        <label>${text("Temperatur (°C)","Temperature (°C)")}<input type="number" step=${limits?.temperature_step ?? .5} min=${limits?.min_temperature ?? 0} max=${limits?.max_temperature ?? 100} .value=${active.fields[active.selected].temperature} ?disabled=${busy || !!dialog || !!this.drag} @input=${(e:Event)=>this.changeField("temperature",(e.target as HTMLInputElement).value)}></label>
      </div>` : nothing}
      ${active && !valid && reported ? html`<p class="feedback" role="alert">${text("Ungültiger Zeitplan: Zeitraster, Temperaturgrenzen und Reihenfolge prüfen.","Invalid schedule: check time and temperature steps, limits and order.")}</p>` : nothing}
      ${conflict ? html`<p class="feedback" role="alert">${text("Gemeldeter Zeitplan geändert. Entwurf prüfen oder verwerfen.","Reported schedule changed. Review or discard your draft before editing again.")}</p>` : nothing}
      ${conflictDays.length && !busy && !conflict ? html`<p class="feedback" role="alert">${text("Konflikt:","Conflict:")} ${dayNames(conflictDays)}</p>` : nothing}
      ${ineligibleDays.length && !busy && !ineligibleDays.includes(chosen) ? html`<p class="feedback" role="status">${text("Warte auf aktuellen Zeitplan:","Waiting for fresh schedule:")} ${dayNames(ineligibleDays)}</p>` : nothing}
      ${invalidDays.length && !busy && !invalidDays.includes(chosen) ? html`<p class="feedback" role="alert">${text("Ungültiger Entwurf:","Invalid draft:")} ${dayNames(invalidDays)}</p>` : nothing}
      ${failed ? html`<p class="feedback" role="alert">${label(failed,locale,"long")}: ${this._drafts[failed]?.error}</p>` : nothing}
      ${this.backendPending && !busy ? html`<p class="feedback" role="status">${text("Vorheriger Speichervorgang noch offen. Weitere Schreibvorgänge sind gesperrt.","Previous save is still pending. Further writes are blocked.")}</p>` : nothing}
      ${dialog ? html`<section class="copy-dialog" role="dialog" aria-label=${text("Tage kopieren","Copy days")}>
        <strong>${label(dialog.source,locale,"long")} · ${text("Tage kopieren","Copy days")}</strong>
        <p>${text("Der vollständige Tagesplan ersetzt die Pläne ausgewählter Zieltage, einschließlich ihrer Entwürfe. Änderungen bleiben lokal bis Speichern.","The complete day plan replaces selected destination plans, including their drafts. Changes stay local until Save.")}</p>
        ${!dialog.fixed ? html`<div class="copy-groups">${(["weekdays","weekend","all"] as const).map(group=>html`<button type="button" class="copy-group" data-group=${group} @click=${()=>this.chooseCopyGroup(group)}>${group==="weekdays" ? text("Mo–Fr","Mon–Fri") : group==="weekend" ? text("Sa–So","Sat–Sun") : text("Alle","All")}</button>`)}</div>` : nothing}
        <div class="copy-targets">${DAYS.filter(day=>day!==dialog.source).map(day=>html`<label><input class="copy-check" type="checkbox" data-day=${day}
          .checked=${dialog.targets.has(day)} ?disabled=${dialog.fixed || busy} @click=${()=>this.chooseCopyTarget(day)}>${label(day,locale,"short")}</label>`)}</div>
        ${preview?.replacedDays.length ? html`<p class="copy-summary">${text("Vollständig ersetzen:","Replace complete plans:")} ${dayNames(preview.replacedDays)}</p>` : nothing}
        ${preview?.unknownDays.length ? html`<p class="feedback" role="status">${text("Unbekannt, wird nicht geändert:","Unknown, will not change:")} ${dayNames(preview.unknownDays)}</p>` : nothing}
        ${copyStale ? html`<p class="feedback" role="alert">${text("Zeitplan geändert. Dialog erneut öffnen.","Schedule changed. Reopen this dialog.")}</p>` : nothing}
        <div class="actions"><button type="button" class="copy-cancel" @click=${()=>{this._copyDialog=undefined;}}>${text("Abbrechen","Cancel")}</button>
          <button type="button" class="copy-apply" ?disabled=${busy || !preview?.replacedDays.length || copyStale} @click=${()=>this.applyCopy()}>${text("Entwürfe übernehmen","Apply drafts")}</button></div>
      </section>` : nothing}
      ${reported || pendingDrafts.length ? html`<div class="actions">
        <span class="save-status" role="status" data-status=${this._batch ? "pending" : failed ? "error" : busy ? "pending" : changed.length ? "draft" : confirmed ? "confirmed" : "idle"} title=${confirmed ? text("Passende MQTT-Zeitplanmeldung; die physische Übernahme lässt sich damit nicht unabhängig nachweisen.", "Matching MQTT schedule report; it does not independently prove physical application.") : ""}>
          ${busy ? text("Warte auf Meldung","Waiting for report") : failed ? text("Fehler","Error") : changed.length ? text("Entwurf","Draft") : confirmed ? text("Meldung stimmt überein","Matching report confirmed") : text("Keine Änderungen","No changes")}
        </span>
        ${pendingDrafts.length ? html`<button type="button" class="discard" ?disabled=${busy || !!dialog} @click=${()=>this.discard()}>${text("Verwerfen","Discard")}</button>` : nothing}
        <button type="button" class="save" ?disabled=${!canSave} @click=${()=>this.save()}>${text("Speichern","Save")}</button>
      </div>` : nothing}
    </ha-card>`;
  }

  private miniPreview(plan: Segment[], low:number, high:number) {
    const x=(minute:number)=>2+minute/1440*96, y=(temp:number)=>28-(temp-low)/(high-low)*26;
    const path=plan.map((segment,index)=>(index===0 ? "M"+x(0)+" "+y(segment.temperature) : "V"+y(segment.temperature))+" H"+x(plan[index+1]?.start_minute ?? 1440)).join(" ");
    return svg`<svg viewBox="0 0 100 30" class="mini-chart" focusable="false" xmlns="http://www.w3.org/2000/svg">
      ${plan.map((segment,index)=>svg`<rect x=${x(segment.start_minute)} y=${y(segment.temperature)} width=${x(plan[index+1]?.start_minute ?? 1440)-x(segment.start_minute)} height=${28-y(segment.temperature)} fill=${temperatureColor(segment.temperature)} fill-opacity=".4"/>`)}
      <path d=${path} fill="none" stroke="var(--primary-color,#03a9f4)" stroke-width="1.1" stroke-linejoin="round"/>
    </svg>`;
  }

  private chart(plan: Segment[], days: Record<Day,Segment[] | undefined>, day: string, locale: string, edit?: (index: number) => void, selected?: number, dragStart?: (event: PointerEvent, kind: DragKind, index: number, low: number, high: number) => void, currentMinute?: number) {
    const values = [...Object.values(days).flatMap(segments => segments?.map(segment => segment.temperature) ?? []), ...plan.map(segment=>segment.temperature)];
    // Freeze the axis during a gesture so the handle follows the same transform
    // as the pointer. Beyond the original display range the handle stays at the
    // plot edge; the exact input and labels still show the actual new setpoint.
    const low = this.drag?.low ?? Math.floor(Math.min(...values))-1;
    const high = this.drag?.high ?? Math.ceil(Math.max(...values))+1;
    const left=34, right=392, top=10, bottom=110;
    const x=(minute:number)=>left+minute/1440*(right-left);
    const y=(temp:number)=>Math.max(top,Math.min(bottom,bottom-(temp-low)/(high-low)*(bottom-top)));
    const number=(temp:number)=>new Intl.NumberFormat(locale,{maximumFractionDigits:4}).format(temp);
    const middle=(low+high)/2;
    const temps=[low,middle,high];
    const intervals=plan.map((segment,index)=>({...segment,end:plan[index+1]?.start_minute ?? 1440}));
    const path = intervals.map((segment,index)=>`${index === 0 ? "M"+x(0)+" "+y(segment.temperature) : "V"+y(segment.temperature)} H${x(segment.end)}`).join(" ");
    const timeLabel = currentMinute === undefined ? "" : (locale.startsWith("de") ? "Aktuelle Uhrzeit " : "Current time ") + minuteLabel(currentMinute);
    return html`<div class="chart">
      <svg class=${dragStart ? "interactive-chart" : ""} viewBox="0 0 400 139" role="img" aria-label=${day + (locale.startsWith("de") ? ": Temperatur-Zeitplan" : ": temperature schedule") + (timeLabel ? ". " + timeLabel : "")} xmlns="http://www.w3.org/2000/svg"
        @pointermove=${(event:PointerEvent)=>this.moveDrag(event)}
        @pointerup=${(event:PointerEvent)=>this.finishDrag(event)}
        @pointercancel=${(event:PointerEvent)=>this.finishDrag(event,true)}
        @lostpointercapture=${(event:PointerEvent)=>this.finishDrag(event)}>
        ${temps.map(temp => svg`<g><line class="grid" x1=${left} x2=${right} y1=${y(temp)} y2=${y(temp)}/>
          <text x="29" y=${y(temp)+3} text-anchor="end">${number(temp)}°</text></g>`)}
        ${[0,360,720,1080,1440].map(minute=>svg`<g><line class="grid" x1=${x(minute)} x2=${x(minute)} y1=${top} y2=${bottom}/>
          <text x=${x(minute)} y="128" text-anchor=${minute===0?"start":minute===1440?"end":"middle"}>${minuteLabel(minute)}</text></g>`)}
        ${intervals.map((segment,index)=>svg`<g class=${edit ? "editable-segment" : ""} @click=${edit ? ()=>edit(index) : nothing}><title>${minuteLabel(segment.start_minute)}–${minuteLabel(segment.end)} · ${number(segment.temperature)} °C</title>
          <rect class="hit" x=${x(segment.start_minute)} y=${top} width=${x(segment.end)-x(segment.start_minute)} height=${bottom-top} fill="transparent"/>
          <rect class="fill" style=${"fill:"+temperatureColor(segment.temperature)} x=${x(segment.start_minute)} y=${y(segment.temperature)} width=${x(segment.end)-x(segment.start_minute)} height=${bottom-y(segment.temperature)}/>
          ${segment.end-segment.start_minute>=135 ? svg`<text class="temperature" x=${(x(segment.start_minute)+x(segment.end))/2} y=${y(segment.temperature)-5} text-anchor="middle">${number(segment.temperature)}°</text>` : nothing}</g>`)}
        <path class="step" d=${path}/>
        ${currentMinute !== undefined ? svg`<line class="current-time-marker" x1=${x(currentMinute)} x2=${x(currentMinute)} y1=${top} y2=${bottom} pointer-events="none" aria-hidden="true"><title>${timeLabel}</title></line>` : nothing}
        ${dragStart ? intervals.map((segment,index)=>svg`<g>
          ${index>0 ? svg`<line class="boundary-guide" x1=${x(segment.start_minute)} x2=${x(segment.start_minute)} y1=${top} y2=${bottom}/>
            <g class="boundary-handle" data-index=${index} @pointerdown=${(event:PointerEvent)=>dragStart(event,"boundary",index,low,high)} @click=${(event:Event)=>event.stopPropagation()}>
              <title>${locale.startsWith("de") ? "Startzeit verschieben" : "Drag start time"}: ${minuteLabel(segment.start_minute)}</title>
              <rect class="handle-hit" x=${x(segment.start_minute)-12} y=${bottom-14} width="24" height="28" rx="4"/>
              <rect class="handle-dot" x=${x(segment.start_minute)-3.5} y=${bottom-7} width="7" height="14" rx="2"/>
            </g>` : nothing}
          <g class="temperature-handle" data-index=${index} @pointerdown=${(event:PointerEvent)=>dragStart(event,"temperature",index,low,high)} @click=${(event:Event)=>event.stopPropagation()}>
            <title>${locale.startsWith("de") ? "Temperatur verschieben" : "Drag temperature"}: ${number(segment.temperature)} °C</title>
            <circle class="handle-hit" cx=${(x(segment.start_minute)+x(segment.end))/2} cy=${y(segment.temperature)} r="15"/>
            <circle class="handle-dot" cx=${(x(segment.start_minute)+x(segment.end))/2} cy=${y(segment.temperature)} r="4.3"/>
          </g>
        </g>`) : nothing}
      </svg>
      <ul class="interval-list">${intervals.map(segment=>html`<li>${minuteLabel(segment.start_minute)}–${minuteLabel(segment.end)}: ${number(segment.temperature)} °C</li>`)}</ul>
      ${edit || selected !== undefined ? html`<div class="interval-controls" role="group" aria-label=${locale.startsWith("de") ? "Intervalle bearbeiten" : "Edit intervals"}>${intervals.map((s,i)=>html`<button type="button" class="interval-edit" aria-pressed=${String(i === selected)} ?disabled=${!edit} @click=${()=>edit?.(i)}>${minuteLabel(s.start_minute)} · ${number(s.temperature)}°</button>`)}</div>` : nothing}
    </div>`;
  }
  static styles = css`
    :host {display:block;container-type:inline-size}
    .card-heading {display:grid;gap:2px;margin:0 0 8px;}
    .card-title {margin:0;font:inherit;font-weight:600;font-size:16px;overflow-wrap:anywhere;}
    .device-model {color:var(--secondary-text-color,#626d79);font-size:12px;overflow-wrap:anywhere;}
    .quick-selection,.legend {display:flex;align-items:center;gap:5px;flex-wrap:wrap;margin:0 0 7px;}
    .quick-selection button {border:1px solid var(--divider-color,#d7dce0);border-radius:8px;background:transparent;color:inherit;font:inherit;font-size:12px;padding:5px 8px;cursor:pointer;}
    .quick-selection button[aria-pressed=true] {border-color:var(--primary-color,#03a9f4);background:color-mix(in srgb,var(--primary-color,#03a9f4) 15%,transparent);font-weight:600;}
    .legend {color:var(--secondary-text-color,#626d79);font-size:11px;gap:6px 10px;}
    .legend span {display:flex;align-items:center;gap:4px;}
    .legend i {width:12px;height:7px;border-radius:2px;display:inline-block;}
    .days.has-previews {grid-template-columns:repeat(4,minmax(0,1fr));}
    .has-previews .day-tile {grid-template-columns:minmax(0,1fr) auto;grid-template-rows:auto auto;}
    .has-previews .day-chip {text-align:left;padding-left:6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
    .has-previews .day-check {margin:3px 6px 3px 0;}
    .day-preview {grid-column:1/-1;min-width:0;display:grid;align-items:center;padding:1px 5px 4px;}
    .day-preview .mini-chart {display:block;width:100%;height:auto;pointer-events:none;touch-action:auto;}
    .preview-unknown {display:grid;min-height:20px;text-align:center;align-items:center;color:var(--secondary-text-color,#626d79);}
    @container (max-width:380px) { .days.has-previews {grid-template-columns:repeat(2,minmax(0,1fr));} }

    ha-card {padding: 10px 12px 6px; color: var(--primary-text-color, #202124)}
    .days {display:grid; grid-template-columns:repeat(7,minmax(0,1fr)); gap:4px;}
    .day-tile {position:relative;display:grid;min-width:0;grid-template-rows:auto auto;border:1px solid var(--divider-color,#d7dce0);border-radius:8px;cursor:pointer;}
    .day-tile:has(.day-chip[aria-pressed=true]) {border-color:var(--primary-color,#03a9f4);background:color-mix(in srgb,var(--primary-color,#03a9f4) 15%,transparent);}
    .day-chip {border:0;background:transparent;color:inherit;padding:5px 0 2px;min-width:0;font:inherit;font-size:12px;cursor:pointer;position:relative;}
    .day-chip[aria-pressed=true] {font-weight:600;}
    .day-check {margin:2px auto 4px;accent-color:var(--primary-color,#03a9f4);cursor:pointer;min-width:14px;min-height:14px;}
    .day-badge {font-size:10px;margin-left:2px;color:var(--primary-color,#03a9f4);}
    .day-chip[data-status=error] .day-badge {color:var(--error-color,#b00020);}
    .copy-dialog {border:1px solid var(--divider-color,#d7dce0);padding:10px;border-radius:8px;margin-top:8px;font-size:12px;}
    .copy-dialog p {margin:6px 0;}
    .copy-groups,.copy-targets {display:flex;flex-wrap:wrap;gap:6px;margin:6px 0;}
    .copy-targets label {display:flex;align-items:center;gap:2px;}
    .copy-groups button {border:1px solid var(--divider-color,#d7dce0);border-radius:8px;background:transparent;color:inherit;padding:5px 8px;cursor:pointer;}
    .day-chip:focus-visible {outline:2px solid var(--primary-color,#03a9f4); outline-offset:2px;}
    .chart {margin-top:7px; position:relative;}
    svg {display:block;width:100%;height:auto;}
    .interactive-chart {touch-action:none;}
    svg text {font:10px system-ui, sans-serif;fill:var(--secondary-text-color,#626d79);}
    .grid {stroke:var(--divider-color,#d7dce0); stroke-width:0.7;}
    .fill {fill:var(--primary-color,#03a9f4);fill-opacity:.27;}
    .temperature {fill:var(--primary-text-color,#202124);font-weight:600;}
    .step {stroke:var(--primary-color,#03a9f4);stroke-width:2.6;stroke-linejoin:round;fill:none;}
    .empty {min-height:84px;display:grid;align-items:center;text-align:center;color:var(--secondary-text-color,#626d79);font-size:13px;margin:6px 0;}
    .freshness {color:var(--secondary-text-color,#626d79);font-size:11px;text-align:right;margin:0 0 4px;}
    .editable-segment {cursor:pointer;}
    .step {pointer-events:none;}
    .current-time-marker {stroke:var(--primary-text-color,#202124);stroke-opacity:.55;stroke-width:1.3;stroke-dasharray:3 2;vector-effect:non-scaling-stroke;pointer-events:none;}
    .interval-controls {display:flex;flex-wrap:wrap;gap:4px;}
    .boundary-guide {stroke:var(--primary-color,#03a9f4);stroke-width:1;stroke-dasharray:3 3;opacity:.5;pointer-events:none;}
    .boundary-handle {cursor:ew-resize;touch-action:none;}
    .temperature-handle {cursor:ns-resize;touch-action:none;}
    .handle-hit {fill:transparent;}
    .handle-dot {fill:var(--card-background-color,#fff);stroke:var(--primary-color,#03a9f4);stroke-width:1.6;}
    .segment-actions {display:flex;align-items:center;flex-wrap:wrap;gap:5px;margin-top:6px;}
    .segment-count {flex:1;font-size:11px;color:var(--secondary-text-color,#626d79);}
    .segment-actions button {border:1px solid var(--divider-color,#d7dce0);border-radius:8px;background:transparent;color:inherit;font:inherit;font-size:12px;padding:5px 8px;cursor:pointer;}
    .interval-edit, .actions button {border:1px solid var(--divider-color,#d7dce0);border-radius:8px;background:transparent;color:inherit;font:inherit;font-size:12px;padding:6px 8px;cursor:pointer;}
    .interval-edit[aria-pressed=true] {border-color:var(--primary-color,#03a9f4);font-weight:600;background:color-mix(in srgb,var(--primary-color,#03a9f4) 15%,transparent);}
    .precision {display:flex;flex-wrap:wrap;gap:8px;margin-top:8px;}
    .precision label {flex:1;min-width:100px;font-size:12px;display:grid;gap:3px;color:var(--secondary-text-color,#626d79);}
    .precision input {width:100%;min-width:0;box-sizing:border-box;font:inherit;color:var(--primary-text-color,#202124);background:var(--card-background-color,#fff);border:1px solid var(--divider-color,#d7dce0);border-radius:6px;padding:6px;}
    .actions {display:flex;align-items:center;gap:6px;margin-top:8px;}
    .save-status {flex:1;color:var(--secondary-text-color,#626d79);font-size:11px;}
    .save-status[data-status=confirmed] {color:var(--success-color,#22734e);font-weight:600;}
    .save-status[data-status=error] {color:var(--error-color,#b00020);}
    .save-status[data-status=draft] {color:var(--warning-color,#986306);}
    .actions .save {border-color:var(--primary-color,#03a9f4);color:var(--primary-color,#03a9f4);font-weight:600;}
    button:disabled,input:disabled {opacity:.55;cursor:default;}
    .feedback {font-size:12px;color:var(--secondary-text-color,#626d79);margin:7px 0 0;}
    .feedback[role=alert] {color:var(--error-color,#b00020);}
    .interval-list {position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip-path:inset(50%);white-space:nowrap;}
  `;
}

if (!customElements.get("thermostat-schedule-card-editor")) customElements.define("thermostat-schedule-card-editor", ThermostatScheduleCardEditor);
if (!customElements.get("thermostat-schedule-card")) customElements.define("thermostat-schedule-card", ThermostatScheduleCard);
const registry = window as Window & {customCards?: {type:string;name:string;description:string;preview:boolean}[]};
registry.customCards ??= [];
if (!registry.customCards.some(card=>card.type==="thermostat-schedule-card")) {
  registry.customCards.push({type:"thermostat-schedule-card",name:"Thermostat Schedule",description:"View and edit your thermostat's native weekly schedule",preview:false});
}
