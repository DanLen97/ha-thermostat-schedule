import { css, html, LitElement, nothing, svg } from "lit";
import { readEventObservation, readDayObservation } from "./readonly-observation";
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
interface CopyProvenance { source: Day; reported: Segment[]; plan: Segment[]; invalidated?: true }
interface Draft { day: Day; identity: string; baseline: Segment[]; fields: DraftField[]; copy?: CopyProvenance; requestId?: string; phase: "draft" | "pending" | "error"; error?: string }
type CardDrafts = Partial<Record<Day, Draft>>;
type Confirmation = {day: Day; plan: Segment[]; evidence?: string};
interface CopyMode { source: Day; identity: string; reports: Partial<Record<Day,Segment[]>>; targets: Set<Day> }
interface SaveAttempt { requestId: string; day: Day; entity: string; identity: string; plan: Segment[]; expected: Segment[]; fields: DraftField[] }
interface PendingSave extends SaveAttempt { resolve: (result: DaySaveResult) => void }
interface SaveOperation { request_id: string; day: Day; status: "pending" | "confirmed" | "error"; error?: string; evidence?: string }
type DragKind = "boundary" | "temperature";
interface DragContext {
  kind: DragKind; pointerId: number; index: number; day: Day; base: Segment[];
  reported: Segment[]; limits: Capabilities; startX: number; startY: number;
  pixelsPerMinute: number; pixelsPerDegree: number;
  previousDraft?: Draft; previousConfirmation?: Confirmation; previousSelected?: number;
  low: number; high: number; graph: SVGSVGElement; moved: boolean;
}
const SCOPE_GROUPS = {weekdays:["monday","tuesday","wednesday","thursday","friday"],saturday:["saturday"],sunday:["sunday"]} as const;
type ScopeGroup = keyof typeof SCOPE_GROUPS;
const GROUP_IDS = Object.keys(SCOPE_GROUPS) as ScopeGroup[];
const GROUP_DAYS: Day[] = ["monday","saturday","sunday"];
type ScopeProgram = Record<ScopeGroup, Segment[]>;
interface ScopeReview {epoch:string;baseline:ScopeProgram;stale:boolean}
interface ScopeAttempt {requestId:string;entity:string;identity:string;desired:ScopeProgram}
interface ScopeOperation {request_id:string;scope_id:"program";status:"pending"|"confirmed"|"error";evidence?:string;error?:string;confirmed_scope_epoch?:string}
interface ScopeConfirmation extends ScopeAttempt {epoch:string}
function scopeOperation(value:unknown):ScopeOperation|undefined { return isRecord(value) && value.scope_id==="program" && typeof value.request_id==="string" && ["pending","confirmed","error"].includes(String(value.status)) ? value as unknown as ScopeOperation : undefined; }
function groupFor(day: Day): ScopeGroup { return day==="saturday" || day==="sunday" ? day : "weekdays"; }
function groupDay(day: Day): Day { return groupFor(day)==="weekdays" ? "monday" : day; }
function token(value:unknown): string|undefined { return typeof value==="string" && /^[0-9a-f]{64}$/.test(value) ? value : undefined; }
function exactPlan(a?: readonly Segment[],b?: readonly Segment[]): boolean {
  return !!a && !!b && a.length===b.length && a.every((s,i)=>s.start_minute===b[i].start_minute && s.temperature===b[i].temperature);
}
function exactProgram(a?:ScopeProgram,b?:ScopeProgram):boolean {
  return !!a && !!b && GROUP_IDS.every(g=>exactPlan(a[g],b[g]));
}
function scopeProgram(attrs?:Attributes):ScopeProgram|undefined {
  const limits=capabilities(attrs?.capabilities), raw=attrs?.scope_program, groups=attrs?.scope_groups;
  if (attrs?.write_mode!=="scope" || attrs.scope_id!=="program" || !limits || !limits.time_step || limits.time_step>=1440 || !limits.temperature_step
    || limits.max_segments!==4 || !isRecord(attrs.capabilities) || attrs.capabilities.min_segments!==4
    || !isRecord(groups) || Object.keys(groups).length!==3 || !isRecord(raw) || Object.keys(raw).length!==3) return undefined;
  const output={} as ScopeProgram;
  for(const g of GROUP_IDS){
    const members=groups[g];
    if(!Array.isArray(members) || members.length!==SCOPE_GROUPS[g].length || !members.every((v,i)=>v===SCOPE_GROUPS[g][i])) return undefined;
    const plan=readPlan(raw[g],limits);
    if(!plan || plan.length!==4 || plan.some(s=>s.start_minute % limits.time_step! !== 0 || Math.abs(s.temperature / limits.temperature_step! - Math.round(s.temperature / limits.temperature_step!)) >= 1e-8)) return undefined;
    output[g]=plan;
  }
  return output;
}

const SAVE_TIMEOUT_MS = 45000;
let nextHatchId = 0;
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
function deviceIdentity(attributes?: Attributes): string | undefined {
  const identity=attributes?.device_identity;
  return typeof identity==="string" && /^[0-9a-f]{64}$/.test(identity) ? identity : undefined;
}
function hasWriteEligibility(attributes?: Attributes): boolean {
  const eligible=attributes?.write_eligible_days;
  return Array.isArray(eligible) && eligible.every(day=>DAYS.includes(day as Day));
}
function reportPolicyReady(attributes?:Attributes):boolean {
  const status=attributes?.report_policy_status;
  return status===undefined || status==="ready"; // legacy sensors omit this policy
}
function reportPolicyMessage(attributes:Attributes|undefined,german:boolean):string|undefined {
  const text=(de:string,en:string)=>german?de:en;
  switch(attributes?.report_policy_status){
    case undefined: case "ready": return undefined;
    case "owner_confirmation_required":return text("Gerätebesitzer: Einrichtung in den Integrationseinstellungen bestätigen","Device owner: confirm setup in integration settings");
    case "waiting_for_verified_bridge_policy":return text("Warte auf geprüfte Zigbee2MQTT-Einstellungen","Waiting for verified Zigbee2MQTT settings");
    case "waiting_for_schedule_free_telemetry":
    case "waiting_for_fresh_midnight_week":
    case "waiting_for_fresh_program":return text("Warte auf aktuelle Gerätemeldungen","Waiting for fresh device reports");
    default:return text("Schreibschutz nicht geprüft","Schedule write protection not verified");
  }
}

