/* Research-only mutation harness. Does NOT modify installed modules, publish MQTT
 * or contact hardware. Usage: node <this file> <ZHC package path> [--baseline]
 * --baseline intentionally runs the acceptance assertions on unmodified code.
 */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const [pkg, mode] = process.argv.slice(2);
assert.equal(require(path.join(pkg, "package.json")).version, "26.139.0");
const filename = path.join(pkg, "dist/devices/sonoff.js");
function replaceOnce(source, old, updated) {
    assert.equal(source.split(old).length, 2, "pinned source anchor changed");
    return source.replace(old, updated);
}
let source = fs.readFileSync(filename, "utf8");
const start = source.indexOf("trvzbtWeeklySchedule: () => {");
const end = source.indexOf("trvzbtReadScheduleOnConfigure:", start);
assert(start > 0 && end > start);
if (mode !== "--baseline") {
    // Limit the mutation to Gen2, not the related TP-WGZBA or first generation.
    let section = source.slice(start, end);
    section = replaceOnce(section,
        "await entity.command(clusterName, scheduleGroupCommandName, { data: payload }, disableDefaultResponseOptions);",
        'await entity.command(clusterName, scheduleGroupCommandName, { data: payload }, {...disableDefaultResponseOptions, sendPolicy: "immediate"});');
    section = replaceOnce(section, "return { weekly_schedule_status: statusText };",
        "return { weekly_schedule_status: statusText, weekly_schedule_native_ack: {bank: toSonoffTrvzbtSchedulePublicGroup(scheduleNum), status: statusText} };");
    // Strict supplementary evidence, without changing existing legacy display
    // mirrors. No sort/filter, padding, conversion of hidden slots or mode.
    section = replaceOnce(section,
        "const result = { [selectedGroupKey]: toSonoffTrvzbtSchedulePublicGroup(scheduleNum) };",
        `const nativeSupported = mode === 1 && dayofweek > 0 && (dayofweek & 0x80) === 0 &&
          numoftrans >= 1 && numoftrans <= 12 && offset === payload.length &&
          transitions[0].transitionTime === 0 &&
          transitions.every((slot, i) => isValidSonoffTrvzbtScheduleTransition(slot) &&
            (i === 0 || slot.transitionTime > transitions[i-1].transitionTime));
        const result = {[selectedGroupKey]: toSonoffTrvzbtSchedulePublicGroup(scheduleNum),
          weekly_schedule_native_report: nativeSupported
            ? {status: "supported_heat_day", bank: toSonoffTrvzbtSchedulePublicGroup(scheduleNum), day_mask: dayofweek,
               slots: transitions.map(({transitionTime,heatSetpoint}) => [transitionTime,heatSetpoint])}
            : {status:"unsupported", bank:toSonoffTrvzbtSchedulePublicGroup(scheduleNum), day_mask:dayofweek}};`);
    source = source.slice(0,start) + section + source.slice(end);
}
const compiled = new Module(filename, module);
compiled.filename = filename;
compiled.paths = Module._nodeModulePaths(path.dirname(filename));
compiled._compile(source, filename);
const definitions = compiled.exports.definitions;
function frame(bank, mask, slots, mode = 1, trailing = []) {
    const payload = [1,0,bank,slots.length,mask,mode];
    for (const [minute, temp] of slots) {
        payload.push(minute & 255, minute >> 8);
        if (mode & 1) payload.push(temp & 255, temp >> 8);
        if (mode & 2) payload.push(0,0);
    }
    return Buffer.from([1,0x5a,0x13,...payload,...trailing]);
}
async function run(modelName, suffix) {
    const model = definitions.find(d => d.model === modelName);
    const extension = model.extend.find(e => e.toZigbee?.some(t => t.key.includes("weekly_schedule_monday")));
    const select = extension.toZigbee.find(t => t.key.includes("schedule_group_to_edit"));
    const set = extension.toZigbee.find(t => t.key.includes("weekly_schedule_monday"));
    const fz = extension.fromZigbee.find(t => t.type.includes("raw"));
    const calls = [];
    const device = {ieeeAddr: "0x000000000000000" + suffix};
    const endpoint = {
        read: async () => { throw Error("Unexpected physical read"); },
        write: async () => { throw Error("Unexpected physical attribute write"); },
        command: async (cluster, command, argument, options) => calls.push({argument, options}),
        getDevice: () => device,
    };
    const convert = data => fz.convert(model,{data,device,endpoint},()=>{},{},{device});
    const message = {schedule_group_to_edit:"2",weekly_schedule_monday:"00:00/18 06:07/21.5 22:00/17"};
    for (const order of ["selector_first","day_first"]) {
        await select.convertSet(endpoint,"schedule_group_to_edit","3",{device,message:{schedule_group_to_edit:"3"}});
        calls.length = 0;
        const s = () => select.convertSet(endpoint,"schedule_group_to_edit","2",{device,message});
        const w = () => set.convertSet(endpoint,"weekly_schedule_monday",message.weekly_schedule_monday,{device,message});
        if (order === "selector_first") { await s(); await w(); } else { await w(); await s(); }
        assert.equal(calls.length,1);
        assert.deepEqual(calls[0].argument.data.slice(0,6),[1,1,1,3,2,1]);
        assert.equal(calls[0].options.sendPolicy,"immediate");
    }
    const good = [[0,1800],[367,2103],[1320,1700]];
    const report = convert(frame(1,2,good)).weekly_schedule_native_report;
    assert.deepEqual(report,{status:"supported_heat_day",bank:"2",day_mask:2,slots:good});
    assert.deepEqual(convert(frame(1,0x12,good)).weekly_schedule_native_report.slots,good);
    assert.equal(convert(frame(2,2,good)),undefined);
    for (const raw of [
        frame(1,0x82,good),frame(1,0x80,good),frame(1,0,good),
        frame(1,2,good,3),frame(1,2,good,0),frame(1,2,good,1,[0]),
        frame(1,2,[[0,1800],[367,400],[1320,1700]]),
        frame(1,2,[[0,1800],[367,2100],[367,2150]]),
        frame(1,2,[[0,1800],[1320,1700],[367,2100]]),frame(1,2,[[10,1800]]),
    ]) assert.equal(convert(raw).weekly_schedule_native_report.status,"unsupported");
    const ack = Buffer.from([1,0x5a,0x13,1,1,1,0]);
    assert.deepEqual(convert(ack).weekly_schedule_native_ack,{bank:"2",status:"success"});
    // An ABA selection generates indistinguishable old and fresh wire bytes.
    // This is intentional evidence that bank-tagging alone CANNOT correlate.
    await select.convertSet(endpoint,"schedule_group_to_edit","3",{device,message:{schedule_group_to_edit:"3"}});
    await select.convertSet(endpoint,"schedule_group_to_edit","2",{device,message:{schedule_group_to_edit:"2"}});
    assert.deepEqual(convert(frame(1,2,good)).weekly_schedule_native_report,report);
    assert.deepEqual(convert(ack).weekly_schedule_native_ack,{bank:"2",status:"success"});
    console.log(modelName + ": exact one immediate weekday command, strict raw evidence, ABA remains uncorrelated");
}
(async () => { await run("TRV-ZBT","1"); await run("TRV-ZBL","2"); })()
    .catch(e => { console.error(e); process.exitCode = 1; });
