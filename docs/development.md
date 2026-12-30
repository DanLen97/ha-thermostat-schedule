# Development and device verification

[Back to the installation guide](../README.md) · [Technical guide](technical-guide.md)

This development-branch guide covers adapter development, automated tests and remaining physical verification. SONOFF TRVZB and Lidl Silvercrest 368308_2010 have owner-reported edit/save evidence; Bosch BTH-RA and BRT-100-TRV / exact Sibling alias are conditional, automated-test-only profiles. See [supported devices](../README.md#supported-devices), [native schedule contracts](schedule-contracts.md) and [thermostat evidence guide](../CONTRIBUTING.md). Synthetic tests do not establish physical support. Additional models have [experimental read-only observation profiles](read-only-preview.md); these are separately opt-in, not writable, and not hardware-tested.

## Physical-device acceptance checklist (full verification pending)

Initial owner-reported successful schedule edits and saves on SONOFF TRVZB and Silvercrest 368308_2010 are encouraging, but do not complete the full acceptance checklist below. Bosch BTH-RA and BRT-100-TRV have automated tests only and have not been physically tested. Complete the [guarded setup](guarded-schedule-setup.md) before considering any owner-approved direct write test; if the card remains read-only, stop. Run the read-only steps on each editable-profile thermostat first. This checklist is for writable models only. Do not execute edit, save, restoration or active read tests on the experimental read-only previews; compare only already-reported values against independently available evidence, without changing the schedule. Do not attempt to change a real device until its owner explicitly approves the particular reversible test, and do not leave a test change active.

1. Identify the correct paired thermostat and confirm its reported model, current mode, device time if visible, and availability. Install the integration/card; verify that no schedule or mode write is needed for startup.
2. Read and compare **all seven days** in the card against the existing Zigbee2MQTT native slots. Keep a private local backup of the complete original weekly schedule (native payload and normalized profile where available). Do not publish household schedules, private addresses, or broker credentials in screenshots or issue reports. A missing day is an unknown day; stop before testing writes if the original plan cannot be recovered.
3. For an explicitly approved write test only, choose **one future segment on one day** sufficiently far away that the current heating behavior is unaffected. Verify that both the original and proposed values can be represented exactly on the model's grid, so restoration is possible. Make one small valid change (e.g. 0.5 °C for independent-day models or 1 °C for BRT, within its configured range) through the card; don't alter the mode or the current interval. For independent-day models, confirm that there is exactly one pending day and use the explicit Save button. For BRT, the affected group may represent multiple days: explicitly review the whole program including every unchanged group, and preserve the original twelve-slot program for restoration.
4. Observe the matching Zigbee2MQTT state report and the card's normalized graph; compare every other day to the private backup. A matching report is not physical proof. Where feasible, verify separately using the thermostat's own supported interface/display or a later independent report. If the save times out, never assume it failed or succeeded: inspect the latest reported/native state and reconcile it.
5. Restore the original future segment through the card and explicitly save it. Compare the full restored week to the backup (for Silvercrest, equivalent padded intervals are acceptable if the actual heating profile is identical). Confirm that no operating mode or live setpoint was changed. Do not continue to a second device until restoration is checked.
6. If separately approved and safe in this household, observe a planned transition under its normal schedule/auto mode during a controlled period when Home Assistant is temporarily unavailable. This tests that the thermostat, not this integration, runs the native program. Do not disrupt critical systems or leave heating unsupported merely to run a test. Keep the existing safe heating configuration intact.

Automated tests use synthetic schedules, never real thermostat or MQTT broker writes. Treat the observed dashboard operation and owner-reported saves as initial hands-on validation only until the remaining independent physical acceptance and restoration checks are verified.

## Extending the adapter interface

New models should remain isolated from HA transport and UI code. For writable independent-day profiles, implement the `ScheduleAdapter` protocol in `custom_components/thermostat_schedule/schedule.py`: a human-readable `model`, capability metadata (`min_temperature`, `max_temperature`, `temperature_step`, `time_step`, `max_segments`), `decode_report(payload)` (map only explicitly present weekdays to normalized `DayPlan` values or `None` if invalid/incomplete), `normalize_plan(raw, *, editor_grid)` (validate without inventing/defaulting data and collapse equivalent intervals), and `encode_day(day, plan)` (map only the requested day to the device's exact Zigbee2MQTT native write object). A complete `DayPlan` is an ordered list of `{start_minute, temperature}` segments starting at midnight. Register the adapter and manufacturer under the exact Zigbee2MQTT `definition.model` key in `adapters.MODELS`. Keep MQTT connection, authenticated save, device identity, confirmation and card rendering model-agnostic. Add documented/synthetic fixture tests for complete, malformed, missing and partial-day reports, native payloads, limits and semantic write/read round trips, plus mocked HA MQTT tests for identity and confirmation before claiming support.

For an observation-only profile, use the separate ObservationCodec protocol and ObservationSnapshot in custom_components/thermostat_schedule/observation.py. The parser accepts passive MQTT payloads and preserves only explicitly visible data and unknowns, with cached/unverified status. It supplies no encoder or request builder and the registry prohibits combining it with a write contract. Keep legacy week_schedule null; use separate observation detail for the card. Tests must cover exact native definition and fingerprint, malformed/missing/empty observations, identity/version and reconnect loss, direct-service refusal and zero MQTT publishes. A readable report does not establish a safe write contract. See the [experimental preview guide](read-only-preview.md) for current scope.

## Development and tests

The pinned mocked backend tests run on Python 3.13 and Home Assistant 2026.2.3. Marketplace installation and read-only dashboard usage have been observed, and successful schedule saves on SONOFF TRVZB and Silvercrest 368308_2010 have been reported by a thermostat owner. Bosch BTH-RA and BRT-100-TRV are covered by synthetic fixtures and mocked HA/MQTT tests with a strict guarded policy; no Bosch or BRT physical device test has been performed. The older HACS/manual installation paths and full independent physical acceptance remain unverified. Automatic card loading uses the documented frontend API and is gated to stable Home Assistant 2026.11.0 or newer (the Core 2026.11.0 / frontend 20261028.4 source includes [the frontend loading fix](https://github.com/home-assistant/frontend/pull/54444)). Its lifecycle is covered by the pinned mocked backend tests with a simulated modern-version gate, and duplicate module imports by synthetic frontend tests. The installation buttons were subsequently reported to work by a thermostat owner. The precise Home Assistant version, automatic-loading path and Companion app behavior have not been independently verified. CI is configured to run the test suites, compile and type-check the card, and check that its generated bundle matches the shipped file. A separate workflow validates Home Assistant and HACS metadata on pushes, pull requests, a daily schedule and manual dispatch. For standalone adapter unit tests:

```sh
python -m unittest discover -s tests -p test_sonoff.py
python -m unittest discover -s tests -p test_silvercrest.py
python -m unittest discover -s tests -p test_bosch.py
python -m unittest discover -s tests -p test_brt.py
python -m unittest discover -s tests -p test_identity.py
```

For HA integration tests using its mocked MQTT client:

```sh
python -m venv .venv
# activate the virtual environment on your platform
python -m pip install -r requirements-test.txt
python -m pytest
```

For dashboard tests and the build:

```sh
cd frontend
npm ci
npm test
npm run build
```
