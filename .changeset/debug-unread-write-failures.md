---
"@typeonce/ritmo": minor
---

**A debug runtime reports a rejected `setRaw` or `updateRaw` nobody read, and answers whether a stored value survives a save.** Both exist only on a runtime made with `debug: { hostClock }`; a release runtime runs the write functions it ran before, and a debug runtime now runs the same ones.

- **A lint for a rejected raw write whose `Result` nothing read: `schema-failure-unread` (`warning`).** `queries.x.setRaw` and `updateRaw`, `slot.setRaw(i, ...)` on a batch's entity state slot, and a constructed resource's `setRaw` and `updateRaw` return a `Result`, and a value the schema rejects writes nothing. A call written as a statement compiled and lost the write silently. A debug runtime now counts the failures whose `ok` (or `error`) nothing has read, and `describe()` lists them: one lint per system and component or resource, with a count, what was not written, and the first issue of one of the listed Results (left out when the runtime remembers the issue of none of them: it keeps the issue of at most three per system and subject). The fix is to read `ok` and handle the failure:

  ```ts
  const written = queries.player.setRaw(player, "position", loaded)
  if (!written.ok) return written // fails the system with the schema's issues
  ```

  An unread Result is listed when either is true:

  - the system that made it has completed a later run (one that returned without failing);
  - that system declares no `local` state, and a later tick has ended.

  So a system that keeps a Result in `local` and reads it in its next run is not listed, however many ticks pass between its runs. A system that declares `local`, runs once, and drops a failed Result is not listed either: it never completes a later run. A read at any time takes a Result off the list (collected over several ticks and asserted by a test, or read after a `describe()` that listed it). A system run that failed or threw is rolled back and counts nothing, and so is a transition phase that was undone; `restore` and `rewind` forget the Results handed out before them. `Debug.UnreadSchemaFailure` says what the lint counts.

  The failure a debug runtime returns reads as the plain one: `toEqual`, `JSON.stringify`, a spread, `structuredClone`, `Object.entries`, and Node's `console.log` and `util.inspect` see `{ ok: false, error }` in debug and release, and each counts as a read. So does `Result.all`: it returns the first failure as before, and now reads `ok` of the Results after it too, so none of the Results it was given is listed. Only a read of `ok` or `error` counts: `"error" in result` and `Object.hasOwn(result, "error")` read neither, so a Result looked at only that way is listed. `console.dir(result)` and `inspect(result, { customInspect: false })` print the two as getters and read neither. A failed Result stored in a resource or sent as an event counts as read: a debug runtime freezes what it stores, which reads it.

  A failed `transition` or `update` of an entity state has no lint and returns the same plain failure in debug and release: a call that names a state the entity is not in does nothing, which is how "move it if it is in this state" is written.

- **`runtime.debug.saveRoundTrip(kind, name, value)`** answers whether a value stored in a constructed component or resource would load back from a save, with the round trip `snapshot()` and `restore()` do: the schema's `"~encode"` when it has one, then its validation. It fails with `Debug.SaveRoundTripError`: `Invalid` (the save would be written and `restore` would reject it), `Unencodable` (`snapshot()` would fail), `NotSaved` (a transient or unknown name), or `AsyncSchema`. A typed write (`column[i] = v`, `write`, `update`, a spawn) stores what the type allows and never runs the schema, so `{ hp: -3 }` in a schema with a minimum of 0 is stored, saved, and rejected on load. A schema that transforms without a `"~encode"` stores an output its own validation rejects, even through `setRaw`: give it a `"~encode"`. A devtools `Session` calls this for the values a frame leaves behind and warns `save-breaking-value`.

**Breaking** for code that lists every `Debug.Lint["code"]` (an exhaustive `switch`, or a `Record` keyed by the code): add the new code.

```diff
  const label: Record<Debug.Lint["code"], string> = {
    "stale-target": "stale target",
+   "schema-failure-unread": "rejected raw write nobody read",
    // ...
  }
```
