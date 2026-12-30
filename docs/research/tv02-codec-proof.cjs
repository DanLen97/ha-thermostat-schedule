/* Synthetic upstream converter proof; not an integration or MQTT client. */
"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const T = require("zigbee-herdsman-converters/lib/tuya");
const raw = require("zigbee-herdsman-converters/devices/index").default;
const version = JSON.parse(fs.readFileSync(path.resolve(
  path.dirname(require.resolve("zigbee-herdsman-converters/lib/tuya")),
  "../../package.json"), "utf8")).version;
assert.equal(version, "26.139.0");

const def = raw.find(d => d.model === "TV02-Zigbee");
assert(def);
assert.equal(def.fingerprint.length, 15);
assert(def.fingerprint.every(f => f.modelID === "TS0601"));
const suffixes = ["sur6q7ko", "hue3yfsn", "e9ba97vf", "husqqvux", "lnbfnyxd",
  "fsow0qsk", "lllliz3p", "mudxchsu", "7yoranx2", "kds0pmmv", "py4cm3he",
  "wsbfwodu", "x9axofse", "lhzapfg9", "k1tumq4t"];
assert.deepEqual(def.fingerprint.map(f => f.manufacturerName).sort(),
  suffixes.map(s => "_TZE200_" + s).sort());
const aliases = Object.fromEntries(def.whiteLabel.filter(a => a.fingerprint)
  .map(a => [a.model, a.fingerprint[0].manufacturerName]));
assert.deepEqual(aliases, {
  "ZTRV-ZX-TV01-MS": "_TZE200_7yoranx2", "TV01-ZB": "_TZE200_e9ba97vf",
  "HA-08_THERMO": "_TZE200_wsbfwodu", "TV06": "_TZE200_py4cm3he",
  "ZTRV-ZX-TV02": "_TZE200_x9axofse", "ETT-8": "_TZE200_lhzapfg9",
});

const dp = Object.fromEntries(def.meta.tuyaDatapoints.map(([id, key]) => [key, id]));
assert.equal(dp.working_day, 31);
assert.equal(dp.schedule, 106);
const days = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
assert.deepEqual(days.map(d => dp["schedule_" + d]), [108, 112, 109, 113, 110, 114, 111]);

const codec = T.valueConverter.thermostatScheduleDaySingleDP;
const full = "01:00/17 02:10/18 04:20/19 07:30/20 08:40/21 12:50/22 15:00/23 18:10/24 22:20/25 24:00/18";
const two = "04:00/20 24:00/22";
function encode(day, schedule, mode) {
  return codec.to({week_day: day, schedule}, {state: mode ? {working_day: mode} : {}});
}
for (const [mode, masks] of [
  [undefined, [1, 2, 4, 8, 16, 32, 64]],
  ["separate", [1, 2, 4, 8, 16, 32, 64]],
  ["mon_sun", [127, 127, 127, 127, 127, 127, 127]],
  ["mon_fri+sat+sun", [31, 31, 31, 31, 31, 32, 64]],
]) {
  for (const [i, day] of days.entries()) {
    const payload = encode(day, full, mode);
    assert.equal(payload.length, 31);
    assert.equal(payload[0], masks[i]);
    assert.equal(codec.from(payload.slice(1)), full);
  }
}
assert.throws(() => encode("monday", full, "unknown"), /working_day/);
assert.throws(() => encode("monday", "24:00/20"), /less than 2/);
const padded = encode("monday", two);
assert.deepEqual(padded.slice(7), Array.from({length: 8}, () => [144, 0, 180]).flat());
const hidden = padded.slice(1);
hidden[6] = 100;
hidden[8] = 250;
assert.notDeepEqual(hidden, padded.slice(1));
assert.equal(codec.from(hidden), codec.from(padded.slice(1)));
assert.equal(codec.from(hidden), two);
assert.notEqual(codec.from(padded), two); // mask-prefixed SET not a named-day report
// Upstream accepts invalid strict end-boundary examples; future adapter must reject.
assert.equal(encode("monday", "04:30/20 04:10/22")[0], 1);
assert.equal(encode("monday", "04:00/20 24:10/22")[0], 1);

async function main() {
  const calls = [];
  const entity = {command: async (...args) => calls.push(args)};
  const target = {week_day: "sunday", schedule: full};
  const result = await T.tz.datapoints.convertSet(entity, "schedule", target, {
    mapped: def, message: {schedule: target}, state: {},
  });
  assert.equal(calls.length, 1);
  const [cluster, command, payload] = calls[0];
  assert.equal(cluster, "manuSpecificTuya");
  assert.equal(command, "dataRequest");
  assert.equal(payload.dpValues.length, 1);
  const sent = payload.dpValues[0];
  assert.equal(sent.dp, 106);
  assert.equal(sent.data.length, 31);
  assert.equal(sent.data[0], 64);
  assert.equal(codec.from([...sent.data].slice(1)), full);
  assert.deepEqual(result, {state: {schedule: target}});
  assert(!("schedule_sunday" in result.state));
  console.log("TV02 26.139.0 synthetic converter proof passed (15 fingerprints, all masks, exact 10 entries, hidden tail, optimistic composite; no hardware).");
}
main().catch(e => { console.error(e); process.exitCode = 1; });
