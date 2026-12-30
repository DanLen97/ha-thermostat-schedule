/*
 * Inventory only: not a compatibility detector or device adapter.
 * Reproduce the official generated catalogue plus recursive prepared exposes,
 * note-only hints and model-specific converter keys/functions at fixed pins.
 * Run npm ci --ignore-scripts in this directory (Node 22+).
 * node inventory.cjs --cache <scratch> --out ../../docs/research
 */
"use strict";
const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const {prepareDefinition} = require("zigbee-herdsman-converters");
const rawDefinitions = require("zigbee-herdsman-converters/devices/index").default;
const DOC = "df4e470e8babfbbcc87d506cc8a65b27fc1596f6";
const CONVERTER = "1bd479101c885596a92fd93f813dc59cbccf8585";
const VERSION = "26.139.0";
const docRoot = "https://raw.githubusercontent.com/Koenkk/zigbee2mqtt.io/" + DOC;
const sourceRoot = "https://raw.githubusercontent.com/Koenkk/zigbee-herdsman-converters/" + CONVERTER;
const docsLink = "https://github.com/Koenkk/zigbee2mqtt.io/blob/" + DOC + "/";
const sourceLink = "https://github.com/Koenkk/zigbee-herdsman-converters/blob/" + CONVERTER + "/";
const args = Object.fromEntries(process.argv.slice(2).reduce((a,v,i,arr) => i % 2 ? a : [...a,[v,arr[i+1]]], []));
const cache = path.resolve(args["--cache"] || ".inventory-cache");
const out = path.resolve(args["--out"] || "../../docs/research");
const sha256 = s => crypto.createHash("sha256").update(s).digest("hex");
const alphabetical = (a,b) => a < b ? -1 : a > b ? 1 : 0;
const sorted = a => [...new Set(a)].sort(alphabetical);
const weekdays = ["monday","tuesday","wednesday","thursday","friday","saturday","sunday"];
const day = /(?:^|_)(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|weekday|weekend|workday|workdays|holidays?)(?:_|$)/i;
const signal = /schedule|schedul(e|ing)|program(?:m?ing)?|(?:week|work|holi)days?|transition|(?:^|_)(?:mon|tue|wed|thu|fri|sat|sun)(?:_|$)/i;
const concrete = /^(?:programming_mode[12])$|(?:^|_)(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)(?:_|$)|(?:schedule|program)(?:_?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|weekdays?|weekends?|workdays?|holidays?|[0-9]+|text|settings|periods?|times?|days?|mode[0-9]+))(?:_|$)|^(?:schedule|weekly_schedule|week_schedule|program|week_program|week_program_schedule|workdays_schedule|holidays_schedule|schedule_text)$|(?:weekday|weekend)_\d+_(?:hour|minute|temp)|(?:^|_)(?:weekday|weekend|workday|holiday)_schedule/i;
const flags = /(?:^|_)(?:schedule_(?:mode|type(?:_used)?|active_group|group_to_edit|enabled|enable|snooze)|program(?:ming|_operation)?_mode|programming_operation_mode|clear_weekly_schedule|occupied_heating_setpoint_scheduled|holiday_(?:temperature|temp_set|days|time|start_stop|mode))(?:_|$)/i;
const noteSignal = /\b(?:weekly\s+schedule|week(?:day|end)\s+(?:program|schedule)|(?:work|holi)day\s+(?:schedule|program)|(?:set|write|configure|edit|read|publish|program)\w*\s+(?:a |the )?(?:weekly |week )?schedule|schedule\s+(?:setting|configuration|format|payload)|(?:program|schedule)[ _](?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|mode\d)|weekday_\d+_(?:hour|minute|temp)|weekly_schedule|programming_mode[12])\b/gi;
const sourceSignal = /(?:weekly[_ ]?schedule|schedule(?:_|[A-Z])(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|weekday|weekend|workday|holiday|data|day|text|settings)|thermostatSchedule|programming_mode[12]|weekday_\d+_(?:hour|minute|temp)|workdays_schedule|holidays_schedule|week_program)/gi;
const normalizeModel = model => model.replace(/[/| :]/g,"_");

