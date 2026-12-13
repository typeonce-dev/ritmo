---
"@typeonce/ritmo-devtools": minor
---

**A `Session` warns when a frame leaves a value the save cannot load back: `save-breaking-value`.** A typed write (`column[i] = v`, `queries.x.write`, `update`, a resource's `set`, a spawn or insert) stores what the type allows and never runs the schema, so a schema's own rules (a minimum, an integer, a refinement, a codec's `"~encode"`) are checked only when the game is saved and loaded. `{ hp: -3 }` in a schema with a minimum of 0 was stored, saved by `runtime.snapshot()`, and rejected by `runtime.restore()` with `InvalidComponent`, long after the write.

The session now checks, at the end of each tick, the last value each system wrote to a constructed component or resource, with the round trip the save does (`runtime.debug.saveRoundTrip`). It warns only for a value that is still stored then: a value corrected later in the frame, an entity despawned in the frame, a removed component, and a failed system's writes report nothing, and a correction that a transition phase rolled back leaves the earlier value and its warning. A stored `Map`, `Set`, `Date`, or typed array can change in place, so the schema is asked about what it holds at the tick's end; one that a system breaks in place, with no write, is not reported. While commands are still queued at the tick's end, `snapshot()` refuses the world (`QueuedCommands`) and the next `applyDeferred()` can still despawn the entity, so the value waits for the first tick that ends without any. A value with a NaN or an infinite number has its `non-finite-value` warning, and gets this one too only when the schema also has an issue about something else in it, which the message then names. Transient components and resources are not saved and are never checked, and a schema that validates asynchronously or throws reports nothing. One warning per system and component or resource, with a count; the message names the entity, the value, the schema's first issue, which of `snapshot()` or `restore()` fails, the frame of the write, and the fix: write a value the schema accepts, or, when `setRaw` wrote the value, give the transforming schema a `"~encode"`.

The check runs the schema's own `validate` once for each value a system writes to a constructed component or resource, and again at the tick's end for each value the save rejected. Measured on Node 24 with zod schemas, a session frame of one system writing 5,000 entities: saved numbers (`z.number().min(0)`) take about 40% longer than before (0.37 against 0.27 ms); saved objects (`z.object({ x: z.number(), y: z.number() })`) take no longer (0.70 against 0.79 ms), because the session's check for NaN and infinite numbers allocates nothing for a number, an array of numbers, or an object of numbers (it allocated 152 to 512 bytes for each; an object used as a dictionary, with keys added and deleted, still costs 96 bytes); 5,000 writes the save rejects take 3.6 ms against 0.28.

The report's lints also carry core's new code, `schema-failure-unread` (warning): a rejected `setRaw` or `updateRaw` whose `Result` nothing has read. `ritmo-devtools lint` and `Lint.run` fail on the warning, as on any other, when the lint target runs the ticks that make it: neither ticks the game itself.

**Breaking** for code that lists every `Session.Warning["code"]` (an exhaustive `switch`, or a `Record` keyed by the code): add the new code.

```diff
  const label: Record<Session.Warning["code"], string> = {
    "out-of-range": "out of range",
+   "save-breaking-value": "the save would not load it",
    // ...
  }
```
