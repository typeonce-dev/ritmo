---
"@typeonce/ritmo": minor
---

Pin saved schema shapes with a literal fingerprint in `Snapshot.migrations` and reject schemas decoding to `unknown`:

- **Breaking:** `Snapshot.migrations(schema, ...steps)` now takes the literal 16-character schema fingerprint string printed by `ritmo-devtools lint` (and `debug.describe(...).saveSchema`) as its first argument, and accepts zero or more `Snapshot.migration(to, migrate)` steps. `ritmo-devtools lint` warns with `save-schema-changed` whenever any saved component, resource, relation, or state machine changes shape without updating the fingerprint and adding a migration step. **Fix:** pass the fingerprint reported by `ritmo-devtools lint` as the first argument to `Snapshot.migrations("...", ...)`.
- **Breaking:** `Snapshot.migration(to, migrate)` now requires `to` to be a literal positive whole number (`1`, `2`, `3`, ...) at compile time. **Fix:** pass the literal version number directly instead of a `number` variable.
- **Breaking:** `Descriptor.ConstructedComponent` and `Descriptor.ConstructedResource` reject schemas that decode to `unknown` (including nested fields such as `z.custom(guard)`). **Fix:** narrow the value with `z.unknown().refine(guard)` or a typed schema.
