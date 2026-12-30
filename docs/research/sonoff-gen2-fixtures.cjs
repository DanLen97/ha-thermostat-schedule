/* Reproduce synthetic native bank fixtures against the exact converter package.
 * Run: node docs/research/sonoff-gen2-fixtures.cjs <absolute node_modules/zigbee-herdsman-converters> <output JSON>
 * No device, network, MQTT or Home Assistant access.
 */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const [modulePath, output] = process.argv.slice(2);
assert(modulePath && output);
const version = require(path.join(modulePath, "package.json")).version;
assert.equal(version, "26.139.0");
const definitions = require(path.join(modulePath, "dist/devices/sonoff.js")).definitions;

const schedule = "00:00/18 06:07/21.5 22:00/17";
const transitions = [[0, 1800], [367, 2150], [1320, 1700]];
function frame(bank, mask, slots, mode = 1) {
    const payload = [0x01, 0x00, bank, slots.length, mask, mode];
    for (const [minute, temperature] of slots) {
        payload.push(minute & 255, minute >> 8);
        if (mode & 1) payload.push(temperature & 255, temperature >> 8);
        if (mode & 2) payload.push(0, 0);
    }
    return Buffer.from([0x01, 0x5a, 0x13, ...payload]);
}

async function fixtures(modelName, suffix) {
    const model = definitions.find((definition) => definition.model === modelName);
    assert.deepEqual(model.zigbeeModel, [modelName]);
    const scheduleExtension = model.extend.find(
        (extension) => extension.toZigbee?.some((converter) => converter.key?.includes("weekly_schedule_monday")),
    );
    assert(scheduleExtension);
    const select = scheduleExtension.toZigbee.find((converter) => converter.key.includes("schedule_group_to_edit"));
    const setDay = scheduleExtension.toZigbee.find((converter) => converter.key.includes("weekly_schedule_monday"));
    const from = scheduleExtension.fromZigbee.find((converter) => converter.type.includes("raw"));
    const calls = [];
    const device = {ieeeAddr: "0x000000000000000" + suffix};
    const endpoint = {
        read: async () => { throw new Error("Unrequested physical attribute read"); },
        write: async () => { throw new Error("Unrequested physical attribute write"); },
        command: async (cluster, command, argument, options) => calls.push({cluster, command, data: argument.data, options}),
        getDevice: () => device,
    };
    const meta = {device};
    const convert = (data) => from.convert(model, {data, endpoint, device}, () => {}, {}, meta);
    const selectMessage = {schedule_group_to_edit: "2"};
    const selectResult = await select.convertSet(endpoint, "schedule_group_to_edit", "2", {...meta, message: selectMessage});
    const selectCalls = calls.splice(0);
    assert.equal(selectCalls.length, 1);
    assert.deepEqual(selectCalls[0].data, [1, 0, 1]);
    assert.deepEqual(selectCalls[0].options, {disableDefaultResponse: true});

    const saveMessage = {schedule_group_to_edit: "2", weekly_schedule_monday: schedule};
    // Either MQTT key order is safe: the selector converter sees the day and
    // suppresses its read; the schedule converter receives the full message.
    const saveOrders = {};
    for (const order of ["selector_first", "day_first"]) {
        // Simulate an unrelated prior bank selection.
        await select.convertSet(endpoint, "schedule_group_to_edit", "3", {...meta, message: {schedule_group_to_edit: "3"}});
        calls.splice(0);
        const runSelector = () => select.convertSet(endpoint, "schedule_group_to_edit", "2", {...meta, message: saveMessage});
        const runDay = () => setDay.convertSet(endpoint, "weekly_schedule_monday", schedule, {...meta, message: saveMessage});
        let dayResult;
        if (order === "selector_first") { await runSelector(); dayResult = await runDay(); }
        else { dayResult = await runDay(); await runSelector(); }
        const saveCalls = calls.splice(0);
        assert.equal(saveCalls.length, 1);
        assert.deepEqual(saveCalls[0].data.slice(0, 6), [1, 1, 1, 3, 2, 1]);
        assert.deepEqual(saveCalls[0].options, {disableDefaultResponse: true});
        saveOrders[order] = {calls: saveCalls, returned_state: dayResult.state};
    }

    const readCases = {
        monday: frame(1, 0x02, transitions),
        monday_thursday: frame(1, 0x12, transitions),
        different_bank: frame(2, 0x02, transitions),
        away_only: frame(1, 0x80, transitions),
        monday_and_away: frame(1, 0x82, transitions),
        filtered_invalid_slot: frame(1, 0x02, [[0,1800], [367,400], [1320,1700]]),
        invalid_duplicate_minutes: frame(1, 0x02, [[0,1800],[367,2050],[367,2150]]),
        missing_heat_mode: frame(1, 0x02, transitions, 0),
        matching_write_status: Buffer.from([1,0x5a,0x13,1,1,1,0]),
        nonselected_write_status: Buffer.from([1,0x5a,0x13,1,1,2,0]),
    };
    const results = {};
    for (const [name, raw] of Object.entries(readCases)) {
        results[name] = {raw: [...raw], mqtt_report: convert(raw) ?? null};
    }
    assert.deepEqual(results.monday.mqtt_report, {schedule_group_to_edit:"2",weekly_schedule_monday:schedule});
    assert.deepEqual(results.monday_thursday.mqtt_report, {schedule_group_to_edit:"2",weekly_schedule_monday:schedule,weekly_schedule_thursday:schedule});
    assert.equal(results.different_bank.mqtt_report, null);
    assert.deepEqual(results.away_only.mqtt_report, {schedule_group_to_edit:"2"});
    assert.deepEqual(results.monday_and_away.mqtt_report, results.monday.mqtt_report);
    assert.deepEqual(results.matching_write_status.mqtt_report, {weekly_schedule_status:"success"});
    assert.equal(results.nonselected_write_status.mqtt_report, null);
    return {definition_model:model.model, raw_models:model.zigbeeModel, select:{calls:selectCalls,returned_state:selectResult.state}, save_orders:saveOrders, reports:results};
}

(async () => {
    const all = {source: "zigbee-herdsman-converters", version, models: {}};
    all.models["TRV-ZBT"] = await fixtures("TRV-ZBT", "1");
    all.models["TRV-ZBL"] = await fixtures("TRV-ZBL", "2");
    fs.writeFileSync(output, JSON.stringify(all, null, 2) + "\n");
})().catch((error) => { console.error(error); process.exitCode = 1; });
