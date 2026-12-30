# Contributing thermostat evidence

Want support for another Zigbee2MQTT thermostat? Start with a read-only
model report. You do not need to be a developer or change your heating
configuration to help.

## 1. Find the model

Check the [supported devices](README.md#supported-devices), the
[research matrix](docs/research/zigbee2mqtt-support-matrix.md) and
[existing issues](https://github.com/DanLen97/ha-thermostat-schedule/issues).
If your exact model already has a ticket, add relevant new evidence there
instead of opening a duplicate. Otherwise use the **Thermostat support
request** issue form (when available).

Please include:

- Brand and marketed model, exact Zigbee2MQTT definition model
  (`definition.model`), raw Zigbee model (`model_id`) and manufacturer
  fingerprint (`manufacturer`, e.g. a model-family `_TZE200_...` value).
  Similar-looking devices and the generic TS0601 model are not enough
  to identify a converter.
- Device firmware version and exact Zigbee2MQTT version. Include converter
  and zigbee-herdsman versions if already visible, and whether an external
  converter is in use. Mark unknown details as unknown; don't upgrade.
- Links to the public Zigbee2MQTT device page and official product/manual
  schedule documentation, if available.
- Schedule-related Exposes properties and any already-observed schedule
  report, including names, types, access, units and structure. If available,
  preserve day/group/bank identifiers, slot counts, start vs. end semantics,
  ordering, midnight/carry behavior and any missing/invalid entries.
- What is actually known about behavior: which data is visible, whether
  reports are direct observations or possibly cached, and any already-known
  differences between device display and Zigbee2MQTT. Mark what you observed
  firsthand, what a manual says, and what you infer; unknown is useful.

## 2. Protect your privacy and your heating

GitHub issues are public. Share **only** the relevant, redacted excerpts,
not a whole state dump, `bridge/devices`, `bridge/info`, configuration,
diagnostic archive, screenshot or database.

Remove household or room names, device/HA entity names, actual IEEE/MAC and
network addresses, MQTT topics and broker details, IP/host names, credentials,
tokens, keys, identifiers, habitual temperature/time values, presence data
and personal information. A model-wide manufacturer fingerprint is useful;
a device-specific address is not. Replace personal schedule values with
clearly labelled synthetic examples, preserving field names, slot count,
units, ordering, grouping and special boundaries. If substitutions would
hide the relevant behavior, describe the pattern instead. Never claim a
redacted/synthetic example is the original device report.

**No write tests or configuration changes are required or requested.** Start
with public documentation, existing device information and already-received
reports only. Do not send MQTT SET/GET commands just for this report, change
active bank, operating mode, grouping, schedule, setpoint, OTA/firmware, cache
or other settings; do not reset, re-pair or operate a live heating system
to collect evidence. If further hardware testing is later considered
necessary, maintainers will first review a separate controlled test plan
for isolated, owner-authorized equipment. You can choose not to participate.

## 3. Evidence and acceptance are different

A documentation link, fingerprint or readable schedule is useful but
doesn't guarantee writable support. Automated converter fixtures and mocked
Home Assistant/MQTT tests are not physical hardware tests. A successful
MQTT publish, optimistic echo or uncorrelated status response is not proof
of physical storage, preserved unrelated days, or safe recovery. We keep
write support deferred until the exact contract is established. Some models
have [experimental read-only previews](docs/read-only-preview.md); that
does not establish native write, recovery or storage proof.

Developers should read the [adapter guide](docs/development.md#extending-the-adapter-interface).
Use synthetic fixtures and mocked transport; check exact identity, complete
round-trip data, actual write scope, invalid/missing state, conflict,
confirmation and recovery. Hardware claims must distinguish direct report
observations from independently verified device behavior.

### Current evidence gaps

The following research tickets are not support promises. Public sources
or already-observed redacted evidence are welcome; the outstanding
write/transport proofs below are engineering acceptance requirements,
not instructions to perform experiments:

| Ticket | What would help establish the contract |
| --- | --- |
| [#20 Moes BHT-002/BHT-006](https://github.com/DanLen97/ha-thermostat-schedule/issues/20) | Exact fingerprint/firmware, complete 36-field program structure, independently documented Mon–Fri/Sat/Sun grouping and native boundary behavior; upstream complete-program setter that works with the program absent from converter cache, with reliable direct report evidence. [Audit](docs/research/grouped-schedule-audit.md) |
| [#23 SONOFF Gen2 TRV-ZBT/TRV-ZBL](https://github.com/DanLen97/ha-thermostat-schedule/issues/23) | Exact Gen2 model/firmware and already-observed bank/weekday reports; authoritative native heat-only frame/slot and bank membership semantics, complete bank read and correlated operation evidence, upstream terminal/queue-drain behavior for older uncertain writes. No change of active bank needed for initial evidence. [Audit](docs/research/sonoff-gen2-bank-audit.md) |
| [#24 Tuya TV02-Zigbee family](https://github.com/DanLen97/ha-thermostat-schedule/issues/24) | Exact fingerprint, already-known working-day grouping and visible schedule cardinality/end boundaries; authoritative single-day/group mask effects, preserved hidden tail slots and stable explicit write scope independent of converter cached mode. [Audit](docs/research/tv02-working-day-audit.md) |
| [#25 Danfoss Ally](https://github.com/DanLen97/ha-thermostat-schedule/issues/25) | Exact model/firmware, already-observed schedule-day reports and schedule-specific bounds, dynamic limit/status and carry semantics; upstream correlated readback and proven terminal/queue-drain behavior for sleepy-device writes. [Audit](docs/research/danfoss-ally-followup.md) |
| [#26 Aqara E1 SRTS-A01](https://github.com/DanLen97/ha-thermostat-schedule/issues/26) | Exact model/firmware and already-observed selected-day event structure; authoritative omitted/nonconsecutive-day and overnight carry behavior, lossless native raw fields and exact temperature/cardinality semantics, independently verified complete native report. [Audit](docs/research/aqara-e1-selected-days-audit.md) |

Thank you for helping us make model support more reliable.