async function get(rel, url, candidateLocal) {
  const dst=path.join(cache,rel);
  try {return await fs.readFile(dst,"utf8");} catch(e){if(e.code!=="ENOENT") throw e;}
  if(candidateLocal) {
    try {const data=await fs.readFile(candidateLocal,"utf8");await fs.mkdir(path.dirname(dst),{recursive:true});await fs.writeFile(dst,data);return data;} catch(e) {if(e.code!=="ENOENT") throw e;}
  }
  let failure;
  for(let i=0;i<3;i++){
    try {const r=await fetch(url,{signal:AbortSignal.timeout(30000)});
      if(!r.ok) throw Error(r.status+" "+url);
      const data=await r.text();await fs.mkdir(path.dirname(dst),{recursive:true});await fs.writeFile(dst,data);return data;
    } catch(e){failure=e;}
  }
  throw failure;
}
function access(n) { return Number.isInteger(n) ? {mask:n,state:!!(n&1),set:!!(n&2),get:!!(n&4)} : null; }
function cleanFingerprint(fp) {
  // Upstream fingerprints only, never actual device/network addresses.
  return sorted((fp || []).map(x => JSON.stringify(Object.fromEntries(Object.entries(x).sort(([a],[b])=>alphabetical(a,b)))))).map(x=>JSON.parse(x));
}
function propEvidence(exposes) {
  const found=[];
  function walk(x, parents=[]){
    if(!x || typeof x!=="object") return;
    const field=x.property||x.name||x.type||"?";
    const p=[...parents,field];
    if(signal.test(field)||day.test(field)||p.slice(0,-1).some(y=>concrete.test(y))) {
      const row={path:p.join("."),name:x.name||null,property:x.property||null,type:x.type||null,access:access(x.access)};
      for(const k of ["unit","value_min","value_max","value_step","length_min","length_max"]) if(x[k]!==undefined) row[k]=x[k];
      if(Array.isArray(x.values)&&x.values.length<=20) row.values=x.values;
      found.push(row);
    }
    for(const child of x.features||[]) walk(child,p);
    if(x.item_type) walk(x.item_type,[...p,"[]"]);
  }
  for(const x of exposes) walk(x);
  return found.sort((a,b)=>alphabetical(a.path,b.path));
}
function functionHints(f) {
  const terms=[];
  for(const k of ["convert","convertSet","convertGet"]) if(typeof f?.[k]==="function") {
    const matches=String(f[k]).match(sourceSignal)||[];
    terms.push(...matches.map(x=>x.toLowerCase()));
  }
  return sorted(terms);
}
function getConverterEvidence(def) {
  const setter=[];
  for(const c of def.toZigbee||[]){
    const keys=(c.key||[]).filter(k=>signal.test(k)||day.test(k));
    const hints=functionHints(c);
    if(keys.length||hints.length) setter.push({keys:sorted(keys),convert_set:typeof c.convertSet==="function",convert_get:typeof c.convertGet==="function",hints});
  }
  const reporter=[];
  for(const c of def.fromZigbee||[]){
    const hints=functionHints(c);
    const types=Array.isArray(c.type)?c.type:[c.type];
    const messages=types.filter(t=>typeof t==="string"&&signal.test(t));
    if(hints.length||messages.length) reporter.push({cluster:c.cluster||null,types:messages.length?messages:types,hints});
  }
  const datapoints=(def.meta?.tuyaDatapoints||[]).filter(x=>typeof x[1]==="string"&&(signal.test(x[1])||day.test(x[1]))).map(x=>({dp:x[0],property:x[1],hints:sorted([...(String(x[2]?.from||"").match(sourceSignal)||[]),...(String(x[2]?.to||"").match(sourceSignal)||[])])}));
  return {setter,reporter,tuya_datapoints:datapoints};
}
function nearbySourceHints(lines,modelLines) {
  // Supplemental lexical scan of a conventional top-level definition block.
  // This is not AST parsing: do not infer a contract from adjacent comments,
  // shared helpers, mode enum strings, or unknown block boundaries.
  const result=[];
  for(const n of modelLines){
    let start=n-1,end=n-1;
    while(start>=0&&!/^    \{\s*$/.test(lines[start]))start--;
    while(end<lines.length&&!/^    \},?\s*$/.test(lines[end]))end++;
    if(start<0||end>=lines.length||end-start>1000)continue;
    const evidence=[];
    for(let i=start;i<=end;i++){
      const terms=lines[i].match(/schedule|programming|weekly|week_program/gi);
      if(terms)evidence.push({line:i+1,terms:sorted(terms.map(x=>x.toLowerCase()))});
    }
    result.push({start_line:start+1,end_line:end+1,evidence});
  }
  return result;
}
function notesEvidence(txt) {
  const lines=txt.split(/\r?\n/);const start=lines.findIndex(l=>/^<!-- Notes BEGIN:/.test(l));const end=lines.findIndex(l=>/^<!-- Notes END:/.test(l));
  if(start<0||end<=start)return [];
  const records=[];
  for(let i=start+1;i<end;i++){
    const terms=lines[i].match(noteSignal);
    if(terms) records.push({line:i+1,terms:sorted(terms.map(x=>x.toLowerCase()))});
  }
  return records;
}
function hintsFor(fields, conv, notes) {
  const keys=sorted([...fields.flatMap(x=>[x.name||"",x.property||"",x.path.split(".").at(-1)]),...conv.setter.flatMap(x=>x.keys),...conv.tuya_datapoints.map(x=>x.property)].filter(Boolean));
  const names=keys.filter(k=>concrete.test(k)&&!flags.test(k));
  const typedData=fields.some(x=>x.type!=="enum"&&x.type!=="binary"&&names.includes(x.property));
  const emitted=conv.reporter.some(x=>x.hints.length||x.types.some(t=>/schedule/i.test(t||"")));
  const logic=conv.setter.some(x=>x.hints.length)||emitted||conv.tuya_datapoints.some(x=>x.hints.length);
  const family=[];
  if(weekdays.every(d=>keys.includes("weekly_schedule_"+d)))family.push("weekly_schedule_per_day");
  if(weekdays.every(d=>keys.includes("schedule_"+d)))family.push("schedule_per_day");
  if(weekdays.every(d=>keys.includes(d)))family.push("named_day_composite");
  if(keys.some(k=>/(?:weekday|weekend)_\d+_(?:hour|minute|temp)/i.test(k)))family.push("individual_group_fields");
  if(keys.some(k=>/(?:workday|weekday|weekend|holiday).*schedule|schedule_(?:weekday|weekend|holiday|workday)/i.test(k)))family.push("grouped_days");
  if(keys.some(k=>/^(?:weekly_schedule|week_schedule|week_program|week_program_schedule|program|schedule|schedule_text|programming_mode[12]|schedule_settings)$/.test(k)))family.push("whole_week_or_custom");
  if(keys.some(k=>/^schedule_(?:active_group|group_to_edit)$/.test(k)))family.push("staged_or_preset_group");
  if(notes.length)family.push("documentation_notes");
  if(!family.length&&names.length)family.push("other_schedule_fields");
  if(!family.length&&logic)family.push("converter_logic_only");
  const candidate=names.length>0&&(typedData||conv.setter.some(x=>x.keys.some(k=>names.includes(k)))||conv.tuya_datapoints.some(x=>names.includes(x.property)))||notes.length>0||logic;
  return {keys,names,family:sorted(family),candidate,logic,flag_only:!candidate&&keys.length>0};
}
function onlyPublicStatus(base, entry) {
  if(entry.model==="TRVZB"&&base.model==="TRVZB")return {status:"existing_supported",physical:"owner_reported_edit_and_save",contract:"see technical-guide.md and existing adapter tests; independent full physical acceptance pending"};
  if(entry.model==="368308_2010"&&base.model==="368308_2010")return {status:"existing_supported",physical:"owner_reported_edit_and_save",contract:"see technical-guide.md and existing adapter tests; independent full physical acceptance pending"};
  if(base.model==="TS0601_thermostat_4")return {status:"blocked_conflicting_contract",physical:"not_tested",contract:"pinned documentation suggests six entries/5–45°C, default converter expects four entries/5–35°C scale 10; do not implement from names"};
  return null;
}
function implementationStatus(base, entry) {
  if(entry.model==="TRVZB"&&base.model==="TRVZB"||entry.model==="368308_2010"&&base.model==="368308_2010")
    return "existing_implemented_owner_reported";
  if(entry.model==="BTH-RA"&&base.model==="BTH-RA"&&base.vendor==="Bosch")
    return "conditional_implemented_development_branch";
  if(base.model==="BRT-100-TRV"&&base.vendor==="Moes"&&
      ((entry.vendor==="Moes"&&entry.model==="BRT-100-TRV")||
       (entry.vendor==="Sibling"&&entry.model==="Powerswitch-ZK(W)"&&
        base.whiteLabel?.some(w=>w.vendor==="Sibling"&&w.model==="Powerswitch-ZK(W)"&&
          w.fingerprint?.some(f=>f.manufacturerName==="_TZE200_qsoecqlk")))))
    return "conditional_implemented_development_branch";
  return "not_implemented";
}
function nativeContract(base) {
  const unknown={read_report_shape:null,write_payload:null,time_grid_minutes:null,temperature_range_c:null,temperature_step_c:null,max_transitions:null,weekday_grouping:null,confirmation:null,error_semantics:null};
  const common={weekday_grouping:"independent day",temperature_step_c:0.5,confirmation:"integration requires matching non-retained normalized report after successful publish; physical persistence not proven",hardware_scope:"owner-reported save; independent storage/restoration/native execution pending"};
  if(base.model==="TRVZB")return {...unknown,...common,
    read_report_shape:"weekly_schedule_<weekday>: space-separated HH:mm/temperature start-time string",
    write_payload:"same per-day property/string; no documented MQTT /get",
    time_grid_minutes:1,temperature_range_c:[4,35],max_transitions:6,
    error_semantics:"converter rejects invalid format, out-of-range temperatures, >6 transitions or missing midnight; adapter also rejects duplicate/invalid start times and non-15-minute edits",
    adapter_policy:"15-minute editor grid; preserves off-grid reported values as read-only until corrected",
    sources:[sourceLink+"src/devices/sonoff.ts#L2781-L2890",sourceLink+"src/devices/sonoff.ts#L10177"]
  };
  if(base.model==="368308_2010")return {...unknown,...common,
    read_report_shape:"flat <weekday>_temp_1..9, <weekday>_hour_1..8, <weekday>_minute_1..8",
    write_payload:"nested <weekday> object with exactly those 25 weekday-prefixed fields; no documented MQTT /get",
    time_grid_minutes:15,temperature_range_c:[0.5,29.5],max_transitions:9,
    error_semantics:"converter rounds/clamps fields and can fall back to defaults/cache when omitted; adapter requires complete validated payload and rejects malformed/partial reports",
    adapter_policy:"first valid midnight endpoint ends active day; padding equal temperatures into strictly increasing positive intervals is adapter policy, not converter/hardware guarantee",
    sources:[sourceLink+"src/devices/lidl.ts#L579-L604",sourceLink+"src/lib/legacy.ts#L1733-L1755",sourceLink+"src/lib/legacy.ts#L4526-L4580"]
  };
  if(base.model==="BTH-RA")return {...unknown,
    weekday_grouping:"independent day only within all-seven-explicit-midnight subset",
    read_report_shape:"weekly_schedule_<weekday>: space-separated HH:mm/temperature start-time string",
    write_payload:"only selected weekly_schedule_<weekday> property/string; integration never issues /get",
    time_grid_minutes:1,temperature_range_c:[5,30],temperature_step_c:0.1,max_transitions:10,
    confirmation:"matching eligible non-retained report after publish under verified static policy; physical persistence not proven",
    error_semantics:"missing/malformed/ambiguous or non-midnight day, stale/ineligible report, policy loss, unresolved identity/availability/conflict block writing",
    adapter_policy:"exact raw model IDs; Z2M 2.14.4/ZHC 26.139.0, owner attestation, per-device literal filtered_cache seven day keys, no optimistic or retained state, schedule-free telemetry barrier and seven fresh separate valid day reports",
    hardware_scope:"automated tests only; no physical Bosch test",
    sources:[sourceLink+"src/devices/bosch.ts#L697",sourceLink+"src/lib/bosch.ts#L4230-L4500","https://github.com/Koenkk/zigbee2mqtt/tree/11eb3b11ecf942e1668ffefa250dc039734e30c6"]
  };
  if(base.model==="BRT-100-TRV")return {...unknown,
    weekday_grouping:"fixed Mon-Fri, Saturday, Sunday groups; complete twelve-slot atomic program",
    read_report_shape:"programming_mode: twelve HH:mm/temperature°C records separated by two spaces",
    write_payload:"complete programming_mode string; single integration MQTT publish, converter DP101 36 bytes",
    time_grid_minutes:1,temperature_range_c:[5,34],temperature_step_c:1,max_transitions:4,
    confirmation:"matching complete eligible non-retained program report under verified static policy; physical persistence not proven",
    error_semantics:"any fractional, missing, malformed, non-midnight, unordered or other nonreversible slot blocks complete program; entire raw baseline and scope epoch must match; failed operation requires fresh evidence and review with no automatic retry or late confirmation",
    adapter_policy:"exact BRT and fingerprinted Sibling identity only; Z2M 2.14.4/ZHC 26.139.0, owner attestation, per-device literal filtered_cache programming_mode, retain/optimistic false, schedule-free telemetry barrier and fresh complete valid twelve-slot program; no daily/group copy or implicit mode",
    hardware_scope:"automated tests only; no physical BRT/Sibling test",
    sources:[sourceLink+"src/devices/moes.ts#L1786-L1845",sourceLink+"src/lib/legacy.ts#L2037-L2048",sourceLink+"src/lib/legacy.ts#L4970-L4992","https://github.com/Koenkk/zigbee2mqtt/tree/11eb3b11ecf942e1668ffefa250dc039734e30c6"]
  };
  if(base.model==="TS0601_thermostat_4")return {...unknown,
    error_semantics:"Blocked: six-transition documentation example and climate 5–45°C conflict with default four-entry 5–35°C scale-10 converter; no inferred adapter contract.",
    sources:[sourceLink+"src/devices/tuya.ts#L12374-L12436",sourceLink+"src/lib/tuya.ts#L2332-L2379"]};
  return unknown;
}
function reviewReason(status,h,fields,conv,notes) {
  if(status==="existing_supported")return "Implemented; existing adapter and fake MQTT tests; owner-reported actual save; full independent physical acceptance pending";
  if(status==="blocked_conflicting_contract")return "Pinned documentation/expose example conflicts with converter transition count and temperature limits";
  if(status==="unknown_dynamic_exposes")return "Prepared dummy-device expose evaluation failed; require actual documented variant metadata and converter audit";
  if(status==="excluded_flag_only")return "Only mode/holiday/transition hints; no editable native daily or weekly plan contract found";
  if(status==="no_detected_native_schedule")return "No concrete schedule signal from recursive exposes, notes or prepared converter key/function scan; nearby source mode/comment hints are not a native contract, and absence is not proven";
  if(h.family.includes("staged_or_preset_group"))return "Group selection/staging may modify non-target schedules; audit exact selected/active group, report and commit semantics before any write";
  if(h.family.includes("grouped_days")||h.family.includes("individual_group_fields"))return "Grouped fields or bank scope: audit atomic payload, weekday grouping, mode snapshot, unrelated-day preservation and reports";
  if(h.family.includes("converter_logic_only"))return "Converter function hints only; no concrete exposed/settable property verified; inspect exact report/write and documented scope";
  if(h.family.includes("schedule_per_day")||h.family.includes("weekly_schedule_per_day"))return "Independent-day candidate by property names only; audit exact codec, boundaries/carry, count, native limits, access and report confirmation";
  if(h.family.includes("named_day_composite"))return "Nested per-day composite; audit actual flat/nested report/write, required fields and padding behavior";
  if(h.family.includes("whole_week_or_custom"))return "Custom or whole-week-shaped hint; audit actual payload scope, grouping, atomicity, report/write and native limits";
  if(notes.length)return "Documentation notes indicate schedule behavior; inspect exact report and setter before enabling";
  if(!fields.some(f=>f.access?.set)||!fields.some(f=>f.access?.state))return "No complete state+set evidence in schedule-like exposes; audit source and actual payload scope";
  return "Schedule-like fields require exact codec, bounds, grouping and confirmation audit";
}
function markdownTableRow(cols){return "| "+cols.map(x=>String(x??"").replaceAll("|","\\|").replaceAll("\n"," ")).join(" | ")+" |";}
async function writeMatrix(rows,summary){
  const header=[
    "# Zigbee2MQTT native schedule inventory",
    "",
    "This is a pinned research matrix with a separate development-branch implementation overlay, not an unrestricted supported-device list. At research baseline 67be360 only the two original adapters were implemented; initial screening counts remain unchanged. Bosch BTH-RA and Moes BRT-100-TRV (with exact fingerprinted Sibling alias only) are conditional development-branch implementations, automated tests only, read-only by default. No physical hardware tests were performed for new models. See the [README](../../README.md) and [guarded setup](../guarded-schedule-setup.md) for current implemented support and its restrictions.",
    "",
    "## Evidence scope and status",
    "",
    "The [official catalogue]("+docsLink+"docs/supported-devices/README.md) at documentation commit `"+DOC+"` pins converter `"+VERSION+"`; its immutable source is [`"+CONVERTER+"`](https://github.com/Koenkk/zigbee-herdsman-converters/tree/"+CONVERTER+"). The official [generator]("+docsLink+"docgen/generate_supported-devices.ts) and [definition preparation]("+docsLink+"docgen/utils.ts) define marketed entries and fingerprinted white labels. The inventory includes every catalogue entry whose top-level expose list contains climate. It then maps each to prepared converter definitions, recursively inspects named properties and composite/list children, searches schedule-related converter keys, types, function bodies and Tuya datapoints, and searches the actual Notes block for schedule phrases. A supplementary bounded lexical scan near each pinned model declaration records source line/keyword clues (not AST parsing and not a contract classifier).",
    "",
    "Read access is not inferred: expose access bit 1 means published state, bit 2 /set, bit 4 /get. Composite wrapper access 0 does not invalidate children or prove a complete composite write. See [Zigbee2MQTT exposes](https://www.zigbee2mqtt.io/guide/usage/exposes.html). Matching names, climate setpoint limits, converter functions reused across definitions, and notes do not prove a contract. The dummy device may hide dynamic endpoint/firmware-specific properties. A source hit may be a shared converter handling unrelated devices; no signal does not prove a device lacks scheduling.",
    "",
    "- "+summary.catalogue_total+" total marketed entries; "+summary.climate_marketed_entries+" climate entries on "+summary.documentation_pages+" documentation pages; "+summary.unique_base_definitions+" base definitions, "+summary.identity_counts.fingerprinted_white_label+" fingerprinted white-label entries, "+summary.identity_counts.marketed_white_label+" ordinary marketed aliases.",
    "- "+summary.status_counts.candidate_unverified+" unverified candidate marketed entries on "+summary.status_unique_base_definitions.candidate_unverified+" base definitions. The earlier preliminary 124 entries / 108 docs was a narrower filter, not a support count.",
    "- "+summary.status_counts.blocked_conflicting_contract+" known conflicting contract, "+summary.status_counts.excluded_flag_only+" non-contract-only signals, "+summary.status_counts.no_detected_native_schedule+" with no native schedule signal detected by the main screening rules (not proof of absent functionality).",
    "- "+summary.status_counts.existing_supported+" existing supported entries. Both have owner-reported edits and saves; independent readback/storage, restoration and operation without Home Assistant remain pending.",
    "",
    "[Machine-readable JSON](zigbee2mqtt-inventory.json) includes exposure paths, access bits, exact definition-model and public upstream fingerprint IDs, model source line links, pin/content hashes, note references, explicit missing evidence, and every marketed alias. [CSV](zigbee2mqtt-inventory.csv) is a compact filterable index of all "+summary.climate_marketed_entries+" entries. The JSON canonical base-definition index groups aliases without treating them as interchangeable. Audit outcomes identify a researched transport/schema contract, not implementation status or a hardware test. [Independent day audit](daily-schedule-profiles.json), [grouped/banked audit](grouped-schedule-audit.md), [residual contract audit](residual-contract-audit.md) and [non-contract signal audit](noncontract-signal-audit.md) provide the detailed evidence. Bosch BTH-RA ([#19](https://github.com/DanLen97/ha-thermostat-schedule/issues/19)) is conditionally implemented on the development branch, not physically tested. Moes BHT-002/BHT-006 ([#20](https://github.com/DanLen97/ha-thermostat-schedule/issues/20)) is blocked by the cache-dependent setter; Moes BRT-100-TRV and exact Sibling Powerswitch-ZK(W) ([#21](https://github.com/DanLen97/ha-thermostat-schedule/issues/21)) are conditionally implemented as a strict integer-only whole-program scope with guarded report provenance. Remaining grouped/whole-week profiles are not supported. Fingerprinted white labels can have distinct runtime model identities; verify Zigbee2MQTT resolution and every fingerprint before acceptance. Ordinary alias display names are not automatically runtime definition IDs.",
    "",
    "## Implemented profiles (development branch)",
    "",
    "| Model | Evidence | Hardware status |",
    "| --- | --- | --- |",
    ...rows.filter(r=>r.implementation_status!=="not_implemented").map(r=>markdownTableRow(["["+r.vendor+" "+r.marketed_model+"]("+r.documentation+")","[Pinned converter]("+r.source_model_links[0]+"); "+(r.implementation_status==="conditional_implemented_development_branch"?"conditional on [guarded setup](../guarded-schedule-setup.md), automated tests":"existing adapter and fixture/MQTT tests"),r.physical==="not_tested"?"No physical hardware test":"Owner-reported edit and save; full independent acceptance pending"])),
    "",
    "## Candidate base definitions (not supported)",
    "",
    "One line per candidate base model; marketed aliases and fingerprint variants are grouped in JSON/CSV. Family hints are non-exclusive and describe the *search evidence*, not a verified shared codec. Manual audit results are separate from discovery status: remaining conditional contracts are not implemented or hardware-tested, and blocked/unsupported rows are not supported. The original screening includes BTH-RA; its implementation is listed separately above and does not change the pinned screening counts. BRT and its alias were initially flagged outside the candidate screen, then supplemental audit identified the exact writable native contract; their conditional implementation is listed above without changing initial screening labels. "+summary.pending_candidate_base_definitions+" candidate base definitions remain without a detailed manual contract review in this artifact. See the JSON remaining_audit_by_source index for exact IDs.",
    "",
    "| Base model | Candidate entries | Family evidence | Next verification / blocker |",
    "| --- | ---: | --- | --- |"
  ];
  const candidates=rows.filter(r=>r.implementation_status==="not_implemented"&&(r.status==="candidate_unverified"||r.status==="blocked_conflicting_contract"||r.status==="unknown_dynamic_exposes"));
  for(const id of sorted(candidates.map(r=>r.identity?.base_definition_id||r.vendor+"::"+r.marketed_model))){
    const group=candidates.filter(r=>(r.identity?.base_definition_id||r.vendor+"::"+r.marketed_model)===id);
    const r=group.find(x=>x.identity?.kind==="base_definition")||group[0];
    const label=(r.identity?.base_vendor||r.vendor)+" "+(r.identity?.base_definition_model||r.marketed_model);
    header.push(markdownTableRow(["["+label+"]("+r.documentation+") · [source]("+(r.source_model_links?.[0]||r.source)+")",group.length,sorted(group.flatMap(x=>x.family)).map(x=>x.replaceAll("_"," ")).join("; "),r.contract_review?("**"+r.contract_review.status.replaceAll("_"," ")+"**: "+r.contract_review.reason+" [audit]("+r.contract_review.audit+")"+r.contract_review.additional_audits.map(x=>" [additional audit]("+x+")").join("")):r.review_reason]));
  }
  header.push("","## Manual audit findings outside candidate screen","","These models were audited based on supplemental source evidence; initial screening labels are deliberately retained to make the filter limitations visible. BRT and its exact fingerprinted alias have conditional implementation status above.","","| Model | Initial screening | Audit outcome |","| --- | --- | --- |");
  for(const id of sorted(rows.filter(r=>r.contract_review&&!["candidate_unverified","blocked_conflicting_contract","unknown_dynamic_exposes"].includes(r.status)).map(r=>r.identity.base_definition_id))){const r=rows.find(x=>x.identity.base_definition_id===id);header.push(markdownTableRow(["["+id+"]("+r.documentation+")",r.status,"**"+r.contract_review.status.replaceAll("_"," ")+"**: "+r.contract_review.reason+" [audit]("+r.contract_review.audit+")"]));}
  header.push("","## Other climate entries","","The JSON and CSV also enumerate every excluded non-contract-only or no-detected-schedule row. Except for the explicitly implemented profiles listed above, these are **not supported** by this project and are not proof that future firmware or unpublished functionality lacks a schedule. Do not query undocumented commands or enable device modes to investigate. New support must be based on exact report/write semantics, not vendor or model name resemblance.","");
  await fs.writeFile(path.join(out,"zigbee2mqtt-support-matrix.md"),header.join("\n"));
}
async function main(){
  const reviews=JSON.parse(await fs.readFile(path.join(__dirname,"contract-reviews.json"),"utf8"));
  await fs.mkdir(out,{recursive:true});
  const pkg=JSON.parse(await fs.readFile(require.resolve("zigbee-herdsman-converters/package.json"),"utf8"));
  if(pkg.version!==VERSION)throw Error("Wrong installed converter "+pkg.version);
  const upstream=await get("upstream-package.json",docRoot+"/package.json");
  if(JSON.parse(upstream).devDependencies["zigbee-herdsman-converters"]!==VERSION)throw Error("Documentation package mismatch");
  const catalogue=await get("catalogue.md",docRoot+"/docs/supported-devices/README.md");
  const all=JSON.parse(catalogue.match(/window\.ZIGBEE2MQTT_SUPPORTED_DEVICES\s*=\s*(\[.*\]);/)[1]);
  const climate=all.filter(x=>x.exposes.includes("climate"));
  if(all.length!==6037||climate.length!==349||new Set(climate.map(x=>x.link)).size!==317)throw Error("Unexpected pinned catalogue counts");
  // Trace raw definitions to exact source device module. Do not equate marketed aliases with base model.
  const devicesDir=path.dirname(require.resolve("zigbee-herdsman-converters/devices/index"));
  const fileFor=new Map();
  for(const filename of (await fs.readdir(devicesDir)).filter(f=>f.endsWith(".js")&&f!=="index.js").sort(alphabetical)){
    for(const d of require(path.join(devicesDir,filename)).definitions||[])fileFor.set(d,filename.replace(/\.js$/,".ts"));
  }
  const prepared=rawDefinitions.map((base,index)=>({base,prepared:prepareDefinition(base),file:fileFor.get(base),index}));
  const rowMatches=[];
  for(const entry of climate){
    const slug=entry.link.split("/").at(-1).replace(/\.html$/,"");
    const matches=[];
    for(const item of prepared){
      const base=item.base;
      if(base.model===entry.model&&base.vendor===entry.vendor&&normalizeModel(base.model)===slug)matches.push({...item,kind:"base_definition",alias:null});
      for(const alias of base.whiteLabel||[]){
        if(alias.model!==entry.model||(alias.vendor||base.vendor)!==entry.vendor)continue;
        const expected=alias.fingerprint?normalizeModel(alias.model):normalizeModel(alias.whiteLabelOf||base.model);
        if(expected===slug)matches.push({...item,kind:alias.fingerprint?"fingerprinted_white_label":"marketed_white_label",alias});
      }
    }
    if(matches.length!==1)console.error("Ambiguous/unmapped catalogue entry",entry.vendor,entry.model,slug,matches.length);
    rowMatches.push({entry,slug,matches});
  }
  // Download only relevant docs and source modules in bounded parallel batches.
  const docsMap=new Map(),sourcesMap=new Map();
  async function batches(items,fn){for(let i=0;i<items.length;i+=12)await Promise.all(items.slice(i,i+12).map(fn));}
  await batches(sorted(rowMatches.map(x=>x.slug)),async slug=>{
    const f=slug+".md"; const rel="pages/"+f;
    const txt=await get(rel,docRoot+"/docs/devices/"+encodeURIComponent(f)); docsMap.set(slug,txt);
  });
  const sourceFiles=sorted(rowMatches.flatMap(x=>x.matches.map(m=>m.file)).filter(Boolean));
  await batches(sourceFiles,async file=>{
    const rel="src/devices/"+file;
    const txt=await get("source/"+rel,sourceRoot+"/"+rel,path.join(cache,"zigbee-herdsman-converters-"+CONVERTER,rel));
    sourcesMap.set(file,txt);
  });
  const rows=[];
  for(const {entry,slug,matches} of rowMatches){
    const notes=notesEvidence(docsMap.get(slug));
    const common={vendor:entry.vendor,marketed_model:entry.model,documentation_model:slug,documentation:docsLink+"docs/devices/"+encodeURIComponent(slug+".md"),documentation_live:"https://www.zigbee2mqtt.io/devices/"+encodeURIComponent(slug)+".html",documentation_sha256:sha256(docsMap.get(slug)),notes};
    if(matches.length!==1){
      rows.push({...common,identity:null,status:"unknown_identity",physical:"not_tested",family:[],missing:["unambiguous converter definition"]});
      continue;
    }
    const {base,prepared:def,file,kind,alias}=matches[0];
    const source=sourcesMap.get(file);
    const lines=(source||"").split(/\r?\n/);
    const modelLines=lines.flatMap((l,i)=>l.includes("model:")&&(l.includes(JSON.stringify(base.model))||l.includes("'"+base.model+"'"))?[i+1]:[]);
    let fields=[],conv={setter:[],reporter:[],tuya_datapoints:[]},exposureError=null;
    try{fields=propEvidence(typeof def.exposes==="function"?def.exposes({isDummyDevice:true},{}):def.exposes||[]);conv=getConverterEvidence(def);}catch(e){exposureError=String(e.message);}
    const hints=hintsFor(fields,conv,notes);
    const override=onlyPublicStatus(base,entry);
    const status=override?.status||(exposureError?"unknown_dynamic_exposes":hints.candidate?"candidate_unverified":hints.flag_only?"excluded_flag_only":"no_detected_native_schedule");
    const identity={base_definition_id:base.vendor+"::"+base.model,base_definition_model:base.model,base_vendor:base.vendor,kind,zigbee_model:sorted(base.zigbeeModel||[]),base_fingerprints:cleanFingerprint(base.fingerprint),white_label_fingerprints:cleanFingerprint(alias?.fingerprint),white_label_of:alias?.whiteLabelOf||null};
    const sourceUrl=file?sourceLink+"src/devices/"+file:null;
    rows.push({...common,identity,source:sourceUrl,source_model_lines:modelLines,source_model_links:modelLines.map(line=>sourceUrl+"#L"+line),source_nearby_lexical_hints:nearbySourceHints(lines,modelLines),source_sha256:source?sha256(source):null,
      family:hints.family,status,implementation_status:implementationStatus(base,entry),physical:override?.physical||"not_tested",schedule_evidence:fields,
      converter_evidence:conv,property_hints:hints.keys,concrete_property_hints:hints.names,expose_error:exposureError,
      contract_note:override?.contract||null,review_reason:reviewReason(status,hints,fields,conv,notes),contract_review:reviews[identity.base_definition_id]?{status:reviews[identity.base_definition_id][0],reason:reviews[identity.base_definition_id][1],audit:reviews[identity.base_definition_id][2],native:reviews[identity.base_definition_id][3]||null,source_links:reviews[identity.base_definition_id][4]||[],additional_audits:reviews[identity.base_definition_id][5]||[]}:null,
      native_contract:nativeContract(base),
      missing:implementationStatus(base,entry)==="conditional_implemented_development_branch"?["physical hardware validation, independent storage/restoration/native execution","other bridge/converter releases unverified"]:override?.status==="existing_supported"?["independent physical storage/restoration/native execution"]:["audited exact report/write payloads, limits, grouping, confirmation and error semantics","synthetic adapter and MQTT fixtures","physical hardware validation"]
    });
  }
  rows.sort((a,b)=>alphabetical(a.vendor+"\0"+a.marketed_model+"\0"+a.documentation_model,b.vendor+"\0"+b.marketed_model+"\0"+b.documentation_model));
  for(const id of Object.keys(reviews))if(!rows.some(r=>r.identity?.base_definition_id===id))throw Error("Review references nonexistent climate identity: "+id);
  const remaining=Object.fromEntries(sorted(rows.filter(r=>r.status==="candidate_unverified"&&!r.contract_review).map(r=>r.source)).map(source=>[source,sorted(rows.filter(r=>r.source===source&&r.status==="candidate_unverified"&&!r.contract_review).map(r=>r.identity.base_definition_id))]));
  const counts=Object.fromEntries(sorted(rows.map(r=>r.status)).map(s=>[s,rows.filter(r=>r.status===s).length]));
  const families=Object.fromEntries(sorted(rows.flatMap(r=>r.family)).map(s=>[s,rows.filter(r=>r.family.includes(s)).length]));
  const identity_counts=Object.fromEntries(sorted(rows.map(r=>r.identity?.kind||"unknown")).map(k=>[k,rows.filter(r=>(r.identity?.kind||"unknown")===k).length]));
  const summary={catalogue_total:all.length,identity_counts,climate_marketed_entries:rows.length,documentation_pages:new Set(rows.map(r=>r.documentation_model)).size,unique_base_models:new Set(rows.map(r=>r.identity?.base_definition_model).filter(Boolean)).size,unique_base_definitions:new Set(rows.map(r=>r.identity&&r.identity.base_vendor+"\0"+r.identity.base_definition_model+"\0"+r.source).filter(Boolean)).size,mapped_entries:rows.filter(r=>r.identity).length,status_counts:counts,status_unique_base_definitions:Object.fromEntries(Object.keys(counts).map(s=>[s,new Set(rows.filter(r=>r.status===s).map(r=>r.identity?.base_definition_id).filter(Boolean)).size])),family_hints_nonexclusive:families};
  const base_definitions=Object.fromEntries(sorted(rows.map(r=>r.identity?.base_definition_id).filter(Boolean)).map(id=>[id,rows.filter(r=>r.identity?.base_definition_id===id).map(r=>({vendor:r.vendor,marketed_model:r.marketed_model,documentation_model:r.documentation_model,kind:r.identity.kind,status:r.status,implementation_status:r.implementation_status}))]));
  summary.implementation_status_counts=Object.fromEntries(sorted(rows.map(r=>r.implementation_status||"not_implemented")).map(s=>[s,rows.filter(r=>(r.implementation_status||"not_implemented")===s).length]));summary.reviewed_base_definitions=Object.keys(reviews).length;summary.pending_candidate_base_definitions=new Set(Object.values(remaining).flat()).size;
  const artifact={pins:{documentation_commit:DOC,converter_version:VERSION,converter_commit:CONVERTER,catalogue_sha256:sha256(catalogue),upstream_package_sha256:sha256(upstream)},summary,base_definitions,remaining_audit_by_source:remaining,entries:rows};
  await fs.writeFile(path.join(out,"zigbee2mqtt-inventory.json"),JSON.stringify(artifact,null,2)+"\n");
  const csvEscape=x=>'"'+String(x??"").replaceAll('"','""')+'"';
  const columns=["vendor","marketed_model","documentation_model","base_model","identity_kind","status","implementation_status","physical","family_hints","schedule_properties","source","documentation","note_lines","review_reason","contract_review_status","contract_review_reason","contract_review_audit"];
  const csv=[columns.map(csvEscape).join(","),...rows.map(r=>[r.vendor,r.marketed_model,r.documentation_model,r.identity?.base_definition_model,r.identity?.kind,r.status,r.implementation_status,r.physical,r.family.join(";"),(r.concrete_property_hints||[]).join(";"),r.source,r.documentation,r.notes.map(n=>n.line).join(";"),r.review_reason,r.contract_review?.status,r.contract_review?.reason,r.contract_review?.audit].map(csvEscape).join(","))].join("\n")+"\n";
  await fs.writeFile(path.join(out,"zigbee2mqtt-inventory.csv"),csv);
  await writeMatrix(rows,summary);
  console.log(JSON.stringify(summary,null,2));
}
main().catch(e=>{console.error(e);process.exitCode=1;});