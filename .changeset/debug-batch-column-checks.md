---
"@typeonce/ritmo": minor
---

**A debug runtime reports two column writes the types let through, and an index outside the rows of an entity state column is a named defect.** A batch (`queries.x.each()`) holds rows `0` to `count - 1`, and a row is a number, so nothing in the types knows `count`. The two lints exist only on a runtime made with `debug: { hostClock }`; a release runtime makes nothing for them.

- **A lint for a row at or past `count` assigned in a batch column: `write-past-count` (`warning`).** A batch column is the storage itself, which is longer than the batch, so `for (let i = 0; i <= count; i++) hp[i] = ...` compiled, threw nothing, and wrote a value that is no entity's: a save, a checksum, and every query missed it, and an entity spawned into that row later overwrote it. A debug runtime now finds the row when the run that assigned it commits, from the copy a run keeps of each column it writes, and `describe()` lists one lint per system and component, with the first row, the batch's rows, the frame, and how many runs did it:

  ```
  Game/Heal assigned row 3 of a Game/Health column in a batch of 3 rows (first in frame 12, in 40 runs): a batch's rows are 0 to count - 1, so the value is no entity's and nothing reads it
  ```

  The fix is the loop every batch is read with:

  ```ts
  for (const { count, hp } of queries.units.each()) {
    for (let i = 0; i < count; i++) hp[i] = hp[i]! + 1
  }
  ```

  A run that failed or threw is rolled back and counts nothing, and neither does a transition phase that was undone. A system is never listed for a row it did not assign: an array column that an earlier run left longer than its rows is compared with the length it had when this run took it.

  A debug frame pays for it, a release frame does not. When a run commits, each number column it wrote through a batch has its spare rows (from `count` to the end of the storage, at most 4,095 in a chunk) compared with the run's copy, at about 1 ns a row. Measured on an Apple M1 against `main`, a frame of six systems, four of which write four number columns of every unit: 8.7 to 10.3 µs with 100 units, 137 to 174 µs with 2,049 units (one chunk, half of it spare rows: the worst case), and 336 to 383 µs with 5,000 units on Node 22; 9.6 to 11.0, 131 to 169, and 317 to 377 µs on Node 24. A devtools `Session` frame over the same worlds moved by under 3%, and the same frame on a release runtime by about 1%, both inside the noise of the measurement.

  Not every such write can be seen, so a clean report does not prove there is none. Not seen: an index at or past the end of a number column's storage, which the typed array drops (with 16, 32, ... 4096 rows in a chunk, the storage has exactly `count` rows, and `column[count]` is one); any row past `count` of a number column in a batch that is a copy (a query with an `added`, `changed`, or `anyOf` filter or a relation, unless the batch is a whole chunk), which has exactly `count` rows; a row assigned the value it already held; a row of an array column that an earlier write past `count` left the array long enough to hold; a write through a column kept from an earlier run, in a run that does not take that column again; and a negative or fractional index. `Debug.WritePastCount` has the list. The oxlint rule `ritmo/no-row-index-past-count` still finds the loops it can read in the source, before the game runs.

- **A lint for a value that is not a number, written to a component stored as numbers: `non-number-written` (`warning`).** A component whose schema takes numbers and refuses `null`, `undefined`, `true`, and `false` is stored in a `Float64Array`, which converts what it is given: `null` to `0`, `true` to `1`, `"12"` to `12`, `undefined` to `NaN`. The type allows such a write when the schema's type names a value the schema itself refuses (`z.number().nullable().refine((value) => value !== null && value >= 0)` is typed `number | null`), or through a cast. A debug runtime now counts `null`, `undefined`, a boolean, or a string given to such a component with `queries.x.write`, `update`, a spawn, or an insert, and `describe()` lists one lint per system, component, kind of value, and way of writing:

  ```
  Game/ClearCooldown wrote null to Game/Cooldown with queries.x.write or update (3 times): Game/Cooldown is stored as numbers, so 0 was stored instead
  ```

  The fix is to write a number, and to type the schema as what it accepts: `z.number()` when `null` is not a value, `z.number().nullable()` when it is, which gives the component a column that stores `null`.

  One write has one report. A devtools `Session` already warns about some of these writes from the number the column then holds, and the lint leaves those to it: a `write` or `update` that stored `NaN` or an infinite number (`non-finite-value`), one that stored a number outside the field's declared `range` (`out-of-range`), and a number the component's save refuses (`save-breaking-value`). Without a session, nothing reports those three. A spawn or insert that stored `NaN` is counted here: the session checks a command's value as it was given.

  Not seen: an assignment to a batch column (`column[i] = null as never`), which goes straight into the typed array; and an object or an array, which a number column converts by calling its `valueOf` or `toString`. A write counted in a run that then failed is dropped with the run. `Debug.NonNumberWrite` has the rule.

- **An index outside the rows passed to an entity state column throws, on every runtime.** `mode.get(i)`, `set`, `setRaw`, `transition`, and `update` on a batch's entity state column take the row as a number. With `i` equal to `count`, `get` returned `undefined`, `set` and `setRaw` grew the column with a state that is no entity's, and `transition` and `update` threw `TypeError: Cannot read properties of undefined (reading '_tag')`; with `-1` or `0.5`, `set` added a property of that name to the column. Each now throws a defect that names the component, the index, and the rows:

  ```
  Index 3 is not a row of the Game/Mode column of this batch, which has 3 rows (0 to 2): loop `for (let i = 0; i < count; i++)` with the `count` of the batch that holds the column, and pass that i
  ```

  This one is not debug-only: the check is two comparisons on a call that already validates or looks up a state. The bench's entity state case, `entity-state/update-transition-10k`, does not move with it: against `main`, the best of six alternating processes is 0.1% faster on Node 22 and 1.2% faster on Node 24, which is noise, and it allocates the same bytes. A column kept from an earlier run still throws the stale-run defect first.

**Breaking** for code that passed an entity state column's `get` an index outside the rows and read the `undefined` it returned: it throws now. Loop to `count`, or look one entity up with `queries.x.get(entity)`:

```diff
  for (const { count, mode } of queries.units.each()) {
-   for (let i = 0; mode.get(i) !== undefined; i++) charge(mode.get(i))
+   for (let i = 0; i < count; i++) charge(mode.get(i))
  }
```

**Breaking** for code that lists every `Debug.Lint["code"]` (an exhaustive `switch`, or a `Record` keyed by the code): add the two new codes.

```diff
  const label: Record<Debug.Lint["code"], string> = {
    "schema-failure-unread": "rejected raw write nobody read",
+   "write-past-count": "row past count assigned",
+   "non-number-written": "non-number written to a number column",
    // ...
  }
```
