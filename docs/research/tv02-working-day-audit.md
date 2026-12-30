# TV02-Zigbee / Moes TV01 working-day contract: deferred pending evidence

**Disposition: not supported for writes.** This reassessment is anchored to integration baseline 6845ee92308d00c058ed4d0825ed84fe91db615a, Zigbee2MQTT 2.14.4 (11eb3b11ecf942e1668ffefa250dc039734e30c6), converter npm 26.139.0 / source 1bd479101c885596a92fd93f813dc59cbccf8585 and generated docs df4e470e8babfbbcc87d506cc8a65b27fc1596f6. It changes no supported profile or runtime. The fixture is synthetic and calls the actual pinned converter with a fake entity; it does not operate any real thermostat, broker or Home Assistant.

## Identity and native API

[Native definition, exact fingerprints and alias declarations](https://github.com/Koenkk/zigbee-herdsman-converters/blob/1bd479101c885596a92fd93f813dc59cbccf8585/src/devices/tuya.ts#L11918-L11952), [native exposes and datapoints](https://github.com/Koenkk/zigbee-herdsman-converters/blob/1bd479101c885596a92fd93f813dc59cbccf8585/src/devices/tuya.ts#L11999-L12064), [pinned MQTT device page](https://github.com/Koenkk/zigbee2mqtt.io/blob/df4e470e8babfbbcc87d506cc8a65b27fc1596f6/docs/devices/TV02-Zigbee.md).

All 15 definition fingerprints use raw model TS0601. The manufacturer-name suffixes, each prefixed _TZE200_, are:

| Explicit fingerprint alias in native definition | Suffix |
| --- | --- |
| Moes TV01-ZB | e9ba97vf |
| Moes ZTRV-ZX-TV01-MS | 7yoranx2 |
| Moes ZTRV-ZX-TV02 | x9axofse |
| AlecoAir HA-08_THERMO | wsbfwodu |
| GIEX TV06 | py4cm3he |
| EKF ETT-8 | lhzapfg9 |
| Base definition (no fingerprint-specific alias) | sur6q7ko, hue3yfsn, husqqvux, lnbfnyxd, fsow0qsk, lllliz3p, mudxchsu, kds0pmmv, k1tumq4t |

Catalog-only white labels (including AVATTO TRV06-1, Tesla Smart TSL-TRV-TV01ZG/TV05ZG and GTZ08) do not establish another accepted raw fingerprint or runtime alias. Friendly names, Tuya TS0601 alone, resemblance or sales labels are not sufficient. A future adapter must bind exact observed native metadata, model+manufacturer matching, exposed access/type signature, identity and reviewed converter version.

| Property | Access / DP | Scope |
| --- | --- | --- |
| working_day | STATE_SET / 31 | mon_sun=0, mon_fri+sat+sun=1, separate=2 |
| schedule | SET-only composite / 106 | {week_day, schedule}; chooses native bit mask using meta.state.working_day |
| schedule_monday ... schedule_sunday | STATE-only / 108, 112, 109, 113, 110, 114, 111 respectively | end-boundary strings for one named day |
| schedule (inbound DP106 mapping) | generic converter also maps inbound DP106 to schedule | not a documented state exposure, no reliable day identity or validated shape |

No schedule GET is documented. The mapper must never use a state-only day field as a setter simply because the internal converter has a to function. Never change working_day, preset, online, system mode or unrelated properties to enable a save.

## Actual encoder and decoder

The [pinned converter](https://github.com/Koenkk/zigbee-herdsman-converters/blob/1bd479101c885596a92fd93f813dc59cbccf8585/src/lib/tuya.ts#L2227-L2324) encodes one mask byte followed by 10 triples: end time in units of 10 minutes, then two bytes big endian temperature ×10. The mask for Monday through Sunday is 1,2,4,8,16,32,64 in separate mode; mon_sun uses 127 for every requested day; mon_fri+sat+sun uses 31 for weekdays and 32/64 for Saturday/Sunday. The converter reads meta.state.working_day, **not an explicit mode in the composite**, and defaults to separate when absent. Sending a working_day in the service payload is a separate mode mutation, not safe CAS.

The public text describes end times, not start times. For example, 04:00/20 24:00/22 is midnight–04:00 at 20°C then 04:00–midnight at 22°C. The native temperature limit is 5–30°C in 0.5°C steps; minute quantum is 10. Despite generated prose saying one segment is allowed, the actual converter rejects fewer than two entries and accepts up to ten. Its validator does not fully enforce strictly increasing end minutes or terminal 24:00; a future codec must do so explicitly, including no 24:10, no 00:00 end, no duplicate ends, no malformed/nonfinite numbers, no missing terminal boundary. It can translate to midnight-start segments exactly, preserve equal neighboring temperatures, and must not round times or invent intervals.

Trailing unused triples are filled with 24:00/18 (144,0,180) by the setter. The decoder stops at the first 24-hour end; arbitrary differing hidden tail triples map to the same visible plan. Therefore an apparent two-entry observed plan cannot prove its raw trailing bytes were canonical/preservable. Exactly ten visible increasing end entries ending at 24:00 avoid overwriting hidden positions **within the converter's defined ten-entry bank**; the decoder cannot prove raw frame length or extra bytes. Even that narrow subset does not establish hardware support. Vendor-facing [TV01 product specification](https://moeshouse.com/products/smart-programmable-radiator-valve-tv01) advertises five periods, whereas [TV02](https://moeshouse.com/products/zigbee-002-trv) advertises up to ten; these are not protocol or per-fingerprint firmware guarantees. Neither establishes bank behavior on a concurrent mode switch.

## Why this remains deferred

The [generic datapoints setter](https://github.com/Koenkk/zigbee-herdsman-converters/blob/1bd479101c885596a92fd93f813dc59cbccf8585/src/lib/tuya.ts#L3306-L3346) returns an optimistic state echo of the **composite request**. That is not a named-day thermostat report. A future feature could use only independently reported schedule_DAY fields, after actual one-command transport success, matching exact normalized current target and fresh eligibility. The generic inbound DP106 decoder does not strip a mask when applied to a mask-prefixed SET frame, so it cannot establish a named-day confirmation. The synthetic fixture deliberately demonstrates that difference.

Existing guarded profiles rely on the observed Zigbee2MQTT report policy described by the project: precise literal per-device filtered-cache keys, non-retain and non-optimistic publication, clean state telemetry barrier, owner opt-in/restart and exact versions. Here filtering working_day removes the value the converter needs for grouped mode masks; leaving it cached does not prove a direct current mode report and allows stale mode and collateral writes. Grouped modes are consequently blocked. A setter that changes mode or writes seven independent days to simulate atomic grouped writes would violate the approved native schedule contract.

A narrow theoretical separate-mode path would exclude working_day, schedule and all seven schedule_DAY keys from the cache, require new direct separate mode evidence after the purge barrier, then independently reported strict ten-entry target-day plan; the converter's missing-cache default would deterministically produce only the desired bit. The owner would need to explicitly keep separate mode static and prohibit concurrent external mode changes; any observed mode loss/change/ABA, retained or malformed frame, generation/identity/availability/policy loss, or pending conflict would invalidate all dependent evidence. A profile-specific mode/review epoch (including exact target scope and immutable confirmation epoch) would be required, not the existing unqualified day CAS. However **no verified hardware evidence** shows whether a single-day bit in DP106 always selects the same underlying physical bank if the physical working_day mode changes, whether a grouped controller ignores, mirrors or redirects it, or whether the hidden tail is always inactive. Defaulting to separate is a converter fact, not a physical guarantee. No runtime registration or supported marketing is appropriate yet.

## Evidence required before a future implementation

- Isolated user-approved hardware per exact fingerprint/firmware, not a production heating installation: record native metadata and complete raw schedule DPs, current mode, snapshots of all named days and other modes, before/after one exact masked write; confirm mode untouched and targeted bank only.
- Repeat on a physical separate→grouped transition while a command is outstanding, then back to separate; establish whether banks are shared, stale, redirected, ignored or preserved and how the named-day reports correlate with the written day. Verify no hidden collateral changes or auto mode mutation. Do not attempt such tests against a user's installed devices without their authorization.
- Verify variable-length tails are documented/observed as exclusively inert padding across modes/firmware, or limit explicitly to ten visible exact records. Resolve vendor five/ten count discrepancy per fingerprint and firmware. Test valid single-entry reported plans, full boundary semantics, 10-minute units and limits without rounding or defaults.
- Establish exact cache/mode observation feasibility and report edge cases at pinned versions, filtered-cache startup/reconnect barriers, no optimism. No mode mutation just to fetch schedules.
- Then review design of the public save and mode epoch, business-level HA integration and frontend tests. Each affected alias remains deferred until the evidence applies to it specifically.

## Reproducible fixture

Run `node docs/research/tv02-codec-proof.cjs` with the exact installed converter 26.139.0 on NODE_PATH (e.g. isolated temporary npm install, not global). The script checks actual pinned definition/fingerprints, maps all mode masks, confirms only a 31-byte DP106 native send for the documented composite, verifies visible exact-ten roundtrip (excluding mask on named-day read), reproduces hidden-tail ambiguity, rejects a single-entry setter and shows the optimistic composite output. No network or hardware needed to run it. This proves the converter behavior only, not a physical thermostat's bank semantics or application success.
