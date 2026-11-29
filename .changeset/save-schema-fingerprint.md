---
"@typeonce/ritmo": minor
---

Pin saved schema shapes with a literal fingerprint in `Snapshot.migrations` and reject schemas decoding to `unknown`:

- **Breaking:** `Snapshot.migrations(initial, ...steps)` now takes the literal 16-character initial schema fingerprint string printed by `ritmo-devtools lint` (and `debug.describe(...).saveSchema`) as its first argument, and each `Snapshot.migration(to, schema, migrate)` step carries the fingerprint for its target version (duplicate fingerprints across versions are rejected at compile time). `snapshot()` stamps `schema` when `saves` is configured and `restore` fails with `SaveSchemaMismatch` if a save's `gameVersion` does not match that version's pinned fingerprint. `ritmo-devtools lint` warns with `save-schema-changed`, `save-schema-unpinned` (when a game has saved state without `saves`), and `save-schema-undescribable` (when a saved schema lacks Standard JSON Schema support). **Fix:** pass the fingerprint reported by `ritmo-devtools lint` to `Snapshot.migrations("...")`, and append `Snapshot.migration(nextVersion, "<new-hash>", migrate)` whenever a saved shape changes.
- **Breaking:** `Snapshot.migration(to, schema, migrate)` now requires `to` to be a literal positive whole number (`1`, `2`, `3`, ...) and `schema` to be a literal 16-character hex fingerprint at compile time. **Fix:** pass the literal version number and fingerprint string directly.
- **Breaking:** `Descriptor.ConstructedComponent` and `Descriptor.ConstructedResource` reject schemas that decode to `unknown` (including nested fields such as `z.custom(guard)`). **Fix:** narrow the value with `z.unknown().refine(guard)` or a typed schema.
