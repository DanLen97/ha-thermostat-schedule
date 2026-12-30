/* Synthetic upstream proposal. No package is changed, no network/HA/MQTT. */
"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const RAW = [
  0,0,34, 6,7,43, 9,15,43, 20,0,34,
  0,0,36, 7,0,44, 11,0,40, 22,0,36,
  0,0,35, 8,0,42, 12,0,39, 23,59,35,
];
const PROGRAM = {
  weekdays_p1_hour: 0, weekdays_p1_minute: 0, weekdays_p1_temperature: 17,
  weekdays_p2_hour: 6, weekdays_p2_minute: 7, weekdays_p2_temperature: 21.5,
  weekdays_p3_hour: 9, weekdays_p3_minute: 15, weekdays_p3_temperature: 21.5,
  weekdays_p4_hour: 20, weekdays_p4_minute: 0, weekdays_p4_temperature: 17,
  saturday_p1_hour: 0, saturday_p1_minute: 0, saturday_p1_temperature: 18,
  saturday_p2_hour: 7, saturday_p2_minute: 0, saturday_p2_temperature: 22,
  saturday_p3_hour: 11, saturday_p3_minute: 0, saturday_p3_temperature: 20,
  saturday_p4_hour: 22, saturday_p4_minute: 0, saturday_p4_temperature: 18,
  sunday_p1_hour: 0, sunday_p1_minute: 0, sunday_p1_temperature: 17.5,
  sunday_p2_hour: 8, sunday_p2_minute: 0, sunday_p2_temperature: 21,
  sunday_p3_hour: 12, sunday_p3_minute: 0, sunday_p3_temperature: 19.5,
  sunday_p4_hour: 23, sunday_p4_minute: 59, sunday_p4_temperature: 17.5,
};
const manufacturer = "_TZE200_aoclfnxz";
const unsafeManufacturer = "_TZE284_ye5jkfsb";
const sourcePatch = path.join(__dirname, "bht-complete-program.patch");
const replacement = fs.readFileSync(sourcePatch, "utf8").replace(/\r\n/g, "\n")
  .split("\n").filter(line => line.startsWith("+") && !line.startsWith("+++"))
  .map(line => line.slice(1)).join("\n");
