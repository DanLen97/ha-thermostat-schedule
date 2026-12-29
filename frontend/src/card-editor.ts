import { css, html, LitElement } from "lit";

/** The native card editor and card share this persisted configuration contract. */
export interface CardConfig {
  entity: string;
  type?: string;
  show_title?: boolean;
  show_model?: boolean;
  show_legend?: boolean;
  show_quick_selection?: boolean;
  show_day_preview?: boolean;
  [key: string]: unknown;
}
export interface CardEditorHass {
  language?: string;
  states: Record<string,{state:string;attributes:Record<string,unknown>}>;
}
export const DISPLAY_OPTIONS = [
  {key:"show_title", en:"Show card title", de:"Kartentitel anzeigen"},
  {key:"show_model", en:"Show device model", de:"Gerätemodell anzeigen"},
  {key:"show_legend", en:"Show legend", de:"Legende anzeigen"},
  {key:"show_quick_selection", en:"Show quick selection (Mon–Fri, Sat–Sun, All)", de:"Schnellauswahl anzeigen (Mo–Fr, Sa–So, Alle)"},
  {key:"show_day_preview", en:"Show day graph previews", de:"Tagesgraphen in Wochentagen anzeigen"}
] as const;
export type DisplayOption = typeof DISPLAY_OPTIONS[number]["key"];

/** Missing or non-boolean settings never introduce additional visual elements. */
export function displayOptions(config?: CardConfig): Record<DisplayOption,boolean> {
  return Object.fromEntries(DISPLAY_OPTIONS.map(({key})=>[key,config?.[key]===true])) as Record<DisplayOption,boolean>;
}

function validCapabilities(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const {min_temperature,max_temperature,max_segments}=value as Record<string,unknown>;
  return typeof min_temperature === "number" && Number.isFinite(min_temperature)
    && typeof max_temperature === "number" && Number.isFinite(max_temperature)
    && max_temperature >= min_temperature && typeof max_segments === "number"
    && Number.isInteger(max_segments) && max_segments >= 1;
}

/** Marker-based discovery supports future adapters, while retaining older SONOFF sensors. */
export function candidateScheduleEntities(hass?: CardEditorHass): string[] {
  return Object.entries(hass?.states ?? {}).filter(([id,{attributes}])=>id.startsWith("sensor.")
    && validCapabilities(attributes.capabilities)
    && (attributes.thermostat_schedule === true || Object.hasOwn(attributes,"week_schedule") || attributes.model === "SONOFF TRVZB"))
    .map(([id])=>id).sort();
}

export class ThermostatScheduleCardEditor extends LitElement {
  static properties = { hass:{attribute:false}, _config:{state:true} };
  declare hass?: CardEditorHass;
  private declare _config?: CardConfig;

  setConfig(config: CardConfig) {
    this._config = {...config};
  }

  protected render() {
    const german = this.hass?.language?.startsWith("de");
    const selected = this._config?.entity ?? "";
    const entities = candidateScheduleEntities(this.hass);
    // Keep an existing config visible when a device is offline, removed, or not yet initialized.
    if (selected && !entities.includes(selected)) entities.unshift(selected);
    const options = displayOptions(this._config);
    return html`
      <label class="entity-label" for="schedule-entity">${german ? "Zeitplan-Entität" : "Schedule entity"}</label>
      <select id="schedule-entity" .value=${selected} @change=${this.changeEntity}>
        <option value="" ?selected=${!selected}>${german ? "Entität auswählen" : "Select entity"}</option>
        ${entities.map(id=>html`<option value=${id} ?selected=${id===selected}>${this.hass?.states[id]?.attributes.friendly_name ?? id} (${id})</option>`)}
      </select>
      <div class="options" role="group" aria-label=${german ? "Anzeigeoptionen" : "Display options"}>
        ${DISPLAY_OPTIONS.map(({key,en,de})=>html`<label class="option">
          <span>${german ? de : en}</span>
          <input type="checkbox" role="switch" name=${key} .checked=${options[key]} @change=${(event:Event)=>this.changeOption(key,event)}>
        </label>`)}
      </div>
    `;
  }

  private changeEntity(event: Event) {
    const entity=(event.target as HTMLSelectElement).value;
    if (!entity || entity === this._config?.entity) return;
    this.emitConfig({entity});
  }

  private changeOption(key: DisplayOption, event: Event) {
    const checked=(event.target as HTMLInputElement).checked;
    if (checked === (this._config?.[key]===true)) return;
    this.emitConfig({[key]:checked});
  }

  private emitConfig(patch: Partial<CardConfig>) {
    const config={entity:"",...this._config,...patch};
    this._config=config;
    this.dispatchEvent(new CustomEvent("config-changed", {detail:{config:{...config}},bubbles:true,composed:true}));
  }

  static styles = css`
    :host {display:grid;gap:8px;color:var(--primary-text-color,#202124);}
    .entity-label {font-size:14px;color:var(--secondary-text-color,#626d79);}
    select {
      width:100%;padding:10px;border:1px solid var(--divider-color,#d7dce0);border-radius:4px;
      color:inherit;background:var(--card-background-color,#fff);font:inherit;
    }
    .options {display:grid;gap:0;margin-top:8px;}
    .option {
      display:flex;align-items:center;justify-content:space-between;gap:12px;
      min-height:44px;font-size:14px;cursor:pointer;
    }
    input[role=switch] {
      appearance:none;box-sizing:border-box;flex:none;width:36px;height:20px;margin:0 4px;
      border:1px solid var(--divider-color,#8b949e);border-radius:20px;
      background:var(--switch-unchecked-track-color,#a0a6ad);
      cursor:pointer;position:relative;
    }
    input[role=switch]::after {
      content:"";position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:50%;
      background:var(--switch-unchecked-button-color,#fff);
    }
    input[role=switch]:checked {
      border-color:var(--switch-checked-track-color,var(--primary-color,#03a9f4));
      background:var(--switch-checked-track-color,var(--primary-color,#03a9f4));
    }
    input[role=switch]:checked::after {left:18px;background:var(--switch-checked-button-color,#fff);}
    input:focus-visible,select:focus-visible {outline:2px solid var(--primary-color,#03a9f4);outline-offset:3px;}
    @media (forced-colors:active) {
      input[role=switch] {appearance:auto;}
      input[role=switch]::after {display:none;}
    }
  `;
}
