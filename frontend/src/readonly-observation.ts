// Read-only converter observations are deliberately separate from editable plans.
const DAYS = ["monday","tuesday","wednesday","thursday","friday","saturday","sunday"] as const;
export type ObservationDay = typeof DAYS[number];
export type ReportedEvent = {start_minute:number;temperature:number;day_offset:0|1};
type RecordValue = Record<string,unknown>;
const record = (value:unknown):value is RecordValue => !!value && typeof value==="object" && !Array.isArray(value);
const weekday = (value:unknown):value is ObservationDay => DAYS.includes(value as ObservationDay);
export type AqaraObservation = {kind:"events";selected_days:ObservationDay[];events:ReportedEvent[]};
export function readEventObservation(value:unknown):AqaraObservation|undefined {
  if(!record(value) || value.kind!=="events" || value.status!=="cached" || !Array.isArray(value.selected_days) ||
      !value.selected_days.every(weekday) || new Set(value.selected_days).size!==value.selected_days.length ||
      !Array.isArray(value.events) || value.events.length!==4) return undefined;
  const events:ReportedEvent[]=[];
  for(const candidate of value.events){
    if(!record(candidate)) return undefined;
    const {start_minute,temperature,day_offset}=candidate;
    if(typeof start_minute!=="number" || !Number.isInteger(start_minute) || start_minute<0 || start_minute>=1440 ||
        typeof temperature!=="number" || !Number.isFinite(temperature) || temperature<5 || temperature>30 || Math.abs(temperature*100-Math.round(temperature*100))>=1e-8 ||
        (day_offset!==0 && day_offset!==1)) return undefined;
    if(!events.length && day_offset!==0) return undefined;
    const previous=events.at(-1), absolute=start_minute+1440*day_offset;
    if(previous && (absolute-(previous.start_minute+1440*previous.day_offset)<60 ||
      day_offset!==previous.day_offset+(start_minute<previous.start_minute?1:0))) return undefined;
    events.push({start_minute,temperature,day_offset});
  }
  if(events[3].start_minute+1440*events[3].day_offset-events[0].start_minute>1440) return undefined;
  return {kind:"events",selected_days:[...value.selected_days],events};
}