// The actual TS proposal is JS-compatible. Apply its changed block to each
// upstream package's compiled module in memory. Never overwrite installed files.
const start = "    moes_thermostat_program_schedule: {";
function patchSource(contents, prior = false) {
  const pos = contents.indexOf(start);
  assert(pos >= 0);
  const oldStart = contents.indexOf("            if (!meta.state.program) {", pos);
  const oldEnd = contents.indexOf("            const payload = [", oldStart);
  assert(oldStart > pos && oldEnd > oldStart);
  const oldBlock = contents.slice(oldStart, oldEnd);
  assert.match(oldBlock, /Existing program state not set/);
  assert.match(oldBlock, /\.\.\.meta\.state\.program/);
  // 26.139.0 predates the floor-probe safety exclusion. For that regression
  // harness, backport the already-published v26.148.0 guard, not a bypass.
  const guard = prior ? [
    '            if (meta.device.manufacturerName === "_TZE284_ye5jkfsb") {',
    '                throw new Error("Program schedule is not supported by this device");',
    "            }",
    "",
  ].join("\n") : "";
  return contents.slice(0, oldStart) + guard + replacement + "\n" + contents.slice(oldEnd);
}
function loadPatched(legacyPath, prior) {
  const module = new Module(legacyPath, moduleParent);
  module.filename = legacyPath;
  module.paths = Module._nodeModulePaths(path.dirname(legacyPath));
  module._compile(patchSource(fs.readFileSync(legacyPath, "utf8").replace(/\r\n/g, "\n"), prior), legacyPath);
  return module.exports;
}
const moduleParent = module;
function fzReport(legacy, raw, man = manufacturer, datatype = 0) {
  const device = {manufacturerName: man};
  return legacy.fz.moes_thermostat.convert(
    {model: "BHT-002"}, {device, data: {dpValues: [{dp: 101, datatype, data: Buffer.from(raw)}]}},
    () => {}, {}, {device});
}
function sender(legacy, man = manufacturer) {
  const calls = [];
  const entity = {command: async (...a) => calls.push(a)};
  const setter = legacy.tz.moes_thermostat_program_schedule;
  return {calls, send: (value, state = {}) => setter.convertSet(entity, "program", value,
    {device: {manufacturerName: man}, state})};
}
function assertBytes(calls, bytes) {
  assert.equal(calls.length, 1);
  const [cluster, command, payload] = calls[0];
  assert.equal(cluster, "manuSpecificTuya");
  assert.equal(command, "dataRequest");
  assert.equal(payload.dpValues.length, 1);
  assert.equal(payload.dpValues[0].dp, 101);
  assert.equal(payload.dpValues[0].datatype, 0);
  assert.deepEqual([...payload.dpValues[0].data], bytes);
}
async function run(legacyPath) {
  const root = path.resolve(path.dirname(legacyPath), "../..");
  const version = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version;
  assert(["26.139.0", "26.148.0"].includes(version));
  const original = require(legacyPath);
  const noCache = sender(original);
  assert.equal(await noCache.send(PROGRAM), undefined);
  assert.equal(noCache.calls.length, 0, "unpatched exact full program silently sends nothing");
  const withCache = sender(original);
  assert.equal(await withCache.send(PROGRAM, {program: PROGRAM}), undefined);
  assertBytes(withCache.calls, RAW);
  assert.equal(Object.keys(PROGRAM).length, 36);
  assert.deepEqual(fzReport(original, RAW).program, PROGRAM);
  assert.deepEqual(fzReport(original, [...RAW, 123, 45]).program, PROGRAM,
    "extra raw bytes are invisible in current MQTT report");
  const patched = loadPatched(legacyPath, version === "26.139.0");
  const explicit = sender(patched);
  // A full explicit program must not read stale cache at all.
  const poisoned = {get program() { throw new Error("Full program looked up cache"); }};
  assert.equal(await explicit.send(PROGRAM, poisoned), undefined);
  assertBytes(explicit.calls, RAW);

  const changed = {...PROGRAM, saturday_p2_temperature: 22.5};
  const expectChanged = [...RAW]; expectChanged[17] = 45;
  const conflicting = sender(patched);
  assert.equal(await conflicting.send(changed, {program: {...PROGRAM, sunday_p2_temperature: 5}}), undefined);
  assertBytes(conflicting.calls, expectChanged);
  const partial = sender(patched);
  assert.equal(await partial.send({saturday_p2_temperature: 22.5}, {program: PROGRAM}), undefined);
  assertBytes(partial.calls, expectChanged);

  const invalidCases = [
    [{saturday_p2_temperature: 22.5}, {}],
    [{saturday_p2_temperature: 22.5}, {program: {sunday_p1_hour: 0}}],
    [{...PROGRAM, weekdays_p1_hour: 24}, {}],
    [{...PROGRAM, weekdays_p1_minute: 0.3}, {}],
    [{...PROGRAM, weekdays_p1_temperature: 17.25}, {}],
    [{...PROGRAM, weekdays_p1_temperature: NaN}, {}],
    [{...PROGRAM, weekdays_p1_temperature: Infinity}, {}],
    [{...PROGRAM, weekdays_p1_temperature: "17"}, {}],
    [{...PROGRAM, weekdays_p1_temperature: null}, {}],
    [{...PROGRAM, weekdays_p1_temperature: true}, {}],
    [{...PROGRAM, unexpected: 123}, {}],
    [{...PROGRAM, weekdays_p1_temperature: 50}, {}],
    [{}, {program: PROGRAM}], [null, {}], [[], {}],
    [{saturday_p2_temperature: 22.5}, {program: {...PROGRAM, weekdays_p1_hour: 25}}],
  ];
  for (const [value, state] of invalidCases) {
    const bad = sender(patched);
    await assert.rejects(bad.send(value, state));
    assert.equal(bad.calls.length, 0);
  }
  const rejected = sender(patched, unsafeManufacturer);
  await assert.rejects(rejected.send(PROGRAM), /not supported/);
  assert.equal(rejected.calls.length, 0);
  if (version === "26.148.0") {
    const guard = sender(original, unsafeManufacturer);
    await assert.rejects(guard.send(PROGRAM, {program: PROGRAM}), /not supported/);
    assert.equal(guard.calls.length, 0);
    assert.deepEqual(fzReport(original, [0,0,0,24], unsafeManufacturer, 2), {floor_temperature: 24});
  }
  // Existing legitimate non-midnight first slots are not artificially forced
  // into HA's narrower midnight-aligned subset by the upstream converter.
  const carry = sender(patched);
  const nonMidnight = {...PROGRAM, weekdays_p1_hour: 4};
  const expectedCarry = [...RAW]; expectedCarry[0] = 4;
  assert.equal(await carry.send(nonMidnight, {}), undefined);
  assertBytes(carry.calls, expectedCarry);

  // The TV02 converter still selects write mask from cached working_day,
  // defaults to separate, and stops decoding at first 24-hour boundary.
  const tuya = require(path.join(path.dirname(legacyPath), "tuya.js"));
  const c = tuya.valueConverter.thermostatScheduleDaySingleDP;
  const req = {week_day: "wednesday", schedule: "04:00/20 24:00/22"};
  const a = c.to(req, {state: {}});
  const b = c.to(req, {state: {working_day: "mon_sun"}});
  assert.equal(a[0], 4); assert.equal(b[0], 127);
  assert.equal(a.length, 31);
  const hidden = a.slice(1); hidden[6] = 100; hidden[8] = 250;
  assert.equal(c.from(hidden), c.from(a.slice(1)));
  assert.throws(() => c.to({...req, schedule: "24:00/20"}, {state: {}}), /less than 2/);
  console.log(version + ": original fail reproduced; patch passes full no-cache, poison/stale cache, exact bytes, strict partial, unsafe fingerprint, raw readback/extra-tail and unchanged TV02 checks");
}
(async () => {
  assert.equal(process.argv.length, 4, "Provide two absolute official package legacy.js paths (26.139.0, 26.148.0)");
  await run(path.resolve(process.argv[2]));
  await run(path.resolve(process.argv[3]));
})().catch(err => {console.error(err); process.exitCode = 1;});
