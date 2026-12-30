# Native Heating Schedule

<img src="custom_components/thermostat_schedule/brand/icon.png" alt="Native Heating Schedule logo" width="96" height="96" align="right">

[![Manifest version](https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2FDanLen97%2Fha-thermostat-schedule%2FHEAD%2Fcustom_components%2Fthermostat_schedule%2Fmanifest.json&query=%24.version&label=manifest%20version&color=2a8f85)](custom_components/thermostat_schedule/manifest.json)
[![Minimum Home Assistant version](https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2FDanLen97%2Fha-thermostat-schedule%2FHEAD%2Fhacs.json&query=%24.homeassistant&label=HA%20minimum&color=03a9f4&logo=homeassistant&logoColor=white)](hacs.json)
[![CI status](https://github.com/DanLen97/ha-thermostat-schedule/actions/workflows/ci.yml/badge.svg?event=push)](https://github.com/DanLen97/ha-thermostat-schedule/actions/workflows/ci.yml)
[![MIT license](https://img.shields.io/badge/license-MIT-2a8f85)](LICENSE)

**Edit your thermostat's native weekly heating schedule, right in Home Assistant.**

Native Heating Schedule is a compact Zigbee2MQTT schedule editor for [supported thermostats](#supported-devices). Drag temperature steps and time boundaries, edit exact values, or copy a day's plan across the week.

<!-- ha-marketplace:exclude-start -->
[![Open repository in Home Assistant Marketplace](https://my.home-assistant.io/badges/marketplace_repository.svg)](https://my.home-assistant.io/redirect/marketplace_repository/?owner=DanLen97&repository=ha-thermostat-schedule&category=integration)

Home Assistant 2026.11+ · [Older versions: open in HACS](https://my.home-assistant.io/redirect/hacs_repository/?owner=DanLen97&repository=ha-thermostat-schedule&category=integration)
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
      <td align="center" valign="top"><a href="images/card-compact.png"><picture><source media="(prefers-color-scheme: dark)" srcset="images/card-compact-dark.png"><source media="(prefers-color-scheme: light)" srcset="images/card-compact.png"><img src="images/card-compact.png" alt="Compact Native Heating Schedule card with day navigation chips, daily temperature graph and Copy day action" width="360"></picture></a></td>
      <td align="center" valign="top"><a href="images/card-expanded.png"><picture><source media="(prefers-color-scheme: dark)" srcset="images/card-expanded-dark.png"><source media="(prefers-color-scheme: light)" srcset="images/card-expanded.png"><img src="images/card-expanded.png" alt="Expanded Native Heating Schedule card with optional title, model, legend and weekday graph previews" width="360"></picture></a></td>
    </tr>
  </tbody>
</table>

<p align="center">
  <a href="#installation"><strong>Install</strong></a> ·
  <a href="#supported-devices">Supported devices</a> ·
  <a href="#4-add-the-dashboard-card">Configure the card</a>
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

Screenshots are real card renders using example schedules and a simulated clock, not household data. They follow GitHub's light or dark theme.


## Installation

### What you need

- Home Assistant **2026.2.3 or newer**, with administrator access.
- Zigbee2MQTT running with a supported thermostat already paired.
- Home Assistant's MQTT integration connected to the same broker.

The dashboard card is included with the integration. No separate card download is needed. Check [supported devices](#supported-devices), especially the additional requirements for Bosch and Moes BRT.

<!-- ha-marketplace:exclude-start -->
### 1. Install the integration

[![Open repository in Home Assistant Marketplace](https://my.home-assistant.io/badges/marketplace_repository.svg)](https://my.home-assistant.io/redirect/marketplace_repository/?owner=DanLen97&repository=ha-thermostat-schedule&category=integration)
[![Open repository in HACS](https://my.home-assistant.io/badges/hacs_repository.svg)](https://my.home-assistant.io/redirect/hacs_repository/?owner=DanLen97&repository=ha-thermostat-schedule&category=integration)

Use **Marketplace** on Home Assistant 2026.11+, or **HACS** on older supported versions. HACS must already be installed.

1. Click the relevant button, confirm adding the repository and connect GitHub if prompted.
2. Select **Install** (Marketplace) or **Download** (HACS) and confirm.
3. Restart Home Assistant if requested; with HACS, restart after downloading.

If the desired beta version is not shown, see [version selection](docs/technical-guide.md#choosing-a-version).
<!-- ha-marketplace:exclude-end -->

### 2. Connect your thermostat

[![Set up Native Heating Schedule in Home Assistant](https://my.home-assistant.io/badges/config_flow_start.svg)](https://my.home-assistant.io/redirect/config_flow_start/?domain=thermostat_schedule)

1. After installation, click the button or search for **Native Heating Schedule** in **Settings > Devices & services > Add integration**.
2. Leave the base topic as `zigbee2mqtt` unless you use a custom value. Leave the device field empty to find your thermostats.
3. On Home Assistant 2026.11+, the first setup offers **Load the dashboard card automatically** (off by default). Enable it only for a new installation with no existing resource for this card (including YAML or extra frontend modules). If unsure, leave it off and use step 3.
4. Select your thermostat and finish setup. Repeat for each thermostat. For automatic loading the choice is shared by all configured devices. Bosch BTH-RA and Moes BRT-100-TRV start read-only; follow the [guarded setup guide](docs/guarded-schedule-setup.md) before enabling writes.

Refresh Home Assistant in your browser or app.

### 3. Manual card resource (only if automatic loading is off)

Skip this step if you enabled automatic loading. Older Home Assistant versions and existing manual installations require this one-time step. If the resource already exists, do not add it again.

[![Open Home Assistant dashboard resources](https://my.home-assistant.io/badges/lovelace_resources.svg)](https://my.home-assistant.io/redirect/lovelace_resources/)

1. Open **Resources** using the button above (enable Advanced mode for your user if needed).
2. Select **Add resource**, enter the URL below, and choose **JavaScript module**.

   ```text
   /thermostat_schedule/thermostat-schedule-card.js
   ```

3. Save and refresh your browser.

Do not mix automatic and manual loading, even if the automatic card does not appear yet. See [card loading and troubleshooting](docs/technical-guide.md#choose-a-card-loading-method).

### 4. Add the dashboard card

[![Open Home Assistant dashboards](https://my.home-assistant.io/badges/lovelace_dashboards.svg)](https://my.home-assistant.io/redirect/lovelace_dashboards/)

1. Open your dashboard and enter edit mode.
2. Select **Add card**, then **Native Heating Schedule**.
3. Choose the schedule entity of your thermostat and save the card. Add a separate card for each thermostat.

That's it! Home Assistant does not create dashboard cards automatically.

## Using the card

- Choose a weekday, drag time or temperature handles, or tap an interval for exact settings.
- Use **Copy day** to review and copy a plan to other weekdays on independent-day models. BRT uses three shared groups and an explicit whole-program review instead, without a Copy day/group action.
- Changes stay local until you click **Save**. Use **Discard** to cancel.
- Optional title, model, legend, weekday previews and quick selection can be enabled in the card settings.

**Test carefully:** compare all seven days to your current thermostat schedules and keep a backup before editing. A confirmed save means a matching Zigbee2MQTT report, not independent proof of physical device storage. SONOFF TRVZB and Lidl Silvercrest 368308_2010 have owner-reported successful saves; Bosch and Moes BRT have automated tests only. Full independent device testing remains pending. If a day is unknown or saving is blocked, do not force a write.

## Supported devices

| Zigbee2MQTT model | Verification | Notes |
| --- | --- | --- |
| **SONOFF TRVZB** | Tested by a thermostat owner (edit and save) | Standard setup |
| **Lidl Silvercrest 368308_2010 (TS0601)** | Tested by a thermostat owner (edit and save) | Standard setup |
| **Bosch BTH-RA** | Automated tests only; no physical hardware test | Conditional, read-only by default. [Advanced setup required](docs/guarded-schedule-setup.md#bosch-bth-ra-independent-day). |
| **Moes BRT-100-TRV** / **Sibling Powerswitch-ZK(W)** (exact fingerprint below) | Automated tests only; no physical hardware test | Conditional, read-only by default; whole-program save. [Advanced setup required](docs/guarded-schedule-setup.md#moes-brt-100-trv-whole-program). |

Bosch and BRT support are conditional development-branch implementations for Zigbee2MQTT 2.14.4 with converter 26.139.0:

- **Bosch:** exact raw models `RBSH-TRV0-ZB-EU` / `RBSH-TRV1-ZB-EU` and explicit midnight starts every day.
- **BRT:** exact raw `TS0601` with `_TZE200_b6wax7g0`, `_TZE200_6y7kyjga` or `_TZE200_qsoecqlk` (Sibling alias only the last fingerprint). Four strictly ordered starts beginning at midnight per Mon-Fri, Sat and Sun group (1-minute time steps, integer 5-34 °C throughout); fractional, missing or off-grid baseline blocks writing. Save reviews and writes the complete program once, never an individual day; no Copy day/group, padding or mode changes.

Independent physical storage, restoration and operation without Home Assistant are still unverified even for the first two models. The thermostat executes its own native schedule; the integration never changes the operating mode or current setpoint. Other models are not supported yet; see the [complete pinned research matrix](docs/research/zigbee2mqtt-support-matrix.md). Want to help add another model? See the [thermostat evidence guide](CONTRIBUTING.md).

## Help and documentation

- [Installation options, manual YAML and troubleshooting](docs/technical-guide.md#installation)
- [Card loading and browser refresh](docs/technical-guide.md#choose-a-card-loading-method)
- [Save behavior, safety and physical-device checklist](docs/technical-guide.md#editing-save-and-recovery)
- [Developer guide, adapter interface and tests](docs/technical-guide.md#extending-the-adapter-interface)
- [Report an issue](https://github.com/DanLen97/ha-thermostat-schedule/issues) · [MIT license](LICENSE)
