/*
 * Synthetic counterexample and contract model, not an implementation of Z2M,
 * herdsman or Home Assistant. No network, dependencies or actual thermostat.
 * Run: node docs/research/danfoss-queue-proof.cjs
 */
"use strict";
const assert = require("node:assert/strict");

class SimulatedEndpoint {
    schedule = "baseline";
    pending = [];
    // Model only the documented behavior relevant to the counterexample:
    // keep-payload failed SET may queue, a subsequent GET may succeed directly.
    set(plan, {sendPolicy, fail = false}) {
        if (fail) {
            if (sendPolicy === "keep-payload" && !this.pending.includes(plan)) {
                this.pending.push(plan);
            }
            return false;
        }
        this.schedule = plan;
        return true;
    }
    get() { return this.schedule; }
    retry() {
        for (const plan of this.pending.splice(0)) this.schedule = plan;
    }
}

function legacyCounterexample() {
    const endpoint = new SimulatedEndpoint();
    assert.equal(endpoint.set("older-plan", {sendPolicy: "keep-payload", fail: true}), false);
    assert.deepEqual(endpoint.pending, ["older-plan"]);
    assert.equal(endpoint.get(), "baseline"); // newer GET bypasses old pending SET
    assert.equal(endpoint.set("newer-plan", {sendPolicy: "keep-payload"}), true);
    assert.equal(endpoint.get(), "newer-plan"); // appears confirmed, until...
    endpoint.retry();
    assert.equal(endpoint.get(), "older-plan");
}

function immediatePolicyIsOnlyPartialFix() {
    const endpoint = new SimulatedEndpoint();
    assert.equal(endpoint.set("failed-immediate", {sendPolicy: "immediate", fail: true}), false);
    assert.deepEqual(endpoint.pending, []);
    // Earlier external commands are not removed by changing this client's policy.
    endpoint.set("external-older", {sendPolicy: "keep-payload", fail: true});
    endpoint.set("newer-plan", {sendPolicy: "immediate"});
    assert.equal(endpoint.get(), "newer-plan");
    endpoint.retry();
    assert.equal(endpoint.get(), "external-older");
}

// A deliberately hypothetical upstream RPC contract. Proof booleans are not
// available in the existing MQTT API; a real design must implement them at the
// transport boundary (including adapter queue/cancellation), not trust clients.
// Durable state is passed by reference to model reload/restart.
class ProposedGuard {
    constructor(durable) { this.durable = durable; }
    acquire({proof, reviewedBaseline, liveBaseline, requestId}) {
        if (this.durable.quarantined || !proof.queueDrained || !proof.transportQuiescent ||
            !proof.exclusiveLease || !proof.currentProcess || reviewedBaseline !== liveBaseline ||
            typeof requestId !== "string" || !requestId) {
            throw Error("non-eligible");
        }
        // Persist uncertainty BEFORE submitting anything; crashes fail closed.
        this.durable.quarantined = true;
        this.durable.request = requestId;
    }
    complete(result, desired) {
        if (!this.durable.quarantined || result.requestId !== this.durable.request ||
            !result.nativeSetCompleted || !result.correlatedDayRead ||
            !result.queueDrained || !result.transportQuiescent || !result.currentProcess ||
            result.observedPlan !== desired) {
            throw Error("uncertain");
        }
        this.durable.quarantined = false;
        this.durable.request = undefined;
    }
    recover(proof) {
        // Fresh native reports and process-restart evidence alone are insufficient.
        if (!proof.queueDrained || !proof.transportQuiescent ||
            !proof.currentProcess || !proof.explicitReview || !proof.exclusiveLease) {
            throw Error("recovery blocked");
        }
        this.durable.quarantined = false;
        this.durable.request = undefined;
    }
}
const proof = {queueDrained: true, transportQuiescent: true, exclusiveLease: true, currentProcess: true};
function begin(guard, extra = {}) {
    guard.acquire({proof, reviewedBaseline: "baseline", liveBaseline: "baseline", requestId: "op-1", ...extra});
}
const matched = {
    requestId: "op-1", nativeSetCompleted: true, correlatedDayRead: true, observedPlan: "desired",
    queueDrained: true, transportQuiescent: true, currentProcess: true,
};

function proposedGuardCases() {
    const store = {quarantined: false};
    const guard = new ProposedGuard(store);
    assert.throws(() => begin(guard, {proof: {...proof, queueDrained: false}}));
    assert.throws(() => begin(guard, {proof: {...proof, transportQuiescent: false}}));
    assert.throws(() => begin(guard, {proof: {...proof, exclusiveLease: false}}));
    assert.throws(() => begin(guard, {liveBaseline: "changed"}));
    begin(guard);
    assert.equal(store.quarantined, true);
    // Duplicate/in-flight or reload cannot start a second operation.
    assert.throws(() => begin(new ProposedGuard(store)));
    // No matched state from unrelated or uncorrelated GET can clear a pending write.
    for (const changed of [
        {requestId: "late-op"}, {nativeSetCompleted: false}, {correlatedDayRead: false},
        {queueDrained: false}, {transportQuiescent: false}, {currentProcess: false},
        {observedPlan: "other"},
    ]) {
        assert.throws(() => guard.complete({...matched, ...changed}, "desired"));
        assert.equal(store.quarantined, true);
    }
    // A restart signal alone is not a native transport-drained proof.
    assert.throws(() => guard.recover({currentProcess: true, explicitReview: true, exclusiveLease: true}));
    guard.complete(matched, "desired");
    assert.equal(store.quarantined, false);
    begin(guard, {requestId: "op-2"});
    assert.equal(store.quarantined, true);
    assert.throws(() => guard.complete(matched, "desired")); // old operation
    guard.recover({...proof, explicitReview: true});
    assert.equal(store.quarantined, false);
}

legacyCounterexample();
immediatePolicyIsOnlyPartialFix();
proposedGuardCases();
console.log("Synthetic counterexample and guard assertions passed; no actual transport/drain proof.");
