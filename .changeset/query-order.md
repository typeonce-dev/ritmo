---
"@typeonce/ritmo": minor
---

**Breaking: `queries.x.each()` groups batches by archetype instead of global ascending entity id order; use `queries.x.eachById(...)` when order across archetypes matters.**

In 0.29.0, `queries.x.each()` visited every matching entity in ascending entity id order across the whole query. With chunked archetype storage, `each()` yields one batch per matching archetype chunk (or one per matching archetype for filtered/relation queries), ordered across archetypes by canonical component-name key and in ascending entity id order only **within** each batch. Entities with a different set of components (for example, an optional tag or extra component) arrive in separate batches, so entities `1` and `3` can be visited before `2` and `4`.

Systems whose outcome does not depend on entity order across archetypes stay on `each()` for the fastest contiguous loop. Systems whose outcome **does** depend on visit order across archetypes (spending a shared budget or treasury, drawing from `Random`, spawning entities, tie-breaking, or floating-point accumulation) migrate to `queries.x.eachById((batch, i, stop) => ...)`, which performs an O(n log k) k-way merge over the already-sorted batches using reused buffers (zero per-entity allocation in steady state) and gives the exact same `QueryBatch` read, write, optional, struct, relation, and entity-state column semantics as `each()`:

```diff
- for (const { count, entities, house, paused } of queries.homes.each()) {
-   for (let i = 0; i < count; i++) {
-     if (paused !== undefined) continue
-     // spends shared treasury or draws from Random
-     house[i] = stepHouse(house[i]!)
-   }
- }
+ queries.homes.eachById((batch, i) => {
+   if (batch.paused !== undefined) return
+   // visits every home in ascending entity id order across archetypes
+   batch.house[i] = stepHouse(batch.house[i]!)
+ })
```

Pass the optional third `stop` callback (`(batch, i, stop) => { if (done) { stop(); return } ... }`) to stop early. `queries.x.rows()` continues to return detached, read-only plain `{ id, values }` rows in strictly ascending global entity id order (its JSDoc now states this explicitly).

<!-- breaking-check: skip the break is runtime iteration order across archetypes: queries.x.each() calls still compile -->
