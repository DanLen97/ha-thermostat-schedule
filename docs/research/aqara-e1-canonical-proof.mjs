// Offline research proof only. No imports from the integration, network, Zigbee or MQTT.
// This models the currently documented public duty of a proposed strict upstream
// canonicality check. It is not a converter, a supported-device contract, or a
// claim about physical execution. See aqara-e1-upstream-remedy.md.
import assert from 'node:assert/strict';

const DAY = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const DEFAULT = '043e01e0000009600438000006a405640000089881e000000898';
const FACTORY = Buffer.from(DEFAULT, 'hex');
const FACTORY_TEXT = 'mon,tue,wed,thu,fri|8:00,24.0|18:00,17.0|23:00,22.0|8:00,22.0';
const slots = [2, 8, 14, 20];

// Model the published decoding of the observable fields, preserving integer cents.
function extract(buffer) {
  return {
    days: DAY.filter((_, i) => (buffer[1] & (1 << (i + 1))) !== 0),
    events: slots.map(offset => ({ minute: buffer.readUInt16BE(offset) & 0x7fff,
      cents: buffer.readUInt16BE(offset + 4) })),
  };
}
function validate(plan) {
  assert.ok(Array.isArray(plan.days) && plan.days.length > 0);
  assert.deepEqual(DAY.filter(day => plan.days.includes(day)), plan.days);
  assert.equal(plan.events.length, 4);
  let elapsed = 0;
  for (const [i, event] of plan.events.entries()) {
    assert.ok(Number.isInteger(event.minute) && event.minute >= 0 && event.minute < 1440);
    assert.ok(Number.isInteger(event.cents) && event.cents >= 500 && event.cents <= 3000);
    if (i > 0) {
      const duration = (event.minute - plan.events[i - 1].minute + 1440) % 1440;
      assert.ok(duration >= 60);
      elapsed += duration;
    }
  }
  assert.ok(elapsed <= 1440);
}
function encodeCanonical(plan) {
  validate(plan);
  const buffer = Buffer.alloc(26);
  buffer[0] = 4;
  DAY.forEach((day, i) => { if (plan.days.includes(day)) buffer[1] |= 1 << (i + 1); });
  plan.events.forEach((event, i) => {
    const nextDay = i > 0 && event.minute < plan.events[i - 1].minute;
    buffer.writeUInt16BE(event.minute | (nextDay ? 0x8000 : 0), slots[i]);
    buffer.writeUInt16BE(event.cents, slots[i] + 4);
  });
  return buffer;
}
function decodeCanonical(buffer) {
  assert.ok(Buffer.isBuffer(buffer) && buffer.length === 26);
  const plan = extract(buffer);
  validate(plan);
  // Require exact equality with proposed canonical representation, not just
  // the exposed fields. This rejects unknown bits/bytes instead of rewriting.
  assert.ok(encodeCanonical(plan).equals(buffer), 'Noncanonical native frame');
  return plan;
}
function parseExact(text) {
  assert.equal(typeof text, 'string');
  const [dayString, ...segments] = text.split('|');
  assert.equal(segments.length, 4);
  const plan = { days: dayString.split(','), events: segments.map(segment => {
    const match = /^(\d{1,2}):(\d{2}),(\d{1,2})(?:\.(\d{1,2}))?$/.exec(segment);
    assert.ok(match, 'Expected H:MM and decimal temperature with <=2 decimal digits');
    const hour = Number(match[1]);
    const minute = Number(match[2]);
    assert.ok(hour < 24 && minute < 60);
    const cents = Number(match[3]) * 100 + Number((match[4] ?? '').padEnd(2, '0'));
    return { minute: hour * 60 + minute, cents };
  }) };
  validate(plan);
  return plan;
}
function stringifyExact(plan) {
  validate(plan);
  return [plan.days.join(','), ...plan.events.map(({ minute, cents }) => {
    const decimal = String(cents % 100).padStart(2, '0').replace(/0$/, '');
    return `${Math.floor(minute / 60)}:${String(minute % 60).padStart(2, '0')},${Math.floor(cents / 100)}.${decimal}`;
  })].join('|');
}
const canonical = decodeCanonical(FACTORY);
assert.equal(stringifyExact(canonical), FACTORY_TEXT);
assert.deepEqual(encodeCanonical(parseExact(FACTORY_TEXT)), FACTORY);
assert.deepEqual(canonical.events.map(e => e.minute), [480, 1080, 1380, 480]);
assert.equal(canonical.events[2].cents, canonical.events[3].cents);

const mutations = [[0, 5], [1, 0x3f], [4, 1], [8, FACTORY[8] | 0x80], [20, FACTORY[20] & 0x7f]];
for (const [offset, value] of mutations) {
  const alternate = Buffer.from(FACTORY); alternate[offset] = value;
  assert.deepEqual(extract(alternate), canonical);
  assert.throws(() => decodeCanonical(alternate), /Noncanonical native frame/);
}
for (const invalid of [FACTORY.subarray(0, 25), Buffer.concat([FACTORY, Buffer.from([0])]), Buffer.alloc(0)]) {
  assert.throws(() => decodeCanonical(invalid));
}
const noDays = Buffer.from(FACTORY); noDays[1] = 0;
assert.throws(() => decodeCanonical(noDays));
for (const invalid of [
  'mon,mon|8:00,24|18:00,17|23:00,22|8:00,22',
  'fri,mon|8:00,24|18:00,17|23:00,22|8:00,22',
  '|8:00,24|18:00,17|23:00,22|8:00,22',
  'mon|8:00,24|8:59,17|23:00,22|8:00,22',
  'mon|8:00,24|18:00,17|23:00,22|9:00,22',
  'mon|8:00,24|2:00,17|1:00,22|8:00,22',
  'mon|8:00,24.001|18:00,17|23:00,22|8:00,22',
  'mon|8:00,4.99|18:00,17|23:00,22|8:00,22',
  'mon|8:00,30.01|18:00,17|23:00,22|8:00,22',
  'mon|8:00,NaN|18:00,17|23:00,22|8:00,22',
  'mon|8:00,20junk|18:00,17|23:00,22|8:00,22',
  'mon|8:00,2e1|18:00,17|23:00,22|8:00,22',
  'mon|24:00,24|18:00,17|23:00,22|8:00,22',
  'mon|8:60,24|18:00,17|23:00,22|8:00,22',
]) assert.throws(() => parseExact(invalid));

// Demonstrate exact hundredths on each slot over the entire raw range, without
// claiming firmware accepts hundredths or that the fourth temperature executes.
let truncationCount = 0;
for (let cents = 500; cents <= 3000; cents++) {
  const floating = Buffer.alloc(2);
  floating.writeUInt16BE((cents / 100) * 100);
  if (floating.readUInt16BE() !== cents) truncationCount++;
  for (let i = 0; i < 4; i++) {
    const plan = structuredClone(canonical);
    plan.events[i].cents = cents;
    const roundTrip = decodeCanonical(encodeCanonical(parseExact(stringifyExact(plan))));
    assert.deepEqual(roundTrip, plan);
  }
}
assert.ok(truncationCount > 0);
console.log(`Factory fixture and all ${mutations.length} lossy mutations checked; invalid lengths, membership, times, temperatures rejected.`);
console.log(`10004 exact integer-cent slot round trips passed; published float encoding lost a hundredth at ${truncationCount}/2501 values on this Node runtime.`);
console.log('Offline protocol proposal only; actual device execution and upstream acceptance remain unverified.');
