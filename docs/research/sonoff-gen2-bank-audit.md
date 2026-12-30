# SONOFF Gen2 bank-aware schedule contract (#23)

**Decision: writes blocked on the reviewed upstream versions.** Both exact
models have a reproducible bank-qualified visible-weekday format; the
upstream sleepy device queue prevents trustworthy recovery after an
uncertain physical write. Do not register either with a write-capable
profile, add bank selection/read/write services, or advertise hardware
support from this proof.

## Primary sources and identity

- Zigbee2MQTT [2.14.4](https://github.com/Koenkk/zigbee2mqtt/tree/11eb3b11ecf942e1668ffefa250dc039734e30c6),
  converters [26.139.0 / 1bd47910](https://github.com/Koenkk/zigbee-herdsman-converters/tree/1bd479101c885596a92fd93f813dc59cbccf8585),
  zigbee-herdsman [11.3.0](https://github.com/Koenkk/zigbee-herdsman/tree/v11.3.0).
- Converter [SONOFF TRV-ZBT](https://github.com/Koenkk/zigbee-herdsman-converters/blob/v26.139.0/src/devices/sonoff.ts#L10474-L10795)
  and [TRV-ZBL](https://github.com/Koenkk/zigbee-herdsman-converters/blob/v26.139.0/src/devices/sonoff.ts#L11032-L11260)
  definitions use the same trvzbtWeeklySchedule and
  trvzbtReadScheduleOnConfigure extensions. Each exact definition.model
  equals its sole raw Zigbee model ID, respectively TRV-ZBT and TRV-ZBL.
  Neither is legacy TRVZB. No additional manufacturer fingerprint is
  required by these exact Zigbee model definitions; no invented aliases.
- Official [TRV-ZBT](https://www.zigbee2mqtt.io/devices/TRV-ZBT.html#schedule-group-to-edit)
  and [TRV-ZBL](https://www.zigbee2mqtt.io/devices/TRV-ZBL.html#schedule-group-to-edit)
  device docs agree on bank selection, seven daily text properties, twelve
  maximum transitions, 5–30 °C and 0.5 °C editor step.
- SONOFF's [Gen2 guide, section 5](https://sonoff.tech/en-fr/blogs/news/sonoff-trv-gen2-smart-radiator-valve-guide-installation-features-faq)
  describes three independent programs and one active in Auto mode.
  [Product details](https://sonoff.tech/products/sonoff-trv-gen2-zigbee-thermostatic-radiator-valve-trv-zbt)
  cite Z2M 2.12.1+ for full features. The manufacturer's firmware v1.1.0
  guide reports connectivity/recalibration fixes, not schedule-wire changes.
  The converter's definition version is not a firmware guarantee; firmware
  compatibility and actual hardware application are not verified here.

A future guarded profile should require exact supported/enabled
successful-interviewed native metadata, flat nonambiguous device topic,
all seven weekly_schedule_<day> text access=ALL (7), the active/edit
selectors enum access=ALL values "1","2","3", strict JSON, exact pinned
runtime and explicit owner provenance-policy confirmation, as for the
other conditional contracts.

## Exact bank routing and readback

[Converter source](https://github.com/Koenkk/zigbee-herdsman-converters/blob/v26.139.0/src/devices/sonoff.ts#L2970-L3202):
public bank strings "1", "2", "3" map to internal numbers 0, 1, 2.
schedule_active_group is physical active attribute
weeklyScheduleActiveNum; do **not** write it. schedule_group_to_edit
is converter-local selection cache keyed by device IEEE, falling back
to cached active group, then 0, if no explicit group is supplied.
Never depend on this fallback for a write.

A user explicitly selecting bank "2" would send to exact IEEE
/set only {"schedule_group_to_edit":"2"}. The selection converter
sets its local cache then invokes bank read payload [01,00,01]
(hexadecimal) for the actual bank. This does not activate the bank. The
raw response converter accepts only responses whose physical response
bank equals the current selected cache; it derives the MQTT bank tag
from raw response payload byte 2, **not** from MQTT's previous state.
One packet can cover multiple weekday bits, but all emitted day strings
are identical because they came from the same raw transition list.

A hypothetical user-confirmed day write to bank "2" would use one message
{"schedule_group_to_edit":"2","weekly_schedule_monday":"00:00/18 06:07/21.5 22:00/17"}.
The actual schedule converter reads explicit bank from full meta.message,
selects bank 1 internal, and sends command [01,01,01,03,02,01,...]
(three slots, Monday mask 0x02, heat mode).
It also changes converter-local editing selection; this must be explicit
in the UI review, never a hidden or automatically restored selection.
The selector converter suppresses a separate read if the message contains
a schedule day; both key orders emit one identical bank/day transport
command, not a physical active attribute write. Z2M's
[publish extension](https://github.com/Koenkk/zigbee2mqtt/blob/11eb3b11ecf942e1668ffefa250dc039734e30c6/lib/extension/publish.ts)
passes full original message to each converter.

The setter returns optimistic state; raw write acknowledgement reports
only weekly_schedule_status (success/fail, no explicit bank or request
ID), not a schedule readback. With optimistic disabled, neither status
nor selector-only data confirms anything. Read responses have no MQTT
request correlation or full-week transport marker. Require all seven
explicit valid bank-tagged reports in an explicit read epoch; reject
unknown/conflicting/suppressed/retained/aggregate data rather than
assuming missing days. Do not claim that a matching later report proves
a specific physical command was applied, or that a read is ordered after
a queued write.

The [format/parser](https://github.com/Koenkk/zigbee-herdsman-converters/blob/v26.139.0/src/devices/sonoff.ts#L1028-L1110)
uses integer start minutes, 1–12, first exactly 00:00, 5–30 °C.
Although the setter regex accepts centidegrees, published editor step is
0.5 °C; the pure diagnostic codec preserves exact visible in-range
centidegrees and adjacent equal slots, rejects ambiguous repeated minutes,
and permits only half-degree desired values. No padding or silent rounding.

**Lossy raw decoder caveat.** The converter rejects truncation but sorts
and drops invalid transitions, does not expose raw frame mode or trailing
bytes, and ignores cooling setpoints. Also the generic ZCL
[weekday mapping](https://github.com/Koenkk/zigbee-herdsman-converters/blob/v26.139.0/src/lib/constants.ts#L73-L82)
includes bit7 away/vacation, but the Gen2 extension exposes only bits
0–6. Actual firmware away/vacation behavior is unverified. A visible
weekday-only write uses exactly one of bits 0–6, never bit7, and never
a blind whole-week rewrite. MQTT cannot reconstruct hidden/filtered
slots or prove their preservation. The fixture demonstrates this loss
rather than inventing replacement data.

## Material blocker: queued commands

The proprietary customSonoffTrvzbt.scheduleGroup command is ID
0x13 (19). Both selector read and day write pass
disableDefaultResponseOptions, without explicit immediate send policy.
In pinned herdsman
[Request constructor](https://github.com/Koenkk/zigbee-herdsman/blob/v11.3.0/src/controller/helpers/request.ts#L8-L48),
the default is looked up by command ID regardless of frame type,
and entry 19 is **keep-payload**. In
[Endpoint.sendRequest](https://github.com/Koenkk/zigbee-herdsman/blob/v11.3.0/src/controller/model/endpoint.ts#L388-L416),
a failed transmission to a device with nonzero pendingRequestTimeout
may be enqueued for future transmissions. A new read is attempted
directly; it does not wait for all older requests to drain.
[RequestQueue.filter](https://github.com/Koenkk/zigbee-herdsman/blob/v11.3.0/src/controller/helpers/requestQueue.ts#L63-L88)
merges duplicate keep-payload requests only if payloads are identical.

An uncertain write [01,01,bank,...] and subsequent bank read
[01,00,bank] differ, so a newer successful read/observed CAS may
precede a later application of the old queued write. The
[Device implementation](https://github.com/Koenkk/zigbee-herdsman/blob/v11.3.0/src/controller/model/device.ts)
derives pending timeout from check-in interval/poll-control and can
change it dynamically; normal bridge/device MQTT metadata does not
prove zero pending requests or queue drain. No hardware evidence
establishes this behavior absent on either Gen2 raw model.

Thus no bounded HA timeout, later read, selected bank token, MQTT ACK,
or local per-entity lock suffices to establish recovery from an
uncertain write. A process restart alone is not demonstrated to clear
every adapter/parent/device pending transport. Do not invent a
confirmation timeout as a queue-drain guarantee. Keep runtime writes
blocked until upstream implements explicit immediate no-deferred-send
behavior for this particular command **and** a trustworthy matching
readback/uncertain-operation recovery is reviewed, or the upstream
exposes a reliable queue-drain/cancel and physical ordering mechanism
with a verified recovery protocol. No automatic retry or rollback.

## Future shared backend/interface (proposal only)

If the upstream blocker is resolved, a guarded-day profile can reuse
the shared static owner-attested transport policy (exact core/converter
pin, optimistic=false, filtered_cache for all seven day keys plus bank
selection, active group and status, no filtered attributes, debounce
or throttle, retain=false, full Z2M restart after policy changes).
After verified policy and schedule-free normal nonretained telemetry
barrier, allow direct bank-tagged identical day frame shape instead
of generalized multi-key cached payloads. Treat any mixed status/active
+ day aggregate, unknown or mismatched bank, duplicate JSON field or
changed context as an invalidation, never confirmation.

- Explicit authenticated read action, exact loaded schedule sensor,
  bank and device identity; one lifetime operation/transport lock
  shared across read/select/save/verify and unload/reload.
- User click reads active-bank context, then explicitly selects desired
  converter-local edit bank and reads it. No select on card load, no
  active/mode change; no hidden restore. Read completes only after all
  seven valid native day reports for same bank, after successful
  transport; contradictory bank/context invalidates whole epoch.
- Exact immutable epoch bound to profile, device, selected bank and all
  seven exact visible day plans/context. No cross-bank or legacy
  day-service writes. Save requires explicit target bank, day, epoch,
  baseline and any same-bank copied source CAS; only exact one
  weekday command, no optimistic state. One dirty day initially.
- Verify is a separate explicit request for the same pending save,
  with immutable bank/epoch/request identity and a bounded single
  read attempt; no automatic retry. Matching exact later direct
  report after successful transport may be evidence, not physical
  proof. A failed/mismatching/late result blocks and invalidates
  review. The queued-command recovery problem above must be resolved
  independently before enabling any write.

## Reproducible synthetic fixture

sonoff-gen2-fixtures.cjs loads the actual pinned npm converter package,
uses only fake endpoint methods (any active attribute write would throw),
passes synthetic raw buffers through its published fromZigbee converter and
exercises the toZigbee selectors and day converter in both key orders.
sonoff-gen2-fixtures.json records the actual output for each exact model.
No real device, MQTT or gateway was contacted. The pure codec/test branch
checks exact bank/day selection, actual read and write fixtures, multi-day
equal frames, untagged/unknown/ambiguous reports, exact visible slot
preservation, missing heat and unsupported bit7 caveats.