function writeEligible(attributes: Attributes | undefined, day: Day) {
  return reportPolicyReady(attributes) && hasWriteEligibility(attributes) && (attributes!.write_eligible_days as Day[]).includes(day);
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
  static properties = { hass:{attribute:false,noAccessor:true}, _config:{state:true}, _selectedDay:{state:true}, _selectedInterval:{state:true},
    _drafts:{state:true}, _confirmations:{state:true}, _copyMode:{state:true}, _batch:{state:true} };
  private _hass?: HomeAssistant;
  get hass(): HomeAssistant | undefined { return this._hass; }
  set hass(value: HomeAssistant | undefined) {
    const previous=this._hass;
    this._hass=value;
    this.observeWriteMode();
    if(this.scoped) this.observeScope();
    // Lit can coalesce state assignments into one render. Record every
    // observed readiness loss immediately; full report/ack review still
    // happens in willUpdate so a valid own confirmation can rebase safely.
    if (this.boundIdentity && this._drafts) this.invalidateCopyReviews(true);
    this.requestUpdate("hass",previous);
  }
  private declare _config?: CardConfig;
  private declare _selectedDay?: Day;
  private declare _selectedInterval?: number;
  // Pin the first verified binding for this configured card. Missing attrs
  // never clear the pin and a different token requires explicit reselect/reload.
  private boundIdentity?: string;
  private boundScope = false;
  private boundWriteMode?:"scope"|"day"|"readonly";
  private boundReadonly = false;
  private writeModeConflict=false;
  private scopeReview?:ScopeReview;
  private scopeAttempt?:ScopeAttempt;
  private scopeError?:string;
  private scopeConfirmed?:ScopeConfirmation;
  private readonly hatchId = "thermostat-schedule-hatch-"+(++nextHatchId);
  private _drafts: CardDrafts = {};
  private _confirmations: Partial<Record<Day,Confirmation>> = {};
  private _copyMode?: CopyMode;
  private _batch = false;
  private batchGeneration = 0;
  private pending?: PendingSave;
  // The backend can remain pending after our local watchdog has settled.
  // Allow local recovery, but never start another service write until it clears.
  private abandonedPending?: SaveAttempt;
  private watchdog?: ReturnType<typeof setTimeout>;
  private drag?: DragContext;
  private clockTimer?: ReturnType<typeof setTimeout>;

  private get readonlyObservation():boolean { const a=this.state?.attributes; return this.boundReadonly || a?.write_mode==="readonly" || !!a && Object.hasOwn(a,"observation"); }
  private get scoped():boolean { const a=this.state?.attributes; return this.boundScope || a?.write_mode === "scope" || !!a && ["scope_id","scope_program","scope_groups"].some(key=>Object.hasOwn(a,key)); }
  private get chosen(): Day { const day=this._selectedDay ?? currentDay(this.hass); return this.scoped ? groupDay(day) : day; }
  private get visibleDays():readonly Day[]{ return this.scoped ? GROUP_DAYS : DAYS; }
  private observeWriteMode(){
    const attrs=this.state?.attributes;
    if(this.readonlyObservation) this.boundReadonly=true;
    const mode=attrs?.write_mode==="readonly" ? "readonly" : attrs?.write_mode==="scope" ? "scope" : attrs?.write_mode==="day" || (attrs?.write_mode===undefined && !this.scoped && hasWriteEligibility(attrs)) ? "day" : undefined;
    if(this.scoped) this.boundScope=true;
    if(!mode || !deviceIdentity(attrs)) return;
    if(this.boundWriteMode && this.boundWriteMode!==mode) this.writeModeConflict=true;
    else this.boundWriteMode=mode;
  }
  private scopeReady():boolean {
    const a=this.state?.attributes, operation=a?.save_operation;
    return !this.readonlyObservation && !this.writeModeConflict && reportPolicyReady(a) && !!scopeProgram(a) && !!token(a?.scope_epoch) && a?.scope_write_eligible===true
      && Array.isArray(a.write_eligible_days) && a.write_eligible_days.length===0
      && (operation===null || !!scopeOperation(operation))
      && this.state?.state!=="unknown" && this.state?.state!=="unavailable" && this.identityReady();
  }
  private get state(): EntityState | undefined { return this._config ? this.hass?.states[this._config.entity] : undefined; }
  private identityReady(): boolean {
    return !!this.boundIdentity && deviceIdentity(this.state?.attributes)===this.boundIdentity;
  }
  private editingReady(): boolean {
    return !this.readonlyObservation && (this.scoped ? this.scopeReady() : !this.writeModeConflict && reportPolicyReady(this.state?.attributes) && this.identityReady() && (this.state?.attributes.write_mode===undefined || this.state?.attributes.write_mode==="day") && hasWriteEligibility(this.state?.attributes));
  }
  private get scopeBackendPending():boolean { return scopeOperation(this.state?.attributes.save_operation)?.status==="pending"; }
  private get backendPending(): boolean { if(this.scoped) return this.scopeBackendPending; return saveOperation(this.state?.attributes.save_operation)?.status === "pending"; }
  private get busy(): boolean {
    if(this.scoped) return !!this.scopeAttempt || (this.scopeBackendPending && !this.scopeError);
    const operation = saveOperation(this.state?.attributes.save_operation);
    const abandoned = operation?.request_id === this.abandonedPending?.requestId && operation?.day === this.abandonedPending?.day
      && this.abandonedPending?.identity===deviceIdentity(this.state?.attributes);
    return this._batch || (operation?.status === "pending" && !abandoned);
  }
  private report(day: Day): Segment[] | undefined {
    const state = this.state;
    if(this.scoped) return state?.state!=="unavailable" ? scopeProgram(state?.attributes)?.[groupFor(day)] : undefined;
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
    this.observeWriteMode();
    const identity=deviceIdentity(this.state?.attributes);
    if (!this.boundIdentity && identity) this.boundIdentity=identity;
    // Resolve the initial day once per configured card, not on subsequent HA updates.
    if (!this._selectedDay && this.hass) this._selectedDay = currentDay(this.hass);
    if (this.drag) {
      const reported = this.report(this.drag.day);
      const limits = capabilities(this.state?.attributes.capabilities);
      if (!this.canMutate(this.drag.day) || !reported || !limits?.time_step || !limits.temperature_step
          || !(this.scoped ? exactPlan(reported,this.drag.reported) : samePlan(reported,this.drag.reported))) this.finishDrag(undefined,true);
    }
    if(this.scoped){ this.reconcileScope(); this.observeScope(); }
    else try { this.reconcileSave(identity); } finally { this.invalidateCopyReviews(); }
  }
  private reconcileSave(identity?: string) {
    const pending = this.pending;
    if (pending && pending.identity!==identity) {
      this.fail(pending.requestId,this.hass?.language?.startsWith("de") ? "Geräteidentität geändert oder nicht verfügbar" : "Device identity changed or unavailable");
      return;
    }
    const operation = saveOperation(this.state?.attributes.save_operation);
    if (pending && this._config?.entity === pending.entity && pending.identity===identity && this.identityReady()
        && operation?.request_id === pending.requestId && operation.day === pending.day) {
      if (operation.status === "confirmed") {
        const reported = this.report(pending.day);
        if (!reported || !samePlan(reported,pending.plan)) return;
        this.acceptConfirmation(pending,reported,operation.evidence);
        this.settle(pending.requestId,{status:"confirmed"});
      } else if (operation.status === "error") this.fail(pending.requestId, operation.error ?? "Save failed");
      return;
    }
    // A timed-out request may still receive exactly its matching report later.
    // Reconcile just the unchanged failed draft; no new batch starts here.
    const abandoned = this.abandonedPending;
    if (pending || !abandoned || this._config?.entity !== abandoned.entity || abandoned.identity!==identity || !this.identityReady()
        || operation?.request_id !== abandoned.requestId || operation.day !== abandoned.day
        || operation.status !== "confirmed") return;
    const reported = this.report(abandoned.day), draft = this._drafts[abandoned.day];
    if (!reported || !samePlan(reported,abandoned.plan)) return;
    if (draft && draft.identity===abandoned.identity && draft.phase==="error" && draft.requestId===abandoned.requestId
        && samePlan(draft.baseline,abandoned.expected) && samePlan(draftPlan(draft),abandoned.plan)
        && draft.fields.length===abandoned.fields.length
        && draft.fields.every((field,i)=>field.time===abandoned.fields[i].time && field.temperature===abandoned.fields[i].temperature))
      this.acceptConfirmation(abandoned,reported,operation.evidence);
    this.abandonedPending=undefined;
  }
  private acceptConfirmation(attempt: SaveAttempt, reported: Segment[], evidence?: string) {
    this.putConfirmation(attempt.day,{day:attempt.day,plan:reported,evidence});
    this.putDraft(attempt.day);
    if (attempt.day===this.chosen && this._selectedInterval!==undefined
        && attempt.plan[this._selectedInterval]?.start_minute !== reported[this._selectedInterval]?.start_minute)
      this._selectedInterval=undefined;
    // Refresh only reviews backed by our exact confirmed write. External
    // changes and unmatched request IDs never rebase a copied target.
    if (this._copyMode?.identity===attempt.identity && samePlan(this._copyMode.reports[attempt.day],attempt.expected))
      this._copyMode={...this._copyMode,reports:{...this._copyMode.reports,[attempt.day]:reported}};
    for (const day of DAYS) {
      const draft=this._drafts[day], copy=draft?.copy;
      if (draft && draft.identity===attempt.identity && copy?.source===attempt.day && samePlan(copy.reported,attempt.expected) && samePlan(copy.plan,reported))
        this.putDraft(day,{...draft,copy:{...copy,reported:reported.map(s=>({...s}))}});
    }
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
    if(this.scopeAttempt) this.failScope(this.scopeAttempt.requestId,"Card disconnected");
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
    const {resolve:_resolve,...attempt}=pending;
    this.abandonedPending=attempt;
    const draft = this._drafts[pending.day];
    if (draft) this.putDraft(pending.day,{...draft,phase:"error",error});
    this.settle(requestId,{status:"error",error});
  }
  private chooseDay(day: Day) {
    if (this.drag) this.finishDrag(undefined, true);
    this._selectedInterval=undefined;
    const mode = this._copyMode;
    if (mode) {
      if (!this.busy && this.editingReady() && mode.identity===this.boundIdentity && day !== mode.source) this._copyMode={...mode,targets:toggleDay(mode.targets,day)};
      return;
    }
    this._selectedDay = day;
  }
  private chooseCopyGroup(group: DayGroup) {
    const mode = this._copyMode;
    if (!mode || this.busy || this.drag || !this.editingReady() || mode.identity!==this.boundIdentity) return;
    this._selectedInterval=undefined;
    this._copyMode={...mode,targets:new Set([...selectGroup(group)].filter(day=>day!==mode.source))};
  }
  private finishCopy() {
    if (!this.busy && !this.drag) { this._copyMode=undefined; this._selectedInterval=undefined; }
  }
  private selectInterval(day: Day, index: number) {
    if (!this.canMutate(day) || this.drag) return;
    this._selectedInterval=this._selectedInterval===index ? undefined : index;
  }
  private draftFor(day: Day, reported: Segment[]): Draft {
    if(this.scoped && !this.scopeReview){
      const baseline=scopeProgram(this.state?.attributes), epoch=token(this.state?.attributes.scope_epoch);
      if(baseline && epoch) this.scopeReview={baseline,epoch,stale:false};
    }
    return this._drafts[day] ?? {day,identity:this.boundIdentity!,baseline:reported.map(s=>({...s})),fields:fieldsFor(reported),phase:"draft"};
  }
  private canMutate(day: Day) {
    const state = this.state;
    return !!state && state.state !== "unavailable" && !!this.hass?.callService
      && day === this.chosen && !this.busy && this.editingReady() && (!this.scoped || !this.scopeReview?.stale)
      && (!this._drafts[day] || this._drafts[day]!.identity===this.boundIdentity);
  }
  private replaceDraftPlan(day: Day, reported: Segment[], plan: Segment[], selected: number) {
    if (!this.canMutate(day)) return;
    const draft = this.draftFor(day,reported);
    this._selectedInterval=selected;
    this.putDraft(day,{...draft,fields:fieldsFor(plan),phase:"draft",error:undefined});
    this.putConfirmation(day);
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
      previousDraft:this._drafts[day], previousConfirmation:this._confirmations[day], previousSelected:this._selectedInterval, low, high, graph, moved:false
    };
    this._selectedInterval=index;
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
      this._selectedInterval=drag.previousSelected;
    } else if (!drag.moved && drag.previousSelected===drag.index) this._selectedInterval=undefined;
    try { if (drag.graph.hasPointerCapture?.(drag.pointerId)) drag.graph.releasePointerCapture(drag.pointerId); } catch { /* already released */ }
    this.requestUpdate();
  }
  private changeField(field: keyof DraftField, value: string) {
    const day = this.chosen, index = this._selectedInterval, reported = this.report(day);
    if (index===undefined || !reported || !this.canMutate(day) || this.drag) return;
    const draft = this.draftFor(day,reported);
    if (!draft.fields[index] || (field==="time" && index===0)) return;
    this.putDraft(day,{...draft,phase:"draft",error:undefined,fields:draft.fields.map((s,i)=>i === index ? {...s,[field]:value} : s)});
    this.putConfirmation(day);
  }
  private discard() {
    if (this.busy) return;
    if (this.drag) this.finishDrag();
    this._drafts = {};
    this.scopeReview=undefined; this.scopeError=undefined; this.scopeConfirmed=undefined;
    this._confirmations = {};
    this._copyMode = undefined;
    this._selectedInterval=undefined;
  }
  private draftChanges(): Day[] {
    return this.visibleDays.filter(day => {
      const draft = this._drafts[day];
      return !!draft && !(this.scoped ? exactPlan(draftPlan(draft),draft.baseline) : samePlan(draftPlan(draft),draft.baseline));
    });
  }
  /** Losing the reviewed source report's freshness/identity is a latched
   * invalidation. An identical later report is not a new user review.
   * Do not invalidate an expected intermediate own confirmation in flight;
   * only its exact terminal report may refresh that reviewed source baseline.
   */
  private copyReviewFresh(day: Day, visited: ReadonlySet<Day> = new Set(), readinessOnly = false): boolean {
    const draft=this._drafts[day],copy=draft?.copy;
    if (!copy) return true;
    if (copy.invalidated || visited.has(day) || !this.editingReady()
        || draft!.identity!==this.boundIdentity || !writeEligible(this.state?.attributes,copy.source)) return false;
    const reported=this.report(copy.source), pending=this.pending;
    if (!reported) return false;
    if (!readinessOnly && !samePlan(reported,copy.reported)) {
      if (!pending || pending.day!==copy.source || pending.identity!==this.boundIdentity
          || !samePlan(pending.expected,copy.reported) || !samePlan(pending.plan,copy.plan) || !samePlan(reported,pending.plan))
        return false;
    }
    return this.copyReviewFresh(copy.source,new Set([...visited,day]),readinessOnly);
  }
  private invalidateCopyReviews(readinessOnly = false) {
    // Recursion checks any ancestor too, even if its own draft appears later
    // in the weekday order. Never clear this flag except explicit Apply.
    for (const day of DAYS) {
      const draft=this._drafts[day],copy=draft?.copy;
      if (draft && copy && !copy.invalidated && !this.copyReviewFresh(day,new Set(),readinessOnly))
        this.putDraft(day,{...draft,copy:{...copy,invalidated:true}});
    }
  }
  private copyProvenanceValid(day: Day, visited: ReadonlySet<Day> = new Set()): boolean {
    const draft=this._drafts[day],copy=draft?.copy;
    if (!copy) return true;
    if (copy.invalidated || !this.editingReady() || draft!.identity!==this.boundIdentity || !writeEligible(this.state?.attributes,copy.source)) return false;
    if (visited.has(day)) return false;
    const report=this.report(copy.source), sourceDraft=this._drafts[copy.source];
    if (!samePlan(report,copy.reported)) return false;
    if (sourceDraft && (sourceDraft.identity!==this.boundIdentity || !samePlan(report,sourceDraft.baseline) || !isValidDraft(sourceDraft,capabilities(this.state?.attributes.capabilities)))) return false;
    const source=sourceDraft ? draftPlan(sourceDraft) : report;
    return samePlan(source,copy.plan) && this.copyProvenanceValid(copy.source,new Set([...visited,day]));
  }
  private expectedCopySources(day: Day): {day: Day; expected: Segment[]}[] | undefined {
    if (!this.copyProvenanceValid(day)) return undefined;
    const sources = new Map<Day,Segment[]>();
    let current=day;
    for (let copy=this._drafts[current]?.copy; copy; copy=this._drafts[current]?.copy) {
      if (copy.source===day || sources.has(copy.source)) return undefined;
      sources.set(copy.source,copy.reported.map(segment=>({...segment})));
      current=copy.source;
    }
    return DAYS.filter(source=>sources.has(source)).map(source=>({day:source,expected:sources.get(source)!}));
  }
  private reviewCopy(day: Day) {
    const draft=this._drafts[day], copy=draft?.copy;
    if (!copy || draft.identity!==this.boundIdentity || !this.editingReady() || this.busy || this.drag || this._copyMode || !this.sourcePlan(copy.source)
        || !samePlan(this.report(day),draft.baseline)) return;
    this._selectedDay=copy.source;
    this._selectedInterval=undefined;
    this._copyMode={source:copy.source,identity:this.boundIdentity!,reports:Object.fromEntries(DAYS.map(candidate=>[candidate,this.report(candidate)])),targets:new Set([day])};
  }
  private discardCopiedDraft(day: Day) {
    if (this.busy || this.drag || !this._drafts[day]?.copy || this.copyProvenanceValid(day)) return;
    this.putDraft(day);
    if (day===this.chosen) this._selectedInterval=undefined;
  }
  private sourcePlan(day: Day): Segment[] | undefined {
    const draft = this._drafts[day];
    const plan = draft ? draftPlan(draft) : this.report(day);
    const limits = capabilities(this.state?.attributes.capabilities);
    const reported = this.report(day);
    if (!plan || !reported || !this.editingReady() || !writeEligible(this.state?.attributes,day)
        || (draft && (draft.identity!==this.boundIdentity || !samePlan(reported,draft.baseline))) || !this.copyProvenanceValid(day)) return undefined;
    const candidate: Draft = {day,identity:this.boundIdentity!,baseline:plan,fields:fieldsFor(plan),phase:"draft"};
    return isValidDraft(candidate,limits) ? plan : undefined;
  }
  private openCopy() {
    if (this.busy || this.drag || this._copyMode || !this.editingReady()) return;
    const source = this.chosen;
    if (!this.sourcePlan(source)) return;
    this._copyMode = {source,identity:this.boundIdentity!,reports:Object.fromEntries(DAYS.map(day=>[day,this.report(day)])),targets:new Set()};
  }
  private copyPreview() {
    const mode = this._copyMode, plan = mode && this.sourcePlan(mode.source);
    if (!mode || !plan || mode.identity!==this.boundIdentity || !this.editingReady()) return undefined;
    const drafts: Drafts = {};
    for (const day of DAYS) {
      const draft = this._drafts[day];
      if (draft) drafts[day] = {baseline:draft.baseline,plan:draftPlan(draft) ?? []};
    }
    const week = Object.fromEntries(DAYS.map(day=>[day,this.report(day)]));
    const preview=replacePlans(drafts,week,plan,mode.targets);
    // Even an equal profile requires an explicit new review if its old copy
    // provenance has become stale. Unknown targets are still never invented.
    for (const day of DAYS) {
      const draft=drafts[day];
      if (mode.targets.has(day) && draft && week[day] && samePlan(week[day],draft.baseline)
          && !this.copyProvenanceValid(day) && !preview.replacedDays.includes(day)) {
        preview.replacedDays.push(day);
        preview.drafts[day]={baseline:draft.baseline,plan:plan.map(s=>({...s}))};
      }
    }
    return preview;
  }
  private copyStale(): boolean {
    const mode = this._copyMode;
    if (!mode) return false;
    if (mode.identity!==this.boundIdentity || !this.identityReady()) return true;
    return [mode.source,...mode.targets].some(day => {
      const previous = mode.reports[day], current = this.report(day);
      const draft = this._drafts[day];
      return ((previous || current) ? !samePlan(previous,current) : false)
        || (!!draft && (draft.identity!==mode.identity || !samePlan(draft.baseline,current)));
    });
  }
  private copyReadyForSave(): boolean {
    const mode = this._copyMode;
    if (!mode) return true;
    if (this.copyStale() || !this.sourcePlan(mode.source)) return false;
    if (!mode.targets.size) return true;
    const preview = this.copyPreview();
    return !!preview && !preview.replacedDays.length;
  }
  private applyCopy() {
    if (this.busy || this.drag || !this._copyMode || !this.editingReady() || this.copyStale()) return;
    const mode=this._copyMode, preview = this.copyPreview();
    const sourcePlan=this.sourcePlan(mode.source), sourceReport=this.report(mode.source);
    if (!preview?.replacedDays.length || !sourcePlan || !sourceReport) return;
    const next = {...this._drafts};
    for (const day of preview.replacedDays) {
      const draft = preview.drafts[day]!;
      if (samePlan(draft.baseline,draft.plan)) delete next[day];
      else next[day] = {day,identity:mode.identity,baseline:draft.baseline.map(s=>({...s})),fields:fieldsFor(draft.plan),phase:"draft",
        copy:{source:mode.source,reported:sourceReport.map(s=>({...s})),plan:sourcePlan.map(s=>({...s}))}};
      this.putConfirmation(day);
    }
    this._drafts = next;
  }
  private validatedBatch(): Drafts | undefined {
    const state = this.state, limits = capabilities(state?.attributes.capabilities);
    if (!state || state.state === "unavailable" || !this.hass?.callService || this.backendPending || !this.editingReady()) return undefined;
    const drafts: Drafts = {};
    const changed = this.draftChanges();
    if (!changed.length) return undefined;
    for (const day of changed) {
      const draft = this._drafts[day]!;
      if (draft.identity!==this.boundIdentity || !writeEligible(state.attributes,day) || !isValidDraft(draft,limits) || !samePlan(this.report(day),draft.baseline) || !this.copyProvenanceValid(day)) return undefined;
      drafts[day] = {baseline:draft.baseline,plan:draftPlan(draft)!};
    }
    return drafts;
  }
  private submitDay(day: Day, draft: DayDraft, entity: string, identity: string, generation: number): Promise<DaySaveResult> {
    const state = this.state;
    if (generation !== this.batchGeneration || !this.isConnected || this._config?.entity !== entity || !state
      || identity!==this.boundIdentity || !this.editingReady() ||
      !this.hass?.callService || !writeEligible(state.attributes,day) || saveOperation(state.attributes.save_operation)?.status === "pending")
      return Promise.resolve({status:"error",error:"Device is not ready for the next day"});
    const existing = this._drafts[day];
    if (!existing || existing.identity!==identity || !isValidDraft(existing,capabilities(state.attributes.capabilities))) return Promise.resolve({status:"error",error:"Invalid schedule"});
    const copySources=this.expectedCopySources(day);
    if (!copySources) return Promise.resolve({status:"error",error:this.hass?.language?.startsWith("de") ? "Kopiervorlage geändert; Tagesentwurf erneut prüfen" : "Copied schedule source changed; review the target draft"});
    const requestId = globalThis.crypto?.randomUUID?.() ?? Date.now().toString(36) + "-" + Math.random().toString(36).slice(2);
    return new Promise<DaySaveResult>(resolve => {
      const plan = draft.plan.map(s=>({...s}));
      this.pending = {requestId,day,entity,identity,plan,expected:draft.baseline.map(s=>({...s})),fields:existing.fields.map(field=>({...field})),resolve};
      this.putDraft(day,{...existing,requestId,phase:"pending",error:undefined});
      this.watchdog = setTimeout(() => this.fail(requestId, this.hass?.language?.startsWith("de") ? "Keine Bestätigung erhalten. Zeitplan überprüfen." : "No confirmation received. Check the reported schedule."), SAVE_TIMEOUT_MS);
      try {
        this.hass!.callService!("thermostat_schedule","save_day",{entity_id:entity,expected_device_identity:identity,day,expected:draft.baseline,segments:plan,request_id:requestId,...(copySources.length ? {expected_copy_sources:copySources} : {})})
          .catch(error=>this.fail(requestId,error instanceof Error ? error.message : String(error)));
      } catch (error) { this.fail(requestId,error instanceof Error ? error.message : String(error)); }
    });
  }
  private async save() {
    if(this.scoped) {this.saveScope(); return;}
    const entity = this._config?.entity, identity=this.boundIdentity;
    if (this.drag || this.busy || !this.copyReadyForSave() || !entity || !identity || !this.editingReady()) return;
    const drafts = this.validatedBatch();
    if (!drafts) return;
    const generation = ++this.batchGeneration;
    this.abandonedPending = undefined;
    this._batch = true;
    const result = await saveChangedDays(drafts,
      day => generation === this.batchGeneration && this.isConnected && this._config?.entity === entity && identity===this.boundIdentity && this.editingReady() ? this.report(day) : undefined,
      (day,draft) => this.submitDay(day,draft,entity,identity,generation));
    if (generation !== this.batchGeneration) return;
    if (result.failure) {
      const draft = this._drafts[result.failure.day];
      if (draft) this.putDraft(draft.day,{...draft,phase:"error",error:result.failure.error});
    }
    this._batch = false;
  }

  private observeScope() {
    const review=this.scopeReview, op=scopeOperation(this.state?.attributes.save_operation);
    if(this.scopeConfirmed && this.scopeAckEpoch(this.scopeConfirmed,op)!==this.scopeConfirmed.epoch) this.scopeConfirmed=undefined;
    if(this.scopeAttempt && op?.request_id===this.scopeAttempt.requestId && op.status==="confirmed" && !this.scopeAckEpoch(this.scopeAttempt,op)){
      if(review) review.stale=true;
      this.failScope(this.scopeAttempt.requestId,this.hass?.language?.startsWith("de")?"Bestätigung passt nicht zum aktuellen Programm. Erneut prüfen.":"Confirmation does not match the current program. Review again.");
    }
    if(this.scopeAttempt && !this.scopeReady()){
      if(review) review.stale=true;
      this.failScope(this.scopeAttempt.requestId,this.hass?.language?.startsWith("de")?"Programm oder Geräteidentität nicht mehr verfügbar":"Program or device identity no longer available");
    }
    if(!review || this.scopeAttempt) return;
    if(!this.draftChanges().length && !this.drag){this.scopeReview=undefined;return;}
    if(!this.scopeReady() || token(this.state?.attributes.scope_epoch)!==review.epoch || !exactProgram(scopeProgram(this.state?.attributes),review.baseline)) review.stale=true;
  }
  private scopeDesired(base?:ScopeProgram):ScopeProgram|undefined {
    if(!base) return undefined;
    const limits=capabilities(this.state?.attributes.capabilities), desired={} as ScopeProgram;
    for(const day of GROUP_DAYS){
      const group=groupFor(day), draft=this._drafts[day];
      const changed=!!draft && !exactPlan(draftPlan(draft),draft.baseline);
      if(changed && (!isValidDraft(draft!,limits) || draft!.identity!==this.boundIdentity || draftPlan(draft!)!.length!==4)) return undefined;
      desired[group]=changed ? draftPlan(draft!)! : base[group].map(s=>({...s}));
    }
    return desired;
  }
  private scopeValidated():{review:ScopeReview;desired:ScopeProgram}|undefined {
    const review=this.scopeReview;
    if(!review || review.stale || !this.scopeReady() || this.scopeBackendPending || !this.hass?.callService || !this.draftChanges().length
      || token(this.state?.attributes.scope_epoch)!==review.epoch || !exactProgram(scopeProgram(this.state?.attributes),review.baseline)) return undefined;
    const desired=this.scopeDesired(review.baseline);
    return desired && !exactProgram(desired,review.baseline) ? {review,desired} : undefined;
  }
  private reviewScope(displayedBaseline:ScopeProgram|undefined, displayedEpoch:string|undefined) {
    const old=this.scopeReview, baseline=scopeProgram(this.state?.attributes), epoch=token(this.state?.attributes.scope_epoch);
    if(!exactProgram(displayedBaseline,baseline) || displayedEpoch!==epoch) return;
    if(!old?.stale || !baseline || !epoch || !this.scopeReady() || this.busy || this.scopeBackendPending || this.drag || !this.scopeDesired(baseline)) return;
    const changed=this.draftChanges();
    const next:CardDrafts={};
    for(const day of changed){
      const draft=this._drafts[day]!;
      if(!exactPlan(draftPlan(draft),baseline[groupFor(day)])) next[day]={...draft,baseline:baseline[groupFor(day)],phase:"draft",error:undefined};
    }
    this._drafts=next;
    this.scopeReview={epoch,baseline,stale:false};
    this.scopeError=undefined;
    this.scopeConfirmed=undefined;
    this.requestUpdate();
  }
  private failScope(requestId:string,message:string) {
    if(this.scopeAttempt?.requestId!==requestId) return;
    this.scopeAttempt=undefined;
    this.clearWatchdog();
    this.scopeError=message;
    this.observeScope();
    this.requestUpdate();
  }
  private scopeAckEpoch(attempt:ScopeAttempt, op:ScopeOperation|undefined):string|undefined {
    const epoch=token(op?.confirmed_scope_epoch);
    return epoch && epoch===token(this.state?.attributes.scope_epoch) && this.scopeReady()
      && this._config?.entity===attempt.entity && deviceIdentity(this.state?.attributes)===attempt.identity
      && op?.request_id===attempt.requestId && op.status==="confirmed" && op.evidence==="mqtt_report"
      && exactProgram(scopeProgram(this.state?.attributes),attempt.desired) ? epoch : undefined;
  }
  private reconcileScope() {
    const attempt=this.scopeAttempt;
    if(!attempt) return;
    if(this._config?.entity!==attempt.entity || deviceIdentity(this.state?.attributes)!==attempt.identity){
      this.failScope(attempt.requestId,this.hass?.language?.startsWith("de")?"Geräteidentität geändert oder nicht verfügbar":"Device identity changed or unavailable");
      return;
    }
    const op=scopeOperation(this.state?.attributes.save_operation);
    if(!op || op.request_id!==attempt.requestId) return;
    if(op.status==="error"){ this.failScope(attempt.requestId,op.error??"Save failed"); return; }
    if(op.status==="confirmed"){
      const epoch=this.scopeAckEpoch(attempt,op);
      if(!epoch){
        if(this.scopeReview) this.scopeReview.stale=true;
        this.failScope(attempt.requestId,this.hass?.language?.startsWith("de")?"Bestätigung passt nicht zum aktuellen Programm. Erneut prüfen.":"Confirmation does not match the current program. Review again.");
        return;
      }
      this.scopeAttempt=undefined;
      this.clearWatchdog();
      this._drafts={};
      this.scopeReview=undefined;
      this.scopeError=undefined;
      this.scopeConfirmed={...attempt,epoch};
    }
  }
  private saveScope() {
    if(this.drag || this.busy || !this.isConnected || !this._config || !this.boundIdentity) return;
    const valid=this.scopeValidated();
    if(!valid) return;
    const {review,desired}=valid;
    const entity=this._config.entity, identity=this.boundIdentity;
    const requestId=globalThis.crypto?.randomUUID?.() ?? Date.now().toString(36)+"-"+Math.random().toString(36).slice(2);
    this.scopeAttempt={requestId,entity,identity,desired};
    this.scopeError=undefined;
    this.scopeConfirmed=undefined;
    this.watchdog=setTimeout(()=>this.failScope(requestId,this.hass?.language?.startsWith("de")?"Keine Bestätigung erhalten. Zeitplan überprüfen.":"No confirmation received. Check the reported schedule."),SAVE_TIMEOUT_MS);
    this.requestUpdate();
    try {
      this.hass!.callService!("thermostat_schedule","save_scope",{entity_id:entity,expected_device_identity:identity,scope_id:"program",expected_scope_epoch:review.epoch,expected:review.baseline,desired,request_id:requestId})
        .catch(error=>this.failScope(requestId,error instanceof Error?error.message:String(error)));
    } catch(error) { this.failScope(requestId,error instanceof Error?error.message:String(error)); }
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
      this._selectedInterval=undefined;
      this.boundIdentity=undefined;
      this.boundScope=false; this.boundReadonly=false; this.boundWriteMode=undefined; this.writeModeConflict=false;
      if(this.scopeAttempt) this.clearWatchdog();
      this.scopeAttempt=undefined; this.scopeReview=undefined; this.scopeError=undefined; this.scopeConfirmed=undefined;
      this.batchGeneration++;
      if (this.pending) this.fail(this.pending.requestId,"Device changed");
      this.abandonedPending = undefined;
      this._batch = false;
      this._drafts = {};
      this._confirmations = {};
      this._copyMode = undefined;
    }
    this._config = {...config};
  }
  getCardSize() { return 3; }
  getGridOptions() { return {columns:12, rows:"auto", min_columns:6}; }

  private renderReadonlyObservation() {
    const locale=this.hass?.language || "en";
    const german=locale.startsWith("de"), text=(de:string,en:string)=>german?de:en;
    const state=this.state, options=displayOptions(this._config);
    const attrs=state?.attributes;
    const raw=state?.state!=="unavailable" && this.identityReady() && !this.writeModeConflict && attrs?.write_mode==="readonly"
      && attrs.observation_version_status==="ready" && Array.isArray(attrs.write_eligible_days) && attrs.write_eligible_days.length===0 && attrs.save_operation===null ? attrs.observation : undefined;
    const observation=readEventObservation(raw), reportedDays=readDayObservation(raw,capabilities(state?.attributes.capabilities));
    const selectedDay=this._selectedDay ?? currentDay(this.hass), chosen=reportedDays?.source_days?.[selectedDay] ?? selectedDay, selectedReport=reportedDays?.days[chosen];
    const visibleDays=reportedDays?.source_days ? [...new Set(DAYS.map(day=>reportedDays.source_days![day]))] : DAYS;
    const groupLabel=(day:Day,long=false)=> reportedDays?.kind==="groups" && day==="monday" ? text("Mo–Fr","Mon–Fri") : label(day,locale,long?"long":"short");
    const modeLabel=reportedDays?.mode_hint==="mon_sun" ? text("Mo–So","Mon–Sun") : reportedDays?.mode_hint==="mon_fri+sat+sun" ? text("Mo–Fr / Sa / So","Mon–Fri / Sat / Sun") : reportedDays?.mode_hint==="separate" ? text("Einzeltage","Separate days") : text("Unbekannt","Unknown");
    const graphDays=Object.fromEntries(DAYS.map(day=>[day,reportedDays?.kind==="bank_unverified" || reportedDays?.days[day]?.prefix_unknown ? undefined : reportedDays?.days[day]?.events])) as Record<Day,Segment[]|undefined>;
    const previewTemps=Object.values(graphDays).flatMap(plan=>plan?.map(segment=>segment.temperature)??[]);
    const previewLow=previewTemps.length ? Math.floor(Math.min(...previewTemps))-1 : 0, previewHigh=previewTemps.length ? Math.ceil(Math.max(...previewTemps))+1 : 1;
    const previews=!!(options.show_day_preview && reportedDays && reportedDays.kind!=="bank_unverified");
    const number=(temperature:number)=>new Intl.NumberFormat(locale,{maximumFractionDigits:4}).format(temperature);
    return html`<ha-card>
      ${options.show_title || options.show_model ? html`<header class="card-heading">
        ${options.show_title ? html`<h2 class="card-title">${state?.attributes.friendly_name ?? this._config?.entity ?? text("Zeitplan","Schedule")}</h2>` : nothing}
        ${options.show_model ? html`<div class="device-model">${typeof state?.attributes.model === "string" ? state.attributes.model : text("Gerätemodell unbekannt","Unknown device model")}</div>` : nothing}
      </header>` : nothing}
      <p class="observation-badge" role="status">${text("Nur Lesen","Read-only")}</p>
      <p class="feedback">${text("Das Bearbeiten dieses Modells ist nicht freigegeben.","Editing is not enabled for this model.")}</p>
      ${attrs?.observation_version_status==="waiting_for_pinned_bridge" ? html`<p class="feedback">${text("Warte auf die geprüfte Zigbee2MQTT-Bridge-Version (2.14.4 / Konverter 26.139.0).","Waiting for the reviewed Zigbee2MQTT bridge version (2.14.4 / converter 26.139.0).")}</p>` : nothing}
      ${observation ? html`
        <p class="freshness">${text("Gemeldet / Cache · nicht unabhängig bestätigt","Reported / cached · not independently verified")}</p>
        <p class="feedback">${text("Gemeldete Programmtage:","Reported program days:")} ${observation.selected_days.length ? observation.selected_days.map(day=>label(day,locale,"long")).join(", ") : text("Keine gemeldeten Programmtage","No reported member days")}</p>
        <ol class="reported-events" aria-label=${text("Gemeldete Ereignisse","Reported events")}>${observation.events.map((event,i)=>html`<li class="reported-event">${i+1} · ${minuteLabel(event.start_minute)}${event.day_offset ? text(" (+1 Tag)"," (+1 day)") : ""} · ${number(event.temperature)} °C</li>`)}</ol>
        <p class="feedback">${text("Tageswechsel aus der Reihenfolge abgeleitet. Die Temperatur des vierten Ereignisses ist gemeldete Metadaten, keine bestätigte wirksame Solltemperatur. Außerhalb der Programmtage unbekannt.","Day offset is derived from reported order. The fourth event’s temperature is reported metadata, not verified effective output. Values outside program member days are unknown.")}</p>
      ` : reportedDays ? html`
        <p class="freshness">${text("Gemeldet / Cache · nicht unabhängig bestätigt","Reported / cached · not independently verified")}</p>
        ${reportedDays.kind==="bank_unverified" ? html`<p class="feedback">${text("Programmzuordnung unbestätigt. Gemeldeter Auswahlhinweis:","Program attribution unverified. Reported selection hint:")} ${reportedDays.bank_hint ?? "–"}</p>` : nothing}
        ${reportedDays.mode_hint!==undefined ? html`<p class="scope-label">${text("Gemeldeter Modus (unbestätigt):","Reported mode (unverified):")} ${modeLabel}. ${text("Nur tatsächlich benannte Tagesmeldungen; keine Zuordnung zu anderen Tagen.","Only actual named-day reports; no attribution to other days.")}</p>` : reportedDays.kind==="groups" ? html`<p class="scope-label">${text("Gemeldetes gemeinsames Wochenprogramm","Reported shared weekly program")}</p>` : nothing}
        ${options.show_legend && graphDays[chosen] ? html`<div class="legend" aria-label=${text("Temperaturlegende","Temperature legend")}>${TEMPERATURE_BANDS.map(band=>html`<span title=${band.range}><i aria-hidden="true" style=${"background:"+band.color}></i>${german ? band.de : band.en}</span>`)}</div>` : nothing}
        ${reportedDays.reason==="clock_invalid" ? html`<p class="feedback" role="status">${text("Ungültige Geräteuhr gemeldet. Zeitplanbeobachtung gesperrt; möglicher Programmverlust, nicht als leer bestätigt.","Invalid device clock reported. Schedule observation blocked; possible program loss, not confirmed empty.")}</p>` : nothing}
        <div class=${"days"+(previews?" has-previews":"")+(visibleDays.length===3?" scope-days":visibleDays.length===1?" observation-single-day":"")} role="group" aria-label=${text("Gemeldeten Zeitplan auswählen","Choose reported schedule")}>${visibleDays.map(day=>html`<div class=${"day-tile"+(chosen===day?" active-day":"")}><button class="day-chip" type="button" data-day=${day} aria-pressed=${String(chosen===day)} aria-label=${groupLabel(day,true)} @click=${()=>{this._selectedDay=day;}}><span class="day-label">${groupLabel(day)}</span>${previews ? html`<span class="day-preview" aria-hidden="true">${graphDays[day] ? this.miniPreview(graphDays[day]!,previewLow,previewHigh) : html`<span class="preview-unknown">–</span>`}</span>` : nothing}</button></div>`)}</div>
        ${selectedReport ? (reportedDays.kind!=="bank_unverified" && !selectedReport.prefix_unknown ? html`${this.chart(selectedReport.events,graphDays,groupLabel(chosen,true),locale,undefined,undefined,undefined,undefined,undefined,false)}<ul class="reported-values" aria-label=${text("Gemeldete Werte","Reported values")}>${selectedReport.events.map(event=>html`<li>${minuteLabel(event.start_minute)} · ${number(event.temperature)} °C</li>`)}</ul>` : html`
          ${selectedReport.prefix_unknown ? html`<p class="feedback">${text("Unbekannt vor","Unknown before")} ${minuteLabel(selectedReport.events[0].start_minute)}</p>` : nothing}
          <ul class="reported-events">${selectedReport.events.map(event=>html`<li class="reported-event">${minuteLabel(event.start_minute)} · ${number(event.temperature)} °C</li>`)}</ul>
        `) : html`<p class="empty">${reportedDays.statuses[chosen]==="empty" ? text("Gemeldeter leerer Zeitplan · Solltemperatur unbekannt","Reported empty schedule · heating target unknown") : reportedDays.statuses[chosen]==="invalid" ? text("Ungültiger gemeldeter Zeitplan","Invalid reported schedule") : text("Kein gemeldeter Zeitplan","No reported schedule")}</p>`}
      ` : html`<p class="empty">${isRecord(raw) && raw.kind==="events" && raw.status==="invalid" ? text("Ungültiger gemeldeter Zeitplan","Invalid reported schedule") : text("Kein gemeldeter Zeitplan","No reported schedule")}</p>`}
    </ha-card>`;
  }

  protected render() {
    if(this.readonlyObservation) return this.renderReadonlyObservation();
    const locale = this.hass?.language || "en";
    const options = displayOptions(this._config);
    const german = locale.startsWith("de");
    const chosen = this.chosen;
    const now = currentTime(this.hass);
    const currentMinute = chosen === (this.scoped ? groupDay(now.day) : now.day) ? now.minute : undefined;
    const state = this.state;
    const unavailable = !state || state.state === "unavailable";
    const limits = capabilities(state?.attributes.capabilities);
    const days = Object.fromEntries(DAYS.map(day => [day,this.report(day)])) as Record<Day, Segment[] | undefined>;
    const reported = days[chosen];
    const active = this._drafts[chosen];
    const proposed = active && draftPlan(active);
    const plan = reported ? (active && readPlan(proposed, limits) || reported) : undefined;
    const busy = this.busy;
    const conflict = !this.scoped && !!active && !!reported && !samePlan(reported, active.baseline) && active.phase !== "pending";
    const valid = !!active && isValidDraft(active, limits);
    const changed = this.draftChanges();
    const pendingDrafts = DAYS.filter(day=>this._drafts[day]);
    const conflictDays = this.scoped ? [] : changed.filter(day=>!samePlan(days[day],this._drafts[day]?.baseline));
    const staleCopies = !this.scoped && this.editingReady() ? changed.filter(day=>!this.copyProvenanceValid(day)) : [];
    const ineligibleDays = this.scoped ? [] : changed.filter(day=>!writeEligible(state?.attributes,day));
    const invalidDays = changed.filter(day=>!isValidDraft(this._drafts[day]!,limits));
    const canEdit = !!reported && !busy && this.editingReady() && (!this.scoped || !this.scopeReview?.stale) && (!active || active.identity===this.boundIdentity) && !!limits?.time_step && !!limits.temperature_step && !!this.hass?.callService;
    const editablePlan = active ? readPlan(proposed,limits) : reported;
    const fields = active?.fields ?? (reported ? fieldsFor(reported) : []);
    const selected = this._selectedInterval!==undefined && fields[this._selectedInterval] ? this._selectedInterval : undefined;
    const selectedField = selected===undefined ? undefined : fields[selected];
    const canManipulate = canEdit && !!editablePlan && !!limits;
    const added = canManipulate && selected!==undefined && !this.drag ? insertSegment(editablePlan!,selected,limits!) : undefined;
    const removed = canManipulate && selected!==undefined && !this.drag ? deleteSegment(editablePlan!,selected,limits!) : undefined;
    const eligible = this.scoped ? this.scopeReady() : writeEligible(state?.attributes,chosen);
    const canSave = !this.drag && !busy && (this.scoped ? !!this.scopeValidated() : this.copyReadyForSave() && !!this.validatedBatch());
    const confirmed = this.scoped ? !!this.scopeConfirmed && this.scopeAckEpoch(this.scopeConfirmed,scopeOperation(state?.attributes.save_operation))===this.scopeConfirmed.epoch : !!this._confirmations[chosen] && samePlan(reported,this._confirmations[chosen]?.plan);
    const failed = DAYS.find(day=>this._drafts[day]?.phase === "error");
    const text = (de:string,en:string) => german ? de : en;
    const policyMessage=reportPolicyMessage(state?.attributes,german);
    const freshness = state?.attributes.schedule_freshness;
    const cached = isRecord(freshness) && freshness[chosen] === "cached";
    const canCopy = canEdit && !this.drag && !!this.sourcePlan(chosen);
    const mode = this.scoped ? undefined : this._copyMode, preview = this.scoped ? undefined : this.copyPreview(), copyStale = !this.scoped && this.copyStale();
    const sourceFresh = !mode || writeEligible(state?.attributes,mode.source);
    const actualIdentity = deviceIdentity(state?.attributes);
    const groupLabel=(day:Day,format:"short"|"long"="short")=> this.scoped && day==="monday" ? text("Mo–Fr","Mon–Fri") : label(day,locale,format);
    const dayNames = (list: readonly Day[]) => list.map(day=>groupLabel(day,"long")).join(", ");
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
      const set = [...selectGroup(group)].filter(day=>day!==mode?.source);
      return !!mode && set.length === mode.targets.size && set.every(day=>mode.targets.has(day));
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
      ${options.show_legend ? html`<div class="legend" aria-label=${text("Temperaturlegende","Temperature legend")}>
        ${TEMPERATURE_BANDS.map(band=>html`<span title=${band.range}><i aria-hidden="true" style=${"background:"+band.color}></i>${german ? band.de : band.en}</span>`)}
      </div>` : nothing}
      ${this.scoped ? html`<p class="scope-label">${text("Gemeinsames Wochenprogramm","Shared weekly program")}</p>` : nothing}
      <div class=${(options.show_day_preview ? "days has-previews" : "days")+(this.scoped?" scope-days":"")} role="group" aria-label=${this.scoped ? text("Gemeinsame Zeitplangruppe auswählen","Choose shared schedule group") : mode ? text("Zieltage auswählen","Choose target days") : text("Wochentag auswählen","Choose weekday")}>
        ${this.visibleDays.map(day => {
          const status = dayStatus(day);
          const badge = status === "pending" ? "…" : status === "confirmed" ? "✓" : status === "error" ? "!" : status === "draft" ? "•" : "";
          const source = mode?.source === day, target = !!mode && !source, checked = target && mode!.targets.has(day);
          return html`<div class=${"day-tile"+(source?" copy-source":checked?" copy-target-selected":"")+(day===chosen?" active-day":"")}>
            <button type="button" class="day-chip" data-day=${day} data-status=${status} data-copy-role=${source?"source":target?"target":""}
              aria-pressed=${String(mode ? source || checked : day===chosen)}
              aria-label=${groupLabel(day,"long") + (source?text(", Vorlage",", source"):target?text(", Zieltag",", target day"):"")}
              title=${groupLabel(day,"long") + (status ? " · "+status : "")} ?disabled=${!!mode && (busy || !this.editingReady() || mode.identity!==this.boundIdentity)} @click=${()=>this.chooseDay(day)}>
              <span class="day-label">${groupLabel(day,options.show_day_preview ? "long" : "short")}${badge ? html`<span class="day-badge" aria-hidden="true">${badge}</span>` : nothing}</span>
              ${source ? html`<span class="day-source-tag">${text("Vorlage","Source")}</span>` : target ? html`<span class="day-target-check" aria-hidden="true">${checked?"✓":""}</span>` : nothing}
              ${options.show_day_preview ? html`<span class="day-preview" aria-hidden="true" title=${previewPlans[day] ? "" : text("Kein gemeldeter Zeitplan","No reported schedule")}>
                ${previewPlans[day] ? this.miniPreview(previewPlans[day]!,previewLow,previewHigh) : html`<span class="preview-unknown">–</span>`}
              </span>` : nothing}
            </button>
          </div>`;
        })}
      </div>
      ${mode ? html`<section class="copy-review" aria-label=${text("Tagesplan kopieren","Copy day review")}>
        <strong class="copy-source-label">${text("Vorlage:","Source:")} ${label(mode.source,locale,"long")} · ${text("Zieltage antippen","Tap target days")}</strong>
        ${options.show_quick_selection ? html`<div class="quick-selection" role="group" aria-label=${text("Schnellauswahl","Quick selection")}>
          ${quickGroups.map(({group,de,en})=>html`<button type="button" data-group=${group} aria-pressed=${String(groupSelected(group))} ?disabled=${busy || !!this.drag || !this.editingReady()} @click=${()=>this.chooseCopyGroup(group)}>${german ? de : en}</button>`)}
        </div>` : nothing}
        <p class="copy-summary">${mode.targets.size ? html`<strong>${text("Zieltage:","Target days:")}</strong> ${dayNames(DAYS.filter(day=>mode.targets.has(day)))}` : text("Noch keine Zieltage gewählt","No target days selected")}</p>
        ${preview?.replacedDays.length ? html`<p>${text("Der vollständige Tagesplan ersetzt die Pläne einschließlich vorhandener Entwürfe. Änderungen bleiben lokal bis Speichern.","The complete day plan replaces the plans, including existing drafts. Changes stay local until Save.")}</p>`
          : mode.targets.size && preview && !copyStale ? html`<p>${text("Bekannte Zielpläne entsprechen der Vorlage.","Known target plans match the source.")}</p>` : nothing}
        ${preview?.unknownDays.length ? html`<p role="status">${text("Unbekannt, wird nicht geändert:","Unknown, will not change:")} ${dayNames(preview.unknownDays)}</p>` : nothing}
        ${copyStale ? html`<p class="feedback" role="alert">${text("Zeitplan geändert. Kopiermodus beenden und erneut öffnen.","Schedule changed. Finish copy mode and reopen to review.")}</p>`
          : !sourceFresh ? html`<p class="feedback" role="status">${text("Warte auf aktuellen Zeitplan der Vorlage.","Waiting for fresh source schedule.")}</p>`
          : !preview ? html`<p class="feedback" role="alert">${text("Vorlage ungültig oder unbekannt. Zeitplan prüfen.","Source invalid or unknown. Review the schedule.")}</p>` : nothing}
        <div class="copy-actions"><button type="button" class="copy-apply" ?disabled=${busy || !!this.drag || !preview?.replacedDays.length || copyStale} @click=${()=>this.applyCopy()}>${text("Übernehmen","Apply")}</button></div>
      </section>` : nothing}
      ${unavailable ? html`<p class="empty" role="status">${german ? "Nicht verfügbar" : "Unavailable"}</p>`
        : plan ? html`${this.chart(plan, days, groupLabel(chosen,"long"), locale, canEdit && reported ? (index) => this.selectInterval(chosen,index) : undefined, selected,
          canManipulate && reported ? (event,kind,index,low,high) => this.beginDrag(event,kind,index,chosen,editablePlan!,reported,limits!,low,high) : undefined,currentMinute,fields,!!editablePlan)}${policyMessage || !eligible ? html`<p class="freshness" role="status">${policyMessage ?? text("Warte auf aktuellen Zeitplan","Waiting for fresh schedule")}</p>` : cached ? html`<p class="freshness" role="status">${german ? "Zwischengespeicherter Zeitplan" : "Cached schedule"}</p>` : nothing}`
        : html`<p class="empty" role="status">${policyMessage ?? text("Kein gemeldeter Zeitplan","No reported schedule")}</p>`}
      ${reported && limits && selected!==undefined && selectedField ? html`<div class="interval-editor">
        <div class="precision">
          <label>${text("Startzeit","Start time")}<input type="time" step=${(limits?.time_step ?? 15)*60} .value=${selectedField.time} ?disabled=${busy || !canEdit || !!this.drag || selected === 0} @input=${(e:Event)=>this.changeField("time",(e.target as HTMLInputElement).value)}></label>
          <label>${text("Temperatur (°C)","Temperature (°C)")}<input type="number" step=${limits?.temperature_step ?? .5} min=${limits?.min_temperature ?? 0} max=${limits?.max_temperature ?? 100} .value=${selectedField.temperature} ?disabled=${busy || !canEdit || !!this.drag} @input=${(e:Event)=>this.changeField("temperature",(e.target as HTMLInputElement).value)}></label>
        </div>
        ${this.scoped ? nothing : html`<div class="segment-actions" role="group" aria-label=${text("Intervalle verwalten","Manage intervals")}>
          <button type="button" class="add-interval" title=${fields.length+" / "+limits.max_segments+" "+text("Intervalle","intervals")} ?disabled=${!added} @click=${() => {if (added) this.replaceDraftPlan(chosen,reported,added,selected+1);}}>${text("+ Intervall","+ Interval")}</button>
          <button type="button" class="remove-interval" ?disabled=${!removed} @click=${() => {if (removed) this.replaceDraftPlan(chosen,reported,removed,Math.min(selected,removed.length-1));}}>${text("Entfernen","Remove")}</button>
        </div>`}
      </div>` : nothing}
      ${!mode && !active && changed.length ? html`<p class="feedback" role="status">${text("Entwurf für", "Draft for")} ${dayNames(changed)} <button type="button" @click=${()=>this.chooseDay(changed[0])}>${text("Öffnen","Open")}</button></p>` : nothing}
      ${active && !valid && reported ? html`<p class="feedback" role="alert">${text("Ungültiger Zeitplan: Zeitraster, Temperaturgrenzen und Reihenfolge prüfen.","Invalid schedule: check time and temperature steps, limits and order.")}</p>` : nothing}
      ${this.writeModeConflict ? html`<p class="feedback" role="alert">${text("Schreibmodus geändert. Entwürfe verwerfen und Gerät in den Karteneinstellungen erneut auswählen oder Karte neu laden.","Write mode changed. Discard drafts and reselect the device in card settings or reload the card.")}</p>` : nothing}
      ${state && !this.identityReady() ? html`<p class="feedback" role="alert">${actualIdentity && this.boundIdentity && actualIdentity!==this.boundIdentity
        ? text("Geräteidentität geändert. Alte Entwürfe verwerfen und Gerät in den Karteneinstellungen erneut auswählen oder die Karte neu laden.","Device identity changed. Discard old drafts and reselect the device in card settings or reload the card.")
        : text("Geräteidentität nicht verfügbar. Zeitplan ist schreibgeschützt.","Device identity unavailable. Schedule is read-only.")}</p>` : nothing}
      ${state && this.identityReady() && !this.scoped && !hasWriteEligibility(state.attributes) ? html`<p class="feedback" role="status">${text("Schreibfreigabe nicht verfügbar. Zeitplan ist schreibgeschützt.","Write eligibility unavailable. Schedule is read-only.")}</p>` : nothing}
      ${conflict ? html`<p class="feedback" role="alert">${text("Gemeldeter Zeitplan geändert. Entwurf prüfen oder verwerfen.","Reported schedule changed. Review or discard your draft before editing again.")}</p>` : nothing}
      ${conflictDays.length && !busy && !conflict ? html`<p class="feedback" role="alert">${text("Konflikt:","Conflict:")} ${dayNames(conflictDays)}</p>` : nothing}
      ${!busy ? staleCopies.map(day=>html`<div class="copy-conflict" role="alert">
        <p>${text("Kopierter Entwurf muss erneut geprüft werden:","Copied draft needs review:")} ${label(day,locale,"long")} · ${text("Vorlage geändert oder nicht aktuell.","Source changed or not fresh.")}</p>
        <div class="copy-actions">
          <button type="button" class="review-copy" data-day=${day} ?disabled=${!!mode || !!this.drag || !this.sourcePlan(this._drafts[day]!.copy!.source) || !samePlan(days[day],this._drafts[day]!.baseline)} @click=${()=>this.reviewCopy(day)}>${text("Erneut prüfen","Review copy")}</button>
          <button type="button" class="discard-copy-draft" data-day=${day} ?disabled=${!!this.drag} @click=${()=>this.discardCopiedDraft(day)}>${text("Tagesentwurf verwerfen","Discard day draft")}</button>
        </div>
      </div>`) : nothing}
      ${ineligibleDays.length && !busy && !ineligibleDays.includes(chosen) ? html`<p class="feedback" role="status">${text("Warte auf aktuellen Zeitplan:","Waiting for fresh schedule:")} ${dayNames(ineligibleDays)}</p>` : nothing}
      ${invalidDays.length && !busy && !invalidDays.includes(chosen) ? html`<p class="feedback" role="alert">${text("Ungültiger Entwurf:","Invalid draft:")} ${dayNames(invalidDays)}</p>` : nothing}
      ${this.scoped && changed.length ? this.renderScopeReview(german,changed) : nothing}
      ${this.scoped && this.scopeError ? html`<p class="feedback" role="alert">${this.scopeError}</p>` : nothing}
      ${failed ? html`<p class="feedback" role="alert">${label(failed,locale,"long")}: ${this._drafts[failed]?.error}</p>` : nothing}
      ${this.backendPending && !busy ? html`<p class="feedback" role="status">${text("Vorheriger Speichervorgang noch offen. Weitere Schreibvorgänge sind gesperrt.","Previous save is still pending. Further writes are blocked.")}</p>` : nothing}
      ${reported || pendingDrafts.length || mode ? html`<div class="actions">
        ${this.scoped ? nothing : mode ? html`<button type="button" class="finish-copy" ?disabled=${busy || !!this.drag} @click=${()=>this.finishCopy()}>${text("Fertig","Finish")}</button>` : html`<button type="button" class="copy-day" ?disabled=${!canCopy} @click=${()=>this.openCopy()}>${text("Tag kopieren","Copy day")}</button>`}
        <span class="save-status" role="status" data-status=${this._batch || this.scopeAttempt ? "pending" : failed || this.scopeError ? "error" : busy ? "pending" : changed.length ? "draft" : confirmed ? "confirmed" : "idle"} title=${confirmed ? text("Passende MQTT-Zeitplanmeldung; die physische Übernahme lässt sich damit nicht unabhängig nachweisen.", "Matching MQTT schedule report; it does not independently prove physical application.") : ""}>
          ${busy ? text("Warte auf Meldung","Waiting for report") : failed || this.scopeError ? text("Fehler","Error") : changed.length ? text("Entwurf","Draft") : confirmed ? text("Meldung stimmt überein","Matching report confirmed") : text("Keine Änderungen","No changes")}
        </span>
        ${pendingDrafts.length ? html`<button type="button" class="discard" ?disabled=${busy} @click=${()=>this.discard()}>${text("Verwerfen","Discard")}</button>` : nothing}
        <button type="button" class="save" ?disabled=${!canSave} @click=${()=>this.save()}>${text("Speichern","Save")}</button>
      </div>` : nothing}
    </ha-card>`;
  }

  private renderScopeReview(german:boolean, changed:readonly Day[]) {
    const t=(de:string,en:string)=>german?de:en;
    const baseline=scopeProgram(this.state?.attributes), epoch=token(this.state?.attributes.scope_epoch);
    const desired=this.scopeDesired(this.scopeReview?.stale ? baseline : this.scopeReview?.baseline);
    const displayPlan=(plan?:Segment[])=>plan?.map(s=>minuteLabel(s.start_minute)+" "+s.temperature+"°").join(" · ") ?? "–";
    const title=(day:Day)=>day==="monday"?t("Mo–Fr","Mon–Fri"):day==="saturday"?t("Samstag","Saturday"):t("Sonntag","Sunday");
    const stale=!!this.scopeReview?.stale;
    return html`<section class="copy-review scope-review" aria-label=${t("Wochenprogramm prüfen","Review complete program")}>
      <strong>${t("Gesamtes Wochenprogramm","Complete weekly program")}</strong>
      <p>${t("Speichern überträgt alle drei Gruppen.","Save submits all three groups.")}</p>
      <p>${t("Geändert:","Changed:")} ${changed.map(title).join(", ")}</p>
      ${GROUP_DAYS.map(day=>html`<p><strong>${title(day)}</strong> ${stale?html`<br><span>${t("Aktuell:","Current:")} ${displayPlan(baseline?.[groupFor(day)])}</span><br>${t("Entwurf:","Proposed:")} `:nothing}${displayPlan(desired?.[groupFor(day)])}</p>`)}
      ${stale?html`<p class="feedback" role="alert">${t("Programm oder Schreibfreigabe geändert. Prüfe das aktuelle und vorgeschlagene Wochenprogramm vor dem Speichern erneut.","Program or write eligibility changed. Review the current and proposed weekly program before saving again.")}</p>
      <button type="button" class="review-scope" ?disabled=${!this.scopeReady() || !desired || this.busy || this.scopeBackendPending || !!this.drag} @click=${()=>this.reviewScope(baseline,epoch)}>${t("Erneut prüfen","Review updated program")}</button>`:nothing}
      ${!desired?html`<p role="alert">${t("Vollständiges gültiges Programm erforderlich.","A complete valid program is required.")}</p>`:nothing}
    </section>`;
  }

  private miniPreview(plan: Segment[], low:number, high:number) {
    const x=(minute:number)=>2+minute/1440*96, y=(temp:number)=>28-(temp-low)/(high-low)*26;
    const path=plan.map((segment,index)=>(index===0 ? "M"+x(0)+" "+y(segment.temperature) : "V"+y(segment.temperature))+" H"+x(plan[index+1]?.start_minute ?? 1440)).join(" ");
    return svg`<svg viewBox="0 0 100 30" class="mini-chart" focusable="false" xmlns="http://www.w3.org/2000/svg">
      ${plan.map((segment,index)=>svg`<rect x=${x(segment.start_minute)} y=${y(segment.temperature)} width=${x(plan[index+1]?.start_minute ?? 1440)-x(segment.start_minute)} height=${28-y(segment.temperature)} fill=${temperatureColor(segment.temperature)} fill-opacity=".4"/>`)}
      <path d=${path} fill="none" stroke="var(--primary-color,#03a9f4)" stroke-width="1.1" stroke-linejoin="round"/>
    </svg>`;
  }

  private chart(plan: Segment[], days: Record<Day,Segment[] | undefined>, day: string, locale: string, edit?: (index: number) => void, selected?: number, dragStart?: (event: PointerEvent, kind: DragKind, index: number, low: number, high: number) => void, currentMinute?: number, fields: DraftField[] = fieldsFor(plan), graphEditable = true) {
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
    // Enlarged touch targets overlap for short intervals. Keep every invisible
    // target beneath all visible handles, then resolve overlapping candidates
    // using the actual pointer position rather than SVG painter order.
    const handles: {kind:DragKind;index:number;x:number;y:number;strong:boolean}[] = intervals.flatMap((segment,index)=>{
      const temperature={kind:"temperature" as const,index,x:(x(segment.start_minute)+x(segment.end))/2,y:y(segment.temperature),strong:index===selected};
      return index>0 ? [{kind:"boundary" as const,index,x:x(segment.start_minute),y:bottom,strong:selected!==undefined&&(index===selected||index===selected+1)},temperature] : [temperature];
    });
    function routeHandle(event:PointerEvent,fallback:typeof handles[number]){
      if(!dragStart) return;
      const target=event.currentTarget as SVGElement;
      const graph=target.closest("svg");
      const rect=graph?.getBoundingClientRect();
      let chosen=fallback;
      // Direct group activation remains a valid fallback; pointer hit on a
      // concrete mark/region is resolved in viewBox coordinates.
      if(rect?.width && rect.height && event.target!==event.currentTarget){
        const scale=Math.min(rect.width/400,rect.height/139);
        const px=(event.clientX-rect.left-(rect.width-400*scale)/2)/scale;
        const py=(event.clientY-rect.top-(rect.height-139*scale)/2)/scale;
        const candidates=handles.flatMap(handle=>{
          const dx=Math.abs(px-handle.x),dy=Math.abs(py-handle.y),distance=Math.hypot(dx,dy);
          const hit=handle.kind==="boundary" ? dx<=12&&dy<=14 : distance<=15;
          if(!hit) return [];
          const stroke=handle.strong ? 1.175 : .8;
          const visible=handle.kind==="boundary" ? dx<=3.5+stroke&&dy<=7+stroke : distance<=4.3+stroke;
          return [{handle,visible,distance}];
        });
        candidates.sort((a,b)=>Number(b.visible)-Number(a.visible)||a.distance-b.distance||Number(b.handle.strong)-Number(a.handle.strong));
        chosen=candidates[0]?.handle??fallback;
      }
      dragStart(event,chosen.kind,chosen.index,low,high);
    }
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
        ${selected!==undefined && graphEditable && intervals[selected] ? svg`<defs>
          <pattern id=${this.hatchId} patternUnits="userSpaceOnUse" width="7" height="7" patternTransform="rotate(45)">
            <line class="hatch-line" x1="3.5" y1="0" x2="3.5" y2="7" stroke="#617487" stroke-opacity="0.19" stroke-width="1.05" pointer-events="none"/>
          </pattern></defs>
          <rect class="selection-hatch" x=${x(intervals[selected].start_minute)} y=${top} width=${x(intervals[selected].end)-x(intervals[selected].start_minute)} height=${bottom-top} fill=${"url(#"+this.hatchId+")"} pointer-events="none" aria-hidden="true"/>
        ` : nothing}
        ${intervals.map((segment,index)=>svg`<g class=${edit && graphEditable ? "editable-segment" : ""} @click=${edit && graphEditable ? ()=>edit(index) : nothing}><title>${minuteLabel(segment.start_minute)}–${minuteLabel(segment.end)} · ${number(segment.temperature)} °C</title>
          <rect class="hit" x=${x(segment.start_minute)} y=${top} width=${x(segment.end)-x(segment.start_minute)} height=${bottom-top} fill="transparent"/>
          <rect class="fill" style=${"fill:"+temperatureColor(segment.temperature)} x=${x(segment.start_minute)} y=${y(segment.temperature)} width=${x(segment.end)-x(segment.start_minute)} height=${bottom-y(segment.temperature)}/>
          ${segment.end-segment.start_minute>=135 ? svg`<text class="temperature" x=${(x(segment.start_minute)+x(segment.end))/2} y=${y(segment.temperature)-5} text-anchor="middle">${number(segment.temperature)}°</text>` : nothing}</g>`)}
        <path class="step" d=${path}/>
        ${currentMinute !== undefined ? svg`<g class="now-overlay" pointer-events="none" aria-hidden="true"><line class="current-time-marker" x1=${x(currentMinute)} x2=${x(currentMinute)} y1=${top} y2=${bottom} pointer-events="none"><title>${timeLabel}</title></line>
          <path class="now-triangle" d=${"M "+(x(currentMinute)-3.5)+" 3 H "+(x(currentMinute)+3.5)+" L "+x(currentMinute)+" 10 Z"} pointer-events="none"/>
        </g>` : nothing}
        ${dragStart ? svg`
          ${handles.filter(h=>h.kind==="boundary").map(h=>svg`<line class="boundary-guide" x1=${h.x} x2=${h.x} y1=${top} y2=${bottom}/>`)}
          ${handles.map(h=>svg`<g class=${h.kind==="boundary"?"boundary-hit":"temperature-hit"} data-index=${h.index} aria-hidden="true" @pointerdown=${(event:PointerEvent)=>routeHandle(event,h)} @click=${(event:Event)=>event.stopPropagation()}>
            ${h.kind==="boundary"?svg`<rect class="handle-hit" x=${h.x-12} y=${h.y-14} width="24" height="28" rx="4"/>`:svg`<circle class="handle-hit" cx=${h.x} cy=${h.y} r="15"/>`}
          </g>`)}
          ${[...handles].sort((a,b)=>Number(a.strong)-Number(b.strong)).map(h=>svg`<g class=${(h.kind==="boundary"?"boundary-handle":"temperature-handle")+(h.strong?" strong":"")} data-index=${h.index} @pointerdown=${(event:PointerEvent)=>routeHandle(event,h)} @click=${(event:Event)=>event.stopPropagation()}>
            <title>${h.kind==="boundary"?(locale.startsWith("de")?"Startzeit verschieben":"Drag start time") + ": "+minuteLabel(intervals[h.index].start_minute):(locale.startsWith("de")?"Temperatur verschieben":"Drag temperature")+": "+number(intervals[h.index].temperature)+" °C"}</title>
            ${h.kind==="boundary"?svg`<rect class="handle-dot" x=${h.x-3.5} y=${h.y-7} width="7" height="14" rx="2"/>`:svg`<circle class="handle-dot" cx=${h.x} cy=${h.y} r="4.3"/>`}
          </g>`)}
        ` : nothing}
      </svg>
      <ul class="interval-list">${intervals.map(segment=>html`<li>${minuteLabel(segment.start_minute)}–${minuteLabel(segment.end)}: ${number(segment.temperature)} °C</li>`)}</ul>
      ${edit || selected !== undefined ? html`<div class="interval-controls" role="group" aria-label=${locale.startsWith("de") ? "Intervalle bearbeiten" : "Edit intervals"}>${fields.map((field,i)=>html`<button type="button" class="interval-edit" aria-pressed=${String(i === selected)} ?disabled=${!edit || !!this.drag} @click=${()=>edit?.(i)}>${field.time || "–"} · ${field.temperature && Number.isFinite(Number(field.temperature)) ? number(Number(field.temperature)) : "–"}°</button>`)}</div>` : nothing}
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
    .has-previews .day-chip {padding:5px 3px 2px;}
    .has-previews .day-label {white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%;}
    .day-preview {width:100%;min-width:0;display:grid;align-items:center;padding:1px 3px 2px;pointer-events:none;}
    .day-preview .mini-chart {display:block;width:100%;height:auto;pointer-events:none;touch-action:auto;}
    .preview-unknown {display:grid;min-height:20px;text-align:center;align-items:center;color:var(--secondary-text-color,#626d79);}
    @container (max-width:380px) { .days.has-previews {grid-template-columns:repeat(2,minmax(0,1fr));} }

    ha-card {padding: 10px 12px 6px; color: var(--primary-text-color, #202124)}
    .days {display:grid; grid-template-columns:repeat(7,minmax(0,1fr)); gap:4px;}
    .reported-events {list-style:none;padding:0;margin:6px 0;display:grid;gap:4px;}
    .reported-event {padding:5px 8px;border:1px solid var(--divider-color,#d7dce0);border-radius:8px;font-size:12px;}
    .reported-values {display:flex;flex-wrap:wrap;gap:4px;padding:0;list-style:none;margin:4px 0;}
    .reported-values li {font-size:11px;color:var(--secondary-text-color,#626d79);padding:3px 6px;border:1px solid var(--divider-color,#d7dce0);border-radius:8px;}
    .days.observation-single-day,.days.observation-single-day.has-previews {grid-template-columns:1fr;}
    .observation-badge {font-size:12px;font-weight:600;margin:0 0 4px;color:var(--secondary-text-color,#626d79);}
    .scope-label {font-size:11px;color:var(--secondary-text-color,#626d79);margin:0 0 4px;}
    .days.scope-days,.days.scope-days.has-previews {grid-template-columns:repeat(3,minmax(0,1fr));}
    .scope-review {overflow-wrap:anywhere;}
    .scope-review .review-scope {border:1px solid var(--divider-color,#d7dce0);border-radius:8px;background:transparent;color:inherit;font:inherit;padding:5px 8px;cursor:pointer;}
    .day-tile {display:grid;min-width:0;border:1px solid var(--divider-color,#d7dce0);border-radius:8px;}
    .day-tile.active-day {border-color:var(--primary-color,#03a9f4);background:color-mix(in srgb,var(--primary-color,#03a9f4) 15%,transparent);}
    .day-tile.copy-source {border:2px solid var(--primary-color,#03a9f4);}
    .day-tile.copy-target-selected {border-color:var(--primary-color,#03a9f4);background:color-mix(in srgb,var(--primary-color,#03a9f4) 8%,transparent);}
    .day-chip {width:100%;display:grid;place-items:center;gap:3px;box-sizing:border-box;border:0;border-radius:7px;background:transparent;color:inherit;padding:7px 2px;min-height:35px;min-width:0;font:inherit;font-size:12px;cursor:pointer;}
    .day-chip[aria-pressed=true] {font-weight:600;}
    .day-source-tag {font-size:8px;color:var(--primary-color,#03a9f4);font-weight:600;}
    .day-target-check {display:grid;place-items:center;box-sizing:border-box;width:14px;height:14px;border:1px solid var(--secondary-text-color,#626d79);border-radius:4px;font-size:11px;line-height:1;}
    .copy-target-selected .day-target-check {color:var(--text-primary-color,#fff);background:var(--primary-color,#03a9f4);border-color:var(--primary-color,#03a9f4);}
    .day-badge {font-size:10px;margin-left:2px;color:var(--primary-color,#03a9f4);}
    .day-chip[data-status=error] .day-badge {color:var(--error-color,#b00020);}
    .copy-review {border:1px solid var(--divider-color,#d7dce0);background:color-mix(in srgb,var(--primary-color,#03a9f4) 4%,transparent);padding:7px;border-radius:8px;margin-top:5px;font-size:11px;line-height:1.35;}
    .copy-review p {margin:5px 0;color:var(--secondary-text-color,#626d79);}
    .copy-source-label {color:var(--primary-text-color,#202124);font-size:11px;}
    .copy-summary {overflow-wrap:anywhere;}
    .copy-review .quick-selection {margin:5px 0;}
    .copy-actions {display:flex;justify-content:flex-end;gap:5px;}
    .copy-actions button {border:1px solid var(--primary-color,#03a9f4);border-radius:7px;background:var(--primary-color,#03a9f4);color:var(--text-primary-color,#fff);padding:5px 8px;font:inherit;font-weight:600;cursor:pointer;}
    .copy-review .feedback[role=alert] {color:var(--error-color,#b00020);}
    .copy-conflict {border:1px solid var(--divider-color,#d7dce0);border-radius:8px;margin-top:6px;padding:6px;color:var(--error-color,#b00020);font-size:11px;}
    .copy-conflict p {margin:0 0 5px;}
    .copy-conflict .copy-actions {flex-wrap:wrap;}
    .copy-conflict .discard-copy-draft {background:transparent;color:inherit;border-color:var(--divider-color,#d7dce0);}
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
    .current-time-marker {stroke:var(--secondary-text-color,#546470);stroke-opacity:.48;stroke-width:1.05;stroke-linecap:round;vector-effect:non-scaling-stroke;pointer-events:none;}
    .now-triangle {fill:var(--secondary-text-color,#546470);pointer-events:none;}
    .selection-hatch,.hatch-line,.now-overlay {pointer-events:none;}
    .interval-controls {display:flex;flex-wrap:wrap;gap:4px;}
    .boundary-guide {stroke:var(--primary-color,#03a9f4);stroke-width:1;stroke-dasharray:3 3;opacity:.5;pointer-events:none;}
    .boundary-handle,.boundary-hit {cursor:ew-resize;touch-action:none;}
    .temperature-handle,.temperature-hit {cursor:ns-resize;touch-action:none;}
    .handle-hit {fill:transparent;}
    .handle-dot {fill:var(--card-background-color,#fff);stroke:var(--primary-color,#03a9f4);stroke-width:1.6;}
    .strong .handle-dot {stroke-width:2.35;fill:color-mix(in srgb,var(--primary-color,#03a9f4) 6%,var(--card-background-color,#fff));}
    .interval-editor {margin-top:7px;border:1px solid var(--divider-color,#d7dce0);background:color-mix(in srgb,var(--primary-color,#03a9f4) 3%,transparent);border-radius:9px;padding:8px;}
    .segment-actions {display:flex;justify-content:flex-end;align-items:center;flex-wrap:wrap;gap:5px;margin-top:6px;}
    .segment-actions button {border:1px solid var(--divider-color,#d7dce0);border-radius:8px;background:transparent;color:inherit;font:inherit;font-size:12px;padding:5px 8px;cursor:pointer;}
    .interval-edit, .actions button {border:1px solid var(--divider-color,#d7dce0);border-radius:8px;background:transparent;color:inherit;font:inherit;font-size:12px;padding:6px 8px;cursor:pointer;}
    .interval-edit[aria-pressed=true] {border-color:var(--primary-color,#03a9f4);font-weight:600;background:color-mix(in srgb,var(--primary-color,#03a9f4) 15%,transparent);}
    .precision {display:flex;flex-wrap:wrap;gap:8px;}
    .precision label {flex:1;min-width:100px;font-size:12px;display:grid;gap:3px;color:var(--secondary-text-color,#626d79);}
    .precision input {width:100%;min-width:0;box-sizing:border-box;font:inherit;color:var(--primary-text-color,#202124);background:var(--card-background-color,#fff);border:1px solid var(--divider-color,#d7dce0);border-radius:6px;padding:6px;}
    .actions {display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:8px;border-top:1px solid var(--divider-color,#d7dce0);padding-top:7px;}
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
  registry.customCards.push({type:"thermostat-schedule-card",name:"Native Heating Schedule",description:"View and edit your thermostat's native weekly schedule",preview:false});
}
