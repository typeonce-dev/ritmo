---
"@typeonce/ritmo": minor
---

Pin the current saved schema shape with a literal fingerprint in `Snapshot.migrations` and reject schemas decoding to `unknown`:

- **Breaking:** `Snapshot.migrations(fingerprint, ...steps)` now takes one literal 16-character schema fingerprint string (the shape the code has now, printed by `ritmo-devtools lint` and `debug.describe(...).saveSchema`) as its first argument; `Snapshot.migration(to, migrate)` keeps its two-argument signature and now requires `to` to be a literal positive whole number (`1`, `2`, `3`, ...). `snapshot()` stamps `schema` when `saves` is configured, and `restore` fails with `SaveSchemaMismatch` only for a save at the latest `gameVersion` whose stamp differs from the pinned fingerprint (older saves and saves with no `schema` stamp load as before). `ritmo-devtools lint` warns with `save-schema-changed`, `save-schema-unpinned` (when a game has saved state without `saves`), and `save-schema-undescribable` (when a saved schema lacks Standard JSON Schema v1 support). **Fix:** run `ritmo-devtools lint` and paste the printed fingerprint string as the first argument to `Snapshot.migrations("<fingerprint>", ...existingSteps)`.
- **Breaking:** `Descriptor.ConstructedComponent` and `Descriptor.ConstructedResource` reject schemas that decode to `unknown` (including nested fields such as `z.custom(guard)`). **Fix:** narrow the value with `z.int().min(0).refine(guard)` (or `z.unknown().refine(guard)` / a typed schema).
