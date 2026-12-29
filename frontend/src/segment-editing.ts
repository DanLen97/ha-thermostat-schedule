/** Immutable operations for a known day draft; never publish or mutate device state. */
export interface Segment { start_minute: number; temperature: number }
export interface EditingCapabilities {
  min_temperature: number;
  max_temperature: number;
  max_segments: number;
  time_step?: number;
  temperature_step?: number;
}
type ReadyCapabilities = Required<EditingCapabilities>;

function validBaseline(plan: readonly Segment[], limits: EditingCapabilities): limits is ReadyCapabilities {
  if (!Number.isInteger(limits.time_step) || limits.time_step! <= 0 || limits.time_step! >= 1440
      || !Number.isFinite(limits.temperature_step) || limits.temperature_step! <= 0
      || !Number.isFinite(limits.min_temperature) || !Number.isFinite(limits.max_temperature)
      || limits.max_temperature < limits.min_temperature
      || !Number.isInteger(limits.max_segments) || limits.max_segments < 1
      || !plan.length || plan.length > limits.max_segments || plan[0].start_minute !== 0) return false;
  return plan.every((segment,index) =>
    Number.isInteger(segment.start_minute) && segment.start_minute >= 0 && segment.start_minute < 1440
    && (index === 0 || segment.start_minute > plan[index-1].start_minute)
    && Number.isFinite(segment.temperature) && segment.temperature >= limits.min_temperature
    && segment.temperature <= limits.max_temperature);
}

function validIndex(plan: readonly Segment[], index:number): boolean {
  return Number.isInteger(index) && index >= 0 && index < plan.length;
}
function clone(plan: readonly Segment[]): Segment[] { return plan.map(segment => ({...segment})); }

/** Only snap the explicitly edited coordinate. Existing off-grid reports stay intact. */
function snappedBoundary(requested: number, previous: number, next: number, step: number): number | undefined {
  if (!Number.isFinite(requested)) return undefined;
  const firstGridIndex = Math.floor(previous/step)+1;
  const lastGridIndex = Math.ceil(next/step)-1;
  if (firstGridIndex > lastGridIndex) return undefined;
  return Math.min(lastGridIndex, Math.max(firstGridIndex,Math.round(requested/step)))*step;
}

function snappedTemperature(requested: number, limits: ReadyCapabilities): number | undefined {
  if (!Number.isFinite(requested)) return undefined;
  const step = limits.temperature_step;
  const firstGridIndex = Math.ceil(limits.min_temperature/step);
  const lastGridIndex = Math.floor(limits.max_temperature/step);
  if (firstGridIndex > lastGridIndex) return undefined;
  const snapped = Math.min(lastGridIndex,Math.max(firstGridIndex,Math.round(requested/step)))*step;
  return Number(snapped.toPrecision(14));
}

/** Move a start boundary; midnight never moves. 24:00 remains an exclusive day end. */
export function moveBoundary(plan: readonly Segment[], index: number, minute: number, limits: EditingCapabilities): Segment[] | undefined {
  if (!validBaseline(plan,limits) || !validIndex(plan,index) || index===0) return undefined;
  const boundary = snappedBoundary(minute, plan[index-1].start_minute, plan[index+1]?.start_minute ?? 1440, limits.time_step);
  if (boundary===undefined) return undefined;
  const result=clone(plan);
  result[index].start_minute=boundary;
  return result;
}

/** Adjust the interval's setpoint, independent of its time boundary. */
export function setTemperature(plan: readonly Segment[], index: number, temperature: number, limits: EditingCapabilities): Segment[] | undefined {
  if (!validBaseline(plan,limits) || !validIndex(plan,index)) return undefined;
  const snapped=snappedTemperature(temperature,limits);
  if (snapped===undefined) return undefined;
  const result=clone(plan);
  result[index].temperature=snapped;
  return result;
}

/** Split a selected interval at a legal boundary (midpoint by default).
 * The inserted interval initially inherits its predecessor's setpoint unless a
 * temperature is explicitly supplied. Equivalent adjacent segments may coexist
 * in the draft; the adapter handles normalization at save.
 */
export function insertSegment(plan: readonly Segment[], index: number, limits: EditingCapabilities, minute?: number, temperature?: number): Segment[] | undefined {
  if (!validBaseline(plan,limits) || !validIndex(plan,index) || plan.length>=limits.max_segments) return undefined;
  const previous=plan[index].start_minute;
  const next=plan[index+1]?.start_minute ?? 1440;
  const boundary=snappedBoundary(minute ?? (previous+next)/2,previous,next,limits.time_step);
  const setpoint=temperature===undefined ? plan[index].temperature : snappedTemperature(temperature,limits);
  if (boundary===undefined || setpoint===undefined) return undefined;
  const result=clone(plan);
  result.splice(index+1,0,{start_minute:boundary,temperature:setpoint});
  return result;
}

/** Delete an interval and close the gap, keeping at least one segment.
 * Normally the preceding interval expands. If deleting midnight, the following
 * interval expands backwards to 00:00.
 */
export function deleteSegment(plan: readonly Segment[], index: number, limits: EditingCapabilities): Segment[] | undefined {
  if (!validBaseline(plan,limits) || !validIndex(plan,index) || plan.length<=1) return undefined;
  const result=clone(plan);
  result.splice(index,1);
  if (index===0) result[0].start_minute=0;
  return result;
}
