---
"@typeonce/ritmo": minor
---

**Breaking: Chunked Ordered SoA Archetype Engine & one canonical columnar batch API.**

The world now stores entities in chunked, ordered Structure-of-Arrays (SoA) archetypes (`CHUNK_CAP = 4096`) with O(1) pointer-swap checkpoint/rewind, lazy row directories, and flat command buffers. Query iteration, single-entity lookup, and numeric/struct component declarations now expose one canonical, zero-allocation API:

1. **`queries.x.data` is removed; `queries.x.each()` yields contiguous columnar batches (`QueryBatch`)** instead of per-entity records (this replaces 0.17's `data.x.get(entity)` / `data.x.set(entity, v)` and `data.x.setRaw(entity, raw)` fixes, as well as the experimental `queries.x.transform(...)` API):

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

2. **`entity.id` and `match.id` are gone — the entity / match is the id itself.** Both `batch.entities[i]!` (`QueryEntity`) and the value returned by `queries.x.get(id)`, `single()`, `singleOptional()`, `children(...)`, and `descendants(...)` (`QueryMatch`) are the numeric `EntityId` at runtime (zero allocations) and pass directly to `commands`, `lookup`, `queries.x.get(...)`, `Game.Entity.handle(...)`, `Map`/`Set` keys, and `===`:

   ```diff
   - for (const entity of queries.movers.each()) {
   -   seen.add(entity.id)
   -   commands.relate(entity.id, ChildOf, parent.id)
   - }
   + for (const { count, entities } of queries.movers.each()) {
   +   for (let i = 0; i < count; i++) {
   +     const entity = entities[i]!
   +     seen.add(entity)
   +     commands.relate(entity, ChildOf, parent)
   +   }
   + }
   ```

   ```diff
   - const found = queries.movers.get(target)
   - if (found.ok) seen.add(found.value.id)
   + const found = queries.movers.get(target)
   + if (found.ok) seen.add(found.value)
   ```

   Access single-entity slots directly on the query handle using the returned `QueryMatch`:
   - `queries.x.read(match, "slot")`
   - `queries.x.write(match, "slot", value)`
   - `queries.x.update(match, "slot", fnOrChange)`
   - `queries.x.transition(match, "slot", move)`
   - `queries.x.setRaw(match, "slot", raw)` / `queries.x.updateRaw(match, "slot", fn)`

3. **Optional component slots in a batch:** every entity in a batch shares the same set of components (archetype), so an optional component column (`Game.Query.optional(Comp)`) is `undefined` for the whole batch when that archetype lacks the component, and a full column when it has it. Check the column once per batch (or use `slot?.[i]` inside the loop):

   ```diff
   - for (const entity of queries.units.each()) {
   -   const burning = queries.units.data.burning.get(entity)
   -   if (burning !== undefined) burn(burning)
   - }
   + for (const { count, burning } of queries.units.each()) {
   +   if (burning === undefined) continue
   +   for (let i = 0; i < count; i++) burn(burning[i]!)
   + }
   ```

   (Optional relation slots — `optionalRelation` / `optionalRelated` — always expose a column whose per-row entry `col[i]` is `undefined` when that entity has no relation.)

4. **Presence checks (`data.x.has(match)`):** on a resolved `QueryMatch`, check `queries.x.read(match, "x") !== undefined`; inside `each()`, check the optional column on the batch (`batch.burning !== undefined`):

   ```diff
   - const found = queries.units.get(id)
   - if (found.ok && queries.units.data.burning.has(found.value)) { ... }
   + const found = queries.units.get(id)
   + if (found.ok && queries.units.read(found.value, "burning") !== undefined) { ... }
   ```

5. **`each().length` now counts batches, not entities — use `queries.x.count()`.** `each()` returns one batch per set of components (archetype), split every 4096 entities, so `each().length` still compiles as a `number` but returns the batch count:

   ```diff
   - const total = queries.enemies.each().length
   + const total = queries.enemies.count()
   ```

   (For batch iteration order, see [`.changeset/query-order.md`](./query-order.md).)

6. **Plain number ids need `Entity.isHandle(Root)`:** ids stored as plain numbers (for example, in a game's grid or lookup table) are rejected by `queries.x.get`, `lookup.*`, `commands.insert`/`relate`/`unrelate`/`reorderChildren`, `Game.Entity.handle`, `Game.Entity.id`, and `Game.Command.relate` with a compile error naming `Entity.isHandle(Root)`. Narrow them with `Entity.isHandle(Root)` (or `Entity.isHandle(Root, Component)`) first:

   ```diff
   - const found = queries.trees.get(gridOwner)
   + const isEntity = Entity.isHandle(Root)
   + if (isEntity(gridOwner)) {
   +   const found = queries.trees.get(gridOwner)
   + }
   ```

   For APIs that take an `EntityId` rather than a `Handle` (such as `lookup.related` or `commands.relate`), pass the match from `queries.x.get(handle)` or unwrap with `Game.Entity.id(handle)`.

7. **SoA struct components & typed numeric transients:**
   - Struct components (`Descriptor.ConstructedComponent({ x: z.number(), y: z.number() })("Name")` and `Descriptor.TransientComponent({ x: 0, y: 0 })("Name")`) store each field in its own packed `Float64Array` / array column and expose `{ x, y }` column views inside `each()` batches.
   - Numeric transient components require passing `0` (`Descriptor.TransientComponent(0)("Name")`) instead of `Descriptor.TransientComponent<number>()("Name")` so Ritmo stores them in packed `Float64Array` columns automatically.
   - Selection slot names `count` and `entities` are reserved on `Game.Query({ selection })`.

8. **Root-scoped entity and query types (shorter errors) and cross-query id comparisons:**
   - **Breaking:** entity, query, relation-slot, and lifecycle-view types no longer take the whole schema `S` as a type parameter — they carry only `Root` (or `Q`, which already carries its `Root`, plus the relation/hierarchy union where needed). This removes `SchemaDefinition<...>` from query, lookup, and entity errors without duplicating the type surface (this replaces 0.14's `EntityId<typeof Game.schema, typeof Root>` and 0.16's `QueryRow<GameSchema, typeof Q>` fixes):

     ```diff
     - type Id = Entity.EntityId<typeof Game.schema, typeof Root>
     - type Batch = Query.QueryBatch<typeof Game.schema, typeof Units>
     - type Row = Query.QueryRow<typeof Game.schema, typeof Units>
     - type Match = Query.QueryMatch<typeof Game.schema, typeof Units>
     - type Handle = System.QueryIteration<typeof Game.schema, typeof Units>
     + type Id = Entity.EntityId<typeof Root>
     + type Batch = Query.QueryBatch<typeof Units>
     + type Row = Query.QueryRow<typeof Units>
     + type Match = Query.QueryMatch<typeof Units>
     + type Handle = System.QueryIteration<typeof Units>
     ```

     The same applies to `Entity.EntityRef<Root, ...>`, `Entity.EntityDraft<P, Root, Relates>`, `Command.SpawnedId<Root, Components>`, `Query.QueryEntity<Q>`, `System.QueryHandle<Q, Hierarchies>`, `System.QueryLookups<Q, Hierarchies>`, `System.LookupApi<Root, Relations>`, `System.RemovedReadView<Root>`, `System.DespawnedReadView<Root>`, `System.RelationFailureReadView<R, Root>`, `System.DroppedRelationReadView<R, Root>`, `Relation.RelationReadAccess<R, Root>` (and its optional/related siblings), `Relation.Relation.MutationFailure<R, Root>`, and `Relation.Relation.Dropped<R, Root>`.
   - Comparing entity ids across different queries, matches, spawns, or handles of the same game (`a === b` / `a !== b`) compiles without TS2367, while still rejecting comparisons between an `EntityId` and a `Handle` or across different game roots.
