# Guarded schedule setup

[Back to supported devices](../README.md#supported-devices)

**Advanced, opt-in feature.** Bosch BTH-RA and Moes BRT-100-TRV have automated tests but no physical hardware tests. Both cards start read-only. You do not need to change these additional settings for SONOFF TRVZB or Lidl Silvercrest.

## Requirements

- Zigbee2MQTT **2.14.4** with zigbee-herdsman-converters **26.139.0**. Other versions remain read-only for these profiles until verified.
- A trusted MQTT broker: the reviewed Zigbee2MQTT instance must be the sole state publisher for this device topic. No external/downstream MQTT state injection or custom converters/extensions that hide or inject schedule keys. Do not share the same device topic across bridge instances.
- An enabled, successfully interviewed native device with its exact matching model identity and a flat friendly name (no slash).

### Bosch BTH-RA (independent day)

- Exact Zigbee2MQTT definition `BTH-RA`, raw Zigbee model `RBSH-TRV0-ZB-EU` or `RBSH-TRV1-ZB-EU`.
- The thermostat must report all seven days independently, each with a first start at **00:00**, strictly ordered transitions and valid temperatures. The editor supports 1-10 starts per day, 5-30 °C, 1-minute times and 0.1 °C temperature editing. Centidegree reports within range remain visible without rounding; the requested edited day must be explicitly corrected to the tenth-degree grid before a write. A day without an explicit midnight start can depend on the previous day's program and is not accepted. The integration does not add a midnight slot or force a mode.

### Moes BRT-100-TRV (whole program)

- Exact Zigbee2MQTT definition `BRT-100-TRV`, raw model `TS0601`, manufacturer fingerprint `_TZE200_b6wax7g0`, `_TZE200_6y7kyjga` or `_TZE200_qsoecqlk`. The fingerprinted white-label definition `Powerswitch-ZK(W)` (Sibling) is accepted only with `_TZE200_qsoecqlk`. Other similarly named TRVs are not accepted.
- The complete native program has exactly four strictly ordered starts per group: Monday-Friday, Saturday, and Sunday. Every group must start explicitly at **00:00**, with 1-minute start times and integer temperatures from **5-34 °C**. No invented midnight, padding, duplicate or omitted slots; fractional, unknown or otherwise off-grid baseline data blocks the entire program. This limitation also excludes ordinary factory plans that rely on a previous day's temperature before the first start.

The [pinned BRT report converter](https://github.com/Koenkk/zigbee-herdsman-converters/blob/1bd479101c885596a92fd93f813dc59cbccf8585/src/lib/legacy.ts#L2037-L2048) decodes the first twelve records without checking the complete raw frame length. Extra native bytes could therefore be hidden by that converter. The integration validates exactly twelve **reported** entries and its complete write encodes exactly 36 native program bytes, but cannot independently verify upstream raw frame length, storage or firmware behavior. This support is restricted to the documented twelve-record layout; if a device is known or suspected to use a different raw layout, keep it read-only.

<details>
<summary>Example: BRT group editing and whole-program review</summary>

<p align="center">
  <a href="../images/card-grouped.png"><picture><source media="(prefers-color-scheme: dark)" srcset="../images/card-grouped-dark.png"><source media="(prefers-color-scheme: light)" srcset="../images/card-grouped.png"><img src="../images/card-grouped.png" alt="BRT schedule card with three shared day groups, four native start slots and full-week review before saving" width="360"></picture></a>
  <br>
  <sub>Actual card render with synthetic schedules and simulated Home Assistant state. Automated UI verification only, not a physical thermostat test.</sub>
</p>

</details>

## Enable guarded writing

1. **Back up your Zigbee2MQTT configuration and native weekly schedule privately.** Review the settings below with your administrator. They change how the bridge publishes state and may affect other integrations; do not make changes if you cannot safely manage them. If this thermostat was already opted in, first disarm writes by unchecking the confirmation in its Home Assistant **Reconfigure** flow. The integration does not change Zigbee2MQTT settings, restart the bridge, or send setup MQTT commands.
2. In Zigbee2MQTT, manually configure the guarded thermostat device and bridge options shown below. Merge only the relevant values into your existing `configuration.yaml`, keeping all other device entries and settings. Replace the sample IEEE address and friendly name with those of your own paired thermostat. Do not copy the placeholder literally or create a duplicate device. The device options must be effective after any shared `device_options` defaults.

   ```yaml
   mqtt:
     force_disable_retain: false
   advanced:
     cache_state: true
     output: json
   devices:
     "<THERMOSTAT_IEEE_ADDRESS>":
       friendly_name: example_thermostat
       retain: false
       optimistic: false
       filtered_attributes: []
       debounce: 0
       throttle: 0
       filtered_cache:
         - weekly_schedule_monday
         - weekly_schedule_tuesday
         - weekly_schedule_wednesday
         - weekly_schedule_thursday
         - weekly_schedule_friday
         - weekly_schedule_saturday
         - weekly_schedule_sunday
   ```

   Use your existing MQTT base topic (normally `zigbee2mqtt`); the integration's base topic must match it exactly. `advanced.output: attribute_and_json` is also accepted, but `attribute` alone is not. Nonzero debounce/throttle, optimistic or retained device state, or filtering schedule fields out of published state prevents verification. The list above is for **Bosch only**. For **BRT-100-TRV / Powerswitch-ZK(W)**, replace the entire per-device cache list with the following single key:

   ```yaml
   filtered_cache:
     - programming_mode
   ```

   Each guarded thermostat must explicitly have exactly its own schedule key(s) (literal names or correctly anchored forms), not a broad wildcard, a shared setting alone or the other model's list.

3. **Restart the entire Zigbee2MQTT process after saving these settings.** Restarting Home Assistant or refreshing the dashboard does not clear the Zigbee2MQTT in-memory state cache. Verify the bridge version/configuration is active and no restart is pending. A false restart-required flag is not proof that the process actually restarted. Keep the confirmed static configuration unchanged.
4. Add the guarded thermostat in Native Heating Schedule, or select its existing integration entry in **Settings > Devices & services** and choose **Reconfigure**. In **Conditional schedule writes**, enable **I confirm the static configuration and Zigbee2MQTT restart.** (off by default). Only confirm if you applied the exact settings before an actual bridge process restart. This is your attestation, not automatic modification or independent proof of a restart.
5. Wait for the card to receive fresh qualifying state reports. First it must see ordinary non-retained device telemetry without schedule fields, then seven separate valid non-retained day reports for Bosch, or one complete fresh non-retained `programming_mode` report for BRT. If the device does not naturally send all required reports, the card remains read-only. Do not use a forced MQTT read, switch the operating mode, or try to bypass a read-only card.

Before any relevant Zigbee2MQTT configuration change, stop editing/saving and disarm the integration via Reconfigure (uncheck confirmation). After applying the settings, restart the entire Zigbee2MQTT process and explicitly attest again in Reconfigure. Any observed invalid or incompatible bridge policy while opted in revokes the integration's confirmation persistently. A temporary outage or missing report resets freshness, but does not itself revoke consent. The integration does not silently re-enable a revoked confirmation; reconfigure after applying the settings and restarting Zigbee2MQTT.

## Why the card may stay read-only

Zigbee2MQTT normally merges cached schedule fields into unrelated state updates. That can look like a new schedule report even when no new schedule came from the thermostat. Filtering the model's exact schedule key(s) out of the cache, turning off optimistic publishing, and avoiding retention, debounce and throttle reduces this ambiguity. After a bridge restart (and after reconnect, rebind or lost verification), the integration first needs one qualifying non-retained schedule-free telemetry message (battery 0-100%, local temperature -100 to 100 °C, or link quality 0-255). Only then do the required schedule reports qualify: Bosch needs all seven fresh separate day reports, BRT needs one fresh complete program report with all twelve slots. Retained state, invalid/missing or incomplete native schedules, and ambiguous aggregate day reports do not qualify. The entire affected native scope must be known, valid and fresh before saving.

A Home Assistant integration/entity reload does not release an unresolved prior MQTT publish. Guarded operations share a lock for the exact base topic and IEEE address until that original publish actually finishes or is cancelled. While it is still in flight, a newly loaded card may display reports but cannot save. After release it needs a new schedule-free telemetry barrier, fresh complete schedule evidence and another explicit review. Do not retry merely because a reload completed.

Check the schedule sensor's `report_policy_status` attribute in Home Assistant if writing is blocked:

| Status | Meaning |
| --- | --- |
| `owner_confirmation_required` | Complete the settings and restart yourself, then confirm via setup or Reconfigure. |
| `waiting_for_verified_bridge_policy` | Bridge settings/version/metadata have not been verified. Check the exact effective configuration and restart status. |
| `waiting_for_schedule_free_telemetry` | Wait for a normal non-retained state message without schedule fields. |
| `waiting_for_fresh_midnight_week` | Bosch: wait for seven separate valid midnight-aligned day reports. Missing or invalid days block the entire week. |
| `waiting_for_fresh_program` | BRT: wait for a complete fresh valid twelve-slot program. A fractional, missing, malformed or non-midnight slot/group blocks all writes. |
| `ready` | The report policy and complete native baseline are eligible; explicit review/save and other identity/availability/conflict checks still apply. |

The integration does not issue automatic `/get` commands, clear schedules, switch the thermostat's operating mode, change its live setpoint, or write Zigbee2MQTT configuration. Each save is one non-retained integration MQTT publish for the reviewed native scope. Bosch writes only the reviewed changed day; the pinned converter can perform internal readback/retry commands after a Home Assistant timeout. BRT publishes the complete twelve-slot program once, never a loop of daily writes. Its shared weekday group applies to all five weekdays; BRT requires an explicit full-program review and has no Copy day/group action. It cannot add or remove a start slot; it edits exactly four starts per group. Editing a selected group changes its local draft only, and the complete reviewed original program must still match before Save. The underlying wire report contains no request ID. Confirmation means a matching eligible report was observed, not necessarily a device-correlated response to that particular publish or proof of physical storage/execution. After a timeout, mismatch or other uncertain failure, wait for fresh complete native-scope evidence and review before explicitly retrying. A BRT operation that fails does not automatically retry or confirm on a late report; the schedule-free telemetry barrier and a new complete program review must be satisfied again. A confirmed scope result is also tied to the exact confirmed `scope_epoch` (`save_operation.confirmed_scope_epoch`). If the program or eligibility has changed since confirmation, the old result cannot clear a draft or show success, even if the same program later returns. For BRT, `scope_write_eligible` must be true before Save; the ordinary `write_eligible_days` list remains empty by design. If any requirement cannot be satisfied, leave the card read-only.

## Evidence

- [Pinned Zigbee2MQTT 2.14.4 core](https://github.com/Koenkk/zigbee2mqtt/tree/11eb3b11ecf942e1668ffefa250dc039734e30c6), including [state caching](https://github.com/Koenkk/zigbee2mqtt/blob/11eb3b11ecf942e1668ffefa250dc039734e30c6/lib/state.ts), [MQTT publishing](https://github.com/Koenkk/zigbee2mqtt/blob/11eb3b11ecf942e1668ffefa250dc039734e30c6/lib/extension/publish.ts) and [version dependencies](https://github.com/Koenkk/zigbee2mqtt/blob/11eb3b11ecf942e1668ffefa250dc039734e30c6/package.json).
- [Official device options](https://www.zigbee2mqtt.io/guide/configuration/devices-groups.html) and [MQTT configuration](https://www.zigbee2mqtt.io/guide/configuration/mqtt.html) describe effective device defaults, filtered cache, retention and state output.
- [Pinned BTH-RA definition](https://github.com/Koenkk/zigbee-herdsman-converters/blob/1bd479101c885596a92fd93f813dc59cbccf8585/src/devices/bosch.ts#L697) and [native schedule converter](https://github.com/Koenkk/zigbee-herdsman-converters/blob/1bd479101c885596a92fd93f813dc59cbccf8585/src/lib/bosch.ts#L4230-L4500).
- [Pinned BRT definition](https://github.com/Koenkk/zigbee-herdsman-converters/blob/1bd479101c885596a92fd93f813dc59cbccf8585/src/devices/moes.ts#L1786-L1845), [program report decoder](https://github.com/Koenkk/zigbee-herdsman-converters/blob/1bd479101c885596a92fd93f813dc59cbccf8585/src/lib/legacy.ts#L2037-L2048) and [program setter](https://github.com/Koenkk/zigbee-herdsman-converters/blob/1bd479101c885596a92fd93f813dc59cbccf8585/src/lib/legacy.ts#L4970-L4992) corroborate the fixed scope and integer subset. The half-degree setter truncates fractional input; never round it to enable saving.
- [Pinned research and contract matrix](research/zigbee2mqtt-support-matrix.md), [issue #19](https://github.com/DanLen97/ha-thermostat-schedule/issues/19) and [issue #21](https://github.com/DanLen97/ha-thermostat-schedule/issues/21).