export type DayObservation = {events:{start_minute:number;temperature:number}[];prefix_unknown:boolean};
export type DayObservationSet = {kind:"days"|"groups"|"bank_unverified";days:Partial<Record<ObservationDay,DayObservation>>;statuses:Partial<Record<ObservationDay,"cached"|"invalid"|"empty">>;bank_hint?:string|null;mode_hint?:string|null;reason?:"clock_invalid";source_days?:Record<ObservationDay,ObservationDay>};
type Limits = {min_temperature:number;max_temperature:number;max_segments:number;time_step?:number;temperature_step?:number};
function dayStatus(value:unknown,plan?:DayObservation):"cached"|"invalid"|"empty"|undefined {
  if(plan) return "cached";
  if(record(value) && value.status==="empty" && Array.isArray(value.events) && value.events.length===0 && value.prefix_unknown===true) return "empty";
  if(value!==undefined) return "invalid";
  return undefined;
}
function readDay(value:unknown,limits:Limits):DayObservation|undefined {
  if(!record(value) || value.status!=="cached" || !Array.isArray(value.events) || !value.events.length ||
      value.events.length>Math.min(limits.max_segments,12) || typeof value.prefix_unknown!=="boolean") return undefined;
  const events:DayObservation["events"]=[];
  for(const candidate of value.events){
    if(!record(candidate)) return undefined;
    const {start_minute,temperature}=candidate;
    if(typeof start_minute!=="number" || !Number.isInteger(start_minute) || start_minute<0 || start_minute>=1440 ||
        typeof temperature!=="number" || !Number.isFinite(temperature) || temperature<limits.min_temperature || temperature>limits.max_temperature ||
        start_minute%limits.time_step! !== 0 || Math.abs(temperature/limits.temperature_step!-Math.round(temperature/limits.temperature_step!))>=1e-8 ||
        (events.length && start_minute<=events[events.length-1].start_minute)) return undefined;
    events.push({start_minute,temperature});
  }
  if(value.prefix_unknown!==(events[0].start_minute!==0)) return undefined;
  return {events,prefix_unknown:value.prefix_unknown};
}
export function readDayObservation(value:unknown,limits:Limits|undefined):DayObservationSet|undefined {
  if(!limits || limits.min_temperature<5 || limits.max_temperature>35 || limits.max_segments>12 ||
      (limits.time_step!==1 && limits.time_step!==10) || (limits.temperature_step!==0.01 && limits.temperature_step!==0.1 && limits.temperature_step!==0.5) || !record(value)) return undefined;
  if(value.kind==="groups"){
    const groupMap={weekdays:DAYS.slice(0,5),saturday:["saturday"],sunday:["sunday"]} as const;
    if((value.status!=="cached" && value.status!=="invalid" && value.status!=="empty") || !record(value.groups) || Object.keys(value.groups).some(key=>!Object.hasOwn(groupMap,key))) return undefined;
    const days:DayObservationSet["days"]={},statuses:DayObservationSet["statuses"]={};
    const source_days=Object.fromEntries(DAYS.map(day=>[day,day==="saturday"||day==="sunday"?day:"monday"])) as Record<ObservationDay,ObservationDay>;
    for(const [key,members] of Object.entries(groupMap)){
      const group=value.groups[key];if(group===undefined)continue;
      if(!record(group) || !Array.isArray(group.days) || group.days.length!==members.length || !members.every((day,i)=>group.days instanceof Array && group.days[i]===day)) return undefined;
      const plan=readDay(group,limits);
      const day=members[0] as ObservationDay;
      if(plan?.events.length===4) days[day]=plan;
      statuses[day]=dayStatus(group,days[day]);
    }
    return {kind:"groups",days,statuses,source_days};
  }
  if((value.kind!=="days" && value.kind!=="bank_unverified") ||
      (value.kind==="days" && value.status!=="cached" && value.status!=="invalid" && value.status!=="empty") || (value.kind==="bank_unverified" && value.status!=="unverified") ||
      !record(value.days) || Object.keys(value.days).some(key=>!weekday(key))) return undefined;
  const days:DayObservationSet["days"]={},statuses:DayObservationSet["statuses"]={};
  for(const day of DAYS) {const plan=readDay(value.days[day],limits);if(plan)days[day]=plan;statuses[day]=dayStatus(value.days[day],plan);}
  if(value.kind==="bank_unverified"){
    if(value.bank_hint!==null && value.bank_hint!=="1" && value.bank_hint!=="2" && value.bank_hint!=="3") return undefined;
    return {kind:value.kind,days,statuses,bank_hint:value.bank_hint};
  }
  if(value.reason==="clock_invalid") return {kind:"days",days:{},statuses:{},reason:"clock_invalid"};
  if(value.mode_hint===undefined && value.source_days===undefined) return {kind:value.kind,days,statuses};
  if(value.mode_hint===null && value.source_days===undefined) return {kind:value.kind,days,statuses,mode_hint:null};
  const mode=value.mode_hint;
  if(mode!=="mon_sun" && mode!=="mon_fri+sat+sun" && mode!=="separate") return undefined;
  const map=value.source_days;
  if(map!==undefined && (!record(map) || Object.keys(map).length!==7)) return undefined;
  const expected=Object.fromEntries(DAYS.map(day=>[day,mode==="mon_sun" ? "monday" : mode==="mon_fri+sat+sun" && day!=="saturday" && day!=="sunday" ? "monday" : day])) as Record<ObservationDay,ObservationDay>;
  if(record(map) && !DAYS.every(day=>map[day]===expected[day])) return undefined;
  // The reported mode is an unverified hint only. Never attribute a named
  // report to another day or hide a real named report because of that hint.
  return {kind:value.kind,days,statuses,mode_hint:mode};
}
