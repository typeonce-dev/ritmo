---
"@typeonce/ritmo-devtools": minor
---

**A `Session` warns when a frame leaves a value the save cannot load back: `save-breaking-value`.** A typed write (`column[i] = v`, `queries.x.write`, `update`, a resource's `set`, a spawn or insert) stores what the type allows and never runs the schema, so a schema's own rules (a minimum, an integer, a refinement, a codec's `"~encode"`) are checked only when the game is saved and loaded. `{ hp: -3 }` in a schema with a minimum of 0 was stored, saved by `runtime.snapshot()`, and rejected by `runtime.restore()` with `InvalidComponent`, long after the write.

The session now checks, at the end of each tick, the last value each system wrote to a constructed component or resource, with the round trip the save does (`runtime.debug.saveRoundTrip`). It warns only for a value that is still stored then: a value corrected later in the frame, an entity despawned in the frame, a removed component, and a failed system's writes report nothing. Transient components and resources are not saved and are never checked, and a schema that validates asynchronously or throws reports nothing. One warning per system and component or resource, with a count; the message names the entity, the value, the schema's first issue, which of `snapshot()` or `restore()` fails, and the first frame.

The check validates each value a system writes to a constructed component or resource once, with the schema's own `validate`, and the session's check for NaN and infinite numbers no longer allocates for a flat value, which pays for it: a session frame of 50 systems over 5,000 entities with 2,700 saved writes takes the time it took before.

The report's lints also carry core's two new codes, `state-mismatch-unread` (info) and `schema-failure-unread` (warning): a failed `Result` of `transition`, `update`, `setRaw`, or `updateRaw` that nothing read. `ritmo-devtools lint` and `Lint.run` fail on the warning, as on any other.

**Breaking** for code that lists every `Session.Warning["code"]` (an exhaustive `switch`, or a `Record` keyed by the code): add the new code.

```diff
  const label: Record<Session.Warning["code"], string> = {
    "out-of-range": "out of range",
+   "save-breaking-value": "the save would not load it",
    // ...
  }
```
