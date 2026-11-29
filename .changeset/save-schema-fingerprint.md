---
"@typeonce/ritmo": minor
---

Pin the current saved schema shape with a literal fingerprint in `Snapshot.migrations` and reject schemas decoding to `unknown`:

- **Breaking:** `Snapshot.migrations(fingerprint, ...steps)` now takes one literal 16-character schema fingerprint string (the shape the code has now, printed by `ritmo-devtools lint` and `debug.describe(...).saveSchema`) as its first argument; `Snapshot.migration(to, migrate)` keeps its two-argument signature and now requires `to` to be a literal positive whole number (`1`, `2`, `3`, ...). `snapshot()` stamps `schema` when `saves` is configured, and `restore` fails with `SaveSchemaMismatch` only for a save at the latest `gameVersion` whose stamp differs from the pinned fingerprint. Saves written before, which carry no `schema` stamp, load as before, and so do older versions' saves. `ritmo-devtools lint` warns with `save-schema-changed`, `save-schema-unpinned` (when a game has saved state without `saves`), `save-schema-undescribable` (when a saved schema lacks Standard JSON Schema v1 support), and `save-schema-unconstrained` (when a part of a saved schema admits any value, so a change to it would not move the fingerprint). **Fix:** run `ritmo-devtools lint` and paste the printed fingerprint string as the first argument: `Snapshot.migrations("<fingerprint>", ...existingSteps)`, or `Snapshot.migrations("<fingerprint>")` for a game with no migrations yet. A test that hashes or compares a whole snapshot leaves out the new `schema` field.
- **Breaking (Effect games):** the save fingerprint reads each schema's Standard JSON Schema, which 0.27's `codec` helper from `references/effect.md` did not expose, so every saved descriptor reports `save-schema-undescribable`. **Fix:** wrap the Standard Schema in the helper:

  ```diff
  - "~standard": Schema.toStandardSchemaV1(json)["~standard"],
  + "~standard": Schema.toStandardJSONSchemaV1(Schema.toStandardSchemaV1(json))["~standard"],
  ```

  This replaces 0.27's `Schema.declare(guard)` form for Ritmo's own types, which describes any value and now fails with `save-schema-unconstrained`: write a deadline as `Schema.Int.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(0)), Schema.annotate({ description: "ritmo/Clock.Deadline" }), Schema.refine(Clock.isDeadline(step)))` and a handle as `Schema.Int.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(1)), Schema.annotate({ description: "ritmo/Entity.Handle" }), Schema.refine(Entity.isHandle(Root)))` (`references/effect.md` has the random state).
- **Breaking:** `Descriptor.ConstructedComponent` and `Descriptor.ConstructedResource` reject schemas that decode to `unknown` (including nested fields such as `z.custom(guard)`). **Fix:** give the field a typed schema of its saved shape refined by the guard, such as `z.int().min(0).refine(Clock.isDeadline(step)).meta({ description: "ritmo/Clock.Deadline" })` (`references/zod.md`).
