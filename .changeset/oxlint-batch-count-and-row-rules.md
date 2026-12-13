---
"@typeonce/oxlint-plugin-ritmo": minor
---

Two new rules for every file, about the batches of `queries.x.each()`, and four existing rules that now recognise a batch and its columns the same way. `ritmo-devtools lint` reports `missing-oxlint-rule` until the two new rules are listed. Add them to the top-level `rules` of `.oxlintrc.json`:

```diff
   "rules": {
     "ritmo/no-kept-query-values": "error",
+    "ritmo/no-batch-count-as-entity-count": "error",
+    "ritmo/no-row-index-past-count": "error",
```

**New rule `ritmo/no-batch-count-as-entity-count`.** `queries.x.each()` returns one batch per storage chunk, so `queries.x.each().length` is 1 for three entities and 3 for five thousand. The rule reports that length read as a number of entities and says to use `queries.x.count()`, or to add up `count` over the batches. It stays silent where the number of batches is what the code needs: a test for none or some (`=== 0`, `> 0`, `if (batches.length)`), an index into the batches or its bound, a value named with `batch` or `chunk` (`const batchCount = ...`), a test's `expect(...)`, and a `const` holding the batches that the code also loops over or indexes.

**New rule `ritmo/no-row-index-past-count`.** A column is as long as its chunk, so a row past `count` reads a removed entity's old value and nothing throws. The rule reports a `for` loop that reaches `count` itself (`i <= count`, or counting down from `count`) when its body reads or writes that batch's column at the index on every pass, and a column of one batch read at the index of a loop over another batch's `count` inside a loop over its own. The fix is `i < count`, `i = count - 1`, and each batch's columns indexed by the loop over that batch.

**All rules about batches** find a batch however the code reaches it: the binding of `for...of`, `batches[k]`, `each()[0]`, `.at(k)`, a callback's parameter (`each().forEach((batch) => ...)`), and the same through a `const` that holds `queries.x.each()`. `each()` counts only on a query of the system's context (`queries.x`, or `x` destructured from `queries`): an `each()` of the game's own objects, or of a `queries` the file declares or imports, is no longer read as a query's.

**`ritmo/no-mutate-after-write`**

- A column write is now an assignment to a row of a batch's column in every shape above (before, only a batch bound by a `for...of` over the `each()` call itself), and an assignment to a row of any other array is no longer one.
- No longer reports a mutation that cannot come after the write: the two in opposite branches of one `if`, `?:`, or `switch`, or the mutation after a block that writes and then leaves with `continue`, `return`, or `throw`. This holds only for a variable declared inside every loop between the two, so an object shared across rows or runs is still reported.

**`ritmo/no-state-spread`**

- Now reports a spread of an entity state's row read by index (`{ ...contact[i]!, _tag: "air" }`) when the same function moves that slot, as it does for `contact.get(i)`.
- A `transition` call marks a slot as an entity state's only when it writes `{ from, to }` out, so an object with its own `transition` method (`anim.transition("fade", 200)`) is no longer taken for one.
- No longer reports a `_tag` that is the tag the code has just tested (`if (air._tag === "air") next = { ...air, _tag: "air", vy: 0 }`, or under `case "air":` of `switch (air._tag)`), nor `{ ...contact[i]!, _tag: contact[i]._tag }`: both change fields of the same state.

**`ritmo/no-infinity-in-simulation-data`** now also reports `Infinity`, `NaN`, and an unchecked search seed written to a row of a batch's column (`range[i] = Infinity`, `position.x[i] = NaN`), which is how a system writes a component. A write to any other array (a search's own `dist[i] = Infinity`) is not reported. Fix a report with a nullable field: `range[i] = null`.

**`ritmo/no-kept-query-values`** reports the same code, with messages that say what happens. A kept batch gives a later run an error (`used after the run that handed it out`) or the chunk as it is by then. A kept column never throws: it is the chunk's own array, so a later run reads and writes whatever those rows hold by then.
