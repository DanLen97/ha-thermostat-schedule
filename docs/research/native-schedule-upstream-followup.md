# Native schedule follow-up: queued commands and daily candidates

**Research only. No added supported models, converter installation, runtime
registration, live MQTT, or actual schedule changes.** Follows
[the Danfoss audit](danfoss-ally-followup.md) and
[the queue cross-check](native-command-queue-crosscheck.md).

## Current upstream status (2026-12-29)

Official GitHub release metadata: [Z2M 2.14.4](https://github.com/Koenkk/zigbee2mqtt/releases/tag/2.14.4)
(December 1), [herdsman 11.4.2](https://github.com/Koenkk/zigbee-herdsman/releases/tag/v11.4.2)
(December 18), and [ZHC 26.148.0](https://github.com/Koenkk/zigbee-herdsman-converters/releases/tag/v26.148.0)
(December 29). Released Z2M 2.14.4 still pins herdsman
11.3.0 and converter 26.139.0. Do not mix independently released npm versions
with the actual Z2M runtime pin.

Newer herdsman still [queues failed non-immediate requests](https://github.com/Koenkk/zigbee-herdsman/blob/v11.4.2/src/controller/model/endpoint.ts#L453-L485)
and [retries/de-duplicates the same way](https://github.com/Koenkk/zigbee-herdsman/blob/v11.4.2/src/controller/helpers/requestQueue.ts#L23-L100).
The newest Danfoss converter still [uses keep-payload for SET and disableResponse for GET](https://github.com/Koenkk/zigbee-herdsman-converters/blob/v26.148.0/src/devices/danfoss.ts#L1006-L1054).
The current Z2M dev [publish extension](https://github.com/Koenkk/zigbee2mqtt/blob/dev/lib/extension/publish.ts#L257-L300)
still invokes converters and logs failures without a request-bound native
completion result. No published resolution of the queue/correlation blocker
was found. Do not install an unofficial converter or change radio queue
settings to bypass it.

### Smallest plausible upstream direction (proposal, not deployable)

The [Bosch BTH-RA converter](https://github.com/Koenkk/zigbee-herdsman-converters/blob/1bd479101c885596a92fd93f813dc59cbccf8585/src/lib/bosch.ts#L4230-L4475)
provides a useful pattern: immediate send policy, one endpoint serializer,
suppress superseded pending writes, explicit read-back, no optimistic
state. It is not proof of application operation completion or adapter
drain. A Danfoss upstream change could build on this:

1. **Specific native command.** Send a single reviewed heat-only day
   using immediate policy, never queue after failure. Use the same
   per-device exclusive serializer for native schedule GETs and SETs, not
   just this HA client. Read exactly one day per command. The
   [herdsman ZCL definition](https://github.com/Koenkk/zigbee-herdsman/blob/v11.3.0/src/zspec/zcl/definition/cluster.ts#L3673-L3691)
   specifies GetWeeklySchedule response 0x00 and no dedicated
   SetWeeklySchedule response; request and validate default response if
   present, do not assume completion on timeout. Check native response
   status, day bitmap, mode, count, record length and ordered exact values.
   Endpoint.command returns [the resolved response payload](https://github.com/Koenkk/zigbee-herdsman/blob/v11.3.0/src/controller/model/endpoint.ts#L950-L959)
   from the frame, while [zclCommand](https://github.com/Koenkk/zigbee-herdsman/blob/v11.3.0/src/controller/model/endpoint.ts#L1158-L1212)
   supplies sequence/options. A bounded response wait on exactly one
   requested day is a candidate to validate, not established support.
   Current GET deliberately avoids waiting for multi-day responses.
2. **Operation boundary.** A new request-correlated upstream result would
   need to distinguish native command completed/definitively rejected/
   cancelled before dispatch/unknown, and bind to device, exact request,
   process/transport generation, and fresh native read-back. Ordinary
   MQTT publication, logs, default response alone, or matching state
   messages do not prove correlated storage. Do not silently retry.
3. **Queue and adapter boundary.** Before first and every next write,
   prove no old conflicting commands pending/in-flight and acquire an
   exclusive lease across schedule writers. Immediate only bypasses the
   application retry queue for the new command; earlier external queued
   requests, outstanding coordinator/parent traffic and in-flight frames
   could still conflict. A trustworthy drain/cancellation result must
   cover these, not just Endpoint.hasPendingRequests() or elapsed time.
   No such public MQTT evidence found. A new process observation from
   health uptime may help establish restart but not adapter/radio drain.
4. **Failure and restart.** Persist write uncertainty before dispatch.
   Failure/timeout/cancel/reload without definitive terminal+drain
   evidence stays quarantined across HA/Z2M reconnects and restarts.
   Do not clear based on elapsed time, healthy diagnostics or matching
   subsequent GET. Explicit reviewed recovery only after actual
   trustworthy quiescence and complete fresh native week. If not proven,
   remain deferred rather than offer a manual bypass.
5. **Device-specific contract.** Danfoss schedule/clock may be lost on
   power cycle or OTA (manufacturer §3.1 linked in original audit).
   Require fresh healthy status, live dynamic min/max and all seven exact
   midnight plans; re-review exact epoch/CAS. Only edit a single day of
   existing complete reversible week. Empty/partial program stays
   read-only; explicit restoration is later, separately authorized, with
   partial-failure semantics. Never set mode/clock or auto-restore.

[Offline synthetic regression model](danfoss-queue-proof.cjs) demonstrates
why fresh matching GET cannot confirm absence of older queued SET, why
immediate alone is insufficient, and invariants for a hypothetical
correlated operation/quarantine contract. Run
**node docs/research/danfoss-queue-proof.cjs**. Its proof flags are
intentionally hypothetical; they are not evidence Z2M implements them.
The script passed locally in Node. No upstream files, converter install,
actual coordinator, HA or device modified or tested.

## Other exact daily candidates

### Ubisys H1 — deferred

[Manufacturer technical reference](https://www.ubisys.de/downloads/ubisys-h1-technical-reference.pdf#page=26),
§§7.2–7.4, provides stronger native evidence than generic Exposes:
standard ZCL heating transitions carry forward until next transition,
including across days; ten transitions/day. A second native slot format
uses start/end pairs with 0x8000 end marker and at most five slots. Mixing
formats prohibited; writing a different format can erase the entire
stored week and disable thermostat's native UI edits. §7.4 confirms
single/multiple day and vacation masks. Reject slot markers, unknown
day/away state, non-midnight carry and mixed/cooling records. A future
standard-only subset would require all seven current explicit midnight
plans plus vacation evidence and exact unchanged format/bounds; never
send a format conversion or clear command.

§6.4.7 describes Poll Control on this battery sleepy endpoint.
Exact [native H1 definition](https://github.com/Koenkk/zigbee-herdsman-converters/blob/1bd479101c885596a92fd93f813dc59cbccf8585/src/devices/ubisys.ts#L1478-L1504)
uses generic weekly_schedule SET/GET, setpoint expose 7–30°C/.5 (not
proof of native schedule constraints); no explicit immediate override.
The [generic GET](https://github.com/Koenkk/zigbee-herdsman-converters/blob/1bd479101c885596a92fd93f813dc59cbccf8585/src/converters/toZigbee.ts#L1677-L1690)
requests heat + cool and all day bits including away, no per-day request
selector, and [generic FZ](https://github.com/Koenkk/zigbee-herdsman-converters/blob/1bd479101c885596a92fd93f813dc59cbccf8585/src/converters/fromZigbee.ts#L217-L241)
omits raw count/mode metadata. Important distinction: generic SET
command ID 1 uses herdsman's default immediate policy (see queue
cross-check); it is not the explicit Danfoss keep-payload override.
Thus primary H1 blockers are format destruction, unproven whole
week/away fresh-response completeness and no correlated raw/readback or
exact dynamic schedule bounds, not a demonstrated application queue for
this SET. No support. Do not generalize to multi-endpoint H10.

### Bosch BTH-RM230Z — deferred

[Official Bosch room thermostat II 230V manual](https://www.bosch-smarthome.com/res/web/produkt/raumthermostat2_230/pdf/8-750-002-893_RT_II_230V_OM_11L_V001_240205.pdf)
confirms mains model; [manufacturer product information](https://www.bosch-smarthome.com/de/de/produkte/heizung/raumthermostat-fussbodenheizung/)
describes automatic schedules, manual override and cooling capability.
It does not establish exact native ZCL chronological/start/end/rollover,
group/vacation or power-loss program semantics.

Exact [RBSH-RTH0-ZB-EU definition](https://github.com/Koenkk/zigbee-herdsman-converters/blob/1bd479101c885596a92fd93f813dc59cbccf8585/src/devices/bosch.ts#L791-L850)
has heat/cool system mode and control_sequence_of_operation heating_only
or cooling_only. [RM thermostat helper](https://github.com/Koenkk/zigbee-herdsman-converters/blob/1bd479101c885596a92fd93f813dc59cbccf8585/src/lib/bosch.ts#L3799-L3841)
uses generic weekly schedule converter with 5–30°C/.5 heat/cool setpoint
expose. [Additional expose](https://github.com/Koenkk/zigbee-herdsman-converters/blob/1bd479101c885596a92fd93f813dc59cbccf8585/src/lib/bosch.ts#L22-L43)
names composite schedule, wire property weekly_schedule, heat-only
write records, 1–10 transitions. SET accepts snake-case heat_setpoint
and transition_time; report uses heating_setpoint and time. GET generic
all 8 days/mode 3 heat+cool, not exact one requested day or correlated
proof; response omits raw mode/count. The [merged upstream PR #12508](https://github.com/Koenkk/zigbee-herdsman-converters/pull/12508)
reports live expose/discovery verification, not native edit/readback or
carry proof. It is not Bosch BTH-RA's serialized per-day converter.

A future proof requires exact single native endpoint/mains identity,
strict current heating_only control sequence and actual heat mode evidence
(no mode changes), all-seven explicit midnight reversible heat-only plans,
away/cooling scope preserved via actual reports, and observed authoritative
native limits/grids, retention/rollover and fresh direct response
completeness. Generic SET command ID 1 default immediate alleviates the
specific sleepy application retry issue, but no proof of all the above.
Do not assume the separate BTH-RA contract applies.

### AVATTO TRV06 variants — deferred

[AVATTO France product sheet](https://avatto.fr/wp-content/uploads/2024/06/Fiche-produit-TRV06-FR-19062024-2.pdf)
describes time-based programs and local buffered execution without network.
This retail name does not bind firmware to exact Zigbee fingerprints;
it does not document raw first/last interval semantics or a valid midnight
editing/rollover contract. An [AVATTO-branded user manual copy](https://device.report/m/299bd7773ba87d4e54bc006eeab27cf6c4971e8c80484a2c52f8e04499b06c22)
describes four periods/day, conflicting with six fixed slots on several exact
Z2M variants. This is variant evidence, not proof either document is wrong
for intended hardware.

Pinned [TS0601_thermostat_3 mapping](https://github.com/Koenkk/zigbee-herdsman-converters/blob/1bd479101c885596a92fd93f813dc59cbccf8585/src/devices/tuya.ts#L12160-L12250):
TRV06_1 fingerprint _TZE284_o3x45p96, AVATTO_TRV06 fingerprints
_TZE284_c6wv4xyo and _TZE204_o3x45p96, seven separate day DPs
28–34, fixed six HH:MM/temperature records, access STATE_SET (no GET).
[Shared source](https://github.com/Koenkk/zigbee-herdsman-converters/blob/1bd479101c885596a92fd93f813dc59cbccf8585/src/lib/tuya.ts#L2332-L2386)
writes 25 bytes: one day number plus six four-byte hour/minute/temperature
records (tenths °C, 5–35, floor conversion); decoder ignores inner day
byte and checks no exact raw length. Strict payload could preserve six
exposed values at half-degree grid but cannot prove wrong day-byte,
truncated/extra native frame or fresh native readback, and exact
first/last day boundary and rollover remain unproven. Distinct TRV06_1b
fingerprint _TZE200_hvaxb2tc and TRV06-1 TV02 family remain separate
contracts; no cross-variant support inference. No new promotion.
