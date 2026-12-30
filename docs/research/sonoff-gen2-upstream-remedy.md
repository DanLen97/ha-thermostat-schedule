# Gen2 upstream remedy draft (#23), 2026-12-29

Research only, not a released or supported runtime profile. No patched
converter is installed, shipped or recommended. No real thermostat,
MQTT broker or Home Assistant was contacted.

## Latest upstream status

- [Z2M 2.14.4](https://github.com/Koenkk/zigbee2mqtt/releases/tag/2.14.4)
  remains the latest stable release (11eb3b1).
- [ZHC 26.148.0](https://github.com/Koenkk/zigbee-herdsman-converters/releases/tag/v26.148.0)
  is the latest independent converter release (ff5b748, 29 December).
  Both [release source](https://github.com/Koenkk/zigbee-herdsman-converters/blob/v26.148.0/src/devices/sonoff.ts#L3096-L3278)
  and [master source](https://github.com/Koenkk/zigbee-herdsman-converters/blob/master/src/devices/sonoff.ts#L3096-L3278)
  still use the same send options for schedule writes, selected-bank
  mirror, untagged status, and filtering/sorting of native heat
  transitions. The latest source adds typed command frames alongside
  raw ones, not a causal operation token.
- [ZH 11.4.2](https://github.com/Koenkk/zigbee-herdsman/releases/tag/v11.4.2)
  is the latest independent herdsman release (3ea0469).
  [Request policy table](https://github.com/Koenkk/zigbee-herdsman/blob/v11.4.2/src/controller/helpers/request.ts#L8-L48)
  still defaults command ID 19 to keep-payload; current
  [endpoint](https://github.com/Koenkk/zigbee-herdsman/blob/master/src/controller/model/endpoint.ts)
  still queues failed sleepy transactions unless immediate.
- The [TRV-ZBT check-in discussion](https://github.com/Koenkk/zigbee-herdsman-converters/issues/13708)
  also documents a sleepy device with nonzero check-in interval. It is
  corroboration of the need for a queue-safe contract, not firmware
  ordering proof.

These independent release versions are not a validated new Z2M
combination. No released contract remedies the previously observed
blockers. The latest source was inspected remotely; local reproduction
uses the original actual converter package 26.139.0 as pinned in the
prior audit. Network DNS was unavailable from local machine, so no
claim of executing 26.148.0.

## Minimal first upstream changes: draft, partially tested

1. In only the Gen2 trvzbtWeeklySchedule extension, change the
   scheduleGroup SET command options to
   `{...disableDefaultResponseOptions, sendPolicy: "immediate"}`.
   Specifically leave active group, other models, read-on-configure and
   ordinary control alone. This removes herdsman's sleepy request
   queue retry for this command at the documented endpoint seam.
   At this point it does NOT guarantee that an already accepted
   coordinator/parent/device packet cannot execute later or clear
   commands previously queued under the older converter.
2. Keep legacy UI report fields for compatibility, but introduce
   distinguishable **native-only** report evidence containing raw-derived
   bank, day bitmask, ordered exact minute and raw centidegree slots.
   For an editable heat-only subset require all of:
   mode exactly 1; valid weekday bits only (no 0x80);
   1–12 transitions; exact frame length, no trailing bytes;
   strictly increasing minutes starting at midnight; 0–1439
   and 500–3000 centidegrees. Do not silently sort, drop, pad, or round
   native slots. Preserve off-grid reported values exactly for review;
   desired editor writes remain half-degree steps only.
   Unsupported/invalid frame evidence must invalidate eligibility.
   Truncated/unrecognized frame or missing evidence must time out, not
   become a valid native report. Never send a cooling or away schedule.
   A separate field in the draft harness demonstrates the distinction;
   field naming/exposure and invalid-frame semantics need upstream
   review before any consumer uses them.
3. At minimum include the raw-derived bank in every native write
   status. Neither bank tagging nor status success alone establishes
   causal confirmation. A status response is not a physical readback.

The research harness loads the actual unmodified installed JS source
into memory and applies exact single-anchor mutations solely inside
the Gen2 extension (not TP-WGZBA or first generation). It exercises
the real converters with fake endpoint methods and raw synthetic
frames; it never changes the installation. It is a reproducible
draft of changes above, not a compiled upstream TypeScript patch or
a ready PR. Run from repository root with the pinned npm package
installed in a scratch directory:

    node docs/research/sonoff-gen2-upstream-remedy.cjs <absolute-path-to-zigbee-herdsman-converters> --baseline
    node docs/research/sonoff-gen2-upstream-remedy.cjs <absolute-path-to-zigbee-herdsman-converters>

Expected first command fails on missing immediate option; second
passes exact single bank/day commands for both MQTT key orders and
both models, native-only centidegree preservation, valid multi-day
mask, strict rejection of away/cooling/invalid slots/duplicates/
out-of-order/non-midnight/trailing frame bytes, exact bank status,
and an explicit counterexample to causal bank correlation.

## Remaining proof and upstream acceptance

The draft tests intentionally demonstrate A→B→A selection replay:
old A report/ACK and newly generated A report/ACK are indistinguishable
in the current wire payload. Simply attaching a client operation ID
when the frame arrives is wrong, because an old frame can be relabelled.
A device-provided operation token or verified echoed ZCL transaction
sequence number tied to the exact sent frame may solve correlation,
but no such echo contract has been established. A bank response
could be unsolicited and the ZCL counter can wrap. The protocol must
show matching request/response identifiers, complete native bank
read termination/expected day membership and a no-late-response
bound or non-reused transaction ownership. Verify ordering on both
exact models and supported firmware.

For writes, prove that all possibly pending older schedule writes
are terminal, cancelled or reliably drained before accepting newer
reads/review; no HA-local timeout, MQTT ACK, generic status, or simple
process restart constitutes this proof. Immediate policy prevents new
application-level queueing, but source-only fake endpoint tests cannot
prove lower transport/firmware pending commands are gone. Need an
authoritative end-to-end ordering/queue-drain policy with documented
error semantics or fail-closed persistent quarantine until a supported
recovery procedure is proven. Old queued requests and old firmware
responses must not revive across restart, reconnect or profile epoch.
Avoid optimistic state and unrelated mode/active-bank writes.

The future upstream test matrix needs:

- exact one transport command per reviewed bank/day, both key orders;
  never modify active bank, cooling, away or unrelated days;
- old/new request IDs and banks cannot consume each other's ACK or
  report, including same-bank ABA, delayed duplicate, timeout and
  rollover; mismatched status cannot confirm;
- real queued failure, recovery, cancellation/drain and process or
  broker reconnect prove there is no stale write after newer review;
- distinct strict native evidence on each actual day; a complete
  bank read never treats hidden/invalid data or partial bank as valid;
- explicit subsequent independent matching readback, not optimistic
  MQTT echo; static owner-attested transport provenance or stronger
  upstream direct event path not subject to cache replay;
- non-hardware unit tests plus controlled physical device tests on
  both exact models/firmware, including battery sleepy behavior.

Until those proof requirements are met, keep #23 deferred for writable
runtime and do not register an unsupported model in the installed
integration. The standalone proof is useful for an upstream issue/PR
discussion only; none was sent.
