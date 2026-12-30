# Danfoss Ally conditional schedule feasibility (#25)

**Disposition: deferred, not supported. No new runtime registration, writes or hardware validation.** The source and pure codec demonstrate a reversible MQTT payload subset, but the sleepy-device retry queue prevents a safe uncorrelated read/write lifecycle. Keep this design as research until the blocker below is resolved. Pinned
Zigbee2MQTT 2.14.4 core commit [11eb3b1](https://github.com/Koenkk/zigbee2mqtt/tree/11eb3b11ecf942e1668ffefa250dc039734e30c6),
ZHC npm 26.139.0 / [source 1bd4791](https://github.com/Koenkk/zigbee-herdsman-converters/tree/1bd479101c885596a92fd93f813dc59cbccf8585).
See [Danfoss feature catalogue §§1.2, 1.5, 3.1, 3.4](https://assets.danfoss.com/documents/latest/602270/AU417130778872en-000201.pdf#page=41)
for manufacturer behavior.

## Identity and native contract

- [014G2461](https://www.zigbee2mqtt.io/devices/014G2461.html) Ally thermostat:
  proposed exact native definition and raw Zigbee model IDs eTRV0100, eTRV0101,
  eTRV0103. 014G2463 is an ordinary marketed alias; not a new unverified runtime
  identity. [Definition](https://github.com/Koenkk/zigbee-herdsman-converters/blob/1bd479101c885596a92fd93f813dc59cbccf8585/src/devices/danfoss.ts#L1499-L1624).
- Same converter definition includes exact fingerprinted
  [Hive UK7004240](https://www.zigbee2mqtt.io/devices/UK7004240.html), raw
  TRV001/TRV003, and [Popp 701721](https://www.zigbee2mqtt.io/devices/701721.html),
  raw eT093WRO/eT093WRG. Converter equality does not establish exact device
  firmware behavior. Defer writable alias promotion until manufacturer
  operational semantics and exact prepared identity have been verified. POPP [vendor specifications](https://aeotec.freshdesk.com/support/solutions/articles/6000245085-popp-smart-thermostat-technical-specifications-) confirm 5–35°C, but the [vendor guide](https://z-wave.freshdesk.com/support/solutions/articles/80000556764-popp-smart-thermostat-user-guide-popz701721) does not establish exact native carry or power-loss behavior. Hive [official product information](https://www.hivehome.com/shop/smart-heating/hive-radiator-valve) and [battery guidance](https://support.hivehome.com/portal/app/portlets/results/viewsolution.jsp?page=1&solutionid=240913110511427) likewise discuss app schedules and batteries, not exact native program retention or carry.
- Manufacturer §§3.1/3.4: six chronological transitions per day, 42 per week,
  heating-only, schedule may carry through midnight and may require adjustments
  to neighboring days. Volatile schedule and clock can be lost on power cycle
  or OTA; no default schedule on initial join. A GET can inspect stored
  transitions. Clear command clears the entire schedule; never use it.
- Exact [day converter](https://github.com/Koenkk/zigbee-herdsman-converters/blob/1bd479101c885596a92fd93f813dc59cbccf8585/src/devices/danfoss.ts#L1005-L1058)
  exposes all seven schedule_<day> text properties, access 7 (state/set/get).
  Sunday is bitmap bit 0, Monday bit 1. For example, single key
  `{"schedule_monday":"00:00/19.5 06:00/22"}` on canonical /set gives
  setWeeklySchedule dayofweek 2, mode 1, numoftrans 2; 0 and 360 minutes,
  centidegrees 1950 and 2200, sendPolicy keep-payload. No constraints enforced
  by that converter's setter beyond token parsing; we must enforce them.
- Explicit /get `{"schedule_monday":""}` selects getWeeklySchedule with
  daystoreturn 2 and modetoreturn 1, disableResponse:true. No request ID is
  returned in MQTT; never claim correlation or acknowledged device storage.
  SET returns optimistic state but no internal read-back. The device is sleepy
  (manufacturer §1.1 discusses polling and communications limits); delayed
  commands remain a risk after HA transport completion/timeouts.
- Both [generic FZ](https://github.com/Koenkk/zigbee-herdsman-converters/blob/1bd479101c885596a92fd93f813dc59cbccf8585/src/converters/fromZigbee.ts#L217-L242)
  and device-specific FZ run on commandGetWeeklyScheduleRsp. Pinned
  [receive.ts](https://github.com/Koenkk/zigbee2mqtt/blob/11eb3b11ecf942e1668ffefa250dc039734e30c6/lib/extension/receive.ts#L181-L206)
  merges the returned objects and publishes them together. Example
  `weekly_schedule:{"days":["monday"],"transitions":[{"time":0,"heating_setpoint":19.5},{"time":360,"heating_setpoint":22}]}`.
  Require exactly one native day text key, exactly matching generic day and
  ordered heating-only records, no cooling, away or multi-day bitmap. A paired
  empty text and empty transition list is explicit empty-day evidence, not proof
  of cause. Missing/mismatched/malformed evidence is unknown. Both converters
  omit raw mode/count metadata; paired validation is NOT raw frame inspection.


## Blocking finding: delayed queued writes

Pinned Z2M 2.14.4 [package.json](https://github.com/Koenkk/zigbee2mqtt/blob/11eb3b11ecf942e1668ffefa250dc039734e30c6/package.json)
uses zigbee-herdsman **11.3.0**, not a later transient npm dependency.
The exact sources are [endpoint.ts L419–449](https://github.com/Koenkk/zigbee-herdsman/blob/v11.3.0/src/controller/model/endpoint.ts#L419-L449),
[requestQueue.ts L23–60](https://github.com/Koenkk/zigbee-herdsman/blob/v11.3.0/src/controller/helpers/requestQueue.ts#L23-L60),
[requestQueue.ts L63–99](https://github.com/Koenkk/zigbee-herdsman/blob/v11.3.0/src/controller/helpers/requestQueue.ts#L63-L99)
and [device.ts L366–369](https://github.com/Koenkk/zigbee-herdsman/blob/v11.3.0/src/controller/model/device.ts#L366-L369),
[L649–657](https://github.com/Koenkk/zigbee-herdsman/blob/v11.3.0/src/controller/model/device.ts#L649-L657).

Danfoss SET requests specifically use keep-payload. For a sleepy endpoint
with nonzero pendingRequestTimeout, an immediately attempted failed request
can enter the retry queue. A later successful GET can bypass that queue;
different command IDs do not merge and keep-payload only merges identical
payloads within the same cluster and command. Retry expiry is swept during
queue send passes; the device runtime timeout is derived from check-in
interval, defaulting to a day for a poll-control endpoint until known.

Consequently, a fresh complete week observed after a new GET, even matching
an intended plan, cannot establish that an earlier unresolved SET is no
longer queued. A delayed prior write may still alter the plan after review.
The HA-lifetime MQTT transport lock ends at publish completion; it does not
hold the herdsman queue. Neither a fixed elapsed time, policy re-attestation,
new GET, bridge online status, nor restart_required:false proves actual
process restart and queue drain. No suitable correlated queue-empty
or native SET completion evidence is exposed through the reviewed MQTT path.

A durable quarantine across HA reload/restart could prevent additional
integration writes after an uncertain operation, but cannot prove safe
recovery or even that an apparently successful matching GET was not stale
relative to a pending command. Existing external writes could also be
outstanding. Do not clear quarantine based on a matching GET or owner
attestation alone. Future write support requires trustworthy upstream
correlated completion and queue-drained evidence, or a separately reviewed
transport contract that prevents these delayed writes. Until then, retain
only this research and synthetic codec proof; do not expose a supported
thermostat/card or actual read/write services. There is no automatic/native
schedule restore or heating/mode/clock write.
## Hypothetical restricted editing contract (blocked)

Only all seven explicitly midnight-starting, 1–6 strictly chronological
minute-resolution heat plans. Preserve equal-temperature boundaries; never
synthesize midnight/carry, merge, or pad. Actual centidegree values remain
displayable, but require all seven baseline plans and proposed target plan
to be exactly on a conservative 0.5°C editor grid. This is a reversible
subset, not a claim that the native schedule specification requires half
degrees. No overlapping day groups or copy/multi-day save in the first
vertical slice; one reviewed target and one schedule key.

Fresh actual limit evidence is mandatory: abs_min_heat_setpoint_limit,
abs_max_heat_setpoint_limit, min_heat_setpoint_limit, max_heat_setpoint_limit.
The prepared definition exposes the absolute limits STATE_GET, user limits
ALL; verify exact access and native device identity at discovery. Require
5 ≤ absolute_min ≤ minimum ≤ maximum ≤ absolute_max ≤ 35, finite exact
centidegrees, then restrict each reported baseline and desired temperature
to that interval and grid. The manufacturer occupied-setpoint limits motivate
this conservative schedule policy; never change limits. New limit reports
invalidate the reviewed epoch when changed. Require fresh system_status_code
STATE_GET == ok; E10 invalid-clock bit uses zero-based index 9 according to
manufacturer §1.5 table and [converter constants](https://github.com/Koenkk/zigbee-herdsman-converters/blob/1bd479101c885596a92fd93f813dc59cbccf8585/src/lib/constants.ts#L215-L227).
Any error or unknown status blocks writes. The converter has separate
[diagnostic handling](https://github.com/Koenkk/zigbee-herdsman-converters/blob/1bd479101c885596a92fd93f813dc59cbccf8585/src/devices/danfoss.ts#L1428-L1444).
An ok status does not establish uptime, elapsed time, or that a lost program
was restored. Never set clock, mode, preheat, occupied setpoint or limits;
editing storage does not establish the thermostat will use that schedule.

Reuse existing verified static report policy (trusted sole publisher, pin,
native successful interview, flat name, restart + explicit owner attestation,
nonretained JSON, optimistic:false, no throttle/debounce or filtered attributes,
cache_state:true, force_disable_retain:false). Extend exact filtered_cache list
to all seven schedule_<day>, weekly_schedule, all four limit properties and
system_status_code. Pinned [state.ts](https://github.com/Koenkk/zigbee2mqtt/blob/11eb3b11ecf942e1668ffefa250dc039734e30c6/lib/state.ts#L115-L125)
merges old state before filtering the new cache; require fresh schedule-/
limit-/status-free telemetry purge barrier after restart/rebind. Cached,
retained, aggregate or optimistic state never qualifies. Pinned
[publish.ts](https://github.com/Koenkk/zigbee2mqtt/blob/11eb3b11ecf942e1668ffefa250dc039734e30c6/lib/extension/publish.ts#L197-L287)
suppresses repeated invocation of one converter for SET, respects optimistic
option, invokes GET without a correlated MQTT response and logs errors.
Send one command per key only.

### Review lifecycle and limits of proof

1. Explicit **Read native week** action, not periodic polling. Preserve all
   local drafts and review state until explicit reconciliation. Wait for the
   static policy + purge barrier. Bound and serialize GET requests with sleepy
   device appropriate wait; avoid flooding. Collect separately fresh healthy
   status, four limits and seven paired day reports. Public availability,
   bridge lifecycle, announce/rejoin/OTA, policy loss, diagnostic error,
   observed malformed/empty report or changed baseline all invalidate proof.
   Qualify only when every required field is fresh in the current read epoch.
2. Present complete live baseline and exact draft; CAS must include device
   identity/epoch, all seven baselines and dynamic limits/status; no hidden
   pre-save refresh that discards edits. Explicit refresh/re-review required
   after expiration or changes. No way to exclude a silent unobserved power
   cycle between read and write. Do not equate metadata with physical proof.
3. Explicit Save publishes one day with exact expected baseline. Pending UI,
   no optimistic confirmation and no automatic retry/follow-up write. Offer
   deliberate read-back action; check fresh paired report for target and
   complete unchanged neighbors/limits/status before matching-confirmation
   status (not request-correlated storage guarantee). Keep request, scope and
   exact epoch checks; stale acknowledgments cannot clear drafts.
4. Unknown timeout, late queued response, changed epoch or mismatch is a
   terminal uncertain outcome. Preserve draft, invalidate full read proof and
   block more writes until user investigates/reviews fresh native state. HA
   transport lock alone cannot prove the converter's sleepy Zigbee queue is
   drained; distinguish observation after GET from proof of causal request
   correlation. Further review must decide whether this residual risk is
   acceptable for conditional writes; if not, ship read-only.

### Loss and restoration

Never infer actual loss solely from absent reports, clock error or a power/
OTA event. Display possible loss/unknown until explicit empty-pair evidence;
all-seven empty is evidence of reported empty week, not cause. Missing,
partial, malformed, non-midnight or empty plans are read-only. Retain the
last fully verified snapshot only as clearly labeled optional user-owned
backup, never substitute it for live CAS. Restoring a missing week is
**deferred**: would require explicit reviewed current empty/partial week,
current limits/status, exact sequential per-day writes with each confirmation,
safe partial failure/recovery and no mode changes; no atomicity guaranteed.
Never silently restore on restart/OTA or write to heating settings.

## Verification so far

Synthetic fake entity on npm 26.139.0: both exact fromZigbee converters
produce paired Monday heat reports; a single Monday empty emits empty
text + empty structured list, away-only emits generic only, multiple days
emit multiple keys. Fake Monday SET emitted one mode-1 bitmap command with
centidegrees and keep-payload; fake GET one heat-only day command,
disableResponse:true, no response object. Additional fake GET checks verified read-only cluster/attribute calls for system_status_code (haDiagnostic, manufacturer code 4678) and the four absolute/user limit attributes (hvacThermostat). Prepared definition exposes all
four limits and status with GET. Pure codec fixtures cover strict paired
validation, empty/absent distinction, off-grid/limit refusal and full-week
baseline completeness (29 tests passed in the existing cloud Python 3.13 environment using exact copied candidate source). Neither physical device, real MQTT, HA runtime, nor
frontend integration has been tested by this research slice.
