---
"@typeonce/oxlint-plugin-ritmo": minor
---

**Breaking: two new rules to list in `.oxlintrc.json`.** They are rules for every file, about the batches of `queries.x.each()`, and four existing rules now recognise a batch and its columns the same way. Until both are listed, `ritmo-devtools lint` reports `missing-oxlint-rule` for each and the game's lint gate fails. Add these two lines to the top-level `rules` of `.oxlintrc.json`:

<!-- breaking-check: skip the break is two missing lines of a game's .oxlintrc.json, which no TypeScript fixture can show -->

```diff
   "rules": {
     "ritmo/no-kept-query-values": "error",
+    "ritmo/no-batch-count-as-entity-count": "error",
+    "ritmo/no-row-index-past-count": "error",
```

**New rule `ritmo/no-batch-count-as-entity-count`.** `queries.x.each()` returns one batch per set of components (archetype), split every 4096 entities, so `queries.x.each().length` is 1 for three entities with the same components and 2 for five thousand. The rule reports that length read as a number of entities and says to use `queries.x.count()`, or to add up `count` over the batches. It reports what it can tell is a number of entities: the length stored (`resources.enemyCount.set(queries.enemies.each().length)`, `local.alive = ...`), added up (`total += ...`), returned, or compared with a limit, in code that names no batch. It stays silent where the code shows that the number of batches is what it needs:

- a test for none or some (`=== 0`, `> 0`, `if (batches.length)`), and an index into the batches or its bound, also through arithmetic, a call, or a variable (`Math.min(k, batches.length - 1)`, `(k + 1) % batches.length`);
- a statement that names a batch or a chunk in any identifier, property, or string (`const batchCount = ...`, `resources.batchCount.set(...)`, `stats.chunks = ...`, `"batches: " + n`), that also calls `count()` on the same query, or that holds an index of the batches;
- a function, system, or inspector named for batches (`Game.Inspector("Debug/BatchStats", ...)`), and an argument to a parameter so named of a function of the same file;
- in a function that loops over, takes apart, or picks from the same query's batches: a comparison with a number literal or a length (`if (queries.x.each().length === 1) { const [only] = queries.x.each() }`), a `switch` on it, and the size of an array (`new Uint32Array(queries.x.each().length + 1)`);
- the claim of a test, with `expect(...)` or `node:assert`;
- a variable that holds the number when every read of it is one of these.

The README lists each of these with what is still reported.

**New rule `ritmo/no-row-index-past-count`.** A column is as long as its chunk, so a row past `count` reads a removed entity's old value and nothing throws. The rule reports a `for` loop that reaches `count` itself (`i <= count`, or counting down from `count`) when its body reads or writes that batch's column at the index on every pass, and a column of one batch read at the index of a loop over another batch's `count` inside a loop over its own. The fix is `i < count`, `i = count - 1`, and each batch's columns indexed by the loop over that batch. It is silent when it cannot tell: a loop whose body compares the index with anything (`if (i === count) break`, `if (i < count && ...)`), and a row of another batch in a function that compares the two batches, a member of each, or their places among the batches (`if (a === b)`, `if (ka !== kb) continue`, `Object.is(a, b)`), which is how a loop over pairs handles the batch paired with itself.

**All rules about batches** find a batch however the code reaches it: the binding of `for...of`, `batches[k]`, `each()[0]`, `.at(k)`, a callback's parameter (`each().forEach((batch) => ...)`), and the same through a `const` that holds `queries.x.each()`. `each()` counts only on a query of the system's context (`queries.x`, or `x` destructured from `queries`): an `each()` of the game's own objects, or of a `queries` the file declares or imports, is no longer read as a query's.

**`ritmo/no-mutate-after-write`**

- A column write is now an assignment to a row of a batch's column in every shape above (before, only a batch bound by a `for...of` over the `each()` call itself), and an assignment to a row of any other array is no longer one.
- No longer reports a mutation that cannot come after the write: the two in opposite branches of one `if`, `?:`, or `switch`, or the mutation after a block that writes and then leaves with `continue`, `return`, or `throw`. This holds only for a variable declared inside every loop between the two, so an object shared across rows or runs is still reported.

**`ritmo/no-state-spread`**

- Now reports a spread of an entity state's row read by index (`{ ...contact[i]!, _tag: "air" }`) when the same function moves that slot, as it does for `contact.get(i)`.
- A `transition` call marks a slot as an entity state's only when it writes `{ from, to }` out, so an object with its own `transition` method (`anim.transition("fade", 200)`) is no longer taken for one.
- No longer reports a `_tag` that is the tag the code has shown the value to have, nor `{ ...contact[i]!, _tag: contact[i]._tag }`: both change fields of the same state. The code shows it with a test around the spread (`if (air._tag === "air") next = { ...air, _tag: "air", vy: 0 }`, the same in `?:`, `&&`, and `while`), with an earlier statement that leaves when the tag is another (`if (air._tag !== "air") return`, also `continue`, `break`, `throw`), or with `case "air":` of `switch (air._tag)` when the case before it ends by leaving, in braces or not. A case that the one before falls through into is still reported. The tag may be read through a `const`, and a guard named for the state (`isAir(body)`) counts as the test.
- No longer reports a value the code has only ruled other states out of, when the tag written is not one of them (`if (body._tag === "ground") return body`, then `{ ...body, _tag: "air" }`): whether one state is left is in the type, which the rule does not read.

**`ritmo/no-infinity-in-simulation-data`** now also reports a row of a batch's column assigned a value that is always non-finite: `Infinity`, `NaN`, a `const` declared as one, or a `?:` whose two branches both are (`range[i] = Infinity`, `position.x[i] = NaN`, `target[i] = { id: -1, distance: Infinity }`). That is how a system writes a component. Nothing else in a column write is reported: not a `let` seeded with `Infinity` that a search then lowers (`let best = Infinity`, then `range[i] = best`), not an argument of a call (`range[i] = Math.min(range[i], Infinity)`, `clamp(v, 0, Infinity)`), and not a `?:` with one finite branch. A write to any other array (a search's own `dist[i] = Infinity`) is not reported either. The report says what holds for every component (adding to the value or multiplying it gives Infinity or NaN again, the devtools session reports `non-finite-value`, and a saved component holding it does not load back). Fix it with a finite sentinel (`range[i] = -1`), or with `null` in an object-valued component whose field is `number | null` (`target[i] = { id, distance: null }`); a numeric column takes no `null`.

**`ritmo/no-kept-query-values`** reports the same code, with messages that say what happens. A kept batch gives a later run an error (`used after the run that handed it out`) or the chunk as it is by then. A kept column never throws: it is the chunk's own array, so a later run reads and writes whatever those rows hold by then.
