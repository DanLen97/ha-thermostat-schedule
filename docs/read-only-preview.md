# Experimental read-only schedule previews

Native Heating Schedule can optionally show schedule information already
published by Zigbee2MQTT on additional models. These are **view-only
previews**, not writable adapters. They have automated fixture and
integration coverage, not physical hardware validation. If you need to
edit a native schedule, use the [editable model list](../README.md#supported-devices)
and its specific requirements instead.

## Set up a preview

1. Install the integration as described in the [README](../README.md#installation).
2. In **Settings > Devices & services > Add integration**, select **Native
   Heating Schedule**, use your existing Zigbee2MQTT base topic and select
   the device. Its exact native definition and fingerprint must match the
   allowlist below.
3. At **Experimental view-only schedule**, check **I understand this is a
   view-only preview.** This is an explicit opt-in, off by default. Declining
   cancels the setup. There is no write-enabling reconfiguration for these
   previews.
4. Add the normal [dashboard card](../README.md#add-the-dashboard-card)
   and select the thermostat's **Native schedule** entity.

The existing automatic/manual card resource rules do not change. You do not
need the guarded writable-model configuration or a separate web server.
Do not enable additional diagnostic commands or change bridge settings just
to make a preview show values.

The reviewed bridge contract is **Zigbee2MQTT 2.14.4 and
zigbee-herdsman-converters 26.139.0** exactly, not minimum versions. The
bridge must advertise the matching native definition, successful interview,
enabled device and flat friendly name, with no pending bridge restart,
the configured base topic and JSON or attribute_and_json output. Other
versions remain waiting until reviewed. A preview is not a reason to
downgrade or modify Zigbee2MQTT.

## What the card shows

- **Read-only** means editing is not enabled for this model. There is no
  Save, copy, drag handle, exact input, add/delete or quick-select editing.
- **Reported / cached · not independently verified** indicates visible
  MQTT information. Even a non-retained state packet can contain previously
  cached information. It is not proof of the current native program,
  actual device storage, current heating target or physical operation.
- **No reported schedule** means there is no usable report for the chosen
  view. An **Invalid reported schedule** has unusable or contradictory
  fields. **Reported empty schedule · heating target unknown** means the
  device's exposed report was explicitly empty, not that the heating is
  off or that the reason for the missing program is known.
- **Waiting for the reviewed Zigbee2MQTT bridge version (2.14.4 / converter
  26.139.0).** means the bridge version/configuration is not confirmed.
  An unknown day or unknown prefix remains blank instead of inventing a
  temperature.

Visible event lists, group labels and graphs use the model's separate
observation data. Where an exact complete day can be displayed, optional
preview/legend settings may apply; the graph is noninteractive. The
current-time marker is omitted in these previews. No effective temperature
is inferred across missing days, modes, banks or unreported intervals.
There is no physical write confirmation.

<details>
<summary>Preview screenshots (Aqara event list and TV02 day graph)</summary>

<table align="center">
  <thead>
    <tr>
      <th align="center">Aqara E1 · reported events</th>
      <th align="center">TV02 · named-day observations</th>
    </tr>
  </thead>
  <tbody>
    <tr>
      <td align="center" valign="top"><a href="../images/card-aqara-readonly.png"><picture><source media="(prefers-color-scheme: dark)" srcset="../images/card-aqara-readonly-dark.png"><source media="(prefers-color-scheme: light)" srcset="../images/card-aqara-readonly.png"><img src="../images/card-aqara-readonly.png" alt="Read-only Aqara E1 card showing four reported events with relative next-day annotations, program member days, and a warning that cached event temperatures are not verified effective output" width="360"></picture></a></td>
      <td align="center" valign="top"><a href="../images/card-tv02-readonly.png"><picture><source media="(prefers-color-scheme: dark)" srcset="../images/card-tv02-readonly-dark.png"><source media="(prefers-color-scheme: light)" srcset="../images/card-tv02-readonly.png"><img src="../images/card-tv02-readonly.png" alt="Read-only Tuya TV02 card showing seven named weekday chips, missing days blank, an unverified mode hint, and a noninteractive graph with reported temperature events" width="360"></picture></a></td>
    </tr>
  </tbody>
</table>

Actual card screenshots captured with synthetic schedules in a mocked
Home Assistant dashboard, not physical hardware tests. No schedule
commands were sent.

</details>

## Exact preview model allowlist

These are definition-model IDs as shown by Zigbee2MQTT, not broad product
family names. The same marketed device name can have different hardware.
Only the exact combination of native metadata, raw Zigbee model and (where
applicable) manufacturer fingerprint qualifies. External converters and
other variants are not automatically allowed.

### SONOFF Gen2

| Definition model | Raw Zigbee model |
| --- | --- |
| TRV-ZBT | TRV-ZBT |
| TRV-ZBL | TRV-ZBL |

Seven weekday text fields may contain data from different banks.
The displayed bank selection, when supplied, is only an unverified hint;
the active/edited native bank is not established by ordinary cached MQTT
state. The preview shows the events of the received packet without silently
combining banks or attributing a complete effective week. The preview
uses an event list, not a graph or bank selector.

### Danfoss Ally

| Definition model | Raw Zigbee model |
| --- | --- |
| 014G2461 | eTRV0100, eTRV0101, eTRV0103 |

Only matching single-day text and structured schedule reports qualify.
Reported event order, exact values and non-midnight starts are preserved.
The prefix before the first reported event is shown as **Unknown before
HH:MM**; neither previous-day carry nor a default temperature is invented.
An explicit invalid-clock diagnostic can indicate possible program loss
after power or firmware changes. The card displays **Invalid device clock
reported. Schedule observation blocked; possible program loss, not
confirmed empty.** This block persists across integration reload/restart.
A later OK clock diagnostic or cached schedule cannot unlock the preview.
There is no passive recovery action: verify the device separately. No
automatic schedule restoration or clock/mode changes.
Danfoss 014G2463, Popp 701721 and Hive UK7004240 are not additional preview
definition IDs.

### Tuya TV02-Zigbee / exact aliases

Raw Zigbee model **TS0601** for every row. The base definition model
**TV02-Zigbee** accepts only these 15 manufacturer fingerprints:

- `_TZE200_sur6q7ko`, `_TZE200_hue3yfsn`, `_TZE200_e9ba97vf`,
  `_TZE200_husqqvux`, `_TZE200_lnbfnyxd`
- `_TZE200_fsow0qsk`, `_TZE200_lllliz3p`, `_TZE200_mudxchsu`,
  `_TZE200_7yoranx2`, `_TZE200_kds0pmmv`
- `_TZE200_py4cm3he`, `_TZE200_wsbfwodu`, `_TZE200_x9axofse`,
  `_TZE200_lhzapfg9`, `_TZE200_k1tumq4t`

These six named definition aliases require their exact manufacturer:

| Definition model | Manufacturer fingerprint |
| --- | --- |
| TV01-ZB | `_TZE200_e9ba97vf` |
| ZTRV-ZX-TV01-MS | `_TZE200_7yoranx2` |
| ZTRV-ZX-TV02 | `_TZE200_x9axofse` |
| HA-08_THERMO | `_TZE200_wsbfwodu` |
| TV06 | `_TZE200_py4cm3he` |
| ETT-8 | `_TZE200_lhzapfg9` |

The working-day mode is a reported hint (mon_sun, mon_fri+sat+sun,
separate), displayed as **Reported mode (unverified)**. The preview always
has seven named-day chips, even in a reported grouped mode. Named day
reports remain attributed only to the actual named day; cached mode hints
do not substitute Monday's plan for any missing day. The mode is not proof
of the currently active heating program.

### Moes BHT-002 / BHT-002/BHT-006

Raw Zigbee model **TS0601** for every row. Exact accepted base
**BHT-002** manufacturer fingerprints:

- `_TZE200_aoclfnxz`, `_TZE200_ztvwu4nk`, `_TZE204_5toc8efa`,
  `_TZE200_5toc8efa`
- `_TZE200_ye5jkfsb`, `_TZE204_aoclfnxz`, `_TZE200_u9bfwha0`,
  `_TZE204_u9bfwha0`

The definition alias **BHT-002/BHT-006** accepts only
**`_TZE204_aoclfnxz`**. In particular **`_TZE284_ye5jkfsb` is excluded**:
the upstream datapoint can describe floor-probe temperature rather than
a program. Similar-looking product names or firmware are not equivalent.

A complete visible 36-field program is required, four events each for
Mon–Fri, Sat and Sun. Partial/malformed values are invalid, not filled
from cache or defaults. Non-midnight starts leave the preceding time
unknown. The displayed group reports are not independent per-day edits.

### Aqara E1

| Definition model | Raw Zigbee model |
| --- | --- |
| SRTS-A01 | lumi.airrtc.agl001 |

The preview shows the reported selected days and four ordered events.
A relative next-day annotation follows the visible event order, not an
independent native rollover flag. The fourth reported temperature is a
field of the reported event sequence, not a proven effective heating
target. No effective weekly graph is synthesized or inferred for
non-member days. Other Aqara models are not accepted by name alone.

## Passive observation and safety

The integration listens to existing MQTT state and bridge metadata.
It sends no GET or SET commands for these profiles, no schedule reads or
refresh requests, no bank or operating-mode selection, no current setpoint
or clock writes, and no restore command. It does not change Zigbee2MQTT
configuration or ask the device to send more data. Even direct Home
Assistant schedule service calls are blocked for a preview entity.

An initial retained packet can appear as cached only if it includes the
matching device IEEE address. Anonymous retained packets are ignored;
malformed or mismatched explicit addresses invalidate the view. Ordinary
non-retained packets without an embedded address can be shown only under
the currently verified device/topic binding and remain possibly cached.
Connection, identity, version or other relevant evidence loss clears
the view; stale retained replay cannot repopulate it. An established
bridge announcing online again also invalidates the version and identity
binding until new matching bridge metadata arrives. A reused friendly name
does not transfer cached values between devices. The separate observation
attribute supplies the preview; the legacy writable week_schedule
attribute remains null for all seven days.

A preview can remain unknown indefinitely if the bridge never publishes
usable schedule reports. This is intentional. Check your thermostat's
normal native UI and Zigbee2MQTT if you need to verify its actual heating
schedule; do not make a heating change just to populate the preview.
Removing the integration/device preview does not delete the native
thermostat program. Treat schedule details and device identifiers as
private when sharing diagnostics.

These 13 reviewed definition IDs across five model families are an observation-only overlay, separate
from the five existing editable support rows and the reproducible
[pinned research inventory](research/zigbee2mqtt-support-matrix.md).
The original write blockers are unchanged:
[BHT #20](https://github.com/DanLen97/ha-thermostat-schedule/issues/20),
[native queue #22](https://github.com/DanLen97/ha-thermostat-schedule/issues/22),
[Gen2 #23](https://github.com/DanLen97/ha-thermostat-schedule/issues/23),
[TV02 #24](https://github.com/DanLen97/ha-thermostat-schedule/issues/24),
[Danfoss #25](https://github.com/DanLen97/ha-thermostat-schedule/issues/25),
[Aqara #26](https://github.com/DanLen97/ha-thermostat-schedule/issues/26).
See the [native queue audit](research/native-command-queue-crosscheck.md),
[Gen2 audit](research/sonoff-gen2-bank-audit.md),
[Danfoss audit](research/danfoss-ally-followup.md),
[TV02 audit](research/tv02-working-day-audit.md),
[grouped audit](research/grouped-schedule-audit.md) and
[Aqara audit](research/aqara-e1-selected-days-audit.md) for the source-backed
reasons that editing remains blocked.
