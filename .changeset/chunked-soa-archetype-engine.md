---
"@typeonce/ritmo": minor
---

**Breaking: Chunked Ordered SoA Archetype Engine & one canonical columnar batch API.**

The world now stores entities in chunked, ordered Structure-of-Arrays (SoA) archetypes (`CHUNK_CAP = 4096`) with O(1) pointer-swap checkpoint/rewind, lazy row directories, and flat command buffers. Query iteration, single-entity lookup, and numeric/struct component declarations now expose one canonical, zero-allocation API:

1. **`queries.x.each()` yields contiguous columnar batches** (`QueryBatch`) instead of per-entity records, and **`queries.x.data` is removed** (this replaces 0.17's `data.x.get(entity)` / `data.x.set(entity, v)` and `data.x.setRaw(entity, raw)` fixes, as well as the experimental `queries.x.transform(...)` API):

   ```diff
   - const { position, velocity } = queries.movers.data
   - for (const entity of queries.movers.each()) {
   -   const p = position.get(entity)
   -   const v = velocity.get(entity)
   -   position.set(entity, { x: p.x + v.x, y: p.y + v.y })
   - }
   + for (const { count, entities, position, velocity } of queries.movers.each()) {
   +   for (let i = 0; i < count; i++) {
   +     const p = position[i]!
   +     const v = velocity[i]!
   +     position[i] = { x: p.x + v.x, y: p.y + v.y }
   +   }
   + }
   ```

   For `Descriptor.EntityState` write slots in a batch, call `slot.transition(i, ...)`, `slot.update(i, ...)`, `slot.set(i, ...)`, or `slot.setRaw(i, raw)`. For constructed components, call `queries.x.setRaw(entities[i]!, "slot", raw)`.

2. **Zero-allocation single-entity lookups:** `queries.x.get(id)`, `single()`, `singleOptional()`, `children(...)`, and `descendants(...)` return a branded `QueryMatch` (numeric `EntityId` at runtime, assignable directly to `EntityId` for `commands`, `lookup`, and `Game.Entity.handle(...)`). Access slots directly on the query handle:
   - `queries.x.read(match, "slot")`
   - `queries.x.write(match, "slot", value)`
   - `queries.x.update(match, "slot", fnOrChange)`
   - `queries.x.transition(match, "slot", move)`
   - `queries.x.setRaw(match, "slot", raw)` / `queries.x.updateRaw(match, "slot", fn)`

3. **SoA struct components & typed numeric transients:**
   - Struct components (`Descriptor.ConstructedComponent({ x: z.number(), y: z.number() })("Name")` and `Descriptor.TransientComponent({ x: 0, y: 0 })("Name")`) store each field in its own packed `Float64Array` / array column and expose `{ x, y }` column views inside `each()` batches.
   - Numeric transient components require passing `0` (`Descriptor.TransientComponent(0)("Name")`) instead of `Descriptor.TransientComponent<number>()("Name")` so Ritmo stores them in packed `Float64Array` columns automatically.
   - Selection slot names `count` and `entities` are reserved on `Game.Query({ selection })`.
