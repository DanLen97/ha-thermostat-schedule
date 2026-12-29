import { css, html, LitElement, nothing, svg } from "lit";

const DAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"] as const;
type Day = typeof DAYS[number];
type Attributes = Record<string, unknown>;
interface EntityState { state: string; attributes: Attributes }
interface HomeAssistant { language?: string; config?: { time_zone?: string }; states: Record<string, EntityState> }
interface CardConfig { entity: string; type?: string }
interface Segment { start_minute: number; temperature: number }
interface Capabilities { min_temperature: number; max_temperature: number; max_segments: number }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function capabilities(value: unknown): Capabilities | undefined {
  if (!isRecord(value)) return undefined;
  const {min_temperature, max_temperature, max_segments} = value;
  if (typeof min_temperature !== "number" || !Number.isFinite(min_temperature)
    || typeof max_temperature !== "number" || !Number.isFinite(max_temperature)
    || max_temperature < min_temperature || typeof max_segments !== "number"
    || !Number.isInteger(max_segments) || max_segments < 1) return undefined;
  return { min_temperature, max_temperature, max_segments };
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
      && (Object.hasOwn(state.attributes,"week_schedule") || state.attributes.model === "SONOFF TRVZB"))
    .map(([id]) => id).sort();
}

export class ThermostatScheduleCard extends LitElement {
  static properties = { hass:{attribute:false}, _config:{state:true}, _selectedDay:{state:true} };
  declare hass?: HomeAssistant;
  private declare _config?: CardConfig;
  private declare _selectedDay?: Day;

  static getConfigElement() { return document.createElement("thermostat-schedule-card-editor"); }
  static getStubConfig(hass?: HomeAssistant, _entities?: string[], _fallback?: string[]): CardConfig {
    return {entity:candidateEntities(hass)[0] ?? ""};
  }
  setConfig(config: CardConfig) {
    if (!config || typeof config.entity !== "string" || !config.entity.startsWith("sensor.") || config.entity.length === 7)
      throw new Error("A thermostat schedule sensor entity is required");
    if (config.entity !== this._config?.entity) this._selectedDay = undefined;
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
    const plan = days[chosen];
    const freshness = state?.attributes.schedule_freshness;
    const cached = isRecord(freshness) && freshness[chosen] === "cached";
    return html`<ha-card>
      <div class="days" role="group" aria-label=${german ? "Wochentag auswählen" : "Choose weekday"}>
        ${DAYS.map(day => html`<button type="button" class="day-chip" aria-pressed=${String(day===chosen)}
          title=${label(day,locale,"long")} @click=${() => {this._selectedDay = day;}}>
          ${label(day,locale,"short")}
        </button>`)}
      </div>
      ${unavailable ? html`<p class="empty" role="status">${german ? "Nicht verfügbar" : "Unavailable"}</p>`
        : plan ? html`${this.chart(plan, days, label(chosen,locale,"long"), locale)}${cached ? html`<p class="freshness" role="status">${german ? "Zwischengespeicherter Zeitplan" : "Cached schedule"}</p>` : nothing}`
        : html`<p class="empty" role="status">${german ? "Kein gemeldeter Zeitplan" : "No reported schedule"}</p>`}
    </ha-card>`;
  }

  private chart(plan: Segment[], days: Record<Day,Segment[] | undefined>, day: string, locale: string) {
    const values = Object.values(days).flatMap(segments => segments?.map(segment => segment.temperature) ?? []);
    const low = Math.floor(Math.min(...values))-1;
    const high = Math.ceil(Math.max(...values))+1;
    const left=34, right=392, top=10, bottom=110;
    const x=(minute:number)=>left+minute/1440*(right-left);
    const y=(temp:number)=>bottom-(temp-low)/(high-low)*(bottom-top);
    const number=(temp:number)=>new Intl.NumberFormat(locale,{maximumFractionDigits:4}).format(temp);
    const middle=(low+high)/2;
    const temps=[low,middle,high];
    const intervals=plan.map((segment,index)=>({...segment,end:plan[index+1]?.start_minute ?? 1440}));
    const path = intervals.map((segment,index)=>`${index === 0 ? "M"+x(0)+" "+y(segment.temperature) : "V"+y(segment.temperature)} H${x(segment.end)}`).join(" ");
    return html`<div class="chart">
      <svg viewBox="0 0 400 139" role="img" aria-label=${day + (locale.startsWith("de") ? ": Temperatur-Zeitplan" : ": temperature schedule")} xmlns="http://www.w3.org/2000/svg">
        ${temps.map(temp => svg`<g><line class="grid" x1=${left} x2=${right} y1=${y(temp)} y2=${y(temp)}/>
          <text x="29" y=${y(temp)+3} text-anchor="end">${number(temp)}°</text></g>`)}
        ${[0,360,720,1080,1440].map(minute=>svg`<g><line class="grid" x1=${x(minute)} x2=${x(minute)} y1=${top} y2=${bottom}/>
          <text x=${x(minute)} y="128" text-anchor=${minute===0?"start":minute===1440?"end":"middle"}>${minuteLabel(minute)}</text></g>`)}
        ${intervals.map(segment=>svg`<g><title>${minuteLabel(segment.start_minute)}–${minuteLabel(segment.end)} · ${number(segment.temperature)} °C</title>
          <rect class="fill" x=${x(segment.start_minute)} y=${y(segment.temperature)} width=${x(segment.end)-x(segment.start_minute)} height=${bottom-y(segment.temperature)}/>
          ${segment.end-segment.start_minute>=135 ? svg`<text class="temperature" x=${(x(segment.start_minute)+x(segment.end))/2} y=${y(segment.temperature)-5} text-anchor="middle">${number(segment.temperature)}°</text>` : nothing}</g>`)}
        <path class="step" d=${path}/>
      </svg>
      <ul class="interval-list">${intervals.map(segment=>html`<li>${minuteLabel(segment.start_minute)}–${minuteLabel(segment.end)}: ${number(segment.temperature)} °C</li>`)}</ul>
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
  registry.customCards.push({type:"thermostat-schedule-card",name:"Thermostat Schedule",description:"View your thermostat's reported native weekly schedule",preview:false});
}
