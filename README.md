# Home Assistant Thermostat Schedule

First read-only development slice for SONOFF TRVZB. This integration displays the thermostat's native weekly schedule reported by Zigbee2MQTT. It does not publish MQTT commands or run a heating automation. Native schedule execution requires the appropriate device mode, managed outside this integration.

## Development installation

1. Confirm Home Assistant's MQTT integration and Zigbee2MQTT are configured.
2. Build the dashboard card using the frontend's documented build command in the repository. Copy the complete `custom_components/thermostat_schedule` directory into the HA configuration directory's `custom_components` folder, including its bundled frontend JS.
3. Restart Home Assistant, then open Settings → Devices & services → Add integration → Thermostat Schedule.
4. Enter the Zigbee2MQTT base topic (normally `zigbee2mqtt`) and the exact friendly name of the paired SONOFF TRVZB. The integration checks the retained/reported bridge device list for the correct model and identity; if none is reported, setup stops. It uses only existing MQTT subscriptions.
5. In Dashboard resources, register `/thermostat_schedule/thermostat-schedule-card.js` as a JavaScript module. Add a custom card with type `custom:thermostat-schedule-card` and the new native schedule sensor's entity ID as `entity`. Home Assistant advanced mode may be necessary to access resource management.

Reported days are merged independently. Unknown schedules are not populated with example values. Model limits are 4–35 °C, 0.5 °C temperature increments and at most six transitions starting at midnight. The editor grid is intended to be 15 minutes; the reader preserves reported off-grid times. Retained and first-seen schedule values (including non-retained startup replays) are labeled cached/unverified; unchanged fields repeated in later state messages do not upgrade that evidence. A changed non-retained value is merely reported by Zigbee2MQTT, not proof of device readback: Zigbee2MQTT can include cached fields or optimistic echoes. Exact repeated transitions at the same time and temperature are collapsed; conflicting duplicates are rejected. Bridge availability and optional per-device availability updates are used independently (either reporting offline makes the schedule unavailable). This ticket does not implement device discovery, rename handling, or write actions.

## Tests

The mocked integration tests were verified with Python 3.13, Home Assistant 2026.2.3 and the pinned test dependencies below. Verification against the latest Home Assistant release is a separate CI task; use the Python version supported by the HA release when updating dependencies. For standalone pure adapter tests:

```sh
python -m unittest discover -s tests -p test_sonoff.py
```

For HA integration tests using its mocked MQTT client:

```sh
python -m venv .venv
# activate the virtual environment on your platform
python -m pip install -r requirements-test.txt
python -m pytest
```

No live thermostat, broker credentials, or device-specific private information is required by these tests.

References: [Zigbee2MQTT SONOFF TRVZB](https://www.zigbee2mqtt.io/devices/TRVZB.html), [Home Assistant integration development](https://developers.home-assistant.io/docs/creating_component_index/).
