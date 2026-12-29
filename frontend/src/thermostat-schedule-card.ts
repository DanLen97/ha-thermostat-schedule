import { css, html, LitElement, nothing, svg } from "lit";
import { moveBoundary, setTemperature, insertSegment, deleteSegment } from "./segment-editing";

const DAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"] as const;
type Day = typeof DAYS[number];
type Attributes = Record<string, unknown>;
interface EntityState { state: string; attributes: Attributes }
interface HomeAssistant { language?: string; config?: { time_zone?: string }; states: Record<string, EntityState>; callService?(domain: string, service: string, data: Record<string, unknown>): Promise<unknown> }
interface CardConfig { entity: string; type?: string }
interface Segment { start_minute: number; temperature: number }
interface Capabilities { min_temperature: number; max_temperature: number; max_segments: number; temperature_step?: number; time_step?: number }
interface DraftField { time: string; temperature: string }
interface Draft { day: Day; baseline: Segment[]; fields: DraftField[]; selected: number; requestId?: string; phase: "draft" | "pending" | "error"; error?: string }
interface SaveOperation { request_id: string; day: Day; status: "pending" | "confirmed" | "error"; error?: string; evidence?: string }
type DragKind = "boundary" | "temperature";
interface DragContext {
  kind: DragKind; pointerId: number; index: number; day: Day; base: Segment[];
  reported: Segment[]; limits: Capabilities; startX: number; startY: number;
  pixelsPerMinute: number; pixelsPerDegree: number;
  previousDraft?: Draft; previousConfirmation?: {day: Day; plan: Segment[]; evidence?: string};
  low: number; high: number; graph: SVGSVGElement; moved: boolean;
}
const SAVE_TIMEOUT_MS = 45000;
function samePlan(a: Segment[] | undefined, b: Segment[] | undefined) {
  if (!a || !b) return false;
  // Consecutive equal-temperature segments describe the same native plan.
  // Ignore only those redundant boundaries; preserve every exact native value.
  const normalize = (plan: Segment[]) => plan.filter((s,i) => i === 0 || s.temperature !== plan[i-1].temperature);
  const left = normalize(a), right = normalize(b);
  return left.length === right.length && left.every((s,i) => s.start_minute === right[i].start_minute && s.temperature === right[i].temperature);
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
function currentDay(hass?: HomeAssistant): Day {
  try {
    const weekday = new Intl.DateTimeFormat("en-US", { weekday: "long", timeZone: hass?.config?.time_zone }).format(new Date()).toLowerCase();
    if (DAYS.includes(weekday as Day)) return weekday as Day;
  } catch { /* fall back to browser time zone */ }
  return DAYS[(new Date().getDay()+6)%7];
}
function label(day: Day, locale: string, weekday: "short" | "long") {
  return new Intl.DateTimeFormat(locale, {weekday, timeZone:"UTC"}).format(new Date(Date.UTC(2024,0,DAYS.indexOf(day)+1)));
}
function minuteLabel(minute: number) {
  return String(Math.floor(minute / 60)).padStart(2, "0") + ":" + String(minute % 60).padStart(2,"0");
}
function candidateEntities(hass?: HomeAssistant): string[] {
  return Object.entries(hass?.states ?? {}).filter(([id, state]) => id.startsWith("sensor.")
      && capabilities(state.attributes.capabilities)
      && (state.attributes.thermostat_schedule === true || Object.hasOwn(state.attributes,"week_schedule") || state.attributes.model === "SONOFF TRVZB"))
    .map(([id]) => id).sort();
}

export class ThermostatScheduleCard extends LitElement {
  static properties = { hass:{attribute:false}, _config:{state:true}, _selectedDay:{state:true}, _draft:{state:true}, _confirmed:{state:true} };
  declare hass?: HomeAssistant;
  private declare _config?: CardConfig;
  private declare _selectedDay?: Day;
  private declare _draft?: Draft;
  private declare _confirmed?: {day: Day; plan: Segment[]; evidence?: string};
  private watchdog?: ReturnType<typeof setTimeout>;
  private drag?: DragContext;
  private clearWatchdog() {
    if (this.watchdog !== undefined) clearTimeout(this.watchdog);
    this.watchdog = undefined;
  }
  protected willUpdate() {
    if (this.drag) {
      const state = this._config && this.hass?.states[this._config.entity];
      const week = state && state.attributes.week_schedule;
      const limits = capabilities(state && state.attributes.capabilities);
      const reported = isRecord(week) ? readPlan(week[this.drag.day], limits) : undefined;
      // The SVG can disappear before pointerup/lostpointercapture is delivered.
      // Abort the local gesture before rendering an unknown or unavailable plan.
      if (!this.canMutate(this.drag.day) || !reported || !limits?.time_step || !limits.temperature_step
          || !samePlan(reported,this.drag.reported)) this.finishDrag(undefined,true);
    }
    const draft = this._draft;
    if (!draft?.requestId || draft.phase !== "pending") return;
    const operation = saveOperation(this._config && this.hass?.states[this._config.entity]?.attributes.save_operation);
    if (operation?.request_id !== draft.requestId || operation.day !== draft.day) return;
    if (operation.status === "confirmed") {
      const state = this._config && this.hass?.states[this._config.entity];
      const week = state && state.attributes.week_schedule;
      const reported = state && isRecord(week) ? readPlan(week[draft.day], capabilities(state.attributes.capabilities)) : undefined;
      if (!reported || !samePlan(reported,draftPlan(draft))) return;
      this.clearWatchdog();
      this._confirmed = {day: draft.day, plan:reported, evidence: operation.evidence};
      this._draft = undefined;
    } else if (operation.status === "error") this.fail(draft.requestId, operation.error ?? "Save failed");
  }
  disconnectedCallback() {
    if (this.drag) this.finishDrag(undefined,true);
    super.disconnectedCallback();
  }
  private fail(requestId: string, error: string) {
    if (this._draft?.requestId !== requestId || this._draft.phase !== "pending") return;
    this.clearWatchdog();
    this._draft = {...this._draft, phase: "error", error};
  }
  private chooseDay(day: Day) {
    if (this.drag) this.finishDrag(undefined, true);
    this._selectedDay = day;
  }
  private edit(day: Day, plan: Segment[], index: number) {
    if (this._draft && (this._draft.day !== day || this._draft.phase === "pending")) return;
    this._draft = this._draft
      ? {...this._draft, selected:index}
      : {day, baseline:plan.map(s=>({...s})), fields:plan.map(s=>({time:minuteLabel(s.start_minute),temperature:String(s.temperature)})), selected:index, phase:"draft"};
    this._confirmed = undefined;
  }
  private canMutate(day: Day) {
    const state = this._config && this.hass?.states[this._config.entity];
    return !!state && state.state !== "unavailable" && !!this.hass?.callService
      && day === (this._selectedDay ?? currentDay(this.hass))
      && (!this._draft || (this._draft.day === day && this._draft.phase !== "pending"))
      && saveOperation(state.attributes.save_operation)?.status !== "pending";
  }
  private replaceDraftPlan(day: Day, reported: Segment[], plan: Segment[], selected: number) {
    if (!this.canMutate(day)) return;
    this.edit(day, reported, selected);
    const draft = this._draft;
    if (!draft) return;
    this._draft = {...draft, fields:plan.map(segment=>({time:minuteLabel(segment.start_minute),temperature:String(segment.temperature)})), selected};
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
      previousDraft:this._draft, previousConfirmation:this._confirmed, low, high, graph, moved:false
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
    if (cancel && this._draft?.phase !== "pending") {
      this._draft = drag.previousDraft;
      this._confirmed = drag.previousConfirmation;
    }
    try { if (drag.graph.hasPointerCapture?.(drag.pointerId)) drag.graph.releasePointerCapture(drag.pointerId); } catch { /* already released */ }
    this.requestUpdate();
  }
  private changeField(field: keyof DraftField, value: string) {
    const draft = this._draft;
    if (!draft || draft.phase === "pending" || this.drag) return;
    this._draft = {...draft, fields:draft.fields.map((s,i)=>i === draft.selected ? {...s,[field]:value} : s)};
  }
  private discard() {
    if (this._draft?.phase === "pending") return;
    if (this.drag) this.finishDrag();
    this.clearWatchdog();
    this._draft = undefined;
    this._confirmed = undefined;
  }
  private async save() {
    const draft = this._draft;
    const entity_id = this._config?.entity;
    const state = entity_id ? this.hass?.states[entity_id] : undefined;
    const limits = capabilities(state?.attributes.capabilities);
    const week = state?.attributes.week_schedule;
    const reported = draft && isRecord(week) ? readPlan(week[draft.day], limits) : undefined;
    const plan = draft && draftPlan(draft);
    if (this.drag || !draft || !entity_id || !state || state.state === "unavailable" || !this.hass?.callService
      || draft.day !== (this._selectedDay ?? currentDay(this.hass)) || draft.phase === "pending"
      || !writeEligible(state.attributes,draft.day) || saveOperation(state.attributes.save_operation)?.status === "pending"
      || !plan || !isValidDraft(draft, limits) || samePlan(plan, draft.baseline) || !samePlan(reported, draft.baseline)) return;
    const requestId = globalThis.crypto?.randomUUID?.() ?? Date.now().toString(36) + "-" + Math.random().toString(36).slice(2);
    this._draft = {...draft, requestId, phase:"pending", error:undefined};
    this.watchdog = setTimeout(() => this.fail(requestId, this.hass?.language?.startsWith("de") ? "Keine Bestätigung erhalten. Zeitplan überprüfen." : "No confirmation received. Check the reported schedule."), SAVE_TIMEOUT_MS);
    try {
      await this.hass.callService("thermostat_schedule", "save_day", {entity_id, day:draft.day, expected:draft.baseline, segments:plan, request_id:requestId});
      // Service acceptance is not evidence that the thermostat applied its schedule.
    } catch (error) {
      this.fail(requestId, error instanceof Error ? error.message : String(error));
    }
  }

  static getConfigElement() { return document.createElement("thermostat-schedule-card-editor"); }
  static getStubConfig(hass?: HomeAssistant, _entities?: string[], _fallback?: string[]): CardConfig {
    return {entity:candidateEntities(hass)[0] ?? ""};
  }
  setConfig(config: CardConfig) {
    if (!config || typeof config.entity !== "string" || !config.entity.startsWith("sensor.") || config.entity.length === 7)
      throw new Error("A thermostat schedule sensor entity is required");
    if (config.entity !== this._config?.entity) {
      if (this.drag) this.finishDrag();
      this._selectedDay = undefined;
      this.clearWatchdog();
      this._draft = undefined;
      this._confirmed = undefined;
    }
    this._config = {...config};
  }
  getCardSize() { return 3; }
  getGridOptions() { return {columns:12, rows:"auto", min_columns:6}; }

  protected render() {
    const locale = this.hass?.language || "en";
    const german = locale.startsWith("de");
    const chosen = this._selectedDay ?? currentDay(this.hass);
    const state = this._config ? this.hass?.states[this._config.entity] : undefined;
    const unavailable = !state || state.state === "unavailable";
    const week = state?.attributes.week_schedule;
    const limits = capabilities(state?.attributes.capabilities);
    const days = Object.fromEntries(DAYS.map(day => [day, !unavailable && isRecord(week) ? readPlan(week[day], limits) : undefined])) as Record<Day, Segment[] | undefined>;
    const reported = days[chosen];
    const draft = this._draft;
    const active = draft?.day === chosen ? draft : undefined;
    const proposed = active && draftPlan(active);
    const plan = reported ? (active && readPlan(proposed, limits) || reported) : undefined;
    const operation = saveOperation(state?.attributes.save_operation);
    const busy = draft?.phase === "pending" || operation?.status === "pending";
    const conflict = !!active && !!reported && !samePlan(reported, active.baseline) && active.phase !== "pending";
    const valid = !!active && isValidDraft(active, limits);
    const changed = !!active && !samePlan(proposed, active.baseline);
    const canEdit = !!reported && !busy && (!draft || !!active) && !!limits?.time_step && !!limits.temperature_step && !!this.hass?.callService;
    const editablePlan = active ? readPlan(proposed,limits) : reported;
    const selected = Math.min(active?.selected ?? 0,(editablePlan?.length ?? 1)-1);
    const canManipulate = canEdit && !!editablePlan && !!limits;
    const added = canManipulate && !this.drag ? insertSegment(editablePlan!,selected,limits!) : undefined;
    const removed = canManipulate && !this.drag ? deleteSegment(editablePlan!,selected,limits!) : undefined;
    const eligible = writeEligible(state?.attributes,chosen);
    const canSave = !this.drag && canEdit && valid && changed && !conflict && eligible;
    const confirmed = this._confirmed?.day === chosen && samePlan(reported, this._confirmed.plan);
    const text = (de:string,en:string) => german ? de : en;
    const freshness = state?.attributes.schedule_freshness;
    const cached = isRecord(freshness) && freshness[chosen] === "cached";
    return html`<ha-card>
      <div class="days" role="group" aria-label=${german ? "Wochentag auswählen" : "Choose weekday"}>
        ${DAYS.map(day => html`<button type="button" class="day-chip" aria-pressed=${String(day===chosen)}
          title=${label(day,locale,"long")} @click=${() => this.chooseDay(day)}>
          ${label(day,locale,"short")}
        </button>`)}
      </div>
      ${unavailable ? html`<p class="empty" role="status">${german ? "Nicht verfügbar" : "Unavailable"}</p>`
        : plan ? html`${this.chart(plan, days, label(chosen,locale,"long"), locale, canEdit && reported ? (index) => this.edit(chosen, reported, index) : undefined, active?.selected,
          canManipulate && reported ? (event,kind,index,low,high) => this.beginDrag(event,kind,index,chosen,editablePlan!,reported,limits!,low,high) : undefined)}${!eligible ? html`<p class="freshness" role="status">${text("Warte auf aktuellen Zeitplan","Waiting for fresh schedule")}</p>` : cached ? html`<p class="freshness" role="status">${german ? "Zwischengespeicherter Zeitplan" : "Cached schedule"}</p>` : nothing}`
        : html`<p class="empty" role="status">${german ? "Kein gemeldeter Zeitplan" : "No reported schedule"}</p>`}
      ${reported && limits && (canEdit || active) ? html`<div class="segment-actions" role="group" aria-label=${text("Intervalle verwalten","Manage intervals")}>
        <span class="segment-count">${active?.fields.length ?? reported.length} / ${limits.max_segments} ${text("Intervalle","intervals")}</span>
        <button type="button" class="add-interval" ?disabled=${!added} @click=${() => {if (added) this.replaceDraftPlan(chosen,reported,added,selected+1);}}>${text("+ Intervall","+ Interval")}</button>
        <button type="button" class="remove-interval" ?disabled=${!removed} @click=${() => {if (removed) this.replaceDraftPlan(chosen,reported,removed,Math.min(selected,removed.length-1));}}>${text("Entfernen","Remove")}</button>
      </div>` : nothing}
      ${draft && !active ? html`<p class="feedback" role="status">${text("Entwurf für", "Draft for")} ${label(draft.day,locale,"long")} <button type="button" @click=${()=>this.chooseDay(draft.day)}>${text("Öffnen","Open")}</button></p>` : nothing}
      ${active && reported ? html`<div class="precision">
        <label>${text("Startzeit","Start time")}<input type="time" step=${(limits?.time_step ?? 15)*60} .value=${active.fields[active.selected].time} ?disabled=${busy || !!this.drag || active.selected === 0} @input=${(e:Event)=>this.changeField("time",(e.target as HTMLInputElement).value)}></label>
        <label>${text("Temperatur (°C)","Temperature (°C)")}<input type="number" step=${limits?.temperature_step ?? .5} min=${limits?.min_temperature ?? 0} max=${limits?.max_temperature ?? 100} .value=${active.fields[active.selected].temperature} ?disabled=${busy || !!this.drag} @input=${(e:Event)=>this.changeField("temperature",(e.target as HTMLInputElement).value)}></label>
      </div>` : nothing}
      ${active && !valid && reported ? html`<p class="feedback" role="alert">${text("Ungültiger Zeitplan: Zeitraster, Temperaturgrenzen und Reihenfolge prüfen.","Invalid schedule: check time and temperature steps, limits and order.")}</p>` : nothing}
      ${conflict ? html`<p class="feedback" role="alert">${text("Gemeldeter Zeitplan geändert. Entwurf prüfen oder verwerfen.","Reported schedule changed. Review or discard your draft before editing again.")}</p>` : nothing}
      ${active?.error ? html`<p class="feedback" role="alert">${active.error}</p>` : nothing}
      ${reported || draft ? html`<div class="actions">
        <span class="save-status" role="status" title=${confirmed ? text("Passende MQTT-Zeitplanmeldung; die physische Übernahme lässt sich damit nicht unabhängig nachweisen.", "Matching MQTT schedule report; it does not independently prove physical application.") : ""}>
          ${active?.phase === "error" ? text("Fehler","Error") : busy ? text("Warte auf Meldung","Waiting for report") : active && changed ? text("Entwurf","Draft") : confirmed ? text("Meldung stimmt überein","Matching report confirmed") : text("Keine Änderungen","No changes")}
        </span>
        ${draft ? html`<button type="button" class="discard" ?disabled=${draft.phase === "pending"} @click=${()=>this.discard()}>${text("Verwerfen","Discard")}</button>` : nothing}
        <button type="button" class="save" ?disabled=${!canSave} @click=${()=>this.save()}>${text("Speichern","Save")}</button>
      </div>` : nothing}
    </ha-card>`;
  }

  private chart(plan: Segment[], days: Record<Day,Segment[] | undefined>, day: string, locale: string, edit?: (index: number) => void, selected?: number, dragStart?: (event: PointerEvent, kind: DragKind, index: number, low: number, high: number) => void) {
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
    return html`<div class="chart">
      <svg viewBox="0 0 400 139" role="img" aria-label=${day + (locale.startsWith("de") ? ": Temperatur-Zeitplan" : ": temperature schedule")} xmlns="http://www.w3.org/2000/svg"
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
          <rect class="fill" x=${x(segment.start_minute)} y=${y(segment.temperature)} width=${x(segment.end)-x(segment.start_minute)} height=${bottom-y(segment.temperature)}/>
          ${segment.end-segment.start_minute>=135 ? svg`<text class="temperature" x=${(x(segment.start_minute)+x(segment.end))/2} y=${y(segment.temperature)-5} text-anchor="middle">${number(segment.temperature)}°</text>` : nothing}</g>`)}
        <path class="step" d=${path}/>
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
    :host {display:block}
    ha-card {padding: 10px 12px 6px; color: var(--primary-text-color, #202124)}
    .days {display:grid; grid-template-columns:repeat(7,minmax(0,1fr)); gap:4px;}
    .day-chip {border:1px solid var(--divider-color,#d7dce0); background:transparent; color:inherit; border-radius:8px;
      padding:7px 0; min-width:0; font:inherit; font-size:12px; cursor:pointer;}
    .day-chip[aria-pressed=true] {border-color:var(--primary-color,#03a9f4); background:color-mix(in srgb,var(--primary-color,#03a9f4) 15%,transparent); font-weight:600;}
    .day-chip:focus-visible {outline:2px solid var(--primary-color,#03a9f4); outline-offset:2px;}
    .chart {margin-top:7px; position:relative;}
    svg {display:block;width:100%;height:auto;}
    svg text {font:10px system-ui, sans-serif;fill:var(--secondary-text-color,#626d79);}
    .grid {stroke:var(--divider-color,#d7dce0); stroke-width:0.7;}
    .fill {fill:var(--primary-color,#03a9f4);fill-opacity:.13;}
    .temperature {fill:var(--primary-text-color,#202124);font-weight:600;}
    .step {stroke:var(--primary-color,#03a9f4);stroke-width:2.6;stroke-linejoin:round;fill:none;}
    .empty {min-height:84px;display:grid;align-items:center;text-align:center;color:var(--secondary-text-color,#626d79);font-size:13px;margin:6px 0;}
    .freshness {color:var(--secondary-text-color,#626d79);font-size:11px;text-align:right;margin:0 0 4px;}
    .editable-segment {cursor:pointer;}
    .step {pointer-events:none;}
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
    .actions .save {border-color:var(--primary-color,#03a9f4);color:var(--primary-color,#03a9f4);font-weight:600;}
    button:disabled,input:disabled {opacity:.55;cursor:default;}
    .feedback {font-size:12px;color:var(--secondary-text-color,#626d79);margin:7px 0 0;}
    .feedback[role=alert] {color:var(--error-color,#b00020);}
    .interval-list {position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip-path:inset(50%);white-space:nowrap;}
  `;
}

class ThermostatScheduleCardEditor extends LitElement {
  static properties = { hass:{attribute:false}, _config:{state:true} };
  declare hass?: HomeAssistant;
  private declare _config?: CardConfig;
  setConfig(config: CardConfig) {this._config={...config};}
  protected render() {
    const german = this.hass?.language?.startsWith("de");
    const entities = candidateEntities(this.hass);
    const selected = this._config?.entity ?? "";
    if (selected && !entities.includes(selected)) entities.unshift(selected);
    return html`<label for="schedule-entity">${german ? "Zeitplan-Entität" : "Schedule entity"}</label>
      <select id="schedule-entity" .value=${selected} @change=${this.change}>
        <option value="">${german ? "Entität auswählen" : "Select entity"}</option>
        ${entities.map(id=>html`<option value=${id} ?selected=${id===selected}>${this.hass?.states[id]?.attributes.friendly_name ?? id} (${id})</option>`)}
      </select>`;
  }
  private change(event: Event) {
    const entity=(event.target as HTMLSelectElement).value;
    if (!entity) return;
    this._config={...this._config,entity};
    this.dispatchEvent(new CustomEvent("config-changed", {detail:{config:this._config},bubbles:true,composed:true}));
  }
  static styles=css`
    :host {display:grid;gap:8px;}
    label {font-size:14px;color:var(--secondary-text-color,#666);}
    select {padding:10px;color:var(--primary-text-color,#222);background:var(--card-background-color,#fff);border:1px solid var(--divider-color,#ccc);border-radius:4px;font:inherit;width:100%;}
  `;
}

if (!customElements.get("thermostat-schedule-card-editor")) customElements.define("thermostat-schedule-card-editor", ThermostatScheduleCardEditor);
if (!customElements.get("thermostat-schedule-card")) customElements.define("thermostat-schedule-card", ThermostatScheduleCard);
const registry = window as Window & {customCards?: {type:string;name:string;description:string;preview:boolean}[]};
registry.customCards ??= [];
if (!registry.customCards.some(card=>card.type==="thermostat-schedule-card")) {
  registry.customCards.push({type:"thermostat-schedule-card",name:"Thermostat Schedule",description:"View and edit your thermostat's native weekly schedule",preview:false});
}
