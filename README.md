# Home Assistant Thermostat Schedule

[![Manifest version](https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2FDanLen97%2Fha-thermostat-schedule%2Frefs%2Fheads%2Fintegration%2Fmvp%2Fcustom_components%2Fthermostat_schedule%2Fmanifest.json&query=%24.version&label=manifest%20version&color=2a8f85)](custom_components/thermostat_schedule/manifest.json)
[![Minimum Home Assistant version](https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2FDanLen97%2Fha-thermostat-schedule%2Frefs%2Fheads%2Fintegration%2Fmvp%2Fhacs.json&query=%24.homeassistant&label=HA%20minimum&color=03a9f4&logo=homeassistant&logoColor=white)](hacs.json)
[![CI status](https://github.com/DanLen97/ha-thermostat-schedule/actions/workflows/ci.yml/badge.svg?branch=integration%2Fmvp&event=push)](https://github.com/DanLen97/ha-thermostat-schedule/actions/workflows/ci.yml)
[![MIT license](https://img.shields.io/badge/license-MIT-2a8f85)](LICENSE)

**Edit your thermostat's native weekly heating schedule, right in Home Assistant.**

A compact Zigbee2MQTT schedule editor for SONOFF TRVZB and Lidl Silvercrest thermostats. Drag temperature steps and time boundaries, edit exact values, or copy a day's plan across the week.

<!-- ha-marketplace:exclude-start -->
[![Open repository in Home Assistant Marketplace](https://my.home-assistant.io/badges/marketplace_repository.svg)](https://my.home-assistant.io/redirect/marketplace_repository/?owner=DanLen97&repository=ha-thermostat-schedule&category=integration)

Home Assistant 2026.11.0+ - Open the custom repository and confirm installation in your own Home Assistant instance. Older supported versions: [install with HACS](https://my.home-assistant.io/redirect/hacs_repository/?owner=DanLen97&repository=ha-thermostat-schedule&category=integration).
<!-- ha-marketplace:exclude-end -->

<table align="center">
  <thead>
    <tr>
      <th align="center">Compact editor (default)</th>
      <th align="center">Expanded view</th>
    </tr>
  </thead>
  <tbody>
    <tr>
      <td align="center" valign="top"><a href="images/card-compact.png"><picture><source media="(prefers-color-scheme: dark)" srcset="images/card-compact-dark.png"><source media="(prefers-color-scheme: light)" srcset="images/card-compact.png"><img src="images/card-compact.png" alt="Compact thermostat schedule card with day navigation chips, daily temperature graph and Copy day action" width="360"></picture></a></td>
      <td align="center" valign="top"><a href="images/card-expanded.png"><picture><source media="(prefers-color-scheme: dark)" srcset="images/card-expanded-dark.png"><source media="(prefers-color-scheme: light)" srcset="images/card-expanded.png"><img src="images/card-expanded.png" alt="Expanded thermostat schedule card with optional title, model, legend and weekday graph previews" width="360"></picture></a></td>
    </tr>
  </tbody>
</table>

<p align="center">
  <a href="#installation"><strong>Install</strong></a> ·
  <a href="#supported-devices">Supported devices</a> ·
  <a href="#add-the-dashboard-card">Configure the card</a>
</p>

<details>
<summary>More screenshots: interval editing, copying, mobile layout and card settings</summary>

<p align="center">
  <a href="images/card-selected.png"><picture><source media="(prefers-color-scheme: dark)" srcset="images/card-selected-dark.png"><source media="(prefers-color-scheme: light)" srcset="images/card-selected.png"><img src="images/card-selected.png" alt="Selected schedule interval with diagonal hatching, emphasized handles and contextual editing controls" width="300"></picture></a>
  <a href="images/card-copy.png"><picture><source media="(prefers-color-scheme: dark)" srcset="images/card-copy-dark.png"><source media="(prefers-color-scheme: light)" srcset="images/card-copy.png"><img src="images/card-copy.png" alt="Copy day mode with pinned source, checked target day chips and inline full-day replacement review" width="300"></picture></a>
  <br>
  <sub>Selected interval · Review and apply a copy as local drafts</sub>
</p>

<p align="center">
  <a href="images/card-mobile.png"><picture><source media="(prefers-color-scheme: dark)" srcset="images/card-mobile-dark.png"><source media="(prefers-color-scheme: light)" srcset="images/card-mobile.png"><img src="images/card-mobile.png" alt="Mobile schedule card with responsive day navigation and daily temperature graph" width="210"></picture></a>
  <br>
  <sub>Responsive mobile layout</sub>
</p>

<p align="center">
  <a href="images/card-editor.png"><picture><source media="(prefers-color-scheme: dark)" srcset="images/card-editor-dark.png"><source media="(prefers-color-scheme: light)" srcset="images/card-editor.png"><img src="images/card-editor.png" alt="Home Assistant card settings with schedule entity selector and five independent display toggles" width="400"></picture></a>
  <br>
  <sub>Card configuration: five independent options; quick selection appears in copy mode</sub>
</p>

</details>

Screenshots are real renders of the dashboard card using synthetic schedules and simulated Home Assistant state, not captures from a household installation. The current-time marker uses a simulated clock. On GitHub, screenshots follow the selected light or dark theme.

The integration uses Home Assistant's existing MQTT connection. Each thermostat continues to execute its own native schedule; Home Assistant does not run a separate heating automation. The thermostat must already be in the appropriate native schedule/auto mode. Saving a plan never switches the mode or changes the live setpoint.

The first two model adapters have automated fixture, MQTT-mock and card tests (backend tests pinned to Home Assistant 2026.2.3). Initial hands-on validation includes an observed Marketplace installation and both dashboard cards displaying real reported schedules. A thermostat owner reported successfully editing and saving a native schedule on both SONOFF TRVZB and Lidl Silvercrest 368308_2010. **Full physical acceptance is still pending:** independent device readback/storage, restoration of the previous schedule, and native execution while Home Assistant is unavailable have not been independently verified. Install and test carefully, especially before changing an existing heating schedule.

## Supported devices

| Zigbee2MQTT definition model | Temperature range | Native day capacity |
| --- | --- | --- |
| SONOFF TRVZB | 4–35 °C | Up to six start-time transitions |
| Lidl Silvercrest 368308_2010 (TS0601) | 0.5–29.5 °C | Up to nine intervals |

The editor uses 15-minute time steps and 0.5 °C temperature increments for both models. Every daily plan starts at midnight and covers the complete day. Reported SONOFF values that do not fit the edit grid remain visible and are not silently rounded; explicitly correct them before saving. Silvercrest uses nine temperature fields and eight end boundaries; shorter plans are padded with same-temperature intervals without changing the heating profile. An early valid 24:00 end time terminates the active day. This normalization follows the documented converter; physical-device padding behavior is still unverified.

## Installation

### Prerequisites

- Home Assistant **2026.2.3** is the declared minimum and the pinned backend test version. The newer Marketplace installation has been observed in a live instance; other Home Assistant versions and installation paths have not all been independently tested.
- Home Assistant's MQTT integration connected to the same broker as an existing, running Zigbee2MQTT instance with a supported paired thermostat.
- Administrator access to install the integration and register dashboard resources.

No additional MQTT broker/client, external web server, separate HA app/add-on, or Node.js runtime is required for a normal installation. The published integration includes the compiled card.

For the first test version, install the published default branch (no release is necessary for a custom repository). Install from a published repository version that contains the integration folder, built JavaScript and `hacs.json`. If the code exists only on a local development branch, use the manual instructions below; the Marketplace/HACS cannot access unpublished code.

### Option A — Marketplace (Home Assistant 2026.11 and newer)

[![Open repository in Home Assistant Marketplace](https://my.home-assistant.io/badges/marketplace_repository.svg)](https://my.home-assistant.io/redirect/marketplace_repository/?owner=DanLen97&repository=ha-thermostat-schedule&category=integration)

1. Open the custom repository using the button above, or open **Settings > Marketplace** and review the community integration warning.
2. If using the manual route, select **Add from link**, enter `https://github.com/DanLen97/ha-thermostat-schedule`, and select **Add**. With either route, connect GitHub if prompted and confirm adding the repository. If the content type is not detected, select **Integration**.
3. Open **Thermostat Schedule**, select **Install**, check the version in the dialog, then confirm. The integration setup may open automatically; if Home Assistant requests a restart, follow the repair notification.
4. Proceed to [Configure thermostats](#configure-thermostats).

### Option B — HACS (older supported Home Assistant versions)

[![Open repository in HACS](https://my.home-assistant.io/badges/hacs_repository.svg)](https://my.home-assistant.io/redirect/hacs_repository/?owner=DanLen97&repository=ha-thermostat-schedule&category=integration)

1. Open the custom repository using the button above and confirm adding it, or open HACS, then its three-dot menu in the upper-right, and choose **Custom repositories**.
2. For the manual route, paste `https://github.com/DanLen97/ha-thermostat-schedule`, select **Integration**, and add it.
3. Find **Thermostat Schedule** in HACS, open its page and select **Download**. Choose the desired version, then restart Home Assistant.
4. Proceed to [Configure thermostats](#configure-thermostats).

### Choosing a version

If the repository has no releases, Marketplace/HACS installs the latest commit of the repository's published default branch, not an arbitrary unmerged development branch. Stable releases are offered by default. To test a published pre-release in the Marketplace, use the repository menu **Install another version** (or **Include pre-releases** to subscribe to future pre-releases). In HACS, use **Download** / **Redownload** and **Need a different version?**; enable beta versions if the pre-release is not listed. If the requested version is not available in the picker, use the manual installation from a known checkout instead of assuming the default branch contains it. Prefer a specific published version for repeatable testing. Updating or replacing a custom integration can require a Home Assistant restart. To roll back a failed upgrade, restore a private Home Assistant backup (including integration configuration/registries), restart, and verify the existing dashboard and native schedules. Reinstalling older code alone may not undo an integration-data migration.

### Option C — Manual installation

1. Obtain the desired project checkout or archive. If you are building from source, run these commands from the repository root (Node.js 20+ for development):

   ```sh
   cd frontend
   npm ci
   npm run build
   ```

2. Copy the complete resulting `custom_components/thermostat_schedule/` folder to the Home Assistant configuration directory (the directory with `configuration.yaml`), so that the installed manifest is at `custom_components/thermostat_schedule/manifest.json`. The built file `frontend/thermostat-schedule-card.js`, license notices and translations must travel with the integration. Preserve a private Home Assistant backup, including the previous integration folder and configuration/registries, before replacing it.
3. Restart Home Assistant and proceed below. Do not copy the repository root or frontend development directory into Home Assistant.

## Configure thermostats

[![Set up Thermostat Schedule in Home Assistant](https://my.home-assistant.io/badges/config_flow_start.svg)](https://my.home-assistant.io/redirect/config_flow_start/?domain=thermostat_schedule)

1. After installation, if setup is not already open, use the button above or go to **Settings > Devices & services > Add integration**, search **Thermostat Schedule** and open it.
2. Enter the Zigbee2MQTT **base topic** (normally `zigbee2mqtt`). Leave the device field empty to discover supported thermostats. Select the correct discovered device, or enter its exact friendly name or IEEE address manually. On Home Assistant 2026.11.0 or newer, the first thermostat setup also offers optional automatic dashboard card loading (off by default); read [how to choose a loading method](#choose-a-card-loading-method) before enabling it.
3. Manual identification still requires uniquely matching supported metadata from Zigbee2MQTT. Setup never guesses an identity from a name alone. Check that Zigbee2MQTT is online and the correct `<base>/bridge/devices` metadata is available if discovery fails.
4. Repeat for each thermostat. Each sensor binds to the stable base-topic/IEEE-address identity; several devices may share one base topic. Separate Zigbee2MQTT instances must use **distinct, non-overlapping** base namespaces: for example, `zigbee2mqtt-home` and `zigbee2mqtt-garage` are fine; `zigbee2mqtt` and `zigbee2mqtt/garage` are not. Wildcards, leading/trailing slashes, empty topic levels and ambiguous device names are not accepted.
5. The integration creates one native schedule sensor per configured thermostat. The existing climate entity remains separate. If the Zigbee2MQTT friendly name changes, the integration resolves the new topic from the same verified identity and preserves the existing HA entity and device. Reports from retired topics are ignored. After a rename, ambiguity, lost connection or device change, wait for the integration to re-establish identity and receive an eligible schedule report before saving.

Legacy configuration entries (version 1, IEEE-only IDs) are migrated in place to version 2 identities scoped to the exact base topic and canonical IEEE address, preserving existing entity/device registry IDs and dashboard bindings. The same IEEE address on two genuinely independent, non-overlapping bases describes distinct thermostat identities. Migration refuses duplicate or ambiguous registries rather than merging them. Before upgrading a legacy installation, make a Home Assistant backup; if migration or the update fails, restore that backup rather than hand-editing registry records or merely downgrading code.

## Add the dashboard card

The integration serves the bundled JavaScript itself. Choose one loading method; both use the same card and neither automatically adds or changes dashboard cards.

### Choose a card loading method

**Optional automatic loading (Home Assistant 2026.11.0+).** During the first thermostat setup, you can explicitly opt in to automatic card loading. The checkbox defaults to off. Before enabling it, check [dashboard resources](https://my.home-assistant.io/redirect/lovelace_resources/), any YAML-managed Lovelace resources, and any separately configured frontend extra modules: remove any existing registrations of this card that you no longer intend to use, including URLs with a cache-busting query, and reload resources. If you cannot verify that no other loader registers this card, leave automatic loading off. The integration does not inspect, overwrite or silently remove your resource settings.

With this opt-in, the integration registers the bundled JavaScript using Home Assistant's extra frontend module API, not as a persistent Lovelace resource. Subsequent thermostats inherit automatic loading only when every existing entry opted in. Existing installations and legacy/manual entries stay manual; a mixed configuration does not enable automatic loading. There is no silent migration. If simultaneous first-time setups choose conflicting loading methods, the conflicting setup is stopped: restart that setup flow to use the established method. Home Assistant versions before 2026.11.0 always use manual loading. Reload the browser or Companion app after setup (or restart Home Assistant if requested), then proceed to dashboard placement below. Do not manually register the same module as well.

**Manual loading (default; all supported Home Assistant versions).** If you already have this card's resource registered, keep it and skip adding a duplicate. Otherwise:

[![Open Home Assistant dashboard resources](https://my.home-assistant.io/badges/lovelace_resources.svg)](https://my.home-assistant.io/redirect/lovelace_resources/)

1. Open the resource settings using the button above or in **Settings > Dashboards > Resources** (top-right menu; enable Advanced mode for your user if needed).
2. Select **Add resource** and enter:
   - URL: `/thermostat_schedule/thermostat-schedule-card.js`
   - Type: **JavaScript module**
3. Reload the browser. See the YAML alternative below if resources are managed in YAML.

### Place and configure the card

[![Open Home Assistant dashboards](https://my.home-assistant.io/badges/lovelace_dashboards.svg)](https://my.home-assistant.io/redirect/lovelace_dashboards/)

1. Open a dashboard, enter edit mode, add a card, find **Thermostat Schedule**, then select the native schedule sensor of the intended thermostat in the card settings. Add a separate card for another thermostat.
2. The compact card defaults to today's weekday in Home Assistant's configured time zone and the five optional settings are independently configurable, all off by default: card title, device model, legend, weekday/weekend/all quick selection, and read-only graphs in the weekday chips. Quick-selection shortcuts appear only in Copy day mode when enabled. The main day graph and exact controls edit the schedule; the small previews never edit temperatures. When today's weekday is selected, a subtle, thin solid line with a small triangle at the top marks the current minute on the main graph, without a bottom tick. It uses Home Assistant's configured time zone (falling back to the browser's local time), updates automatically while the card is open, is hidden for other weekdays and in mini previews, and is non-interactive: it never changes the schedule or sends MQTT commands.

Alternatively, configure a manual card in dashboard YAML:

```yaml
type: custom:thermostat-schedule-card
entity: sensor.example_native_schedule
```

Replace the example entity ID with the actual schedule sensor. If you intentionally manage dashboard resources in YAML and use manual loading, add the same resource URL with `type: module` to your existing `lovelace.resources` configuration and reload resources. Do not use a duplicate `/local/` or `/hacsfiles/` path: this integration serves the URL shown above. The dashboard YAML card itself is identical with either loading method.

After updating, restart Home Assistant to load the new integration if required. With manual loading, reload the dashboard resource; with automatic loading, do not add a resource. Hard-refresh the browser or reload the Companion app frontend if an old cached module remains. For a manually managed resource only, changing its cache-busting query to a new value (for example `?v=2`) can force a fresh fetch; update the existing resource rather than adding another. If the card is missing, verify that the intended loading method is active and only one registration exists. Manual loading is the fallback for installations configured to load manually (unchecked, older, legacy or mixed entries), not for an automatic opt-in that temporarily failed. The saved automatic preference remains enabled after a registration failure and can retry successfully at the next Home Assistant restart. Do not add a manual resource while that preference is enabled. If the registration failure requests a restart, restart Home Assistant first, then refresh the frontend and check whether the module loaded. If loading still fails, report the issue; choose manual loading during a fresh configuration only when safe, without blindly deleting existing entries or resources. The current backend and card must be updated together. If the expected device identity is missing or incompatible, schedules may still be displayed but saving is blocked. Then review the current schedule again before saving. Do not construct, manually copy, or bypass the identity token to work around a version mismatch.

## Editing, save and recovery

**Edit one day:** Click a weekday chip to navigate; there are no permanent checkboxes or separate multi-select action. Tap a graph interval or its interval chip to select it. A subtle diagonal slate hatch highlights the entire selected interval without thickening the temperature curve. Tap the selected interval again or switch weekdays to clear the selection. Valid graph drag handles remain available; precise time/temperature inputs and contextual add/remove actions appear only when an interval is selected, within the model's limits.

**Copy a day:** Open the single **Copy day** action (German: **Tag kopieren**). The active day and its displayed plan, including any local draft, form the source. It remains pinned while you select other days through integrated chip check marks. If enabled in card settings, the weekday/weekend/all shortcuts appear only in this mode. Review the target days and their full-day replacement inline, then explicitly apply the source plan as local drafts. Finish exits copy mode and clears target selection without discarding the drafts or their reviewed source baselines. If the source loses write eligibility or changes, the copied review is invalidated even if the same schedule later returns. Wait for a fresh eligible source report and explicitly review the copy again before saving.

**Save:** Both editing and applying copies create drafts, not MQTT updates. Review the intended changes before using the explicit Save button. Use Discard to abandon unsaved changes. Neither target selection, interval selection, Apply nor Finish writes a thermostat schedule; only Save does.

The integration uses Home Assistant's authenticated `thermostat_schedule.save_day` action. Each call validates the exact entity, model, day, edited plan, previously reported baseline and request ID. The required `expected_device_identity` must match the schedule sensor's opaque `device_identity` captured when editing starts, so reusing an entity ID for a different thermostat cannot redirect a stale draft. Copies additionally provide `expected_copy_sources`, an optional array of unique non-target `{day, expected}` source baselines: each source must still be write-eligible and match its reported baseline before the target may be saved. Direct edits may omit the array or provide an empty array. After updating the integration, reload the browser card; an older cached card or action without the required identity is rejected without publishing. It sends a non-retained command only for a changed weekday to the verified device's IEEE-address-based `/set` topic. It never writes mode, live setpoint, unrelated days or arbitrary MQTT data. Multi-day saves submit the changed days individually; already-confirmed days are not automatically undone if a later day fails. Review the remaining drafts before explicitly retrying.

Schedules are derived from reported Zigbee2MQTT state; neither supported model has a documented direct native schedule MQTT `/get`. Missing or malformed days stay unknown. First-seen and retained values are cached/unverified; unchanged values accompanying an unrelated later report do not upgrade that evidence. Retained state is display-only: after initial setup, every restart, reconnect or rename, each day requires its own valid explicit non-retained schedule report while the device and bridge are online and the current binding is verified. That may be a Zigbee2MQTT cached value included in a later state message; the integration cannot prove freshness at the physical thermostat. No forced native refresh is supported, and none is attempted. Saving is also blocked if identity, availability, conflicts or write eligibility are unresolved. The sensor exposes `identity_status` and `write_eligible_days` to help diagnose the reason.

A save is confirmed only when publishing succeeds and the backend sees a matching non-retained normalized schedule report. The compact confirmation means **matching MQTT report**, not independent proof that the physical thermostat has stored or executed the plan. Zigbee2MQTT may publish an optimistic echo or cached values. A timeout (30 seconds per day) or mismatch leaves the draft recoverable and is not retried automatically. A late matching acknowledgement can reconcile only the same unchanged draft when its request ID, weekday, device identity and plan still match; a stale acknowledgement must not overwrite a newer draft or trigger another write.

If a battery-powered device is sleeping, offline, has a low battery, or loses the broker/bridge connection, do not force writes to it. Check its battery/connectivity in the existing Zigbee2MQTT UI, wait for the device to come online, and wait for verified metadata and a new non-retained report of the intended day when required. Re-discovery does not fabricate a plan. If the previous schedule still appears, compare its baseline to the current native data before choosing to retry. Check Home Assistant logs and the Zigbee2MQTT device state if the sensor or card remains unavailable.

## Physical-device acceptance checklist (full verification pending)

Initial owner-reported successful schedule edits and saves on both supported models are encouraging, but do not complete the full acceptance checklist below. Run the read-only steps on each supported thermostat first. Do not attempt to change a real device until its owner explicitly approves the particular reversible test, and do not leave a test change active.

1. Identify the correct paired thermostat and confirm its reported model, current mode, device time if visible, and availability. Install the integration/card; verify that no schedule or mode write is needed for startup.
2. Read and compare **all seven days** in the card against the existing Zigbee2MQTT native slots. Keep a private local backup of the complete original weekly schedule (native payload and normalized profile where available). Do not publish household schedules, private addresses, or broker credentials in screenshots or issue reports. A missing day is an unknown day; stop before testing writes if the original plan cannot be recovered.
3. For an explicitly approved write test only, choose **one future segment on one day** sufficiently far away that the current heating behavior is unaffected. Verify that both the original and proposed values can be represented exactly on the model's grid, so restoration is possible. Make one small valid change (e.g. 0.5 °C, within its configured range) through the card; don't alter the mode or the current interval. Confirm that there is exactly one pending day and use the explicit Save button.
4. Observe the matching Zigbee2MQTT state report and the card's normalized graph; compare every other day to the private backup. A matching report is not physical proof. Where feasible, verify separately using the thermostat's own supported interface/display or a later independent report. If the save times out, never assume it failed or succeeded: inspect the latest reported/native state and reconcile it.
5. Restore the original future segment through the card and explicitly save it. Compare the full restored week to the backup (for Silvercrest, equivalent padded intervals are acceptable if the actual heating profile is identical). Confirm that no operating mode or live setpoint was changed. Do not continue to a second device until restoration is checked.
6. If separately approved and safe in this household, observe a planned transition under its normal schedule/auto mode during a controlled period when Home Assistant is temporarily unavailable. This tests that the thermostat, not this integration, runs the native program. Do not disrupt critical systems or leave heating unsupported merely to run a test. Keep the existing safe heating configuration intact.

Automated tests use synthetic schedules, never real thermostat or MQTT broker writes. Treat the observed dashboard operation and owner-reported saves as initial hands-on validation only until the remaining independent physical acceptance and restoration checks are verified.

## Extending the adapter interface

New models should remain isolated from HA transport and UI code. Implement the `ScheduleAdapter` protocol in `custom_components/thermostat_schedule/schedule.py`: a human-readable `model`, capability metadata (`min_temperature`, `max_temperature`, `temperature_step`, `time_step`, `max_segments`), `decode_report(payload)` (map only explicitly present weekdays to normalized `DayPlan` values or `None` if invalid/incomplete), `normalize_plan(raw, *, editor_grid)` (validate without inventing/defaulting data and collapse equivalent intervals), and `encode_day(day, plan)` (map only the requested day to the device's exact Zigbee2MQTT native write object). A complete `DayPlan` is an ordered list of `{start_minute, temperature}` segments starting at midnight. Register the adapter and manufacturer under the exact Zigbee2MQTT `definition.model` key in `adapters.MODELS`. Keep MQTT connection, authenticated save, device identity, confirmation and card rendering model-agnostic. Add documented/synthetic fixture tests for complete, malformed, missing and partial-day reports, native payloads, limits and semantic write/read round trips, plus mocked HA MQTT tests for identity and confirmation before claiming support.

## Development and tests

The pinned mocked backend tests run on Python 3.13 and Home Assistant 2026.2.3. Marketplace installation and read-only dashboard usage have been observed, and successful schedule saves on both real supported models have been reported by a thermostat owner. The older HACS/manual installation paths and full independent physical acceptance remain unverified. Automatic card loading uses the documented frontend API and is gated to stable Home Assistant 2026.11.0 or newer (the Core 2026.11.0 / frontend 20261028.4 source includes [the frontend loading fix](https://github.com/home-assistant/frontend/pull/54444)). Its lifecycle is covered by the pinned mocked backend tests with a simulated modern-version gate, and duplicate module imports by synthetic frontend tests. Automatic loading has not yet been live-tested in Home Assistant 2026.11+ or the Companion app. CI is configured to run the test suites, compile and type-check the card, and check that its generated bundle matches the shipped file. A separate manually triggered workflow validates Home Assistant and HACS metadata. For standalone adapter unit tests:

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

For dashboard tests and the build:

```sh
cd frontend
npm ci
npm test
npm run build
```

## Licenses and references

Project-authored code and the original icon use the MIT license. The bundled Lit code retains its BSD-3-Clause license; see the installed integration's `frontend/THIRD_PARTY_NOTICES.txt`.

- [Home Assistant Marketplace](https://www.home-assistant.io/integrations/marketplace/) · [how versions are selected](https://contributors.home-assistant.io/marketplace/how-it-works/#versions)
- [HACS custom repositories](https://www.hacs.xyz/docs/faq/custom_repositories/) · [downloads and version selection](https://www.hacs.xyz/docs/use/repositories/dashboard/) · [integration requirements](https://www.hacs.xyz/docs/publish/integration/)
- [Home Assistant dashboard resources](https://contributors.home-assistant.io/frontend/custom-ui/resources/) · [publishing custom integrations](https://contributors.home-assistant.io/marketplace/guides/integrations/) | [My Home Assistant repository links](https://contributors.home-assistant.io/marketplace/guides/catalog/#the-link-to-your-repository)
- [Zigbee2MQTT SONOFF TRVZB](https://www.zigbee2mqtt.io/devices/TRVZB.html) · [Lidl Silvercrest 368308_2010](https://www.zigbee2mqtt.io/devices/368308_2010.html) · [Silvercrest converter](https://github.com/Koenkk/zigbee-herdsman-converters/blob/master/src/lib/legacy.ts)
