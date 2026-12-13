---
"@typeonce/ritmo": minor
---

**A debug runtime reports a failed write nobody read, and answers whether a stored value survives a save.** Both exist only on a runtime made with `debug: { hostClock }`; a release runtime runs the code it ran before.

- **Two lints for a failed write `Result` nothing read.** `slot.transition(i, ...)`, `slot.update(i, ...)`, and `slot.setRaw(i, ...)` on a batch's entity state slot, `queries.x.transition`, `update`, `setRaw`, and `updateRaw` on a match, and a constructed resource's `setRaw` and `updateRaw` return a `Result`, and a failure writes nothing. A call written as a statement compiled and lost the write silently. A debug runtime now counts a failure whose `ok` (or `error`) nothing read by the next tick, and `describe()` lists it:
  - `state-mismatch-unread` (`info`): an `EntityStateMismatch`, one lint per system, component, expected state, and actual state, with a count. It is `info` because "move it if it is in this state" is a correct program: read `ok` of the result (`if (!moved.ok) ...`) or test the state's `_tag` before the call, and it is not reported.
  - `schema-failure-unread` (`warning`): a value the schema rejected in `setRaw` or `updateRaw`, one lint per system and component or resource, with a count and the first issue. Read `ok` and handle the failure.

  A result kept and read later in the same tick, by another system, or by the code that called `tick` is read. A system run that failed or threw is rolled back and reports nothing, and `restore` and `rewind` drop what was still waiting. `debug.checkIgnoredFailures()` counts the last tick's, as it does for a tick's own unread failure. `Debug.UnreadStateMismatch` and `Debug.UnreadSchemaFailure` say what each lint counts.

  The failure a debug runtime returns has the same `ok` and `error` as before: `toEqual`, `JSON.stringify`, a spread, and `structuredClone` see the same value in debug and release.

- **`runtime.debug.saveRoundTrip(kind, name, value)`** answers whether a value stored in a constructed component or resource would load back from a save, with the round trip `snapshot()` and `restore()` do: the schema's `"~encode"` when it has one, then its validation. It fails with `Debug.SaveRoundTripError`: `Invalid` (the save would be written and `restore` would reject it), `Unencodable` (`snapshot()` would fail), `NotSaved` (a transient or unknown name), or `AsyncSchema`. A typed write (`column[i] = v`, `write`, `update`, a spawn) stores what the type allows and never runs the schema, so `{ hp: -3 }` in a schema with a minimum of 0 is stored, saved, and rejected on load. A devtools `Session` calls this for every value a frame leaves behind and warns `save-breaking-value`.

**Breaking** for code that lists every `Debug.Lint["code"]` (an exhaustive `switch`, or a `Record` keyed by the code): add the two codes.

```diff
  const label: Record<Debug.Lint["code"], string> = {
    "stale-target": "stale target",
+   "state-mismatch-unread": "state mismatch nobody read",
+   "schema-failure-unread": "schema failure nobody read",
    // ...
  }
```
