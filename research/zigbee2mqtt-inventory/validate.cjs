"use strict";
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const out=path.resolve(process.argv[2]||"../../docs/research");
const inventory=JSON.parse(fs.readFileSync(path.join(out,"zigbee2mqtt-inventory.json"),"utf8"));
const {pins,summary,entries,base_definitions,remaining_audit_by_source}=inventory;
assert.equal(pins.documentation_commit,"df4e470e8babfbbcc87d506cc8a65b27fc1596f6");
assert.equal(pins.converter_commit,"1bd479101c885596a92fd93f813dc59cbccf8585");
assert.equal(pins.converter_version,"26.139.0");
assert.equal(entries.length,349);
assert.equal(summary.catalogue_total,6037);
assert.equal(new Set(entries.map(r=>r.documentation)).size,317);
assert.equal(new Set(entries.map(r=>[r.vendor,r.marketed_model,r.documentation_model].join("\0"))).size,349);
assert.equal(Object.keys(base_definitions).length,254);
assert.equal(Object.values(base_definitions).flat().length,349);
assert.deepEqual(summary.identity_counts,{base_definition:254,fingerprinted_white_label:63,marketed_white_label:32});
assert.deepEqual(summary.status_counts,{blocked_conflicting_contract:1,candidate_unverified:177,excluded_flag_only:14,existing_supported:2,no_detected_native_schedule:155});
assert.equal(summary.status_unique_base_definitions.candidate_unverified,104);
assert.deepEqual(summary.implementation_status_counts,{conditional_implemented_development_branch:3,existing_implemented_owner_reported:2,not_implemented:344});
const reviewed=new Set(),pending=new Set();
for(const e of entries){
 assert(e.identity&&e.identity.base_definition_id);
 assert(e.documentation.includes(pins.documentation_commit));
 assert(e.source.includes(pins.converter_commit));
 assert(e.source_model_links.length>=1);
 assert(e.source_model_links.every(l=>l.includes(pins.converter_commit)&&/#L\d+$/.test(l)));
 assert(/^[a-f0-9]{64}$/.test(e.documentation_sha256));
 assert(/^[a-f0-9]{64}$/.test(e.source_sha256));
 assert(Array.isArray(e.identity.base_fingerprints)&&Array.isArray(e.identity.white_label_fingerprints));
 for(const field of e.schedule_evidence){
   if(field.access){
     assert.equal(field.access.state,Boolean(field.access.mask&1));
     assert.equal(field.access.set,Boolean(field.access.mask&2));
     assert.equal(field.access.get,Boolean(field.access.mask&4));
   }
 }
 assert(e.review_reason);
 if(e.status==="existing_supported")assert.equal(e.physical,"owner_reported_edit_and_save");
 else assert.equal(e.physical,"not_tested");
 if(e.contract_review){
   reviewed.add(e.identity.base_definition_id);
   assert(e.contract_review.reason&&e.contract_review.status);
   assert(fs.existsSync(path.join(out,e.contract_review.audit)));
   for(const audit of e.contract_review.additional_audits||[])assert(fs.existsSync(path.join(out,audit)));
 }else if(e.status==="candidate_unverified")pending.add(e.identity.base_definition_id);
}
assert.equal(summary.reviewed_base_definitions,reviewed.size);
assert.equal(summary.pending_candidate_base_definitions,pending.size);
assert.equal(pending.size,0,"Every surfaced candidate must have a manual review outcome");
assert(entries.filter(e=>e.status==="excluded_flag_only"||e.status==="blocked_conflicting_contract").every(e=>e.contract_review));
assert.deepEqual([...pending].sort(),Object.values(remaining_audit_by_source).flat().sort());
const byModel=model=>entries.find(r=>r.marketed_model===model);
assert.equal(byModel("TRVZB").native_contract.max_transitions,6);
assert.equal(byModel("368308_2010").native_contract.max_transitions,9);
assert.equal(byModel("TS0601_thermostat_4").status,"blocked_conflicting_contract");
assert.equal(byModel("BTH-RA").implementation_status,"conditional_implemented_development_branch");
assert.equal(byModel("BTH-RA").physical,"not_tested");
assert.equal(byModel("BHT-002").implementation_status,"not_implemented");
assert.equal(byModel("BHT-002").contract_review.status,"blocked_cache_dependency");
assert.equal(byModel("BRT-100-TRV").implementation_status,"conditional_implemented_development_branch");
assert.equal(byModel("BRT-100-TRV").physical,"not_tested");
assert.equal(byModel("Powerswitch-ZK(W)").implementation_status,"conditional_implemented_development_branch");
assert.equal(byModel("Powerswitch-ZK(W)").physical,"not_tested");
assert.deepEqual(byModel("Powerswitch-ZK(W)").identity.white_label_fingerprints,[{manufacturerName:"_TZE200_qsoecqlk"}]);
assert.deepEqual(entries.filter(r=>r.implementation_status==="conditional_implemented_development_branch").map(r=>r.marketed_model).sort(),["BRT-100-TRV","BTH-RA","Powerswitch-ZK(W)"]);
assert(byModel("SEA801-Zigbee/SEA802-Zigbee").notes.length>0);
assert(byModel("ZHT-S01").family.includes("individual_group_fields"));
assert(byModel("R7067").schedule_evidence.some(e=>e.name==="programming_mode1"&&e.access.mask===0));
assert(byModel("R7067").schedule_evidence.some(e=>e.name==="programming_mode2"&&e.access.mask===0));
assert(byModel("BHT-002").family.includes("whole_week_or_custom"));
assert.equal(byModel("BRT-100-TRV").status,"excluded_flag_only");
assert(byModel("BRT-100-TRV").contract_review);
const csv=fs.readFileSync(path.join(out,"zigbee2mqtt-inventory.csv"),"utf8");
assert.equal(csv.trimEnd().split("\n").length,350);
const matrix=fs.readFileSync(path.join(out,"zigbee2mqtt-support-matrix.md"),"utf8");
assert(matrix.includes("not an unrestricted supported-device list"));
assert(matrix.includes("No physical hardware tests were performed for new models"));
console.log("Inventory invariants passed: 349 rows, 317 docs, 254 bases, exact pins, all audit files, "+reviewed.size+" reviewed bases, "+pending.size+" pending candidate bases.");