# Home Assistant Thermostat Schedule

Development slice for SONOFF TRVZB and Lidl Silvercrest 368308_2010. This integration displays and edits the thermostat's native weekly schedule through Zigbee2MQTT using Home Assistant's existing MQTT client. It never runs a heating automation or changes the live setpoint or operating mode. Native schedule execution requires the appropriate device mode (such as auto), managed outside this integration.

## Development installation

1. Confirm Home Assistant's MQTT integration and Zigbee2MQTT are configured.
2. Build the dashboard card using the frontend's documented build command in the repository. Copy the complete `custom_components/thermostat_schedule` directory into the HA configuration directory's `custom_components` folder, including its bundled frontend JS.
3. Restart Home Assistant, then open Settings → Devices & services → Add integration → Thermostat Schedule.
4. Enter the Zigbee2MQTT base topic (normally `zigbee2mqtt`). Leave the optional device field blank to discover and select supported thermostats, or enter an exact friendly name or IEEE address manually. Selection is verified against the current bridge device list, including exact model and unambiguous identity. Manual input does not bypass this verification. Setup uses only existing MQTT subscriptions and sends no device commands.
5. In Dashboard resources, register `/thermostat_schedule/thermostat-schedule-card.js` as a JavaScript module. Add a custom card with type `custom:thermostat-schedule-card` and the new native schedule sensor's entity ID as `entity`. Home Assistant advanced mode may be necessary to access resource management.

Reported days are merged independently. Unknown schedules are not populated with example values. SONOFF limits are 4–35 °C, 0.5 °C temperature increments and at most six transitions starting at midnight. Silvercrest limits are 0.5–29.5 °C in 0.5 °C increments and up to nine intervals, with quarter-hour end boundaries. Its flat incoming temperature strings and eight end boundaries are normalized; an early 24:00 terminates the active day, and the ninth interval otherwise ends implicitly at midnight. Shorter profiles are encoded as nine strictly ordered equivalent intervals, using all temperatures and eight effective end times. This converter-derived behavior is covered by synthetic tests; physical-device padding behavior is still unverified. The editor grid is 15 minutes; the reader preserves reported off-grid times and centidegree temperatures. Retained and first-seen schedule values (including non-retained startup replays) are labeled cached/unverified; unchanged fields repeated in later state messages do not upgrade that evidence. A changed non-retained value is merely reported by Zigbee2MQTT, not proof of device readback: Zigbee2MQTT can include cached fields or optimistic echoes. Exact repeated transitions at the same time and temperature are collapsed; conflicting duplicates are rejected. Bridge availability and optional per-device availability updates are used independently (either reporting offline makes the schedule unavailable). The integration binds schedule and device-availability subscriptions only after verifying the current bridge device list. If the identity disappears, is ambiguous, or the model changes, reports and writes are blocked until the same model and stable identity can be verified again.

## Multiple thermostats and topic renames

Each configured thermostat has a stable Home Assistant identity based on the exact Zigbee2MQTT base topic and its canonical IEEE address, not its friendly name. The same IEEE address is distinct on different nonoverlapping Zigbee2MQTT bases. Nested sibling base topics (such as `site/left` and `site/right`) are supported, but one configured base must not be a namespace prefix of another (such as `site` and `site/heating`), because their command and state topics could overlap. Duplicate or otherwise ambiguous device metadata is not accepted. Use separate nonoverlapping MQTT bases for independent Zigbee2MQTT instances. Older IEEE-only configuration entries are upgraded in place to the instance-scoped identifiers, preserving their Home Assistant entity ID and device ID (including dashboard bindings). If existing records are ambiguous or conflicting, the migration stops without modifying them rather than creating duplicate devices.

When Zigbee2MQTT reports a different friendly name for the same verified IEEE address and model, the integration rebinds its state and availability subscriptions to the new topic, persists the new name and retains the same Home Assistant sensor entity ID and device registry identity. Late reports from retired topics are ignored. Last-known plans remain cached, pending operations end in error, and day writes require new non-retained reports at the verified new topic. The sensor exposes `identity_status` and `write_eligible_days` for diagnosing unverified bindings and stale write baselines. There is no supported forced native schedule read; wait for Zigbee2MQTT to report a day again.

## Saving a day

The custom card sends the authenticated Home Assistant action `thermostat_schedule.save_day` only for an explicitly saved change. Each call accepts the exact native schedule sensor `entity_id`, lowercase weekday `day`, ordered `segments` array of `{start_minute, temperature}` objects, last-seen `expected` day plan of the same shape, and a client-generated `request_id`. The backend checks the user has permission to control the sensor, the current bridge device list identifies the configured IEEE address and exact model at its currently resolved friendly name, MQTT and device/bridge availability permit a write, and the known current schedule agrees with the expected baseline. Writes to unknown, offline, conflicting, invalid, unchanged, or already-pending schedules are rejected without publishing. After a bridge or broker disconnect, a fresh bridge device list is needed to verify identity again. Device, bridge and broker disconnects invalidate write eligibility of the previous day plans. A valid retained day can be displayed but is never sufficient for write eligibility after initial setup, restart, rename, or disconnect. A new explicit non-retained report of that day while online and verified is required. Periodic Zigbee2MQTT state may include cached schedule values; this is MQTT evidence, not independent physical verification. The sensor exposes `write_eligible_days` in weekday order. Cached last-known plans remain visible after reconnection; they are not automatically writable. There is no direct native schedule MQTT read action documented for either supported model.

Accepted requests publish only the corresponding native weekday field (`weekly_schedule_<weekday>` for SONOFF, a nested weekday composite for Silvercrest) to the verified device IEEE-address `/set` topic with retain disabled; no operating-mode or live-setpoint commands are published. The `save_operation` sensor attribute records the request, day, and pending/confirmed/error status. A confirmation requires both a successful MQTT publish and a subsequent non-retained matching normalized schedule field, with evidence `mqtt_report`. This is a match reported by Zigbee2MQTT (including its possible optimistic echo), **not independent proof of physical thermostat application**. The timeout is 30 seconds; mismatched reports do not count as confirmation. The user can review and explicitly retry after an error; no automatic retries or speculative updates to the reported schedule occur. Physical-device validation on both supported models is still required.
## Tests

The mocked integration tests were verified with Python 3.13, Home Assistant 2026.2.3 and the pinned test dependencies below. Verification against the latest Home Assistant release is a separate CI task; use the Python version supported by the HA release when updating dependencies. For standalone pure adapter tests:

```sh
python -m unittest discover -s tests -p test_sonoff.py
python -m unittest discover -s tests -p test_silvercrest.py
python -m unittest discover -s tests -p test_identity.py
```

For HA integration tests using its mocked MQTT client:

```sh
python -m venv .venv
# activate the virtual environment on your platform
python -m pip install -r requirements-test.txt
python -m pytest
```

No live thermostat, broker credentials, or device-specific private information is required by these tests.

References: [Zigbee2MQTT SONOFF TRVZB](https://www.zigbee2mqtt.io/devices/TRVZB.html), [Zigbee2MQTT Lidl Silvercrest 368308_2010](https://www.zigbee2mqtt.io/devices/368308_2010.html), [Silvercrest converter](https://github.com/Koenkk/zigbee-herdsman-converters/blob/master/src/lib/legacy.ts), [Home Assistant integration development](https://developers.home-assistant.io/docs/creating_component_index/).
