# Bosch BTH-RA: conditional schedule setup

[Back to supported devices](../README.md#supported-devices)

**Advanced, opt-in feature.** Bosch BTH-RA has automated tests but no physical hardware test. The card starts read-only. You do not need to change these additional settings for SONOFF TRVZB or Lidl Silvercrest.

## Requirements

- Zigbee2MQTT **2.14.4** with zigbee-herdsman-converters **26.139.0**. Other versions remain read-only for this adapter until verified.
- A trusted MQTT broker: the reviewed Zigbee2MQTT instance must be the sole state publisher for this device topic. No external/downstream MQTT state injection or custom converters/extensions that hide or inject schedule keys. Do not share the same device topic across bridge instances.
- Exact Zigbee2MQTT definition `BTH-RA`, raw Zigbee model `RBSH-TRV0-ZB-EU` or `RBSH-TRV1-ZB-EU`; an enabled, successfully interviewed device and a flat friendly name (no slash).
- The thermostat must report all seven days independently, each with a first start at **00:00**, strictly ordered transitions and valid temperatures. The editor supports 1-10 starts per day, 5-30 °C, 1-minute times and 0.1 °C temperature editing. Centidegree reports within range remain visible without rounding; the requested edited day must be explicitly corrected to the tenth-degree grid before a write. A day without an explicit midnight start can depend on the previous day's program and is not accepted. The integration does not add a midnight slot or force a mode.

## Enable guarded writing

1. **Back up your Zigbee2MQTT configuration and native weekly schedule privately.** Review the settings below with your administrator. They change how the bridge publishes state and may affect other integrations; do not make changes if you cannot safely manage them. If this thermostat was already opted in, first disarm writes by unchecking the confirmation in its Home Assistant **Reconfigure** flow. The integration does not change Zigbee2MQTT settings, restart the bridge, or send setup MQTT commands.
2. In Zigbee2MQTT, manually configure the Bosch device and bridge options shown below. Merge only the relevant values into your existing `configuration.yaml`, keeping all other device entries and settings. Replace the sample IEEE address and friendly name with those of your own paired Bosch. Do not copy the placeholder literally or create a duplicate device. The device options must be effective after any shared `device_options` defaults.

   ```yaml
   mqtt:
     force_disable_retain: false
   advanced:
     cache_state: true
     output: json
   devices:
     "<BOSCH_IEEE_ADDRESS>":
       friendly_name: example_bosch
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

   Use your existing MQTT base topic (normally `zigbee2mqtt`); the integration's base topic must match it exactly. `advanced.output: attribute_and_json` is also accepted, but `attribute` alone is not. Nonzero debounce/throttle, optimistic or retained device state, or filtering schedule fields out of published state prevents verification. The per-device `filtered_cache` must explicitly contain exactly the seven schedule keys shown (literal names or correctly anchored forms), not a broad wildcard or a shared setting alone.

3. **Restart the entire Zigbee2MQTT process after saving these settings.** Restarting Home Assistant or refreshing the dashboard does not clear the Zigbee2MQTT in-memory state cache. Verify the bridge version/configuration is active and no restart is pending. A false restart-required flag is not proof that the process actually restarted. Keep the confirmed static configuration unchanged.
4. Add the Bosch thermostat in Thermostat Schedule, or select its existing integration entry in **Settings > Devices & services** and choose **Reconfigure**. In **Conditional schedule writes**, enable **I confirm the static configuration and Zigbee2MQTT restart.** (off by default). Only confirm if you applied the exact settings before an actual bridge process restart. This is your attestation, not automatic modification or independent proof of a restart.
5. Wait for the card to receive fresh qualifying state reports. First it must see ordinary non-retained device telemetry without schedule fields, then seven separate valid non-retained day reports. If the device does not naturally send all required reports, the card remains read-only. Do not use a forced MQTT read, switch the operating mode, or try to bypass a read-only card.

Before any relevant Zigbee2MQTT configuration change, stop editing/saving and disarm the integration via Reconfigure (uncheck confirmation). After applying the settings, restart the entire Zigbee2MQTT process and explicitly attest again in Reconfigure. Any observed invalid or incompatible bridge policy while opted in revokes the integration's confirmation persistently. A temporary outage or missing report resets freshness, but does not itself revoke consent. The integration does not silently re-enable a revoked confirmation; reconfigure after applying the settings and restarting Zigbee2MQTT.

## Why the card may stay read-only

Zigbee2MQTT normally merges cached schedule fields into unrelated state updates. That can look like a new schedule report even when no new schedule came from the thermostat. Filtering exactly the seven schedule keys out of the cache, turning off optimistic publishing, and avoiding retention, debounce and throttle reduces this ambiguity. After a bridge restart (and after reconnect, rebind or lost verification), the integration first needs one qualifying non-retained schedule-free telemetry message (battery 0-100%, local temperature -100 to 100 °C, or link quality 0-255). Only then do fresh single-day schedule reports qualify. Retained data, multi-day aggregate reports, missing or malformed days do not qualify; the whole week must be valid and fresh before saving.

Check the schedule sensor's `report_policy_status` attribute in Home Assistant if writing is blocked:

| Status | Meaning |
| --- | --- |
| `owner_confirmation_required` | Complete the settings and restart yourself, then confirm via setup or Reconfigure. |
| `waiting_for_verified_bridge_policy` | Bridge settings/version/metadata have not been verified. Check the exact effective configuration and restart status. |
| `waiting_for_schedule_free_telemetry` | Wait for a normal non-retained state message without schedule fields. |
| `waiting_for_fresh_midnight_week` | Wait for seven separate valid midnight-aligned day reports. Missing or invalid days block the entire week. |
| `ready` | The report policy and all seven day baselines are eligible; explicit review/save and other identity/availability/conflict checks still apply. |

The integration does not issue automatic `/get` commands, clear schedules, switch the thermostat's operating mode, change its live setpoint, or write Zigbee2MQTT configuration. Each save is one non-retained integration MQTT publish for the reviewed changed day only. The pinned Bosch converter itself can perform internal readback/retry commands, which may finish after a Home Assistant timeout; the underlying wire report contains no request ID. Confirmation means a matching eligible report was observed, not necessarily a device-correlated response to that particular publish or proof of physical storage/execution. After a timeout, mismatch or other uncertain failure, wait for a fresh complete seven-day review before explicitly retrying. If any requirement cannot be satisfied, leave the card read-only.

## Evidence

- [Pinned Zigbee2MQTT 2.14.4 core](https://github.com/Koenkk/zigbee2mqtt/tree/11eb3b11ecf942e1668ffefa250dc039734e30c6), including [state caching](https://github.com/Koenkk/zigbee2mqtt/blob/11eb3b11ecf942e1668ffefa250dc039734e30c6/lib/state.ts), [MQTT publishing](https://github.com/Koenkk/zigbee2mqtt/blob/11eb3b11ecf942e1668ffefa250dc039734e30c6/lib/extension/publish.ts) and [version dependencies](https://github.com/Koenkk/zigbee2mqtt/blob/11eb3b11ecf942e1668ffefa250dc039734e30c6/package.json).
- [Official device options](https://www.zigbee2mqtt.io/guide/configuration/devices-groups.html) and [MQTT configuration](https://www.zigbee2mqtt.io/guide/configuration/mqtt.html) describe effective device defaults, filtered cache, retention and state output.
- [Pinned BTH-RA definition](https://github.com/Koenkk/zigbee-herdsman-converters/blob/1bd479101c885596a92fd93f813dc59cbccf8585/src/devices/bosch.ts#L697) and [native schedule converter](https://github.com/Koenkk/zigbee-herdsman-converters/blob/1bd479101c885596a92fd93f813dc59cbccf8585/src/lib/bosch.ts#L4230-L4500).
- [Pinned research and contract matrix](research/zigbee2mqtt-support-matrix.md), [issue #19](https://github.com/DanLen97/ha-thermostat-schedule/issues/19).
