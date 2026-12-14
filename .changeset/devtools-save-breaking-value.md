---
"@typeonce/ritmo-devtools": minor
---

**A `Session` warns when a run leaves a value the save cannot load back: `save-breaking-value`.** A typed write (`column[i] = v`, `queries.x.write`, `update`, a resource's `set`, a spawn or insert) stores what the type allows and never runs the schema, so a schema's own rules (a minimum, an integer, a refinement, a codec's `"~encode"`) are checked only when the game is saved and loaded. `{ hp: -3 }` in a schema with a minimum of 0 was stored, saved by `runtime.snapshot()`, and rejected by `runtime.restore()` with `InvalidComponent`, long after the write.

On each write to a constructed component or resource, the session records only the last writer (system and frame) for that saved place — keeping the cheap per-write scan for NaN and infinite numbers (`non-finite-value`) and declared ranges (`out-of-range`) — and runs the full save round trip (`runtime.debug.saveRoundTrip`) once per dirty saved place when results are read: at the end of `session.run()` (including `Fuzz.run`, `Replay.session().play()`, and `step().finish()`), on `session.report()`, and on `session.close()`. Already-checked immutable values (the same frozen object reference, or a primitive already validated for that schema) are skipped. It warns only for a value that is still stored then: a value corrected later in the run, an entity despawned in the run, a removed component, and a failed system's writes report nothing, and a correction that a transition phase rolled back restores the earlier writer and its warning. A stored `Map`, `Set`, `Date`, or typed array can change in place, so it is never cached as immutable and the schema is asked about what it holds when checked; one that a system breaks in place, with no write since the last check, is not reported. While commands are still queued when checked, `snapshot()` refuses the world (`QueuedCommands`) and the next `applyDeferred()` can still despawn the entity, so the dirty places wait for the first check without any. A value with a NaN or an infinite number has its `non-finite-value` warning, and gets this one too only when the schema also has an issue about something else in it, which the message then names. Transient components and resources are not saved and are never checked, and a schema that validates asynchronously or throws reports nothing. One warning per system and component or resource, with a count; the message names the entity, the value, the schema's first issue, which of `snapshot()` or `restore()` fails, the frame of the write, and the fix: write a value the schema accepts, or, when `setRaw` wrote the value, give the transforming schema a `"~encode"`.

Because validation runs once per dirty saved place at the end of a run rather than on every write, its cost grows with the dirty places rather than ticks × saved size (and the session's check for NaN and infinite numbers allocates nothing for a number, an array of numbers, or an object of numbers). Measured on Node 24 against the earlier per-write check on `twin-lines` (a puzzle game that writes its full board and undo history to one Effect-schema resource on every tick with input, fuzzed over 1,500–3,000 frames per run), alternating three runs each: `test/fuzz.test.ts` dropped from 31.6–54.9 s (median 41.4 s) to 11.9–15.6 s (median 12.8 s, ~3.2× faster), `test/lessons.test.ts` dropped from 8.0–25.9 s (median 19.9 s) to 2.9–4.5 s (median 3.4 s), and the full test suite dropped from 55.1 s to 12.9 s (~4.3× faster).

The report's lints also carry core's new code, `schema-failure-unread` (warning): a rejected `setRaw` or `updateRaw` whose `Result` nothing has read. `ritmo-devtools lint` and `Lint.run` fail on the warning, as on any other, when the lint target runs the ticks that make it: neither ticks the game itself.

**Breaking** for code that lists every `Session.Warning["code"]` (an exhaustive `switch`, or a `Record` keyed by the code): add the new code.

```diff
  const label: Record<Session.Warning["code"], string> = {
    "out-of-range": "out of range",
+   "save-breaking-value": "the save would not load it",
    // ...
  }
```
