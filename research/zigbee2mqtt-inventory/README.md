# Reproduce the pinned Zigbee2MQTT climate inventory

Use Node.js 22.12+ (the pinned upstream dependencies' supported runtime) and npm. From this directory:

```sh
npm ci --ignore-scripts
node inventory.cjs --cache <absolute-scratch-directory> --out ../../docs/research
node validate.cjs ../../docs/research
```

The cache directory can be empty. The program fetches only the pinned public catalogue, package metadata, 317 relevant device documentation pages and the source modules used by those definitions. It does not need Home Assistant, Zigbee hardware, local device data, MQTT, credentials, or native library install scripts. It generates `zigbee2mqtt-inventory.json`, `zigbee2mqtt-inventory.csv` and `zigbee2mqtt-support-matrix.md`. The inputs and source hashes are recorded in the JSON. The checked-in contract-reviews.json is a manual, separately cited audit overlay: it does not change initial screening counts; the generator also records a separate implemented development-branch status for the guarded Bosch and BRT profiles (exact BRT and fingerprinted Sibling alias only), and it can capture audited models that the scan classified as flags/no-signal. Its linked detailed audit files must remain available alongside the generated docs. Do not commit the cache or node_modules.

The pinned documentation commit `df4e470e8babfbbcc87d506cc8a65b27fc1596f6` names converter package `26.139.0`; npm lockfile integrity pins its compiled modules and dependencies. The equivalent source tag points at `1bd479101c885596a92fd93f813dc59cbccf8585`. The script checks the catalogue counts, converter version and documentation dependency, maps market aliases using the official generator's identity rules, and sorts outputs deterministically. It caches downloaded public inputs by filename; use a fresh cache when independently verifying hashes.

The search covers recursive prepared exposes (including composite/list children), real documentation Notes blocks, and model-specific prepared converter keys, message types, converter function source strings and Tuya datapoint mappings. All schedule-like paths preserve the original expose name/property and raw access mask; container access and dynamic/dummy-device exposes do not establish device-specific write semantics. Source model locations are linked to exact pinned TypeScript definitions. Screening is intentionally broad: it can flag generic/shared converter methods, mode flags, or missing report/write scope. No signal is not proof of no native schedule. Family hints are not verified codec families. See [the generated matrix](../../docs/research/zigbee2mqtt-support-matrix.md) for definitions and next steps; manual audits provide authoritative source contracts and may refine the initial candidate classification. Only implementation plus fixtures and fake-MQTT tests establishes new project support.

## Supplemental preview overlay

The [experimental read-only preview guide](../../docs/read-only-preview.md)
documents the additional observation-only definition IDs, fingerprints and
limits. It is separate from this pinned generated inventory and writable
implementation overlay: these previews do not add a writable supported
profile, change the original screening counts or alter the native write
blockers documented in the audit rows. JSON, CSV and generated matrix remain
the reproducible baseline.
