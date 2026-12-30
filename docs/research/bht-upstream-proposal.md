# BHT full-program converter proposal (#20) and latest TV02 recheck

**Deferred, not a writable adapter.** Local draft only; not submitted upstream, installed in Home Assistant/Zigbee2MQTT, or used on a device.

## What changed upstream

On 29 December 2026 the current [official converter release is v26.148.0](https://github.com/Koenkk/zigbee-herdsman-converters/releases/tag/v26.148.0); latest [stable Z2M 2.14.4](https://github.com/Koenkk/zigbee2mqtt/releases/tag/2.14.4) still pins [26.139.0 / herdsman11.3.0](https://github.com/Koenkk/zigbee2mqtt/blob/11eb3b11ecf942e1668ffefa250dc039734e30c6/package.json#L59-L61). The newer converter is not supplied by that stable release. We compared official release source and both npm packages in isolated scratch.

**Critical fingerprint exclusion:** newer [Moes definition](https://github.com/Koenkk/zigbee-herdsman-converters/blob/v26.148.0/src/devices/moes.ts) omits `program` for `TS0601 / _TZE284_ye5jkfsb` (ME81H.16 variant), because DP101 is floor-probe temperature rather than a schedule. Newer [legacy.ts](https://github.com/Koenkk/zigbee-herdsman-converters/blob/v26.148.0/src/lib/legacy.ts), functions `moes_thermostat` and `moes_thermostat_program_schedule`, explicitly decodes probe temperature and rejects program writes on that fingerprint. Earlier 26.139.0 exposes a program under the shared model without this exclusion. The hypothetical #20 research-only profile must exclude this fingerprint permanently, including on 26.139.0. It is not safe to treat native model name, a historical program expose, or the same converter as sufficient hardware identification. The remaining eight source-declared fingerprints (including the explicit BHT-002/BHT-006 alias only for _TZE204_aoclfnxz) are still research candidates, not writable support claims.

The newer setter still checks `meta.state.program` before using the provided value. A complete valid 36-field command returns without transmitting if the program is cache-excluded. No new read/confirmation contract or safe published full-program path found in either release.

## Minimal candidate change for converter review

Attached [bht-complete-program.patch](bht-complete-program.patch) targets the official v26.148.0 `src/lib/legacy.ts` at the specific cache guard/merge block. It leaves the newer unsafe-fingerprint prohibition and the existing 36-byte encoder/send unchanged.

- Accept a complete, explicit object of all 36 known numeric fields without inspecting cache at all. Reject unknown keys, empty/non-object payloads, fractional or out-of-range hours/minutes, nonfinite or off-grid temperatures and strings/booleans. [Native expose](https://github.com/Koenkk/zigbee-herdsman-converters/blob/1bd479101c885596a92fd93f813dc59cbccf8585/src/devices/moes.ts#L20-L28) defines hour 0–23, minute 0–59, temperature 5–35°C/0.5°C.
- Preserve the existing partial-update interface for valid partial numeric fields when a complete existing cache object is available, but explicitly reject missing/incomplete cache or invalid merged program. No silent success, implicit fill or malformed byte coercion. This intentionally rejects previously accepted malformed/non-numeric values; no compatibility promise for invalid inputs.
- A complete request is never merged with stale cached values. Partial requests still use cache and are **not suitable for this integration's direct-report policy**. No preset, current setpoint, sensor, mode, limits or other DP is included. This is an upstream draft, not an instruction to install or run an external converter.

The encoder stores twelve exact triplets `hour, minute, temperature*2` in fixed order weekdays×4, Saturday×4, Sunday×4; one full raw DP101, 36 bytes, no optimistic state returned by the setter. [Pinned legacy encoder/decoder](https://github.com/Koenkk/zigbee-herdsman-converters/blob/1bd479101c885596a92fd93f813dc59cbccf8585/src/lib/legacy.ts#L4813-L4867) and [native definition](https://github.com/Koenkk/zigbee-herdsman-converters/blob/1bd479101c885596a92fd93f813dc59cbccf8585/src/devices/moes.ts#L1498-L1578).

The decoder reads exactly the first 36 bytes with no frame-length check; the test proves 38-byte input can produce the same visible object. There is no independent raw proof or validated GET. The proposal does not change decoder shape or hide extra-byte ambiguity: a future writable profile needs an unambiguous exact report length/validity contract or reviewed narrowly conditional hardware evidence. The exposed slots are start times, but actual before-first-start carry/inactive slots and ordering semantics are not documented sufficiently per firmware. A future HA subset can require four exact ordered midnight-first starts per group, preserving identical adjacent temperatures without merging, padding or inventing defaults; the upstream converter draft intentionally does **not** impose midnight or chronological order on existing valid legacy program users. One synthetic non-midnight first slot proves byte preservation, not physical carry behavior.

## Reproducible tests

[bht-complete-program-proposal.cjs](bht-complete-program-proposal.cjs) accepts two absolute paths to the official packages' compiled `dist/lib/legacy.js` files, with their ordinary dependencies resolved. For example, isolate official versions using npm pack/extraction in separate scratch directories and dependency resolution there. Do not copy the files into an HA installation. The script confirms versions and uses the added, JS-compatible block in the attached TypeScript patch, applying it **only to an in-memory copy** of each package's compiled module via Node Module._compile. Existing files are unchanged. The 26.139.0 harness backports the already published exclusion so the historical old code is never proposed for the known unsafe fingerprint. All sends go to a fake entity that records call arguments; no real transports are involved.

```sh
node docs/research/bht-complete-program-proposal.cjs \
  /absolute/scratch/26.139.0/dist/lib/legacy.js \
  /absolute/scratch/26.148.0/dist/lib/legacy.js
```

Verified against the actual npm26.139.0 and 26.148.0 package files (scratch transitive herdsman11.4.2, not a full Z2M 2.14.4 runtime). Both tests reproduce the unpatched silent no-cache failure; the draft passes exact 36 bytes with zero cache reads (throwing getter), full explicit override despite conflicting cache, legitimate partial with complete cache, 16 malformed/partial negative cases with no send, no unsafe fingerprint write, and exact observed raw report plus hidden-extra-byte ambiguity. Current published unsafe setter prohibition and floor-probe report are independently tested. The TypeScript diff passes `git apply --check` against official tagged source. Full upstream TS build/Biome/vitest and actual Zigbee hardware validation have not been done; the successful mock tests demonstrate a targeted behavior change, not an accepted upstream patch or installable integration.

## TV02 latest release recheck

Latest [tuya.ts thermostatScheduleDaySingleDP](https://github.com/Koenkk/zigbee-herdsman-converters/blob/v26.148.0/src/lib/tuya.ts) retains cached working_day lookup, defaults to separate if absent, mode-dependent grouping masks, two-entry minimum, padding to ten and decoder stopping on first 24-hour boundary. Fixture executes both actual releases, proving missing-cache mask4 versus mon_sun mask127 for Wednesday, unchanged 31-byte block, identical visible report from changed hidden tail, single-entry setter rejection. No published safe TV02 successor contract was found. Prior [TV02 research](tv02-working-day-audit.md) disposition stands.

## Proposed next steps (not performed)

1. Have an upstream review determine the numeric validation/partial backward compatibility and raw report-length handling. Send a PR only when authorized; update the native converter via an **official** reviewed release, never ship a local replacement in a Home Assistant integration.
2. Keep #20 blocked until stable upstream ships an exact safe contract, DP101 identity/physical semantics are validated per exact profile/firmware and direct-report provenance works without cache. The existing guarded full-scope CAS/epoch/no-copy service shape could be reused for a genuine validated program bank, but registry and user UI remain unchanged.
3. Before any new writable BHT profile, resolve shared [native command queue](native-command-queue-crosscheck.md) conditional dataRequest ID0 keep-payload path: BHT's wall-heating marketing does not prove actual pendingRequestTimeout=0 or no old queued command. No hardware evidence provided here. No automatic mode change, save retries or recovery writes.
