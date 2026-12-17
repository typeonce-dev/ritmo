# @typeonce/ritmo

## 0.30.0

### Minor Changes

- b39d680: **Breaking: Opt-in `Debug.enable`, standalone `Snapshot` functions, and standalone `Checkpoint.make` for tree-shaking.**
  
  Debug introspection, save/restore/checksum, and checkpoint/rewind are now opt-in capabilities imported by games that use them, so release builds that do not import them ship none of their code (about 82 KB minified / 25 KB gzip smaller in Vite production builds) with no runtime performance loss:
  
  1. **`Debug.enable({ hostClock })` replaces plain `debug: { hostClock }`** (this replaces 0.7.0's `debug: { hostClock }` fix). Wrap the debug option in `Debug.enable(...)` so debug machinery is imported only when enabled (and dropped in dead `import.meta.env.DEV` branches):
  
     ```diff
     - import { HostClock } from "@typeonce/ritmo"
     + import { Debug, HostClock } from "@typeonce/ritmo"
  
       const runtime = Game.Runtime.make({
         services,
     -   debug: import.meta.env.DEV ? { hostClock: BrowserHostClock.make(window) } : undefined
     +   debug: import.meta.env.DEV ? Debug.enable({ hostClock: BrowserHostClock.make(window) }) : undefined
       }).value
     ```
  
  2. **`Snapshot.save(runtime)`, `Snapshot.restore(runtime, data)`, and `Snapshot.checksum(runtime)` replace `runtime.snapshot()`, `runtime.restore(data)`, and `runtime.checksum()`:**
  
     ```diff
     + import { Snapshot } from "@typeonce/ritmo"
  
     - const saved = runtime.snapshot()
     - const loaded = runtime.restore(data)
     - const sum = runtime.checksum()
     + const saved = Snapshot.save(runtime)
     + const loaded = Snapshot.restore(runtime, data)
     + const sum = Snapshot.checksum(runtime)
     ```
  
  3. **`Checkpoint.make(runtime, { window })` replaces `checkpoints` in `Game.Runtime.make`, `runtime.checkpoint(schedule)`, and `runtime.rewind(checkpoint)`:**
  
     ```diff
     + import { Checkpoint } from "@typeonce/ritmo"
  
     - const runtime = Game.Runtime.make({ services, checkpoints: 16 }).value
     - const mark = runtime.checkpoint(simulate)
     - const rewound = runtime.rewind(mark)
     + const runtime = Game.Runtime.make({ services }).value
     + const checkpoints = Checkpoint.make(runtime, { window: 16 })
     + const mark = checkpoints.take(simulate)
     + const rewound = checkpoints.rewind(mark)
     ```
- 8a7704e: **Breaking: Opt-in standalone modules for state machines, conditions, scopes, commands, lifecycle streams, host events, and inspector execution.**
  
  `World` and `Runtime` are split into a minimal core plus self-attaching feature modules so games bundle only the features they import, keeping runtime speed and allocations unchanged:
  
  1. **State machines and transition schedules move to `Machine`:** `Machine.make(Game, ...)`, `Machine.readTransitionEvent(M)`, `Machine.transitions(...)`, `Machine.onEnter(Game, ...)`, `Machine.onExit(Game, ...)`, and `Machine.onTransition(Game, ...)` replace `Game.StateMachine`, `Game.System.readTransitionEvent`, and `Game.Schedule.transitions`/`onEnter`/`onExit`/`onTransition`.
  
     ```diff
     + import { Machine } from "@typeonce/ritmo"
     - const Flow = Game.StateMachine("Game/Flow", { Menu: {}, Playing: {} })
     - const Enter = Game.Schedule.onEnter(Flow, "Playing", [Start])
     - const bundle = Game.Schedule.transitions(Enter)
     + const Flow = Machine.make(Game, "Game/Flow", { Menu: {}, Playing: {} })
     + const Enter = Machine.onEnter(Game, Flow, "Playing", [Start])
     + const bundle = Machine.transitions(Enter)
     ```
  
  2. **Run conditions move to `Condition`:** `Condition.inState`, `Condition.stateChanged`, `Condition.not`, `Condition.and`, `Condition.or`, and `Condition.check(Game, ...)` replace `Game.Condition.*`.
  
     ```diff
     + import { Condition } from "@typeonce/ritmo"
     - const playing = Game.Condition.inState(Flow, "Playing")
     - const ready = Game.Condition.check("ready", { resources: { s: Game.System.readResource(Score) } }, ({ resources }) => resources.s.get() > 0)
     + const playing = Condition.inState(Flow, "Playing")
     + const ready = Condition.check(Game, "ready", { resources: { s: Game.System.readResource(Score) } }, ({ resources }) => resources.s.get() > 0)
     ```
  
  3. **Entity scopes move to `EntityScope.make(Game, ...)`** (replaces `Game.EntityScope(...)`):
  
     ```diff
     + import { EntityScope } from "@typeonce/ritmo"
     - const Level = Game.EntityScope("Game/Level")
     + const Level = EntityScope.make(Game, "Game/Level")
     ```
  
  4. **Command permissions move to `Command`:** `Command.allow(...)`, `Command.spawns(...)`, `Command.despawns(...)`, `Command.inserts(...)`, `Command.removes(...)`, `Command.despawnsScope(...)`, and `Command.relates(...)` replace `Game.System.commands(...)` and `Game.System.spawns`/`despawns`/`inserts`/`removes`/`despawnsScope`/`relates`.
  
     ```diff
     + import { Command } from "@typeonce/ritmo"
     - commands: Game.System.commands(Game.System.spawns(Position), Game.System.despawns(Enemy))
     + commands: Command.allow(Command.spawns(Position), Command.despawns(Enemy))
     ```
  
  5. **Lifecycle reads move to `System`:** `System.readRemoved(Comp)` and `System.readDespawned()` replace `Game.System.readRemoved(Comp)` and `Game.System.readDespawned()`.
  
     ```diff
     + import { System } from "@typeonce/ritmo"
     - removed: { pos: Game.System.readRemoved(Position) },
     - despawned: { gone: Game.System.readDespawned() }
     + removed: { pos: System.readRemoved(Position) },
     + despawned: { gone: System.readDespawned() }
     ```
  
  6. **Host event send/reader move to `Events`:** `Events.send(runtime, Event, value)` and `Events.reader(runtime, Event)` replace `runtime.send(Event, value)` and `runtime.events(Event)`.
  
     ```diff
     + import { Events } from "@typeonce/ritmo"
     - runtime.send(Ping, 1)
     - const reader = runtime.events(Ping)
     + Events.send(runtime, Ping, 1)
     + const reader = Events.reader(runtime, Ping)
     ```
  
  7. **Inspector execution moves to `Inspector.run(runtime, inspector)`** (replaces `runtime.inspect(inspector)`):
  
     ```diff
     + import { Inspector } from "@typeonce/ritmo"
     - const total = runtime.inspect(ReadScore)
     + const total = Inspector.run(runtime, ReadScore)
     ```
- 723d24a: **Breaking: Opt-in standalone `Query` module for change filters (`Query.added`, `Query.changed`, `Query.anyOf`) and detached row materialization (`Query.rows`).**
  
  The query engine is split into a minimal direct archetype batch core plus three self-attaching optional modules (`internal/queryEntityState.ts`, `internal/queryFiltered.ts`, `internal/queryRows.ts`) so games pay zero bundle bytes for filtered/staged queries, `EntityState` column binding, or row materialization unless they import them, while keeping runtime speed and allocations unchanged:
  
  1. **Change filters move to `Query`:** `Query.added`, `Query.changed`, and `Query.anyOf` replace `Game.Query.added`, `Game.Query.changed`, and `Game.Query.anyOf`. `Game.Query(...)` still validates that every filter's component belongs to the bound schema.
  
     ```diff
     + import { Query } from "@typeonce/ritmo"
       const Moved = Game.Query({
         selection: { position: Game.Query.read(Position) },
     -   filters: [Game.Query.changed(Position)]
     +   filters: [Query.changed(Position)]
       })
     ```
  
  2. **Detached plain rows move to `Query.rows(handle)`:** replaces `queries.x.rows()` on query handles (superseding the `queries.x.rows()` fix in earlier entries).
  
     ```diff
     + import { Query } from "@typeonce/ritmo"
       const ReadPositions = Game.Inspector("Game/ReadPositions", {
         queries: { movers: Movers }
     - }, ({ queries }) => queries.movers.rows())
     + }, ({ queries }) => Query.rows(queries.movers))
     ```
  
  3. **`EntityState` query column binding self-attaches via `Descriptor.EntityState`:** no API change; games without `Descriptor.EntityState` no longer bundle entity-state query columns.
- 409f36f: **Breaking: Chunked Ordered SoA Archetype Engine & one canonical columnar batch API.**
  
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
- be80b05: **Breaking: five holes in the columnar batch API are closed at compile time.** Each was code that compiled and then read or wrote the wrong data. This extends the columnar batch API of this release; none of the fixes it gave change.
  
  1. **A column has no `length`, and is not iterable.** A column is the chunk's storage, which is longer than the batch, so `column.length` counted dead rows (16 for a batch of 3, 4096 for a tag) and `Array.from(entities)` copied them. `length` is removed from `Query.ReadonlyColumn`, `Query.WritableColumn`, and `Query.EntityStateBatchSlot`: the batch's `count` is the only length.
  
     ```diff
     - for (let i = 0; i < position.x.length; i++) position.x[i]! += 1
     + for (let i = 0; i < count; i++) position.x[i]! += 1
     ```
  
     ```diff
     - const ids = Array.from(entities)
     + const ids: Array<number> = []
     + for (let i = 0; i < count; i++) ids.push(entities[i]!)
     ```
  
     For plain values that outlive the run, `queries.x.rows()` is unchanged.
  
  2. **A read-only column does not fit `Query.WritableColumn`.** A column of a `Game.Query.read(...)` slot, `entities`, and an entity state slot were all assignable to `WritableColumn`, and a write through one skipped change tracking, rollback, and the transition graph. The error reads `this column is read-only: write a component through the column of a Game.Query.write(...) slot, and move an entity state with transition(...) or setRaw(...)`.
  
     ```diff
     - const Movers = Game.Query({ selection: { velocity: Game.Query.read(Velocity) } })
     + const Movers = Game.Query({ selection: { velocity: Game.Query.write(Velocity) } })
       // a helper typed (column: Query.WritableColumn<number>, count: number) => void
       damp(velocity.x, count)
     ```
  
     A helper that only reads types its parameter `Query.ReadonlyColumn<T>`, which takes read columns, write columns, and plain arrays. Plain arrays and typed arrays still fit both column types, so a helper is unit-tested without a cast.
  
     `Game.Inspector` now also rejects a column, alone or inside the data it returns (`each()[0]!.position.x`, `entities`, `each().map((batch) => ({ xs: batch.position.x }))`): copy the values into an array in a loop to `count`, or return `queries.x.rows()`.
  
  3. **A match is accepted only by the query that handed it out.** A match of a query selecting more was accepted by `read`, `write`, `update`, `transition`, and `updateRaw` of a query selecting less, and then threw at runtime. It no longer compiles, and the error reads `this match came from another query: resolve the entity through this query first, with queries.x.get(match), and pass the match that returns`.
  
     ```diff
       const wide = queries.wide.single()
       if (!wide.ok) return
     - queries.narrow.write(wide.value, "position", { x: 0, y: 0 })
     + const narrow = queries.narrow.get(wide.value)
     + if (narrow.ok) queries.narrow.write(narrow.value, "position", { x: 0, y: 0 })
     ```
  
     The same call with `entities[i]`, with a match that can be `undefined`, and `queries.x.setRaw(...)` with an entity the query does not prove, were already errors: each now names its fix too. The runtime error for a match used in a later run now also names a match of another query.
  
  4. **A struct's number field is typed `number` alone.** `Descriptor.TransientComponent({ hp: 0 as number | undefined })` compiled, stored `hp` in a `Float64Array` column, and read `undefined` back as `NaN` (and `null` as `0`). A field default whose type takes a number and something else (`number | undefined`, `number | null`, `number | string`, `unknown`) no longer compiles, whichever of its values is the default. Fields of other types (`string | undefined`, `object | null`, `boolean | undefined`) are unchanged.
  
     ```diff
     - const Aim = Descriptor.TransientComponent({ target: 0 as number | undefined })("Game/Aim")
     + const Aim = Descriptor.TransientComponent({ target: -1 })("Game/Aim") // -1 means absent
     ```
  
     or, to keep `undefined`, declare the component with a type argument, which stores one object per entity:
  
     ```diff
     - const Aim = Descriptor.TransientComponent({ target: 0 as number | undefined })("Game/Aim")
     + const Aim = Descriptor.TransientComponent<{ readonly target: number | undefined }>()("Game/Aim")
     ```
  
  5. **`Game.Query.write(...)` rejects a `Descriptor.Tag`.** A tag has no data, and every runtime shares one column of `{}` for all tags, so a write to it showed up in other runtimes. It is now an argument error, and a throw for a descriptor with an erased type, as for an `immutable` component.
  
     ```diff
     - Game.Query({ selection: { player: Game.Query.write(Player) } })
     + Game.Query({ selection: { player: Game.Query.read(Player) } })
     ```
  
     or list the tag in `with` when the system only needs entities that have it.
  
  Not breaking: `Descriptor.TransientComponent` called with a name, or with a value that is neither `0` nor an object of field defaults, now names the fix on every TypeScript version, TypeScript 7 included, which prints only the last overload's error.
- e37bb90: **A debug runtime reports two column writes the types let through, and an index outside the rows of an entity state column is a named defect.** A batch (`queries.x.each()`) holds rows `0` to `count - 1`, and a row is a number, so nothing in the types knows `count`. The two lints exist only on a runtime made with `debug: { hostClock }`; a release runtime makes nothing for them.
  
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
  
    A debug frame pays for it, a release frame does not. When a run commits, each number column it wrote through a batch has its spare rows (from `count` to the end of the storage, at most 4,095 in a chunk) compared with the run's copy, at about 1 ns a row (Apple M1, Node 22 and 24). So the cost follows the spare rows, not the units: a chunk that has just grown to hold its 2,049th or 4,097th unit has the most (2,047 and 4,095), and a full one has none. What share of a debug frame that is depends on how much the systems do for each row. Two frames of six systems, four of which write four number columns of every unit, measured against `main` on Node 22: one whose systems do more per row went from 137 to 174 µs with 2,049 units and from 336 to 383 µs with 5,000; one whose systems do little went from 43 to 78 µs with 2,049 units, from 90 to 161 µs with 4,097, and from 104 to 157 µs with 5,000. A devtools `Session` frame over the same worlds moved by under 3%, and the same frame on a release runtime by about 1%, both inside the noise of the measurement.
  
    Not every such write can be seen, so a clean report does not prove there is none. Not seen: an index at or past the end of a number column's storage, which the typed array drops (with 16, 32, ... 4096 rows in a chunk, the storage has exactly `count` rows, and `column[count]` is one); any row past `count` of a number column in a batch that is a copy (a query with an `added`, `changed`, or `anyOf` filter or a relation, unless the batch is a whole chunk), which has exactly `count` rows; a row assigned the value it already held; a row of an array column that an earlier write past `count` left the array long enough to hold; a write through a column kept from an earlier run, unless the run took that column from its query again before the write; and a negative or fractional index. `Debug.WritePastCount` has the list. The oxlint rule `ritmo/no-row-index-past-count` still finds the loops it can read in the source, before the game runs.
  
  - **A lint for a value that is not a number, written to a component stored as numbers: `non-number-written` (`warning`).** A component whose schema takes numbers and refuses `null`, `undefined`, `true`, and `false` is stored in a `Float64Array`, which converts what it is given: `null` to `0`, `true` to `1`, `"12"` to `12`, `undefined` to `NaN`. The type allows such a write when the schema's type names a value the schema itself refuses (`z.number().nullable().refine((value) => value !== null && value >= 0)` is typed `number | null`), or through a cast. A debug runtime now counts `null`, `undefined`, a boolean, or a string given to such a component with `queries.x.write`, `update`, a spawn, or an insert, and `describe()` lists one lint per system, component, kind of value, and way of writing:
  
    ```
    Game/ClearCooldown wrote null to Game/Cooldown with queries.x.write or update (3 times): Game/Cooldown is stored as numbers, so 0 was stored instead
    ```
  
    The fix is to write a number, and to type the schema as what it accepts: `z.number()` when `null` is not a value, `z.number().nullable()` when it is, which gives the component a column that stores `null`.
  
    One write has one report. A devtools `Session` already warns about some of these writes from the number the column then holds, and the lint leaves those to it: a `write` or `update` that stored `NaN` or an infinite number (`non-finite-value`), one that stored a number outside the field's declared `range` (`out-of-range`), and a number the component's save refuses (`save-breaking-value`). Without a session, nothing reports those three. A spawn or insert that stored `NaN` is counted here: the session checks a command's value as it was given.
  
    Not seen: an assignment to a batch column (`column[i] = null as never`), which goes straight into the typed array; and an object or an array, which a number column converts by calling its `valueOf` or `toString`. A write counted in a run that then failed is dropped with the run. `Debug.NonNumberWrite` has the rule.
  
  - **An index outside the rows passed to a write of an entity state column throws, on every runtime.** `mode.set(i)`, `setRaw`, `transition`, and `update` on a batch's entity state column take the row as a number. With `i` equal to `count`, `set` and `setRaw` grew the column with a state that is no entity's, and `transition` and `update` threw `TypeError: Cannot read properties of undefined (reading '_tag')`; with `-1` or `0.5`, `set` added a property of that name to the column. Each now throws a defect that names the component, the index, and the rows:
  
    ```
    Index 3 is not a row of the Game/Mode column of this batch, which has 3 rows (0 to 2): loop `for (let i = 0; i < count; i++)` with the `count` of the batch that holds the column, and pass that i
    ```
  
    This one is not debug-only: the check is two comparisons on a call that already validates or looks up a state. The bench's entity state case, `entity-state/update-transition-10k`, does not move with it: against `main`, the best of six alternating processes is 0.1% faster on Node 22 and 1.2% faster on Node 24, which is noise, and it allocates the same bytes. A column kept from an earlier run still throws the stale-run defect first.
  
    `mode.get(i)` is as it was: outside the rows it gives `undefined`, like `mode[i]`. The same check there made a loop of `get` up to three times slower on Node 24, and a read changes nothing.
  
  **Breaking** for code that lists every `Debug.Lint["code"]` (an exhaustive `switch`, or a `Record` keyed by the code): add the two new codes.
  
  ```diff
    const label: Record<Debug.Lint["code"], string> = {
      "schema-failure-unread": "rejected raw write nobody read",
  +   "write-past-count": "row past count assigned",
  +   "non-number-written": "non-number written to a number column",
      // ...
    }
  ```
- 76772a5: **A debug runtime reports a rejected `setRaw` or `updateRaw` nobody read, and answers whether a stored value survives a save.** Both exist only on a runtime made with `debug: { hostClock }`; a release runtime runs the write functions it ran before, and a debug runtime now runs the same ones.
  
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
  
  - **`runtime.debug.saveRoundTrip(kind, name, value)`** answers whether a value stored in a constructed component or resource would load back from a save, with the round trip `snapshot()` and `restore()` do: the schema's `"~encode"` when it has one, then its validation. It fails with `Debug.SaveRoundTripError`: `Invalid` (the save would be written and `restore` would reject it), `Unencodable` (`snapshot()` would fail), `NotSaved` (a transient or unknown name), or `AsyncSchema`. A typed write (`column[i] = v`, `write`, `update`, a spawn) stores what the type allows and never runs the schema, so `{ hp: -3 }` in a schema with a minimum of 0 is stored, saved, and rejected on load. A schema that transforms without a `"~encode"` stores an output its own validation rejects, even through `setRaw`: give it a `"~encode"`. A devtools `Session` calls this for the values a run leaves behind and warns `save-breaking-value`.
  
  **Breaking** for code that lists every `Debug.Lint["code"]` (an exhaustive `switch`, or a `Record` keyed by the code): add the new code.
  
  ```diff
    const label: Record<Debug.Lint["code"], string> = {
      "stale-target": "stale target",
  +   "schema-failure-unread": "rejected raw write nobody read",
      // ...
    }
  ```
- 409f36f: **Breaking** for code that explicitly types a spawning schedule as infallible.
  A system declaring `Game.System.spawns(...)` now carries
  `System.EntityIdExhausted` in its failure union, including through nested
  schedules. This extends the failure inference introduced in 0.23. The
  system body and its command calls stay the same.
  
  **Fix** by removing an explicit `Result.Result<void, never>` annotation
  from the tick result. Check `result.ok` before advancing the game and
  handle `result.error.error._tag === "EntityIdExhausted"` for a spawning
  system with no other failure. The failing system's reservations, writes
  and deferred commands roll back.
- e0bbee9: **A schema that is a function works as a component's single schema and as a state's data.** Every ArkType type is a function, and Ritmo told a schema from a record of fields, and a state with data from a state without, by asking for an object.
  
  - `Descriptor.ConstructedComponent(type("number"))("Game/Speed")` threw at its declaration (`Cannot read properties of null (reading '~encode')`). It now declares the component.
  - In `Descriptor.EntityState("Game/Door", { open: {}, locked: type({ key: "number" }) })` the state `locked` was taken for one without data wherever its schema is asked: a save held `{ "_tag": "locked" }` with no `key`, and `setRaw`, `entryRaw`, and `restore` accepted any data for it and stored none. A typed spawn or `transition` kept the `key` in the world, so the loss showed only after a load. The data is now validated and saved.
  - A `Game.StateMachine` state with an ArkType type as its data lost the data everywhere, also in `machines.x.get()`. It now keeps it.
  
  An ArkType type as a field of a component, and as a resource's schema, already worked.
  
  **Breaking** for a game that has saves made with an ArkType type as a state's data. Its save schema now describes that data, so the fingerprint `debug.describe().saveSchema` prints is another, and a save made before holds no data for those states: `restore` refuses it (`key must be a number (was missing)`).
  
  **Fix**: the data was never saved, so a migration chooses it. Add a `Snapshot.migration` that gives each such state its data in an old save, and pin the new fingerprint in `Snapshot.migrations(...)`:
  
  ```ts
  Snapshot.migration(2, (save) => ({
    ...save,
    entities: save.entities.map((entity) => {
      const door = entity.components["Game/Door"] as { readonly _tag: string } | undefined
      return door?._tag === "locked" ? { ...entity, components: { ...entity.components, "Game/Door": { _tag: "locked", key: 0 } } } : entity
    })
  }))
  ```
  
  <!-- breaking-check: skip the break is in saved data and at runtime: the declarations compiled before and compile now -->
- 6d8874e: **Breaking: a component schema that takes a number takes no string, object, or array, and does not decode to `any`.** Ritmo stores a schema of numbers in a `Float64Array` column, which holds only numbers, and picks the column by asking the schema: one that decodes `0` and refuses `""`, `{}`, `null`, `undefined`, and `true` got it. A schema that also takes a name of two characters or more refuses every one of those. So `Descriptor.ConstructedComponent(z.union([z.int(), z.string().min(2)]))` compiled, got a `Float64Array`, and read `"ab"` back as `NaN` (saved as `null`) and `"12"` as `12`, on every path: spawn, insert, `write`, `update`, `setRaw`, `entryRaw`, and a batch column.
  
  Nothing at runtime can find the string, object, or array such a schema takes, so the type is the check. As the single schema or as a field schema, these no longer compile:
  
  - **A value that is a number and a string, a bigint, an object, or an array.** Stored wrongly until now: a union whose other member refuses `""` and `{}` (`z.union([z.int(), z.string().min(2)])`, `z.union([z.number(), z.object({ hp: z.number() })])`, `z.union([z.number(), z.array(z.number())])`), and literals or an enum that mix `0` with strings (`z.union([z.literal(0), z.literal("none")])`). Stored exactly until now, and rejected because nothing can tell a schema of their type from those: `z.union([z.number(), z.string()])`, `z.union([z.literal(1), z.literal(2), z.literal("none")])`, and `z.json()`.
  - **A value typed `any`.** `z.any().refine(check)` with a check that takes an integer or a name was stored wrongly, like the union above. `z.any()` alone was stored exactly.
  
  Schemas of other types (`string | undefined`, `boolean | null`, an object with optional fields, an empty object) are unchanged, and so are resources and the data of an entity state, which are not columns. `Descriptor.TransientComponent` field defaults keep the rule of this release's entry "A struct's number field is typed `number` alone", which also rejects `number | null` and `number | undefined`: a default is one value, with no schema to ask. None of that entry's fixes change.
  
  For a number or something else, pass one object schema, which stores one object per entity:
  
  ```diff
  - const Owner = Descriptor.ConstructedComponent(z.union([z.int(), z.string().min(2)]))("Game/Owner")
  + const Owner = Descriptor.ConstructedComponent(z.object({ owner: z.union([z.int(), z.string().min(2)]) }))("Game/Owner")
  ```
  
  ```diff
  - const Save = Descriptor.ConstructedComponent({ data: z.json(), at: z.number() })("Game/Save")
  + const Save = Descriptor.ConstructedComponent(z.object({ data: z.json(), at: z.number() }))("Game/Save")
  ```
  
  For a number with a string that means "none", use `null`:
  
  ```diff
  - const Health = Descriptor.ConstructedComponent({ hp: z.union([z.int(), z.literal("none")]) })("Game/Health")
  + const Health = Descriptor.ConstructedComponent({ hp: z.int().nullable() })("Game/Health")
  ```
  
  For `any`, give the schema the type of what it saves, refined by the same check:
  
  ```diff
  - const Level = Descriptor.ConstructedComponent(z.any().refine(isLevel))("Game/Level")
  + const Level = Descriptor.ConstructedComponent(z.int().min(0).refine(isLevel))("Game/Level")
  ```
  
  Not breaking, fixed with it:
  
  - **A number schema that also takes `null`, `undefined`, `true`, or `false` is stored as it is written.** These are all the values of their types, so Ritmo now tries each of the four, as saved input and through the schema's `"~encode"`, and gives the schema an array column when it takes any of them (a promise counts as taking it). `z.number().nullable()`, `.optional()`, `.nullish()`, and `z.union([z.number(), z.boolean()])` compile as before, as the single schema and as a field. Two were stored wrongly: `z.union([z.number(), z.literal(false)])` got a `Float64Array`, where `false` read back `0`, and so did a codec that decodes a saved `-1` to `null`, where `null` read back `0`. A number codec whose `"~encode"` checks nothing takes the four as well, so it gets an array column, stored exactly and slower to loop over: make `"~encode"` refuse what is not a number to keep the `Float64Array`.
  - **A schema that takes a number and decodes it to something else is stored as it decodes.** A codec from a saved number to a string, a `Date`, or an object got a `Float64Array` column, because it takes numbers: the value a system wrote read back `NaN`, and the save failed with `UnencodableComponent`. Ritmo now also looks at what the schema decodes `0` to.
  - **A staged batch keeps `-0` written over `0`, and `0` over `-0`.** A batch of a query with an `added`, `changed`, or `anyOf` filter, or a relation, writes back only the rows that changed, and compared them with `!==`, to which `-0` is `0`: the write was dropped. The write is now stored; it is still no change to a `changed` filter.
  - **`Descriptor.ConstructedComponent` names the fix for its argument on every TypeScript version.** TypeScript 7 prints only the last overload's error, so a schema that decodes to `unknown`, a schema that transforms with no `"~encode"`, and a name passed in the first call all printed a mismatch with a record of schemas. Each now prints its fix.
  
  One limit remains, as before: a schema whose type names `null`, `undefined`, or a boolean that the schema itself refuses (`z.number().nullable().refine((value) => Number.isFinite(value))`, `z.custom<number | null>(isNumber)`) gets the `Float64Array` column, and a system's write of that value is stored as a number (`null` as `0`, `undefined` as `NaN`). Such a component could not load a save that holds the value either. Type the schema as what it takes.
- 4397842: **Breaking: `queries.x.each()` groups batches by archetype instead of global ascending entity id order; use `queries.x.eachById(...)` when order across archetypes matters.**
  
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

### Patch Changes

- afa6ce2: The package description on npm now says Ritmo is the fastest agent-first, type-safe ECS runtime for TypeScript. The [comparison page](https://ritmo.typeonce.dev/docs/comparison/#performance) has the numbers against bitECS, Koota, and Miniplex.
- 2ff6778: Fix `Replay.recorder` attached after the recorded schedule already ran: systems captured their services on their first run, so they kept calling the unwrapped `snapshot()` sources, the recorder saved no input, and the replay fed the game nothing. Systems now read their services from the runtime on every access.
- cc178f3: Writes to a column kept from a filtered or relation query's batch are no longer lost. `each()` hands out copies of the rows it matched when the query has a relation slot, and when a `changed`, `added` or `anyOf` filter, or a relation filter such as `withRelations`, leaves an archetype with matching rows that are not exactly one whole chunk: some rows of a chunk, or rows in more than one chunk (an archetype of over 4,096 entities, even when every row matches). A write column taken out of such a batch once (`const { health } = batch`, or `const { x, y } = batch.pos`) stopped being saved after the system's next query call (`get`, `read`, `write`, `update`, `single`, `singleOptional`, `count`, `rows`, or another `each()`): every later `health[i] = ...` in that run was dropped, with no error, while `batch.health[i] = ...` kept working. Every write is now saved in both forms. A value read through another query's `read`, `update` or `rows()`, or from a batch that a later `each()` returns, is the one just written, and a value written through another query's `write`, `update`, `transition`, `setRaw` or `updateRaw` is the one the kept column then reads. A system can call `each()` on such a query any number of times in a run: a write column kept from an earlier call still saves its writes, and a call does not cost more for the calls made before it. No code change is needed, with one exception: a query with a write slot returns the same batches at every `each()` of a run, so a system that kept a batch or a write column from an earlier call as a record of older values must copy the values out instead. The write columns of those batches are the same arrays at every call, and a read column taken from such a batch after a later call is a new copy of the current values.
  
  One limit stays, now in the JSDoc of `each()`: two batches that hold the same entity may not share writes. A column taken from a batch before another batch's column wrote the same component of the same entity can still read the older value, and when both are written in one run either write can be the one kept. In one run, write a component of an entity through one batch. A read column of such a batch does not follow `queries.x.write(...)` or `update(...)` either: after one, call `each()` again or read the value with `queries.x.read(...)`. A column kept from before a later `each()` on the same query may still show the older values: take the columns again from the batches that call returns.
  
  An entity that several systems changed in one frame is in a `changed`, `added` or `anyOf` query once. When those systems did not write in ascending entity id order, `each()` and `rows()` could hold the entity in two rows and `count()` could count it twice, so a system handled it twice in that run (a write to it through the batch could then replace a newer value). A system that relied on the second row runs once per entity now.
  
  A system that writes many rows of such a batch is also faster: saving 2,000 rows of two columns took about 12 ms per tick and now takes about 0.25 ms.
- 5e42d50: Fix two `Game.System` JSDoc examples that counted entities with `queries.enemies.each().length`, which is the number of batches (1 for three enemies stored together). They now call `queries.enemies.count()`.

## 0.29.0

### Minor Changes

- 191f14d: Tighten compile-time guardrails, reduce TypeScript checker cost, and eliminate hot-path allocations in `Random` and `Ops`:
  
  - **Breaking:** `Game.Schedule.onTransition(machine, [from, to], plan)` now enforces the machine's declared `transitions` graph at compile time when `transitions` is specified, rejecting impossible `[from, to]` edges and edges out of terminal states (`never`). Machines without `transitions` continue to accept any declared state pair. **Fix:** pass a `[from, to]` pair allowed by the machine's `transitions` map, or add the edge to the machine's `transitions`.
  - **Breaking:** `Game.Inspector` now rejects non-inspector spec keys (`commands`, `nextMachines`, `when`, `pauseWhile`, `transitions`, `local`) at compile time even when the spec is passed through a variable or object spread, and `Game.Condition.check` now reports actionable fix messages instead of bare `never` when passed writable queries, `added`/`changed` filters, or unsupported spec keys. **Fix:** remove system-only keys from inspector/check specs and use read-only stateless queries in checks.
  - **Type-checker performance:** single-pass indexed schedule ordering validation and indexed property access across `Schedule`, `Runtime`, `System`, and `Command` cut stress-suite type instantiations by 30.8% (`1,556,165` -> `1,076,712`) and total types by 19.4% (`147,456` -> `118,922`).
  - **Runtime & allocations:** `Random` stores its Mulberry32 state in a `Uint32Array(1)` and caches a lazy unboxed slot-backed wrapper for `Random.draw(resources.rng)` (backed by `SlotStore.numbers`), cutting `random/next-100k` allocations by 99.8% (and time by 71%) and `random/draw-resource-100k` allocations by 97.3%. `Ops` (`fdlibm`) eliminates `remPio2` HeapNumber allocations and outlines `hypot`'s slow scaling path, cutting `ops/steer-10k` allocations by 37.4% and time by 31%.

## 0.28.0

### Minor Changes

- a9fbb07: Enforce core, render, browser, and devtools contracts at compile time and eliminate frozen-source crashes in `Replay.recorder`:
  
  - **Breaking (`@typeonce/ritmo`):** `RuntimeServices<any>` is rejected at compile time. **Fix:** bound generic parameters by `RuntimeServices` with no `<any>` (`<const S extends RuntimeServices>(services: S) => ...`).
  - **Breaking (`@typeonce/ritmo`):** `Game.Schedule(...)` / `Schedule.Schedule(...)` reject duplicate systems (including via nested schedules) at compile time; `Game.Schedule.onEnter` / `onExit` / `onTransition` reject nested `applyStateTransitions()` (and nested `applyDeferred()` in `onExit`/`onTransition`) at compile time. **Fix:** list each system once per schedule (with a distinct name if needed) and remove forbidden markers from transition schedules.
  - **Breaking (`@typeonce/ritmo`):** an invalid literal no longer compiles in `Game.Runtime.make({ checkpoints })` (`0`, negative, or fractional), in `Descriptor` `meta` (an empty `unit` or `hint`, a `range` with min above max), or as `Random.range(min, max)` / `Random.integer(min, maxExclusive)` bounds. A computed value (`checkpoints: window`, `range: [-TUNING.speed, TUNING.speed]`) compiles as before and throws at run time when it is wrong. **Fix:** correct the literal the error points at.
  - **Breaking (`@typeonce/ritmo`):** `Game.Inspector` rejects returning live query entities or query `data` at compile time. **Fix:** return plain data such as `entity.id` or `queries.x.rows()`.
  - **Breaking (`@typeonce/ritmo-render`, `@typeonce/ritmo-pixi`):** `NodeRegistry.make` splits root and child attachment into `attach(node)` and optional `attachChild(node, parent)`. Passing `attachChild` returns `HierarchicalNodeRegistry<Node>` (which `PixiNodeRegistry.make` also returns), required by `RenderSync.system` when `hierarchy` is set. Options written for the earlier two-parameter `attach(node, parent)` do not compile, and the error names `attachChild`. **Fix:** move the two-parameter `attach(node, parent)` to `attachChild: (node, parent) => ...`, give `attach(node)` the root case, and declare hierarchical registry services as `Descriptor.Service<NodeRegistry.HierarchicalNodeRegistry<Node>>()`.
  - **Breaking (`@typeonce/ritmo-browser`):** `InputCapture.system` rejects whole-device service descriptors (such as `Keyboard.Actions` or `Controls`). **Fix:** declare the source service as `Descriptor.Service<InputCapture.SourceOf<typeof device>>()`.
  - **Breaking (`@typeonce/ritmo-devtools`):** `Replay.recorder` requires `hostClock: HostClock.WallClock` (`HostClock.standard` or `HostClock.test()`), rejecting page-relative clocks like `BrowserHostClock` with an error that names both. **Fix:** pass `hostClock: HostClock.standard` (or `HostClock.test()` in tests).
  - **`@typeonce/ritmo-devtools`:** `Replay.recorder` wraps input sources on the runtime's service map via a non-mutating Proxy instead of mutating service objects, so frozen (`Object.freeze`) sources record and stop cleanly.
- f90a68a: A debug runtime's declarations only add up, so no call loses one silently. `runtime.debug.nameSchedules({...})` and `runtime.debug.declareHostEvents([...])` replaced everything declared before, so a devtools `Session.make` or `Lint.run` that named its own schedules, or omitted `hostEvents`, wiped what the game had declared on the handle. Now each call adds: a schedule name given again moves to the new schedule and every other name stays, and host events stay declared. A game lists host events and host reads in `hostEvents` / `hostReads` of its devtools session or lint target, the one documented way; the handle methods are what devtools calls with them, and the lint fix texts name the options only.
- 622a2be: Add static schedule/render devtools lints and two oxlint rules to close the remaining guardrail gaps:
  
  - **`@typeonce/ritmo` & `@typeonce/ritmo-devtools` & `@typeonce/ritmo-render`:**
    - `debug.describe()` / `ritmo-devtools lint` now warns on `queued-commands-unapplied` (schedule queues commands without trailing `applyDeferred()` / `applyStateTransitions()`), `rendersync-written-renderable` (a simulation system writes a component used as `RenderSync`'s renderable), and `render-writes-saved-world` (a `describe`-only render schedule writes saved components/resources/machines), and promotes `read-before-write` on transient resources to a warning.
  - **`@typeonce/oxlint-plugin-ritmo`:**
    - `ritmo/no-duplicate-name`: reports duplicate literal `Game.StateMachine` / `Game.EntityScope` names in the same scope.
    - `ritmo/no-mutate-after-write`: reports mutating a local object/array after passing it to `set`, `setRaw`, `emit`, or spawn/insert commands.
- 6ad99bc: Add typed helpers to eliminate real-game casts and explicit generic workarounds:
  
  - **`@typeonce/ritmo`:**
    - `Clock.hzRaw(hz)` validates a dynamic step rate and returns `Result<Clock.Step, Clock.InvalidHz>`, removing `as 120` casts when reading rates from config or replays.
    - `Snapshot.resource(snapshot, descriptor)` and `Snapshot.components(snapshot, descriptor)` decode constructed resources and components from a `WorldSnapshot` through their descriptors' schemas, removing `WorldSnapshot` casts.
  - **`@typeonce/ritmo-pixi`:**
    - `PixiNodeRegistry.make(container)` infers narrower node types (`Sprite`, `Graphics`) contextually from the descriptor or service provision while keeping unannotated calls as `Container`, removing explicit `<Sprite>` / `<Graphics>` generic arguments.
  - **`@typeonce/ritmo-devtools`:**
    - `Playback.constant(descriptor)` now returns `Value | undefined` instead of `unknown`.
    - `ReplaySession` exposes the typed `runtime` returned by `make(playback)`.
    - `Replay.sent(record, eventDescriptor)` returns typed event payloads sent during a recorded tick.
- ac949dc: - **Breaking:** a value that `Game.*` also exposes is no longer exported by a core module, from the root or a subpath (`@typeonce/ritmo/Runtime`, `/System`, `/Schedule`, `/Query`, `/Relation`, `/Command`, `/Machine`, `/Condition`, `/Inspector`, `/EntityScope`, `/Entity`). Imported directly they compiled and some did less: `Runtime.make({ schema, services })` tracked no sub-states and registered no scope triggers, so a restore with scopes failed with `UnknownScope`; `Command.spawns(Player)` skipped what `Player` requires; an `EntityScope.make` scope never fired its triggers. Every type stays importable from the same path (`Runtime.Runtime`, `Query.QueryEntity`, `Entity.EntityId`, ...), and so do the values with no twin: `Entity.isHandle`, `EntityScope.keyOf` / `nameOf`, `Query`'s lookup error constructors, `Runtime.eventWindow` / `streamCapacity`, `Schedule.isSystemStep`, `Command.makeCommands`, and every value of `Checkpoint`, `Clock`, `Random`, `Result`, `Snapshot`, `FixedLoop`, `HostClock`, `Ops`, `Descriptor`, `Debug`, `Brand`, `Requirement`, and `Schema`. A public module that exports a `Game.*` twin again fails `packages/core/dtslint/NoGameTwins.tst.ts`. **Fix:** use the bound game's member:
  
    ```text
    before                                                  after
    Runtime.make({ schema: Game.schema, services })         Game.Runtime.make({ services })
    Runtime.service(Logger, logger) / Runtime.services(...) Game.Runtime.service(Logger, logger) / Game.Runtime.services(...)
    Schedule.make(schema, [A, B]) / Schedule.Schedule(A, B) Game.Schedule(A, B)
    Schedule.when(schema, conditions, entries)              Game.Schedule.when(conditions, ...entries)
    System.System(name, { schema, ...spec }, run)           Game.System(name, spec, run)
    System.readResource(R) (and every access helper)        Game.System.readResource(R)
    Command.spawns(Player) / Command.spawn(...)             Game.System.spawns(Player) / Game.Command.spawn(...)
    Query.Query({...}) / Query.read(Position)               Game.Query({...}) / Game.Query.read(Position)
    Relation.read(ChildOf)                                  Game.Query.readRelation(ChildOf)
    Machine.inState(Flow, "Playing")                        Game.Condition.inState(Flow, "Playing")
    Condition.check(schema, name, spec, predicate)          Game.Condition.check(name, spec, predicate)
    Inspector.make(name, { schema, ...spec }, read)         Game.Inspector(name, spec, read)
    EntityScope.make(name, triggers)                        Game.EntityScope(name, { despawnOnExit: [Flow, "Playing"] })
    Entity.handle(entity)                                   Game.Entity.handle(entity)
    ```
  - **`@typeonce/ritmo-netcode`:** the session's event ledger builds its inspector through `Schema.bind` on the runtime's schema instead of the unbound `Inspector.make`.
- 568ff57: - **Breaking (`@typeonce/ritmo`):** `queries.x.getHandle(handle)` is removed: `queries.x.get(...)` takes an entity id or a stored handle, in systems and inspectors alike, with the same check `getHandle` made (a handle with an intent component needs a query that proves it, or the call does not compile with `this query does not prove the handle's intent component: select it, or add it to with`). **Fix:** rename the call, and pass the handle itself rather than `Game.Entity.id(handle)`, which skips the intent check:
  
    ```diff
    - const owner = queries.players.getHandle(shot.owner)
    + const owner = queries.players.get(shot.owner)
    ```
  
    `Game.Entity.id(handle)` stays, to compare a handle with an entity id.
  - **`@typeonce/oxlint-plugin-ritmo`:** `ritmo/no-kept-query-values` tells a game to keep the entity id or store a handle, and resolve either with `queries.x.get(...)`.
- 497364e: - **Breaking:** `Clock.steps(duration)` is removed: it returned the duration's public `steps` field. **Fix:** read the field, as `step.hz`, `step.dt`, and `time.step` are read:
  
    ```diff
    - const bar = Clock.remaining(time, ready) / Clock.steps(cooldown)
    + const bar = Clock.remaining(time, ready) / cooldown.steps
    ```
- f791874: - **Breaking:** `Random.result(n)` and its `Random.InvalidState` error are removed: `Random.seed` and `Random.is` already cover both of its uses. **Fix:** build a state from a number with `Random.seed(n)` (any number, reduced to an unsigned 32-bit integer as `Random.make` does), and check one that must already be a state with the guard `Random.is(n)`:
  
    ```diff
    - const rng = Random.result(seed)
    - if (!rng.ok) return
    - resources.rng.set(rng.value)
    + resources.rng.set(Random.seed(seed))
    ```
- 3d42a23: **`runtime.events(Descriptor)`: the host reads what a tick published.** A host that ticks the runtime itself (no netcode session) had no way to read a tick's events for sounds, particles, or rumble: an inspector reads events, but they are not held for it, so a `FixedLoop` frame that ran several steps before the host inspected dropped them. Games copied the events into a resource, or pushed them into an array a system closed over. Now a reader holds every event a system publishes from the next tick on, however many ticks run before the host reads, and hands each out once:
  
  ```ts
  const hits = runtime.events(Hit) // once, next to the runtime; an event of the schema
  // In FixedLoop's render, after the frame's steps:
  for (const { tick, value } of hits.take()) sounds.play(value.amount)
  const lost = hits.lost() // EventsLost, or undefined
  ```
  
  - Records are `Runtime.EventRecord` (`{ tick, value }`, read-only), the shape a netcode session's `session.events(...)` hands out too. `tick` counts the runtime's ticks from 1 and never goes back.
  - Nothing is dropped silently: `lost()` reports `Runtime.EventsLost` with a `reason`: `"unread"` (not read for more than `Runtime.eventWindow` ticks, or one tick published more than `streamCapacity` events), `"restore"` (a restore dropped what was unread), or `"rewind"` (a rewind undid ticks the reader saw; the ticks run again are handed out again).
  - Events the host sent with `runtime.send` are not handed back, and a failed tick's events are not handed out. `close()` lets a reader go. A runtime without readers does no extra work.
  - Under a netcode session, read `session.events(...)`: a rollback would show up as a `"rewind"` on every rollback.
  - Events the host reads count as read for `event-never-read` once they are listed in `hostReads` of a devtools session or lint target, so a game no longer needs a system that reads an event only to quiet the lint.
  - The `ritmo` skill says the host reads a tick's events with this reader, never through a resource or a variable a system closes over.
- 322f61d: Pin the current saved schema shape with a literal fingerprint in `Snapshot.migrations` and reject schemas decoding to `unknown`:
  
  - **Breaking:** `Snapshot.migrations(fingerprint, ...steps)` now takes one literal 16-character schema fingerprint string (the shape the code has now, printed by `ritmo-devtools lint` and `debug.describe(...).saveSchema`) as its first argument; `Snapshot.migration(to, migrate)` keeps its two-argument signature and now requires `to` to be a literal positive whole number (`1`, `2`, `3`, ...). `snapshot()` stamps `schema` when `saves` is configured, and `restore` fails with `SaveSchemaMismatch` only for a save at the latest `gameVersion` whose stamp differs from the pinned fingerprint. Saves written before, which carry no `schema` stamp, load as before, and so do older versions' saves. `ritmo-devtools lint` warns with `save-schema-changed`, `save-schema-unpinned` (when a game has saved state without `saves`), `save-schema-undescribable` (when a saved schema lacks Standard JSON Schema v1 support), and `save-schema-unconstrained` (when a part of a saved schema admits any value, so a change to it would not move the fingerprint). **Fix:** run `ritmo-devtools lint` and paste the printed fingerprint string as the first argument: `Snapshot.migrations("<fingerprint>", ...existingSteps)`, or `Snapshot.migrations("<fingerprint>")` for a game with no migrations yet. A test that hashes or compares a whole snapshot leaves out the new `schema` field.
  - **Breaking (Effect games):** the save fingerprint reads each schema's Standard JSON Schema, which 0.27's `codec` helper from `references/effect.md` did not expose, so every saved descriptor reports `save-schema-undescribable`. **Fix:** wrap the Standard Schema in the helper:
  
    ```diff
    - "~standard": Schema.toStandardSchemaV1(json)["~standard"],
    + "~standard": Schema.toStandardJSONSchemaV1(Schema.toStandardSchemaV1(json))["~standard"],
    ```
  
    This replaces 0.27's `Schema.declare(guard)` form for Ritmo's own types, which describes any value and now fails with `save-schema-unconstrained`: write a deadline as `Schema.Int.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(0)), Schema.annotate({ description: "ritmo/Clock.Deadline" }), Schema.refine(Clock.isDeadline(step)))` and a handle as `Schema.Int.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(1)), Schema.annotate({ description: "ritmo/Entity.Handle" }), Schema.refine(Entity.isHandle(Root)))` (`references/effect.md` has the random state).
  - **Breaking:** `Descriptor.ConstructedComponent` and `Descriptor.ConstructedResource` reject schemas that decode to `unknown` (including nested fields such as `z.custom(guard)`). **Fix:** give the field a typed schema of its saved shape refined by the guard, such as `z.int().min(0).refine(Clock.isDeadline(step)).meta({ description: "ritmo/Clock.Deadline" })` (`references/zod.md`).
- b75a7d6: - **Breaking:** every component and resource says whether a save keeps it. `Descriptor.Component<T>()` and `Descriptor.Resource<T>()` are removed: they stored values exactly as the transient form does, and only meant "not decided yet", which made `runtime.snapshot()`, `checksum()`, and `restore()` uncallable until each one was decided. With no undecided descriptor left, that gate is removed too: `Snapshot.Gate`, `Snapshot.Unvalidated`, the `UnvalidatedDescriptor` restore error (no descriptor can produce it), and `"plain"` in `Debug.Storage` (`describe()` reports `constructed` or `transient`). `Descriptor.Tag` is unchanged and still saved. **Fix:** choose `ConstructedComponent(schema)` if a save must keep the value and `TransientComponent<T>()` if not; the same for resources, with `ConstructedResource(schema)` and `TransientResource<T>()`:
  
    ```diff
    -const Position = Descriptor.Component<{ x: number; y: number }>()("Game/Position")
    -const Score = Descriptor.Resource<number>()("Game/Score")
    -const Sprite = Descriptor.Component<{ frame: number }>()("Game/Sprite")
    +const Position = Descriptor.ConstructedComponent(z.object({ x: z.number(), y: z.number() }))("Game/Position")
    +const Score = Descriptor.ConstructedResource(z.int().min(0))("Game/Score")
    +const Sprite = Descriptor.TransientComponent<{ frame: number }>()("Game/Sprite")
    ```
  
    Code that behaved the same before and after picks `Transient*`: the storage is the same. A saved component that `Schema.requires` a transient one does not compile (it would load without it), so a component a saved one or a `Descriptor.Tag` requires is constructed. A game that had a plain descriptor now runs the save lints it used to skip: `ritmo-devtools lint` reports `save-schema-unpinned` once the game holds saved state (a tag, a relation, a machine, the clock, or the random state count), and `read-before-write` on a transient resource is a warning. This replaces the plain declarations in 0.23's fixes: a descriptor helper is `<const Name extends string>(name: Name) => Descriptor.TransientComponent<number>()(name)` (or `ConstructedComponent(schema)`), and `@typeonce/ritmo-render`'s `Sprite` / `Frame` split declares each with one of the two forms.
  - `debug.describe()` (and `ritmo-devtools lint`) warns `transient-component-never-inserted`: in a game that saves entity data (a component with a schema other than a tag, or a pinned `Snapshot.migrations` fingerprint), a transient component a described query requires, that no described system inserts, on entities that also hold saved components. A restored entity keeps its saved components and has none of it, so those queries stop matching it. An entity kind that is transient throughout is not reported. The fix it names: declare the component with `ConstructedComponent(schema)`, or insert it again from a system that queries `added(...)` of a saved component.
  - The `TransientResource` and `TransientDescriptor` JSDoc said a restore keeps a transient resource's current value; it takes the value the runtime was made with, as the `Snapshot` module says.
  - Skills: `ritmo-prototype` says a prototype's components and resources are transient until graduation gives what a save must keep a schema, and the `ritmo` skill's `playbooks/state-and-upgrades.md` names the new lint and makes its save round trip assert transient values after a tick, the one check that catches a transient resource that should have been saved.
- 0dd9af9: Speed up core ECS storage, query execution, command queueing, resource/machine access, schedule dispatch, browser input snapshots, and render interpolation:
  
  - Replace per-entity `Map` records, per-entity held component arrays, and per-component `Set` membership tables with paged record arrays, 32-bit `heldMask` (+ lazy overflow words for >32 components), sorted page traversal with live-page bounds, and pooled page buffers.
  - Share structural query caches (`StructuralCache`) across queries with identical component masks, share cross-system `changed(X)` results via `ChangedQueryCache`, precompile bitmask matchers, specialize monomorphic `rows()` builders, and page-cache `optional` slot accessors.
  - Replace per-command closures and `Set` tracking with a flat structure-of-arrays command buffer (`CommandBuffer`), shared phantom draft proof, and contiguous same-run spawn range tracking.
  - Index runtime resources, committed machine states, and emitted event batches into flat slots; precompile schedule steps with constant-folded conditions; convert `QueryHandle` to a class to eliminate `wrong call target` deoptimizations across rewinds; and skip snapshot encoder passes and rewind diffing when unused.
  - Cache steady-state input snapshots across idle/held frames in `@typeonce/ritmo-browser` (`Keyboard`, `Pointer`, `Gamepad`, `Controls`) and hoist the `blend` branch out of the entity loop in `@typeonce/ritmo-render` (`RenderSync.interpolate`).

### Patch Changes

- 1028e89: Expose Standard JSON Schema v1 (`~standard.jsonSchema.input`) on every Ritmo-owned schema (`Clock.resource`, `Random.codec`, `Descriptor.Tag`, `Descriptor.EntityState` / `StateMachine` codecs) so `ritmo-devtools lint` fingerprints them cleanly, update `references/effect.md` (`Schema.toStandardJSONSchemaV1`), `references/zod.md`, and `references/schemas.md` (guard-refined integer schemas), and update `playbooks/netcode.md`, `playbooks/state-and-upgrades.md`, and `playbooks/ui-and-render.md`.
- 72c7da6: The `ritmo` skill's netcode playbook: a page that quits a match calls `session.leave()`, and one socket for a lobby and its match uses `WebSocketNetworkLink.shared(socket)`, with a relay that forwards the texts `isSession` names untouched.
- 84591c9: `ritmo` skill: `playbooks/state-and-upgrades.md` shows `Snapshot.migrations("<fingerprint>")` for a game with no migrations yet, says that saves written before carry no `schema` stamp and load as before, and lists two more 0.28 changes that still compile (`missing-oxlint-rule`, and the `schema` stamp in a test that compares whole snapshots). `references/effect.md`, `zod.md`, and `schemas.md` drop the prose rule against `Schema.declare` and `z.unknown().refine`, which `ritmo-devtools lint` now reports as `save-schema-unconstrained`; `playbooks/languages.md` again says to make each `Intl` formatter once, outside a message.

## 0.27.0

### Minor Changes

- 7828818: `FixedLoop`'s `update` gets a second argument, `at: FixedLoop.StepInFrame`: `at.last` is true on the frame's last update (by the accumulator and `maxStepsPerFrame`), for code that acts once per frame after its steps, as a networked session does to send what the frame said in one message. An `update` that takes no arguments is unchanged.
  
  The `ritmo` skill's netcode playbook says that a session sends one message per link per frame and repeats what was lost, so a link sends each message as it is (no outbox or batching of its own), that a game's `update` around `session.update` passes the loop's arguments through, and to measure with `status().sent`.

## 0.26.0

### Patch Changes

- 67cf6be: The `ritmo` skill's netcode playbook follows `@typeonce/ritmo-netcode`: a seat that leaves no longer ends the match. It says where the rule for a seat without a driver belongs (a system that reads the seats' `left` input, never host code), to pass on what the transport knows with `session.drop`, what `onFailure` now means, and that a page that comes back builds its session again. The proofs gain a match and a fuzzed run with seats that leave.

## 0.25.0

### Patch Changes

- ddfca6f: The `ritmo` skill gains a playbook for a game in several languages, `playbooks/languages.md`: a language is one plain object checked against the first one's shape (`satisfies Catalog`), names are tables over the game's closed sets, grammar and its `Intl` formatters stay in one file for each language, and the catalog in use is a service only the projection and the UI are given, so the simulation holds no words. It comes with `references/wording.ts` to copy into the game: `say(table, event)` words a tagged value the simulation reported, and `satisfies Wording<Event>` makes a new tag fail to compile in every language until each has worded it.
  
  The mechanic playbook (`mechanic.md`) has a new step 4: what a system tells the player (news, a failure's reason, a toast) is a tagged value with its ids and numbers, never a sentence. Its later steps move down by one.
- cd6bb2e: The `ritmo` skill's UI playbook (`ui-and-render.md`) gains two steps for DOM controls and menus: build each control once and update it in place, never rewriting a region that holds one, and give it a name a test can find; a menu that stops play is a modal (`showModal()` on a `<dialog>`, or an `aria-modal` element that moves focus in, keeps it there, and makes the page behind inert itself), whose `cancel` and `close` are intents, with a `popover="manual"` for a splash or wipe over it and a modal dialog of its own for a layer the player presses.
- 989049f: The `ritmo` skill's UI playbook (`ui-and-render.md`) checks a page with DOM controls with `ritmo-devtools keyboard`, on a route through every screen that shows them.
- 3481d8f: The `ritmo` skill's UI playbook (`ui-and-render.md`) checks the page with `ritmo-devtools layout` on the keyboard walk's route, at every screen size the game targets, and has the agent look at its screenshots.
- bec95ec: Relating many entities to one target, and despawning a target many entities relate to, no longer slow down with the square of their number. Each `relate` searched the target's list for the source, and each source a despawn let go searched that list and remade it without itself. On one machine, despawning a parent with 10,000 children took 397 ms and now takes 10 ms; with 200,000 children it took 124 s and now takes 0.13 s. Relating 200,000 children to one parent took 4.9 s and now takes under 0.7 s.
  
  Nothing a game reads changes: children keep their order, a child related to its parent again is still listed once, and a rewind puts the lists back as they were.

## 0.24.0

### Patch Changes

- 2bbc1ef: The `ritmo-pixel-art` skill says that `pixel bake` leaves the look to the agent as well as the design: tones per facing, lines between parts, pictures on faces, and a map for a script to restyle the art.
- d2f2543: The `ritmo-pixel-art` skill has four new principles from two blind tests: name each kind of piece by one exaggerated feature, starting from what it does in the game; give a solid three tones (top and two sides) chosen per piece, and make a line between parts a choice; draw details on a slanted face flat and lay them on it along the view's slope; and judge a set side by side and in pure black.

## 0.23.0

### Minor Changes

- 4df0496: **Breaking: `Clock.durationOfSteps` takes a literal count only; a count from data goes through the new `Clock.durationOfStepsRaw`.** A computed count (a `number`) compiled and threw at runtime for 0, a negative, or a fraction ("Clock.durationOfSteps needs a positive whole number of steps, got 0"). It is now a compile error naming the fix (`Clock.durationOfSteps needs a literal count of steps: use Clock.durationOfStepsRaw for data`), as `Clock.duration` already did for seconds, and `Clock.durationOfStepsRaw(step, n)` returns a `Result` that fails with `InvalidDuration`, the error `Clock.durationRaw` returns (its `seconds` is the count divided by the rate):
  
  ```diff
  -const reload = Clock.durationOfSteps(step, config.reloadSteps)
  +const reload = Clock.durationOfStepsRaw(step, config.reloadSteps)
  +if (!reload.ok) return reload
  ```
  
  Literal counts (`Clock.durationOfSteps(step, 3)`) compile as before. A union of literals (`flag ? 3 : 0`) and a literal past `Number.MAX_SAFE_INTEGER` no longer compile either.
  
  **`Clock.duration` and `Clock.durationRaw` now round a half step up, as documented.** A number of seconds whose exact product with the rate is a whole step and a half often landed just below it in floating point and rounded down. These durations are now one step longer, which changes a game's timing where it uses one: `1.025s` at 60 Hz is 62 steps (was 61), `2.05s` at 30 Hz is 62 (was 61), `0.145s` at 100 Hz is 15 (was 14), and `0.29s`, `0.57s`, `1.13s` at 50 Hz are 15, 29, and 57 (were 14, 28, and 56). 57 durations of up to three decimals and 5 seconds moved across 20, 30, 50, 60, 100, 120, 144, and 240 Hz; every other duration is the same step count as before. Replays and fuzz cases recorded with one of these durations diverge: record them again.
- 0dd0a84: **Breaking: `Entity.makeEntityId`, `Entity.makeHandle`, and `Entity.draft` are no longer exported.** They were the runtime's own constructors and checked nothing: `commands.spawn(Entity.draft(Entity.makeEntityId(7), { "Game/Position": { x: 1, y: 2 } }))` compiled under `spawns(Position)` and spawned an entity with no components while its type said it held `Position`. Use the checked ways instead:
  
  ```diff
  -commands.spawn(Entity.draft(Entity.makeEntityId(7), { "Game/Position": { x: 1, y: 2 } }))
  +commands.spawn(Game.Command.spawn([Position, { x: 1, y: 2 }]))
  
  -const handle = Entity.makeHandle(entity.id)
  +const handle = Game.Entity.handle(entity)
  
  -// a number read from a save or a network message
  -const id = Entity.makeEntityId(raw)
  +if (Entity.isHandle(Root)(raw)) {
  +  const id = Game.Entity.id(raw) // still proves nothing: resolve it with queries.x.get(id)
  +}
  ```
- 51a0b7f: **Breaking: a `[Descriptor, value]` entry is checked against its own component, and `Game.Command.entry` is removed.** A tuple entry of `Game.Command.spawn(...)`, `Game.Command.extend(...)`, or `commands.insert(...)` has an inferred value, so TypeScript's excess property check never reached it: `commands.insert(entity, [Position, { x: 0, y: 0, zzz: 1 }])` compiled and stored `zzz`. Its other errors were checked against every component of the schema at once and named an unrelated one (`'"Game/Health"' is not assignable to type '"Game/Velocity"'`). Each entry is now checked on its own, and the error is on that entry:
  
  | Entry | Message now |
  | --- | --- |
  | `[Position, { x: 1, y: 2, z: 3 }]` | `Type '{ x: number; y: number; z: number; }' is not assignable to type '"Game/Position has no field z: pass only its own fields"'` |
  | `[Position, { x: 1 }]` | `Type '{ x: number; }' is not assignable to type '{ readonly x: number; readonly y: number; } & ValueOf<"Game/Position">'` / `Property 'y' is missing ...` |
  | `[Position, { x: 1, y: "2" }]` | `Type 'string' is not assignable to type 'number & FieldOf<"Game/Position", "y">'` |
  | `[Outside, { x: 1 }]` (not in the schema) | `... is not assignable to type '"Game/Outside is not a component of this game's schema: spawn and insert take components registered in Schema.fragment({ components: { ... } })"'` |
  
  A tuple built outside the call (returned by a helper, pushed into an array) widens to an array and fails with `this entry widened to an array: ...`. Add `as const` where it is built, or annotate it with `Command.Entry` (from `@typeonce/ritmo/Command`):
  
  ```diff
  -const wear = () => [[Risk, { fire: 0 }]]
  +const wear = () => [[Risk, { fire: 0 }]] as const
  -const roles = []
  +const roles: Array<Command.Entry<typeof Hp>> = []
   roles.push([Hp, 1])
  ```
  
  Values with an index signature, arrays, tuples, primitives (branded too), `Map`s, `Set`s, functions, `unknown`, and unions of shapes (any field of any member) are accepted as before, and a value written in place is still typed by the schema (`[Ease, (t) => t * 2]`, `[Seen, new Set()]`). Fix the field, or drop it.
  
  `Game.Command.entry(Descriptor, value)` built the same tuple, a second way to do one job that was strict where the tuple was not: write the tuple. `Game.Command.entryRaw` stays, for raw input that returns a `Result`. The message for writing an immutable component through a query now reads `replace it with commands.insert(entity, [Game/Kind, value])`.
  
  ```diff
  -commands.insert(entity, Game.Command.entry(Kind, "pickup"))
  +commands.insert(entity, [Kind, "pickup"])
   Game.Command.spawn(
     Game.Command.entryRaw(Position, { x, y }),
  -  Game.Command.entry(Wall, {})
  +  [Wall, {}]
   )
  ```
  
  **Breaking: an initial resource in `Game.Runtime.make({ resources })` with a field the resource does not have no longer compiles.** `resources: { Config: { speed: 1, bogus: 2 } }` compiled and stored `bogus`, which then failed to restore from a save against a strict schema. It now fails with `Game/Config has no field bogus: pass only its own fields` (for a constructed resource, against its raw input). Drop the field.
  
  ```diff
  -Game.Runtime.make({ services, resources: { Config: { speed: 1, bogus: 2 } } })
  +Game.Runtime.make({ services, resources: { Config: { speed: 1 } } })
  ```
- dff932a: **Breaking: an `update` callback that returns a field the value does not have no longer compiles, spread or not.** A spread in a callback's result escapes TypeScript's excess property check, so `data.position.update(entity, (p) => ({ ...p, xx: p.x + 1 }))` compiled, stored `xx` next to `x` and `y`, and a save holding it then failed to restore against a strict schema (`InvalidComponent ... Unrecognized key: "xx"`). Component and resource `update`, and `updateRaw` on constructed descriptors, now fail with a message naming the descriptor and the field:
  
  ```
  Game/Position has no field xx: return only its own fields
  ```
  
  Fix the field name, or drop the field. Values with an index signature (`Record<string, number>`), arrays, tuples, primitives, `Map`s, `Set`s, and unions of object shapes (any field of any member) are accepted as before. `WriteCell` and `ConstructedWriteCell` take the resource's name as a last, optional type parameter. A helper generic over the value type (`<T, D>(slot: WriteSlot<T, D>) => slot.update(entity, (v) => v)`) cannot be checked and no longer compiles: write the result there with `slot.set(entity, next(slot.get(entity)))`.
  
  ```diff
  -data.position.update(entity, (p) => ({ ...p, xx: p.x + 1 }))
  +data.position.update(entity, (p) => ({ ...p, x: p.x + 1 }))
  ```
- 52d6a6f: Four more mistakes now fail with a message that names the cause and the fix. Programs that compiled before still compile.
  
  | Mistake | Message now |
  | --- | --- |
  | An entity where an id goes: `queries.x.get(entity)`, `queries.x.children`/`descendants`, `lookup.related(entity, R)` (and every `lookup` method), `commands.relate(entity, R, target)`, `unrelate`, `reorderChildren` | `this takes an entity id, not an entity: pass entity.id` |
  | A transition schedule (`Game.Schedule.onEnter`, `onExit`, `onTransition`) passed to `runtime.tick`, `tryTick`, `checkpoint`, `debug.beginFrame`, or `Game.Schedule(...)` | `onEnter, onExit, and onTransition schedules run when their machine changes state: bundle them with Game.Schedule.transitions(...) and pass that to Game.Schedule.applyStateTransitions(...) in a schedule you tick` |
  | A schedule needing resources, services, or machines the runtime was not made with, at `runtime.tick` (and `runtime.inspect`, `Netcode`'s `simulate`, devtools invariants and labels) | `the runtime is missing resource Game/Score, service Game/Audio, machine Game/Flow: add to Game.Runtime.make({ resources: { Key: value }, services: Game.Runtime.services(Game.Runtime.service(Descriptor, implementation)), machines: Game.Runtime.machines(Game.Runtime.machine(Machine, initial)) })`, every one named, with the fix for each kind that is missing |
  | `services: {}` (or a hand-written object) in `Game.Runtime.make` | `services are built with Game.Runtime.services(Game.Runtime.service(Descriptor, implementation)), or Game.Runtime.services() when there are none` |
  | `machines: {}` in `Game.Runtime.make` | `machines are started with Game.Runtime.machines(Game.Runtime.machine(Machine, initial)), or left out when there are none` |
  
  `insert`, `remove`, and `despawn` still take the entity, since they check what it proves. The id parameters have the new type `Entity.IdParameter`: an id, plus a member no value has, which carries the message.
  
  The requirements message used to be a union of `{ __runtimeRequirementError__, __requirement__ }` objects under `__fixRuntimeRequirements__`, which the compiler cut after two or three. It is now the name of the one property that `Runtime.ValidateScheduleArray` and `Runtime.ValidateInspector` add, since the compiler prints a missing property's name whole. A package that read `__fixRuntimeRequirements__` out of either type intersects with the type itself instead:
  
  ```diff
  -type Errors = Runtime.ValidateInspector<I, Services, Resources, Machines> extends { readonly __fixRuntimeRequirements__: infer E } ? E : never
  -export type Validate = [Errors] extends [never] ? unknown : { readonly __fixMine__: Errors }
  +export type Validate = Runtime.ValidateInspector<I, Services, Resources, Machines>
  ```
- 02ca2a4: Eight common mistakes now fail with a message that names the cause and the fix, instead of a bare type mismatch. Programs that compiled before still compile.
  
  | Mistake | Message now |
  | --- | --- |
  | `({ commands }) => commands.spawn(draft)` or `async () => {}` as a system body | `a system returns nothing or Result.failure(...), and runs synchronously: wrap an expression body in braces, and drop async` |
  | `Schema.fragment({ relations: { ChildOf } })` with the pair `Descriptor.Hierarchy(...)` returned | `ChildOf is the pair Descriptor.Hierarchy(...) returns: register its relation, ChildOf.relation` |
  | `Game.System.relates(Targets)` with the pair | `Game/Targets is passed as the pair Descriptor.Hierarchy/Relation(...) returns: pass the relation itself, the pair's .relation` |
  | `querys: {}` next to other keys of a system spec | `querys is not a system spec key: use queries, resources, events, ...` (every category) |
  | `Game.Query.write(...)` in an inspector's query | `an inspector only reads: select with Game.Query.read (or optional) instead of Game.Query.write` |
  | An entity of another query in a slot of `data` | `Property '"proves component Game/Position"' is missing in type '{ readonly "proves component Game/Health": true; }'` |
  | `Schema.fragment({ components: [Position] })` | `components takes a record keyed by name, not an array: components: { Position, Health }` |
  | `Descriptor.Component<T>("Game/Name")` (and `Resource`, `Event`, `Service`, `TransientComponent`, `TransientResource`) | `the name goes in the second call: Descriptor.Component<Value>()(name)` |
  
  `Game.System` takes its body as `System.SystemBody` (a `SystemRun` whose return type also carries the message); a system's `run` is still a `SystemRun`.
- 7e416f5: **Breaking (debug runtimes only): a debug runtime checks each entity a query's `data` is given, and throws for one that matches none of the system's queries.** An entity kept from an earlier run (in `local` state or a closure) went on reading after it left its query (gained a `without` component, lost a `with` one, or a relation filter stopped matching), so a homing shot kept chasing a target that had died. Now, on a runtime made with `debug`, the read throws:
  
  ```
  Game/Homing used Game/Position of entity 12, which matches none of its queries: an entity kept from an earlier run is not checked against its query again. Keep entity.id and resolve it with queries.x.get(id) in each run, which is fallible
  ```
  
  An entity from another query of the same system still works, as before: the check passes when any of the system's queries matches. A despawned entity, and one that lost the slot's component, keep their own errors. Runtimes without `debug` read the entity as before. The check costs a few nanoseconds per slot call on a debug runtime (about 0.03 ms of a 0.30 ms debug step in a top-down shooter's crowd scene).
  
  If your tests or devtools sessions now throw, keep the entity's id and resolve it in each run:
  
  ```diff
  -local.target ??= queries.targets.each()[0]
  -aimAt(queries.targets.data.position.get(local.target))
  +local.target ??= queries.targets.each()[0]?.id
  +const found = local.target === undefined ? undefined : queries.targets.get(local.target)
  +if (found?.ok) aimAt(queries.targets.data.position.get(found.value))
  ```
- 40f60e7: **Breaking: a descriptor made with a name typed `string` is no longer a descriptor.** A helper typed `(name: string) => Descriptor.Component<number>()(name)` gave every descriptor it made one type, so the compiler accepted one for another (an entity of a query over one in a slot of the other, a despawn under the other's permission), and the mix-up surfaced at runtime as "An entity was used with the data of ... of a runtime it does not belong to". Every constructor that takes a name (`Descriptor.Component`, `ConstructedComponent`, `TransientComponent`, `Tag`, `EntityState`, `Resource`, `ConstructedResource`, `TransientResource`, `Event`, `Service`, `Hierarchy`, `Relation`, `Game.StateMachine`, `Game.EntityScope`, `EntityScope.make`, and `Clock.resource`) now returns, for a `string` name, a value no API takes, and the first place it is used fails with:
  
  ```
  a descriptor's name is a literal type: pass the name as a literal or `as const`, or make the helper generic over it, <const Name extends string>(name: Name)
  ```
  
  Make the helper generic over the name:
  
  ```diff
  -const counter = (name: string) => Descriptor.Component<number>()(name)
  +const counter = <const Name extends string>(name: Name) => Descriptor.Component<number>()(name)
  ```
  
  Literal names (`Descriptor.Component<number>()("Game/Health")`), names `as const`, and template literal types (`` `Game/${string}` ``) work as before.
- 51efba5: State machines take the same transition graph and compare-and-set move as `Descriptor.EntityState`, so both kinds of state are written one way. `Game.StateMachine(name, states, { transitions })` declares, for every state, the states it may move to (`[]` for one with no way out), alone or next to `within`. `nextMachines.x.transition({ from, to, data })` queues the move with all of `to`'s fields only while the machine's committed state is `from`; otherwise it queues nothing and returns a `MachineStateMismatch` failure (`SubStateInactive` for a sub-state whose parent is elsewhere). A `to` the graph does not allow from `from`, an unknown state, and missing or extra fields do not compile. Without a graph any pair of states is accepted. The queued move commits at `applyStateTransitions(...)` like `set`, and only while the machine is still in `from`: a move queued from a transition schedule while the machine is leaving `from` is dropped at the following marker (traced as a `stale` transition, a new `Debug.TransitionEvent` outcome). A machine that declares `transitions` moves only with `transition`: `set` and `setIfChanged` do not compile on it, with an error naming `transition`, so every move it makes is one the graph lists. For a move from whatever state it is in, pass the state read from `machines.x.get()._tag` as `from`: with a union `from`, `to` must be a move every one of them allows. A machine without `transitions` keeps `set` and `setIfChanged` as they were.
  
  ```ts
  const Round = Game.StateMachine("Game/Round", {
    Lobby: {},
    Playing: z.object({ round: z.int() }),
    Over: z.object({ winner: z.int() })
  }, { transitions: { Lobby: ["Playing"], Playing: ["Over"], Over: ["Lobby"] } })
  ```
  
  ```diff
  -nextMachines.round.set({ _tag: "Over", winner: 0 })
  +nextMachines.round.transition({ from: "Playing", to: "Over", data: { winner: 0 } })
  ```
  
  Breaking:
  
  - An entity state declared with `transitions` has no `set`, like a machine: move it with `data.x.transition(entity, { from, to, data })`, or change the current state's fields with `update`. `setRaw` stays, for data from outside the simulation. An entity state without `transitions` keeps `set`.
  - `nextMachines.x.reset()` is `nextMachines.x.cancelPending()`: it drops the queued value, next to `getPending()`; it never reset the machine.
  - `Game.System.transition(M)` is `Game.System.readTransition(M)` (and `System.transition` is `System.readTransition`), like `readTransitionEvent`: it declares read access to the transition being applied, and `transition` now names the move.
  - `Machine.MachineStateMismatch` is `Machine.MachineStateMismatchError` and `Machine.SubStateInactive` is `Machine.SubStateInactiveError`, like `EntityStateMismatchError`. The `_tag` values are unchanged.
  - `Machine.UpdateResult<M>` is `Machine.CompareAndSetResult<M>`: it is what both `machines.x.update(...)` and `nextMachines.x.transition(...)` return.
  - `Descriptor.EntityStateTransitions<States>` is `Descriptor.StateTransitions<States>`: it is the graph of both kinds of state.
  - `Machine.StateMachine(...)`, `Machine.read`, `Machine.update`, `Machine.write`, `Machine.transition`, and `Machine.readTransitionEvent` are removed: they duplicated `Game.StateMachine(...)` and `Game.System.machine` / `updateMachine` / `nextState` / `readTransition` / `readTransitionEvent` under other names, and nothing else called them.
  
  ```diff
  -data.contact.set(entity, { _tag: "air", vy: 2, coyote: 0 })
  +data.contact.transition(entity, { from: "ground", to: "air", data: { vy: 2, coyote: 0 } })
  -nextMachines.round.reset()
  +nextMachines.round.cancelPending()
  -transitions: { round: Game.System.transition(Round) }
  +transitions: { round: Game.System.readTransition(Round) }
  -type Failed = Machine.MachineStateMismatch<"Lobby" | "Playing">
  +type Failed = Machine.MachineStateMismatchError<"Lobby" | "Playing">
  -type Updated = Machine.UpdateResult<typeof Mode>
  +type Updated = Machine.CompareAndSetResult<typeof Mode>
  -type Moves = Descriptor.EntityStateTransitions<typeof Contact["states"]>
  +type Moves = Descriptor.StateTransitions<typeof Contact["states"]>
  ```
  
  A `transitions` key that is not a state now fails with a message naming the fix (`this key is not a state: ...`) instead of `not assignable to type 'never'`, for entity states too, and `machines.x.update(...)`'s extra-field error names `nextMachines.x.transition(...)` as the way to move. The `ritmo` skill tells games to declare the graph and move with `transition`.
- ca0544d: **Breaking: `lookup.parent`, `Result.isSuccess`, and `Result.isFailure` are removed; each had another name for the same job.** `lookup.parent(id, R)` was `lookup.related(id, R)` for a hierarchy, and `result.ok` already narrows a `Result`. `lookup`'s methods now say in their JSDoc what each one is for and which query slot or query handle method to use instead.
  
  ```diff
  -const hand = lookup.parent(item.id, ChildOf)
  +const hand = lookup.related(item.id, ChildOf)
  
  -if (Result.isSuccess(made)) use(made.value)
  -if (Result.isFailure(made)) report(made.error)
  +if (made.ok) use(made.value)
  +if (!made.ok) report(made.error)
  ```
- 4a32ad1: **Breaking: `pauseWhen` is now `pauseWhile`, and it pauses while a condition holds.** `Game.Schedule.pauseWhen(conditions, ...)` and a system spec's `pauseWhen: conditions` paused the systems while a condition *failed*, the same polarity as `when`, so the name read backwards: `pauseWhen([Game.Condition.inState(HitStop, "Frozen")], Move)` ran `Move` only during the freeze, with no error. `Game.Schedule.pauseWhile(conditions, ...)` and the spec key `pauseWhile` pause while *any* of their conditions holds (`pauseWhile([frozen, cutscene])` pauses during either). `when` keeps its meaning (runs while all hold), so the two read together: `{ when: [playing], pauseWhile: [frozen] }` runs when playing and pauses while frozen. Everything else about pausing is unchanged: a paused reader holds its stream entries, marker steps in the group still run, and `when` and pauses nest as before.
  
  `pauseWhen` no longer compiles, so no call keeps its old meaning silently. Rename it and invert each condition: drop a `Game.Condition.not(...)` the old call needed, and add one where it had none. A list `pauseWhen([a, b])` (paused while `a` or `b` failed) becomes `pauseWhile([Game.Condition.not(a), Game.Condition.not(b)])`.
  
  ```diff
   const frozen = Game.Condition.inState(HitStop, "Frozen")
  -Game.Schedule.pauseWhen([Game.Condition.not(frozen)], Move, ApplyHits)
  +Game.Schedule.pauseWhile([frozen], Move, ApplyHits)
  -Game.System("Game/Read", { events, pauseWhen: [ready] }, run)
  +Game.System("Game/Read", { events, pauseWhile: [Game.Condition.not(ready)] }, run)
  ```
  
  Debug output follows the name: `SystemDescription.pauseWhen` is `pauseWhile`, the `stream-loss-unread` lint says `under pauseWhile`, and a `system.skipped` event with `held: true` carries the `pauseWhile` condition that held.
- 0f4a5fe: `queries.x.rows()` reads every entity of a query into plain values: each row is `{ id, values }`, with one field per slot of the query's `selection` (`undefined` for an optional slot whose entity lacks the component), in `each()` order and with the query's filters applied. The values stay readable after the run, so a view layer, an inspector's result, a memoized helper, or a test can keep them, where a kept `queries.x.data` throws.
  
  ```ts
  const BuildingView = Game.Inspector("Town/BuildingView", { queries: { buildings: BuildingRead } }, ({ queries }) =>
    queries.buildings.rows())
  
  for (const { id, values } of runtime.inspect(BuildingView)) panel.show(id, values.tile, values.site?.progress)
  ```
  
  `QueryValues<Q>` and `QueryRow<S, Q>` (from `@typeonce/ritmo/Query`) type them. A row carries the entity's `id`, not the entity, so it cannot be read through `data` later: resolve it with `queries.x.get(id)` to act on the entity again. `rows()` reads every slot of every entity and makes an object per row (about 50 ns per entity with two slots in the new `query/rows-10k` bench case, and about 110 ns with five, against about 20 ns for five slots read through `each()` and `data`), so systems keep reading `data`.
  
  A game that wrote its own rows helper can replace it:
  
  ```diff
  -type Row<Q> = { readonly entity: QueryEntity<typeof Game.schema, Q>; readonly data: { readonly [K in keyof QueryData<Q>]: ReturnType<QueryData<Q>[K]["get"]> } }
  -const rowsOf = (query) => query.each().map((entity) => ({ entity, data: /* every slot's get(entity), with casts */ }))
  -const buildings = rowsOf(queries.buildings)
  +const buildings = queries.buildings.rows() // ReadonlyArray<QueryRow<GameSchema, typeof BuildingRead>>
  ```
- 791517f: `runtime.rewind` is traced: `debug.observe` and `debug.observeHost` deliver a `Debug.RewindEvent` (`{ type: "rewind", frame, tick, toTick, ok }`, ticks being change ticks), so tools can tell a rollback's ticks run again from new ones. `observeHost`'s `tick.start` carries the change tick it starts at (`tick`): a rewind undid the ticks that started at or after its `toTick`.
  
  **Breaking for host listeners that narrow by elimination.** `Debug.HostEvent` gained a member with no `schedules`, so a listener that rules out `send` and `failure.ignored` and then reads `event.schedules` no longer compiles. Handle the rewind first:
  
  ```diff
   runtime.debug.observeHost((event) => {
     if (event.type === "send" || event.type === "failure.ignored") return
  +  if (event.type === "rewind") return
     if (!event.schedules.includes(simulate)) return
  ```
  
  A `switch` over `Debug.TraceEvent` that checks it is exhaustive needs a `case "rewind"`.
- 4fc0728: **Breaking: `Schema.bind` takes the game's root, always.** Without a root, a game was branded by its schema type, which is covariant: a game and a game whose schema is a superset were interchangeable, so a system, schedule, query, or entity id of one compiled in the other, and a system that spawned and queried `Velocity` ran inside a runtime with no `Velocity`. Declare the root with `Schema.defineRoot` and pass it last:
  
  ```diff
  -const Game = Schema.bind(Schema.fragment({ components: { Position } }))
  +const Root = Schema.defineRoot("Game")
  +const Game = Schema.bind(Schema.fragment({ components: { Position } }), Root)
  ```
  
  ```diff
  -const Game = Schema.bind(Core, Combat)
  +const Root = Schema.defineRoot("Game")
  +const Game = Schema.bind(Core, Combat, Root)
  ```
  
  This replaces 0.7's `Schema.merge` fix: `Schema.bind(A, B)` is now `Schema.bind(A, B, Root)`. A call without a root fails with `Schema.bind takes the game's root last: const Root = Schema.defineRoot('Game'), then Schema.bind(...fragments, Root)`. Values of games with different roots do not mix: the error names both, `Type 'RootToken<"Editor">' is not assignable to type 'RootToken<"Game">'`.
  
  The root's name is its identity: two `defineRoot("Game")` calls, in one module or in two, make the same type, and games bound under them mix as one game would. Declare one root per game, under a name no other game in the program uses, and import that constant where descriptors name it (`Entity.Handle<typeof Root>`).
  
  Types a game spelled with the schema in the root's place name the root instead:
  
  ```diff
  -type Id = Entity.EntityId<typeof Game.schema, typeof Game.schema>
  +type Id = Entity.EntityId<typeof Game.schema, typeof Root>
  ```
  
  The same goes for `Command.SpawnedId`, `Schema.Schema.BoundSchedule`, `Schema.Schema.BoundStateMachine`, `EntityScope.EntityScope`, and the other types that take a root. `Schema.Schema.Game<S, Root>` no longer defaults `Root` to `S`. `Entity.isHandle` takes the root, not the schema:
  
  ```diff
  -const isHandle = Entity.isHandle(Game.schema)
  +const isHandle = Entity.isHandle(Root)
  ```
- d2970e8: A load leaves nothing of the world it replaced, and a save holds the work still queued, so the same save gives the same world in every runtime that loads it (every peer of a netcode match).
  
  Breaking:
  
  - `runtime.restore(save)` gives every transient resource, and every resource and machine the save does not hold, the value the runtime was made with (`Game.Runtime.make({ resources, machines })`). Each used to keep its live value, so a load kept state of the replaced world: two peers that resync kept their own transient value and desynced again, and a player in `Over` who loaded a save from before that machine existed stayed in `Over`. A transient resource a capture system fills each tick (`InputCapture.system`) is filled again by its next run, so input needs nothing. The trap is a transient resource a system fills late in a step and another reads early in the next: in the first step after a load it reads the starting value (a town's stock read 0, so the first building after a load failed for lack of planks). `ritmo-devtools lint` notes it as `read-before-write` (info). Fill it in a system at the start of the schedule, or set it again after a successful `restore`; give a resource the game added after its saves were written its value with a `Snapshot.migration`.
  
  - `runtime.restore(save)` publishes nothing about the world it replaced. It used to report every entity of that world as despawned and each of its components as removed, so a system reading `readDespawned()` or `readRemoved(X)` saw entities that were never in the save, and saw them on one peer and not the other (seat 0 sets its world up before the first save). Now every system and inspector that read removed or despawned records, events, transition events, or relation failures before the load finds none from before it, and its next read reports `lagged()`; a reader whose first run comes after the load is not lagged. Restored entities still show as added. A system that mirrors entities (a node or a cache per entity) rebuilds from queries when its read is lagged:
  
    ```ts
    if (despawned.entities.lagged()) rebuildFrom(queries.alive.each())
    ```
  
  - `runtime.snapshot()` and `runtime.checksum()` fail with `{ _tag: "QueuedCommands", count }` while a command waits for a marker: a command is a function, which no save can hold, so the loaded world ran differently from the one that wrote it. End the schedule the save follows with its marker:
  
    ```diff
    -const update = Game.Schedule(Input, Move, Spawn)
    +const update = Game.Schedule(Input, Move, Spawn, Game.Schedule.applyDeferred())
    ```
  
  - `Snapshot.WorldSnapshot` has a `nextStates` field: the next states queued for the following `applyStateTransitions`, by machine name (`{ state, ifChanged, from? }`, a `Snapshot.NextStateSnapshot`). `snapshot()` writes it, `checksum()` covers it, and `restore` validates it (`InvalidNextState`, or `InactiveSubState` for a queued sub-state whose parent is elsewhere) and queues it again, so the next marker applies it as in the runtime that wrote the save. A save written before has none and loads with nothing queued, so `Snapshot.version` stays 3. Code that builds a `WorldSnapshot` by hand (a test fixture, a migration that returns a new object) adds the field:
  
    ```diff
    -const save: Snapshot.WorldSnapshot = { version: 3, gameVersion: 0, nextEntity: 1, entities: [], relations: {}, resources: {}, machines: {}, scopes: {} }
    +const save: Snapshot.WorldSnapshot = { version: 3, gameVersion: 0, nextEntity: 1, entities: [], relations: {}, resources: {}, machines: {}, nextStates: {}, scopes: {} }
    ```
  
    Every save now has the field, `{}` when nothing is queued. A world with nothing queued keeps the checksum it had, so replays recorded before still verify, but code that compares saves or fingerprints them itself sees the new field: record those fixtures again. `Snapshot.SnapshotError` adds `QueuedCommands` and `UnencodableNextState`, and `Snapshot.RestoreError` adds `InvalidNextState`: an exhaustive `switch` on either adds the cases.
  
  Fixed: `runtime.checksum()` hashes what a JSON save writes. An object key whose value is `undefined` is skipped and `undefined` in an array hashes as `null`, so a world read back from its JSON save has the checksum of the world that wrote it; a schema with optional fields that accepted `{ a: 1, b: undefined }` made a peer that joined from a save report a desync against the host forever.
  
  The `ritmo` skill's state playbook lists both breaking changes for an upgrade.
- 08c0c91: A system body that returns failures of different shapes now compiles, and the system fails with their union. Only failures TypeScript could merge into one type compiled before (two string literals); a string in one branch and an object in another, or two objects with different fields, did not:
  
  ```ts
  Game.System("Game/Buy", spec, ({ resources }) => {
    if (resources.gold.get() < 5) return Result.failure("NotEnoughGold" as const)
    if (resources.stock.get() === 0) return Result.failure({ _tag: "OutOfStock" as const })
  })
  // fails with "NotEnoughGold" | { _tag: "OutOfStock" }, and so does runtime.tryTick for its schedule
  ```
  
  `System.SystemBody`'s second type parameter is now the body's whole return type, not its failure type; `System.BodyFailure<R>` gives the failure type of a return type, and `System.SystemReturnFix` is the message a body that returns a value or a promise names. Game code passes neither, so nothing in it changes.
- 78683e7: Two changes to how `applyStateTransitions(...)` runs transition schedules:
  
  - **A request queued after `cancelPending()` in a transition schedule takes the cancelled one's place at this marker.** A system in one machine's `onEnter`/`onExit`/`onTransition` that cancelled another machine's request, queued before the marker, and then queued a new one, had the cancelled request commit anyway and the new one wait for the next marker. Now the first request queued after the cancel (`set`, `setIfChanged`, or `transition`) commits at this marker and the cancelled one never does, when the marker has not reached that machine yet:
  
    ```ts
    // Flow's onEnter system, while Music -> Quiet is queued for this marker
    nextMachines.music.cancelPending()
    nextMachines.music.set({ _tag: "Off" }) // now: Off at this marker, never Quiet (was: Quiet now, Off at the next marker)
    ```
  
    A `set` without the cancel keeps the old rule (the queued value commits now, the new one at the next marker), and so does any request for a machine the marker already applied. Game code that worked around this by ticking a second marker can drop it.
  
  - **A failing `onEnter` schedule no longer skips the others.** When one enter schedule of a state returned a failure, the other enter schedules of that state, and those of the sub-states that start existing with it, never ran, on that tick or any later one. Each enter schedule now runs in its usual order whatever the ones before it returned; the tick still returns the first failure, the transition is still committed, and it is still traced as `enterFailed`. Exit and `onTransition` schedules keep their rule: a failure there undoes the exit phase and queues the transition again.

### Patch Changes

- 5a16a40: The `Checkpoint` module doc names the one case where a reader outside the rewound schedule sees a component as `added` again (it saw the component, did not run while a later tick removed it, and a rewind brought it back), and what a host does about it: key what it creates per entity by entity id.
- 148ec5f: A held checkpoint keeps only the events, removals, and despawns a rewind can bring back: those published before the newest held checkpoint was taken. A game that took one checkpoint and kept it (a level retry, an undo) kept every event batch and removal record published after it: about 160 MB after 2,000 ticks of one 10,000-number event, now about 0.5 MB. No API change.
- 4df0496: `lookup.descendants(target, relation, { order: "breadth" })` (and a query's `descendants`) overflowed the stack below a parent with more than about 125,000 children; it now lists them.
- dfe3432: A debug runtime freezes what it is handed about twice as fast. The freeze walks arrays by index and objects by their enumerable keys and own symbols, and no longer calls `Reflect.ownKeys` on every value: in a top-down shooter's crowd scene a debug step went from 0.40 ms to 0.25 ms (0.18 ms without `debug`), and in a stress scene of 2000 projectiles from 13.5 ms to 7.5 ms. What is frozen is unchanged for plain data; an own non-enumerable property is no longer walked.
  
  The docs say what `debug` costs: it freezes every value written to the world, with or without a listener. The `BrowserHostClock` example attaches the handle in development only (`import.meta.env.DEV ? { hostClock } : undefined`), and `Debug.Option` notes that the clock times trace events only, so a headless runtime shared by tests and long bot runs takes `debug` as a choice.
- 5f9fe33: The docs show how to name a game's schema type, so type errors print `QueryEntity<GameSchema, ...>` instead of every component, resource, and event the game declares. In a game of 64 components an error used to start with `SchemaDefinition<{ readonly Position: Descriptor<...>; ... 62 more ...` and was cut off before it reached the query. `SETUP.md` (step 4) and `Schema.bind` show the pattern; a game that already binds works unchanged, and type-checking takes the same time:
  
  ```ts
  const schema = Schema.fragment({ components: { Position, Velocity } }) // or Schema.bind(Core, Combat, Root).schema
  type SchemaOf = typeof schema
  export interface GameSchema extends SchemaOf {}
  const named: GameSchema = schema
  export const Game = Schema.bind(named, Root)
  ```
  
  A helper that takes a query's entities and its `data` is typed with the existing `QueryIteration<GameSchema, typeof Walls>` (from `@typeonce/ritmo/System`) and passed `queries.walls`, as the `QueryEntity` and `QueryIteration` docs now say, instead of a hand-written `{ each(): ...; data: ... }` type.
  
  The 0.21.0 entry now says it replaces 0.17's optional-slot fix, so a game upgrading from 0.16 rewrites `data.x.present` straight to `data.x.has(entity)`.
- 1b83e0c: The `ritmo` skill's netcode playbook says that a reloaded page ends the match (every peer ends with `Disconnected` `reason: "restarted"`, so `onFailure` offers a new match), that a HUD draws who everyone waits for from `status().waiting`, and that the rollback check looks for rollbacks on the peer ahead (the one behind may always have the input in time).
- 917001b: The `ritmo` skill has a performance playbook (`playbooks/performance.md`, listed in `SKILL.md`): measure ticks on a real host clock without `debug`, name the system with `session.report()` on the same clock (a test clock makes every timing 0), fix the usual causes, and compare the same number before and after.
  
  `SETUP.md` starts with what a game needs: Node 22.19 or newer for the commands the setup and the skills run, and TypeScript 5.9 or newer with `strict` on and `noErrorTruncation` off.
  
  The spatial grid reference says where the grid lives in a schedule that rewinds, where `local` does not compile: in the system's body, made each run.
- 4df0496: `Random` handles its edge cases, and every value a game drew before is drawn the same (replays and saves are unchanged):
  
  - `integer(min, maxExclusive)` with a span wider than 2**32 returned only some integers (`integer(0, 2 ** 40)` gave only even numbers): such a span now takes two draws (now and then more) and every integer in it is equally likely. A span up to 2**32 still takes one draw and gives the same sequence. A span past `Number.MAX_SAFE_INTEGER` throws (`Random.integer needs a span of at most Number.MAX_SAFE_INTEGER`), as bad bounds already did.
  - `range(min, max)` returned `Infinity` when `max - min` overflowed (`range(-1e308, 1e308)`); it now stays in range.
  - `weighted` returned `undefined` when the usable weights added up past the largest number; it now throws (`Random.weighted needs usable weights that add up to a finite total`).
- 02b8683: `runtime.rewind` gives readers what a runtime that never rewound gives them:
  
  - A system of the rewound schedule whose first run came after the checkpoint (one in an `onEnter`/`onExit` schedule, or after a failing system) is back to never having run. It used to stay registered with its positions at zero, so it held every event, removal, and despawn published after the checkpoint and read them all on its next run, where a runtime that never rewound had dropped them. The frames ticked after a rewind also keep what the frames after the checkpoint kept the first time, so a reader's first run sees the same events either way.
  - A system or inspector outside the schedule (a HUD, render sync) sees every resource the rewind put back as changed: `changedResource(...).changed()` was `false` for a value it had already drawn and the rewind undid.
  - An entity the rewind took away and the ticks after it brought back (the same id) no longer matches `Game.Query.added(X)` a second time for a reader outside the schedule that had seen `X` on it: it matches `changed(X)`, as the `Checkpoint` module doc says. A component that reader never saw on that id is still `added`. A render system creating a node on `added` created two before.
  
  No code changes.
- 207e611: Six runtime fixes:
  
  - **`runtime.restore` loads a large save.** A save of about 125,000 entities or more threw `RangeError: Maximum call stack size exceeded`, after the world had already been emptied and every checkpoint released, although `snapshot()` of the same world succeeded. It now restores, and a failed restore again changes nothing.
  - **Storage no longer grows with every id ever given out.** Ids are never reused, so each 256 ids a component was ever stored on kept a small page for good: about 18 MB after 3 million spawned and despawned entities with 4 components, with 1,000 alive throughout. A page whose entities are all gone now leaves its store. Nothing changes for game code.
  - **A debug runtime catches a kept entity whose id is used again.** After a `restore`, or a rewind followed by a spawn, an entity kept from an earlier run (in a closure or `local`) could read and write the new entity that got its id. On a runtime made with `debug`, it now throws `... was used for an entity that was despawned`, like any despawned entity. Runtimes without `debug` are unchanged. The fix is the one the error names: keep `entity.id` and resolve it with `queries.x.get(id)` in each run.
  - **`runtime.tick` and `runtime.tryTick` throw when called while either is running.** A `tick` inside a system run by `tryTick` ran, and its commit cleared the outer system's rollback, so when the outer system then failed, its writes stayed. Both now throw `runtime.tick cannot run inside another tick` (or `runtime.tryTick ...`), from a system, a service, or a trace or host listener; so does `debug.beginFrame`, and `FrameCursor.next()` called while a step is running. Run the second schedule after the first returns: `runtime.tick(first); runtime.tick(second)`.
  - **`nextMachines.x.cancelPending()` (named `reset()` before this release) from a transition schedule cancels a request queued before the marker.** When an `onEnter`, `onExit`, or `onTransition` system cancelled a machine's request, and that request was queued before the current `applyStateTransitions(...)` and not applied yet, the request was applied anyway, while `getPending()` already reported `undefined`. It is now dropped. A `set` from a transition schedule still waits for the next marker, as before.
  - **`FixedLoop`: `reset()` and `stop()` called from `update` apply to the frame in progress.** A `reset()` from `update` (after a level load) rendered the frame with `alpha: -1` and cost the next frame a step; it now ends the frame's stepping with `alpha` 0. A `stop()` from `update` let the frame's remaining catch-up updates and its `render` run; now nothing more runs.
- c99b968: `SETUP.md` step 4 declares the root it binds the game under (`const Root = Schema.defineRoot("Game")`), so the snippet compiles as written.
- 04d2a9d: Two messages name the fix. A `[Descriptor, value]` tuple built outside the call (returned by a helper, pushed into an array) widened to an array and failed with `` `${string} is not a component of this game's schema` ``, though the component is in it; it now fails with `this entry widened to an array: write the [Descriptor, value] tuple in the call, add `as const` where it is built, or annotate it Command.Entry<typeof Descriptor>`. And `set` on an entity state declared with `transitions` names `data.x.setRaw(entity, raw)` for data from outside the simulation (a test, a level file), next to `transition`.
  
  The `ritmo` skill's upgrade playbook lists what 0.23 changes without a compile error: `RenderSync` nodes made again on each new renderable value, a transient resource read before its writer after a load, `Clock.duration`'s half step, `FlowField` and `Collide2` moves, Ctrl/Cmd keys and non-standard gamepads, and the debug check of kept entities.

## 0.22.0

### Patch Changes

- 82a11f4: The `ritmo-pixel-art` skill covers the new `ritmo-tools pixel` commands: when to bake a building, vehicle, or prop from a 3D model with `pixel bake` (and when to draw a sprite source instead), how to make and check a normal map with `pixel normals` for a game that lights its sprites, and how to read `pixel notes` now that a sheet's animations and their maps are reviewed apart (`parts`, `about: "map"`, `goneParts`).

## 0.21.0

### Minor Changes

- 50597a8: **Breaking (debug runtimes only): a runtime made with `debug` freezes every value it is handed, so mutating one afterwards throws where it mutates.** Values were stored by reference: an object passed to `Game.Command.spawn`, `commands.insert`, a cell's `set`/`update`, a resource write, `emit`, `runtime.send`, a next-state `set`, or `Game.Runtime.make` stayed connected to the code that made it. Mutating it later changed the world with no write, so `changed` readers missed it, and a `rewind` brought back the mutated value instead of the checkpointed one. A debug runtime now deep-freezes each value as it is queued or written, and the mutation throws a `TypeError`. Typed arrays are skipped, `Map` and `Set` contents stay writable, and runtimes without `debug` behave as before.
  
  If your game's tests or devtools sessions now throw, build a new value instead of mutating the one you handed over:
  
  ```diff
  -const body = { x: 1, trail: [] }
  -commands.spawn(Game.Command.spawn([Body, body]))
  -body.x += 1
  +commands.spawn(Game.Command.spawn([Body, { x: 1, trail: [] }]))
  +// later, in a system
  +data.body.update((body) => ({ ...body, x: body.x + 1 }))
  ```
  
  `Runtime.tick` now points to `FixedLoop.start` for ticking at a fixed rate from a frame loop. The `ritmo` skill now treats a variable a system closes over like a module variable: host input reaches systems through a resource, a sent event, or an input source service.
- d1d864d: **Breaking: the packages require Node 22 or newer (Node 20 reached end of life on 2026-04-30).** `engines.node` is `>=22` for `@typeonce/ritmo`, `-browser`, `-render`, `-pixi`, `-math`, and `-netcode`; `>=22.12` for `@typeonce/oxlint-plugin-ritmo` (oxlint's own floor); `>=22.15` for `@typeonce/ritmo-devtools` (unchanged); and `>=22.19` for `@typeonce/ritmo-tools` (what `@effect/platform-node` needs). On Node 20, upgrade Node: `nvm install 22` (or 24), or `"node": ">=22"` in your CI's setup step.
- 87466e9: **Breaking: a query's `each()` returns entities, and values are read through `queries.x.data`. Matches, their `data` cells, and `entity.proof` are gone.** Iterating no longer keeps an object per entity and query, so loops over many entities run up to 3x faster, a game-shaped frame about 2x faster, and memory no longer grows with each query.
  
  ```diff
  -for (const { data } of queries.movers.each()) {
  -  const velocity = data.velocity.get()
  -  data.position.update((position) => ({ x: position.x + velocity.x, y: position.y + velocity.y }))
  -}
  +const { data } = queries.movers
  +for (const entity of queries.movers.each()) {
  +  const velocity = data.velocity.get(entity)
  +  data.position.update(entity, (position) => ({ x: position.x + velocity.x, y: position.y + velocity.y }))
  +}
  ```
  
  Every slot method takes the entity first. The fix for each old form:
  
  | Before | After |
  |---|---|
  | `match.data.x.get()` | `data.x.get(entity)` |
  | `data.x.set(value)`, `update(f)` | `data.x.set(entity, value)`, `update(entity, f)` |
  | `data.x.setRaw(raw)`, `updateRaw(f)` | `data.x.setRaw(entity, raw)`, `updateRaw(entity, f)` |
  | `data.state.transition({ from, to })` | `data.state.transition(entity, { from, to })` |
  | `data.state.update({ state, data })` | `data.state.update(entity, { state, data })` |
  | `data.sprite?.get()` | `data.sprite.get(entity)`, `undefined` when it lacks the component |
  | `data.note !== undefined` | `data.note.has(entity)` |
  | `commands.despawn(match.entity)` | `commands.despawn(entity)` |
  | `match.entity.id` | `entity.id` |
  | `found.value.data.x.get()` after `queries.q.get(id)` | `queries.q.data.x.get(found.value)` |
  | `QueryMatch<S, Q>` | `QueryEntity<S, Q>`, with `QueryData<Q>` for the slots |
  | `Query.Cells<Q>` | `QueryData<Q>` |
  | `WriteCellForDescriptor<D>` | `WriteSlotOf<D>` |
  | `match.entity.proof.position` | `data.position.get(entity)` |
  
  `single()`, `singleOptional()`, `get`, `getHandle`, `children`, and `descendants` return entities too. `ReadCell` and `WriteCell` remain for resources.
  
  This replaces 0.17's optional-slot fix: `data.x?.get()` is now `data.x.get(entity)` and `data.x !== undefined` is now `data.x.has(entity)`. Coming from 0.16, rewrite `data.x.present` and `data.x.value()` straight to these.
  
  `Entity.EntityRef` now takes `<S, Root, Proves, Lacks, Relates>`. `Entity.EntityMut`, `Entity.ref`, and `Entity.mut` are removed: only a query produces an entity.
  
  The type checks are the same or stricter: a read slot has no `set`, a slot rejects an id or an entity whose query does not prove its component, and entities carry their proofs to `commands`.
  
  **Kept values changed.** `queries.x.data` kept past its run throws, as a kept match did. A kept entity no longer throws by itself: it keeps naming its entity, reading its current value, and throws once the entity no longer holds the component. It never reads another entity, since ids are never reused, but it does not re-check the query, so an entity that left through `without` stays readable. To follow an entity across runs and re-check the query, keep `entity.id` and resolve it with `queries.x.get(id)`, as before.
  
  `RenderSync` callbacks are unchanged: `context.data.x.get()` still works. Lint messages name the new forms.

### Patch Changes

- 15e5aa9: `ritmo-tools fx`: judge effects at native size, and see when an approved effect has changed. Ideas from [PVFX Foundry](https://nerijs.itch.io/pvfx-foundry).
  
  - **1× zoom** on the review page, to judge whether an effect reads at its native size.
  - **Approval keeps what the person saw.** Approving an effect saves the draft in use, its fps, and a hash of each frame's final colors. When any of them later differ, `fx notes` and `fx render` list `changedSinceApproved` (`"frames 3-5 look different"`), and the page shows it with **Approve it as it is now**. The status stays approved: only the person changes it. A palette edit counts as a change. A review saved before this has no hashes, and reports nothing until the effect is approved again.
  - The `ritmo-fx` skill adds a craft rule (each material dies its own way), the native-size question for the person, what to do with `changedSinceApproved`, and PVFX Foundry's Strict tier as a reference to look at.
  - The example `explosion` draft `a` now sits on the floor, with thrown debris, embers, dust, and smoke that comes apart in clumps.
  
  Breaking: `fx render` writes sprite sheets in rows of up to 8 frames, not one row, so a long effect stays within a device's texture limit. A game that reads each frame's rectangle from the JSON (`frames["hit 0"].frame`, as Pixi and Phaser do) needs no change. Replace code that computes a frame's place as `x = frame * width` with `x = (frame % 8) * width` and `y = Math.floor(frame / 8) * height`.
- 6b7df96: `ritmo-tools music` and `sound`: review all of a game's music on one page, and see when something approved has changed.
  
  - **`music review` takes songs, audio files, and folders**, and shows them all on a list with each one's status, filtered by what is left to do. A folder is searched for `*.song.json` and audio files, leaving out what the tool wrote beside a song (its render, its stems, its hum). What the person has not saved yet is written before another piece opens.
  - **Plain audio files can be reviewed** (`.wav`, `.flac`, `.mp3`, `.ogg`, `.m4a`): play, loop, hear the loop point, read the length, loudness, and peak, approve or ask for changes, and comment on a stretch of time. Their reviews live in one `music.review.json` beside the game's `package.json`, not beside the files, since those often sit in a folder that ships with the game.
  - **Approval keeps what the person heard**, in `music` and `sound` as it already did in `fx`. When an approved song, sound, or file later differs, `music notes`, `music render`, `sound notes`, and `sound render` list `changedSinceApproved`, and the page shows it with **Approve it as it is now**. The status stays approved: only the person changes it. An edit to words alone (an `about`, a track's name) is no change. A review from before this keeps its approval, with nothing to compare against until it is approved again.
  - The music page checks a song in a worker, so a long song no longer holds the page for seconds when it opens, and going back to a song is instant.
  
  Breaking: `music notes` now prints `{ summary, music: [...] }` for any paths, one entry per piece, with `file`, `kind`, and `review` beside what it printed before. Replace `.status`, `.note`, `.comments`, `.edits`, and `.next` with `.music[0].status` and so on. `music review` prints `music` (the list of what it found) in place of `song` and `review`.
- f30c9c6: `ritmo-tools pixel`: hold a frame, see an animation as a still, and check a tile's edges. Ideas from [Pixelorama](https://github.com/Orama-Interactive/Pixelorama).
  
  - **Holds.** `pixel sheet --animations "attack=5,6x3,7,8"` shows frame 6 for 3 beats, a beat being one frame at `--fps`. The JSON's `duration`, the GIF, the recipe (`sheet.frames[i].beats`), and the page's player all follow it, the page sets it on the chosen frame, and the report lists each frame's time in `durations`.
  - **Onion pictures.** `pixel sheet` writes `<name>.<animation>.onion.png`: a panel per step of playback, each frame over the one before in red and the one after in blue, so an agent that cannot watch an animation can see a jump, a drift, or a change of size.
  - **Tile seams.** `pixel lint tile.png --tile both` (or `x`, `y`) warns of a `seam` when a tile's edges do not meet, and `pixel preview tile.png --tile both` writes it repeated.
  - The `ritmo-pixel-art` skill says when to use each, and that a game plays each frame for its `duration`.
  
  Breaking: the sprite sheet JSON of `pixel sheet` and `fx render` no longer has `meta.fps`, since one rate would lose a frame's hold. Replace `meta.fps[name]` with each frame's time, `frames["<name> 0"].duration`, in milliseconds. With Pixi, give `AnimatedSprite` `{ texture, time }` objects built from those durations.
- d989c0b: `ritmo-tools pixel`: review all of a game's pixel art with a person on one page, and read back what they said.
  
  - **`pixel review <paths...>`** serves a local page (port 5193) with every PNG and text sprite under the folders named, by folder, each with its status. A person looks at each asset at whole-number zooms, opening as large as fits with 1× a key away, over a dark, light, checkerboard, or custom backdrop, plays sheets by animation with their durations, sees a tile repeated, lines the whole set up at one scale on a grid by size (picking several to compare or approve at once), approves or asks for changes, and drags over the art to pin a comment to an area of pixels on one frame. Each asset's lint against its nearest `pixel.config.json` shows beside it. What the tools write beside the art (previews, project PNGs, onion pictures, scaled copies, frame folders) is left out, and a fix shows as one row with what it was made from.
  - **`pixel notes <paths...>`** prints a `summary` of what is left, then each asset's status, note, open comments (numbered, with their area and frame), how many are resolved, its lint, and `next`, changes asked first. **`pixel resolve <asset> <numbers...> --reply "..."`** marks comments done; the open page shows them with the reply.
  - **Approval keeps the pixels the person saw**: a hash of each frame as decoded, and its duration. A re-export that looks the same is no change, and neither is a color hidden under a transparent pixel. When an approved asset later looks different or plays at other timings, `pixel notes` and the page say which frames under `changedSinceApproved`, and the page offers **Approve it as it is now**.
  - The review lives in one `pixel.review.json` beside the game's `package.json`, keyed by path, out of the folder that ships.
  - `review`, `notes`, and `resolve` exit 0 or 2 only.
  - `pixel lint` no longer runs out of memory on a picture of thousands of colors (a smooth app icon took gigabytes comparing every pair): past 512 colors it says the picture is not pixel art yet instead. On the review page and in `pixel notes`, a sheet frame with nothing drawn in it is an `empty-frame` error.
  
  The `ritmo-pixel-art` skill says when to open the review and how to act on it, and that approving on the page does not replace looking at the art in the game at display size.
- 027634b: **The `ritmo-prototype` skill prototypes where the fun lives.** It used to start from a verb or the smallest goal, with one exception for story. Now it names five cases. For a verb, build the verb and its feedback. For goals, build the smallest goal. For a story, characters, or a mystery, write a small slice by hand; paper or text is fine when it is faster. For a place to explore, hand-build a small map with a landmark you can see before you can reach it and something off the obvious path. For a mood, bring in the look and sound early. Before this, a game about wandering and discovery got a one-screen loop as its prototype, which tests none of what makes it fun.

## 0.20.0

### Minor Changes

- b5f78e7: `ritmo-tools fx`: pixel art effects as code. Each effect in a bank (`game.fx.json`) has a few drafts, each a small JavaScript module that draws one frame at a time with the palette's color names (`fx.px`, `fx.line`, `fx.disc`, `fx.ring`, `fx.ramp`, `fx.random()` from the draft's seed), and params the person can tune. Circles are drawn as pixel artists draw them: no doubles, even steps, and `fx.ring` takes a width with no pinholes.

  `fx check` runs every draft and lists what an agent cannot see by reading code, with the frames and pixels where: errors (a module that does not load or throws, nothing drawn, randomness not from the seed, colors outside the project's `pixel.config.json` palette or over its `maxColors`) and warnings (cut off at the canvas edge, a one-shot that starts late or does not end empty, a loop that jumps, blinking, lone-pixel noise, jaggies, doubles, pinholes, flicker, and an effect too faint on one of the game's backgrounds, listed in the bank's `backdrops`). A draft's `accept` records a warning judged deliberate, with why. `fx look` writes a contact sheet of every frame for the agent to look at, with the person's comments or a rule's spots ringed. `fx review` opens a local page where a person watches the drafts side by side, slowed down or frame by frame, picks one, tunes it, and clicks a pixel to pin a comment to it; `fx notes` reads it all back. `fx resolve` marks comments done with a reply the person sees. `fx render` writes the chosen draft as a sprite sheet PNG with its JSON (Pixi, Phaser, Aseprite; each frame's anchor from the draft's `anchor`, and `meta.loop`) and a GIF. The page also runs on the website with an example bank: https://ritmo.typeonce.dev/tools/fx/.

  `@typeonce/ritmo` ships a new skill, `skills/ritmo-fx`, with the pixel art craft the checks measure. Link it next to the others:

  ```sh
  ln -s ../../node_modules/@typeonce/ritmo/skills/ritmo-fx .agents/skills/ritmo-fx
  ```

- b101512: **A skill for the first minute: `skills/ritmo-onboarding`.** When strangers are about to play a game (a playtest, a jam, a release), the agent reads it next to the `ritmo` skill. It says what teaches a game: the rule on screen in action before anything is asked, something at stake that the rule changes from the first seconds (a first contact that costs nothing, a second that is real), the rule told once in the game's own pieces at the player's pace and then the controls taught by doing, one thing per stretch of play, a lesson for what contradicts what a player of the genre expects, a lesson that cannot be passed by chance, a few words where the eyes are and never the only channel, a failure that names the rule, and the controls shown being done (a hand for a gesture, the key or button) with every input the game accepts given a result under the rule. It turns the strangers you watched into the game's checks: a bot per way of skipping the lesson (doing nothing, the obvious thing at full force, one input repeated, the input you did not mean) that must never clear a lesson or win what follows it, the rule's promise as a fuzzed invariant, and a playtest as a replay. After a playtest you tell the agent what the stranger did, not what they said; when rounds keep failing the same way it changes the lesson or the rule instead of the hints. `SETUP.md` step 2 links it; the `ritmo` skill points to it.

  `ritmo-devtools lint` notes `ritmo-onboarding` as well when the project does not link it (`note  skill-not-linked  ritmo-onboarding`), without changing the exit code, so a project set up before this release sees it until it adds the link.

- 72f2c40: **A skill for finishing a game: `skills/ritmo-polish`.** When a game is past its prototype and the user asks to polish it, make it feel better or more finished, add juice, or review its feedback, transitions, or UI, the agent reads it next to the `ritmo` skill. It says what polish is (every effect that changes what the player perceives without changing the simulation, so the headless tests and replays pass with the effects on or off), how to work (list what the game already has, walk the player's path, rank the gaps from the core verb out, let the human pick, one round at a time, never claim a touch feels good), and the principles that decide whether a touch reads right: every input gets an answer on the channel where the eyes are; the biggest answer goes to the rarest moment, scaled and capped; sound, visual and vibration for one event land on the same tick; motion says what it means; nothing reads as something else; each mode has its own language; the moments between play (death to retry at once, the results as the reward); never make the player wait for what they can skip; UI that holds still; shake, flash and vibration as the player's choice; and sound by the same rules. `SETUP.md` step 2 links it; the `ritmo` skill points to it.

  `ritmo-devtools lint` notes `ritmo-polish` as well when the project does not link it (`note  skill-not-linked  ritmo-polish`), without changing the exit code, so a project set up before this release sees it until it adds the link.

### Patch Changes

- 7b0dcd2: `ritmo-tools fx`: ramps, recolor, palette editing, a stand-in sprite, draft comparison, and reach across seeds.

  - A bank's `ramps` name fades through its palette (`"fire": ["white", "yellow", "orange", "red"]`), and drafts draw with them by name: `fx.ramp("fire", v)`. A draft's `recolor` draws one ramp with another's colors (`{"fire": "frost"}`), so a blue fire is the same file with one line in the bank; the review page's Tune section picks it too. A ramp the bank does not have is an error.
  - A bank's `standIn` is a PNG of one of the game's sprites with the pixel at its feet (`{"file": "art/hero.png", "anchor": [10, 45]}`). The page and `fx look` draw it behind every effect, so its size reads against a body. It stands on the effect's anchor, moved by the effect's `standIn` offset (`[0, 24]` for a hit's target), or not at all with `false`. `fx look --alone` and the page's Background section leave it out.
  - `fx look --compare` writes one picture of every draft of an effect, a row each, the same moments in each column, to weigh the drafts against each other.
  - `fx check` also runs each draft with seeds 2, 3, and 7, and warns (`clipped-seed`) when the draft's own seed keeps it inside the canvas only by luck.
  - The review page's Palette section lets the person change the bank's colors (picked from the project's `pixel.config.json` palette when it has one) and its ramps (steps picked, reordered, added, removed; new ramps), for every effect at once. `fx notes` lists the palette and ramps as they are now.
  - New shapes: `fx.oval` and `fx.ovalRing` (ellipses with clean steps, for pools and shock rings flat on the floor), `fx.sparkle` (a star glint), and `fx.streak` (a moving spark's trail along a ramp).

  The `ritmo-fx` skill adds the bank's stand-in and ramps to its loop, `--compare` before showing drafts, open-source effects to read for choreography, phases with a white hero frame, and a table of what you see and the usual fix.

- 7853fea: `ritmo-pixel-art` skill: the principles that make a game's pixel art read as one game, before the tool. One grid (the game's size in art pixels from the smallest detail, one pixel size, fitting the screen by a whole number, fractions kept in the simulation and rounded at the draw, text on the grid or on one layer), readability (what the player must notice is read first, gameplay signals in levels, silhouettes), one style (the characters set the rules, one palette of hue-shifted ramps, tiles that hide the grid unless the grid is the game, the pixel craft, one light), motion, and judging (in the game at display size on the target screen, references as named qualities, exceptions as written decisions). The `ritmo-tools pixel` part is unchanged under "The tool", and the `ritmo` skill's `ui-and-render` playbook points at the grid principles for camera, scaling, parallax, and text.

## 0.19.1

## 0.19.0

### Minor Changes

- 832169a: `ritmo-tools music`: game music as JSON songs (a tempo, a key, bars, and tracks of notes, each track one of sixteen synthesized instruments: piano, electric piano, acoustic and distorted guitar, bass guitar and a reese bass, strings, flute, marimba, bells, a pad, a supersaw lead, two chiptune voices, and a clean and a punchy drum kit; `"compressor": true` squeezes a rock or electronic song louder and punchier). `music listen <song> <audio.wav>` hears a hum, a whistle, a tapped beat, or a recording and writes its tempo, key, and melody into the song as its reference, for the agent to build the song around; a voice that sits off pitch the whole way is heard in tune. `music check` measures the song and lists what usually sounds wrong (clipping, notes outside the key or an instrument's range, a buried track, a melody that wandered from the reference); `music render` writes a seamless looping WAV, a MIDI file, and with `--stems` each track alone. `music review <song>` opens a local page where a person plays the song, records a hum from the microphone, edits notes on a grid, swaps instruments, and comments on bars; `music notes` gives the agent the comments and a list of the person's edits.

  `@typeonce/ritmo` ships a new skill, `skills/ritmo-music`. Link it next to the others:

  ```sh
  ln -s ../../node_modules/@typeonce/ritmo/skills/ritmo-music .agents/skills/ritmo-music
  ```

- 818ad0b: `ritmo-tools sound`: game sounds as JSON recipes. Agents write sounds into one bank file, check them (`sound check`: length, loudness, clipping, a late start, a click at the end, much louder or quieter than their kind), make takes nudged one way (`sound vary --toward heavier`), and write WAV files (`sound render`). `sound review <bank>` opens a local page where a person listens, picks among takes, tunes with sliders, and approves or notes each sound; `sound notes` gives the agent the person's answers.

  `@typeonce/ritmo` ships a new skill, `skills/ritmo-sounds`. Link it next to the others:

  ```sh
  ln -s ../../node_modules/@typeonce/ritmo/skills/ritmo-sounds .agents/skills/ritmo-sounds
  ```

### Patch Changes

- 6e69a51: `ritmo-tools pixel`: project PNGs. A project PNG is the source picture with its recipe stored inside (one uncompressed `iTXt` chunk, keyword `ritmo-pixel-recipe`; the pixels are untouched), so one file reopens a whole session. The web page exports one (Export → **Project PNG**, for pictures and animation sheets) and restores every setting when it opens one. `pixel fix --project` writes `<name>.project.png`, and `check`, `fix`, `sheet`, and `preview` run the recipe a project PNG holds (a `--recipe` file wins over it; the report says `"storedRecipe": true`). A project PNG is not a game asset: `exiftool -all=` or `oxipng --strip safe` turns it back into the plain picture.

  Grid detection finds cells that a screenshot or resize stretched a few percent on one axis, instead of falling back to a fraction of the cell (a sprite came out 25×68 instead of 28×32).

  The `ritmo-pixel-art` skill says when to hand a person a project PNG, and how to spot and strip one.

- 612c30a: `ritmo-tools pixel`: several animations on one sheet. Each row of frames is one animation by default (`animation-1`, ... in reading order; where two blocks sit side by side, a row across both is split where they meet). The page's **Animations** panel chooses which are exported (**In**/**Out**), plays, renames, and sets each one's speed and loop, and **Split here** (between two frames of the chosen animation) and **Join with** regroup them. Each animation gets its own canvas. The sheet PNG holds every exported animation, each from a new row; its JSON names each one under `animations` and `frameTags`, frames are named `<animation> 0`, ..., and `meta.fps` is a map from animation to frames per second. `pixel sheet` writes a GIF per animation (`<name>.<animation>.gif`) and frames under `.frames/<animation>/`, lists the animations in its report (`animation.animations`), and takes `--animations "walk=1-4;explode=5-14"` and `--only walk,explode`.

  Breaking, for recipes and code reading the sheet: `sheet.fps` and `sheet.loop` moved onto each animation (`sheet.animations[i].fps`, `.loop`). A recipe without `animations` still reads, as one animation of every frame at its `fps` and `loop`. The report's `animation.fps` and `animation.loop` are now per animation in `animation.animations`, and `output` is the size of the sheet written.

  The `ritmo-pixel-art` skill says how to name and pick animations with `--animations` and `--only`.

- 1a36354: Rollback sessions no longer end with `CheckpointLost` (`Released` for `"window"`) while every wrong guess is within `maxRollback`, when the runtime keeps no more checkpoints than that. A rollback rewinds to the checkpoint of its tick, which the runtime keeps, and the session then took a second checkpoint for the same tick: each rollback spent one slot of the window for nothing, so with several seats correcting guesses inside one window it covered fewer than `maxRollback` ticks (4 seats, `maxRollback: 12`, `checkpoints: 12`: lost at frame 25). The session now reuses the checkpoint it rewound to, as `RollbackOptions.maxRollback` already says: the runtime must keep at least `maxRollback` checkpoints.

  If you drive `runtime.checkpoint` and `runtime.rewind` yourself, do the same: a rewind keeps the checkpoint it went to, so take no new one for that tick when it runs again (the `Checkpoint` module's example shows it).

## 0.18.0

### Minor Changes

- 8322cd7: New package `@typeonce/ritmo-tools`: the `ritmo-tools` command, asset tools for agents. `ritmo-tools pixel` is the pixel fixer: it checks, fixes, and makes pixel art, and fixes animation sheets from image generators (`ritmo-tools pixel sheet`) onto one grid and palette, lined up, as a sprite sheet with its JSON (Pixi, Phaser, Aseprite) and a GIF. Run it with `npx @typeonce/ritmo-tools pixel <command>`, or add it as a dev dependency.

  `@typeonce/ritmo` ships a new skill, `skills/ritmo-pixel-art`, telling agents which `ritmo-tools pixel` command to run for each case. Link it next to the others:

  ```sh
  ln -s ../../node_modules/@typeonce/ritmo/skills/ritmo-pixel-art .agents/skills/ritmo-pixel-art
  ```

## 0.17.0

### Minor Changes

- 39aeaf4: **Breaking: an optional query slot is the read cell, or `undefined` when the entity does not hold the component.** `Game.Query.optional(X)`, `Game.Query.optionalRelation(R)`, and `Game.Query.optionalRelated(R)` (and `select` slots of `RenderSync.system`) gave a slot that was always an object, so `if (data.hero !== undefined)` compiled and was always true, and there were two ways to read it (`present` then `get()`, or `value()`). The slot is now `ReadCell<T> | undefined`: reading it without a check does not compile (`'data.sprite' is possibly 'undefined'`). `present`, `value()`, and the `OptionalReadCell`, `PresentOptionalReadCell`, and `AbsentOptionalReadCell` types are removed. A component whose own value can be `undefined` stays unambiguous: an `undefined` slot means absent, and `get()` returning `undefined` means present.

  ```diff
  - burning: data.burning.present
  + burning: data.burning !== undefined
  - const parent = !data.parent.present ? undefined : data.parent.get()
  + const parent = data.parent?.get()
  - const stride = data.stride.value()
  + const stride = data.stride?.get()
  - if (data.sprite.present) draw(data.sprite.get())
  + if (data.sprite !== undefined) draw(data.sprite.get())
  - QueryTypes.OptionalReadCell<T>
  + QueryTypes.ReadCell<T> | undefined
  ```

  To match only entities that hold a component ("is this the player?"), list it in the query's `with: [Player]` filter instead of an optional slot.

  `@typeonce/oxlint-plugin-ritmo` removes `ritmo/use-cell-value`: with one way to read an optional slot there is nothing to steer between. Delete `"ritmo/use-cell-value"` from `.oxlintrc.json`: oxlint stops with `Rule 'use-cell-value' not found in plugin 'ritmo'` while the config names it.

- db0804a: **A second skill for prototypes: `skills/ritmo-prototype`.** Ask the game's agent to prototype a mechanic, and it puts a playable toy in front of you every round instead of building the full verification for a game that may not survive the first playtest. You are the playtester: the agent checks only that the build compiles and the page loads, and ends each round with what changed and what to look for; you give the verdict in your own words. The game keeps Ritmo's shape (systems that read intents, a simulation separate from drawing) and every tuned number as named variants you switch with a key, so two feels compare in one play and the prototype can graduate without a rewrite. A bug you report that the code does not explain is shrunk with `Fuzz.run`.

  A `PROTOTYPE.md` at the game root turns the mode on. It holds the question the prototype answers and one line per round with your verdict. The skill gives principles for finding the fun rather than a script, so each prototype takes the shape its game needs. The `ritmo` skill routes to the prototype skill while that file exists, and `playbooks/graduate.md` turns the prototype into the game: schemas for saved state, tests, invariants and fuzzing, the setup's checks, and then the file is deleted.

  Existing projects link the new skill next to the `ritmo` one, as `SETUP.md` step 2 now shows:

  ```sh
  ln -s ../../node_modules/@typeonce/ritmo/skills/ritmo-prototype .agents/skills/ritmo-prototype
  ```

  `ritmo-devtools lint` notes each shipped skill the project does not link, so a project set up before this release sees `note  skill-not-linked  ritmo-prototype` until it adds the link. The note names its skill (`note  skill-not-linked  ritmo`), and never changes the exit code.

  `SETUP.md` step 1 installs only `@typeonce/ritmo` and `@typeonce/ritmo-devtools`; step 3 installs `@typeonce/oxlint-plugin-ritmo` and `oxlint` with the lint setup, so a prototype installs the lint when it graduates. Nothing changes for a project that already has them. The `@typeonce/ritmo-devtools` README now says which optional peer each feature needs: none for `Session`, `Fuzz`, `Replay` and `ritmo-devtools lint`.

  The `BrowserTickSource` module header now shows the smallest whole game in one file (controls, a component, a system, schedules, an `Inspector`, `Runtime.make`, and the `FixedLoop` page), compiled with the other examples. The prototype skill starts from it instead of a list of modules to read.

  `ritmo-devtools lint` no longer notes `skill-copied` for a skill link that resolves to the project's own `node_modules/@typeonce/ritmo`, so a project depending on a local checkout (`link:`) passes. `Game.System.readEvent` has an example of reading events with `all()`.

### Patch Changes

- 15c55ac: Less garbage every frame, with no API change. A system run that queues no commands and writes no resource or machine now allocates nothing; before, it allocated about 400 bytes, because V8 allocates a new table on every `Map`/`Set` `clear()`, even of an empty one. A schedule of 100 small systems runs about 2.5× faster, and the top-down example game makes about 27% less garbage per frame. A frame that requests no state transition skips sorting the empty queue. `Keyboard`, `Gamepad`, and `Pointer` snapshots share one idle state object for every action not in use, as `Controls` already did.
- 9346953: The `@typeonce/oxlint-plugin-ritmo` README lists built-in oxlint rules that pair well with Ritmo, each with the Ritmo mistake it catches: a `Result` checked with `if` instead of `.ok`, a switch over a closed set that misses a new member, an asset load or upload that is never awaited, `[object Object]` in HUD text, and oxlint's default `correctness` rules. The type-aware ones need `oxlint-tsgolint` and `oxlint --type-aware`.

  The packages' sources pass these rules: unnecessary type assertions and default type arguments are gone, unused imports are removed, and switches over closed sets name every member. The published types are the same types, written without their default arguments.

- 3d1f862: `Scalar.spring(current, target, { frequencyHz, dampingRatio }, dt)` moves a damped spring toward a target: a value with momentum that overshoots and wobbles back, for squash and stretch, a wobble, or a pop. Its state is a `Scalar.Spring` record (`{ value, velocity }`) that passes straight back in. The motion is computed exactly, so it is the same at any step rate and a long frame cannot make it blow up. A vector springs one axis at a time.

  `Collide2.moveCircle` and `MoveResult.blocked` now say that `blocked` does not tell which wall was touched or whether the circle stands on one, with an example of a grounded check that probes with `sweepCircle`.

  The `ritmo` skill's rendering playbook now says that a part that is not an entity (a procedural limb, a trail) is render state, and that cosmetic randomness uses its own `Random.make` stream, never the world's random resource.

## 0.16.1

## 0.16.0

### Minor Changes

- 9b0379e: **Breaking: runtime-only helpers leave the public surface.** The relation error constructors `Relation.missingEntityError`, `missingRelationError`, `missingTargetEntityError`, `selfRelationNotAllowedError`, `hierarchyCycleError`, `missingChildEntityError`, `duplicateChildError`, `childNotRelatedToParentError`, `childSetMismatchError`, and `mutationFailure` are internal: only the runtime reports relation failures. `Runtime.ValidateSchedules` and `Runtime.AnyRequirements` are removed. A game reads relation failures as values and narrows on `_tag`; the failure types (`Relation.Relation.MissingEntityError`, ...) stay exported:

  ```diff
  - const failure = Relation.missingEntityError(id)
  + if (result.error._tag === "MissingEntity") { /* result.error.entityId */ }
  ```

  Every exported type helper of `@typeonce/ritmo` now has JSDoc.

### Patch Changes

- be9af72: `ritmo/no-float-timers` says what to do with a timer that must stop while the world clock runs (hit-stop, a menu over gameplay): measure it against a second clock that holds, `Clock.resource` advanced by `Clock.system(Game, { name, resource, hold })`, so its deadlines wait with it. Only time scaled by a fraction is a real float, kept with a disable comment that gives the reason. The README and the `Clock.system` JSDoc show the pattern.
- 9b0379e: **Every JSDoc `@example` now compiles against the current API.** Examples are type-checked in CI as a game would import them, so they no longer cite exports that do not exist or call them with the wrong arguments. What changed in meaning:

  - `Game.Runtime.make(...)` with a constructed resource (a `Clock.resource`, a `Descriptor.ConstructedResource`) returns a `Result` that may fail: the examples check `ok` instead of reading `.value`.
  - A captured input resource is typed from its source: `Descriptor.TransientResource<InputCapture.SnapshotOf<typeof KeyboardInput>>()`, not `Keyboard.Snapshot<...>`.
  - `Netcode.seats(...)` returns a `Result`: check it instead of `.value!`.
  - `Lint.Target<typeof Game.schema, typeof Root>` takes the schema root second.
  - `NodeRegistry.make` infers the node type from `attach`'s parameter, with no explicit generic.

- 9290521: Docs from upgrading two games across several versions:

  - The skill's state-and-upgrades playbook lists the breaks that still compile, per version, and `SETUP.md` says a new lint rule is off until `.oxlintrc.json` lists it.
  - The 0.13 `Decode` entry has a table from each `Decode` codec to Zod and Effect; handle schemas use `z.unknown().refine(Entity.isHandle(...))`, not `z.custom`.
  - The `Snapshot.version` JSDoc says how to rewrite a format 2 save; `WorldSnapshot.relations` says targets are sorted by id while each target's sources keep their order.
  - `ritmo-devtools lint`'s `uncovered-simulation-module` message names the usual cause: a host module imported at the top of the lint entry instead of inside `lintTarget`. The README shows a debug script reusing `lintTarget`.
  - The `Replay` docs and the 0.15 changelog say how to keep a playtester's save button without the monitor: `recorder.save(reason)` from a key handler.
  - `Touch.Layout` shows how to draw a layout with no `null` zones, and `Pointer.Actions` says to build test doubles with `Pointer.scripted`.
  - The `use-ops-for-math` example uses `Angle.wrap` for a signed turn, and the spatial-grid reference defines its `made` helper.

- 9290521: A replay saved to disk verifies when the world holds `-0`. `runtime.checksum()` hashed `-0` apart from `0`, but JSON writes `-0` as `0`, so every replay read back from a file failed `Verify.acrossEngines` and `ritmo-devtools verify` ("DIVERGED at tick N") while the same replay verified in memory. `checksum()` now hashes `-0` as `0`, as a save writes it. Replays recorded before this fix with `-0` in the world still hold the old hashes: record them again.

  `Desync.compare` and every devtools printout write `-0` with its sign, so a `-0` / `0` difference no longer reads `0 -> 0`.

- 1b55d21: The skill is a front door: `SKILL.md` says where the docs are, routes each change to its playbook, and holds the principles (new: "Prove it headless"). Each playbook states its goal, the principles that apply, the steps whose order matters, and the check that proves the change; steps that only listed APIs now point to the JSDoc or README that documents them.

  Reference material moved to `skills/ritmo/references/`, loaded from the playbook step that needs it:

  - `references/schemas.md`: one schema library, guards and brands per library (was the skill's "Validating and saving values" and "Branded values").
  - `references/zod.md` and `references/effect.md`: the codec helpers (were `playbooks/zod.md` and `playbooks/effect.md`).
  - `references/third-party.md`: what `ritmo-devtools scan` cannot see (was the skill's "Third-party code").
  - `references/spatial-grid.ts`, with a note in `references/spatial-grid.md`: the broad phase to copy (was `playbooks/spatial-grid.md`). A game that copied the old module needs no change: the code is the same.

## 0.15.0

### Minor Changes

- 3a195b7: **Cooldowns and timers are deadlines: the step they end on, exact through saves and rollback.** A timer counted down by `dt` drifts by a rounded float every tick, and the float it saves means nothing once the fixed step changes. `Clock.Deadline<Hz>` is the absolute step a duration ends on, a plain number branded with the clock's rate:

  ```ts
  // ready: Clock.Deadline<60> | null, its schema narrowing with Clock.isDeadline(step)
  const Weapon = Descriptor.ConstructedComponent(
    z.object({ ready: z.unknown().refine(Clock.isDeadline(step)).nullable() })
  )("Game/Weapon");

  const time = resources.time.get();
  const { ready } = data.weapon.get();
  if (ready === null || Clock.reached(time, ready)) {
    fire();
    data.weapon.set({ ready: Clock.deadline(time, Clock.duration(step, 0.5)) });
  }
  ```

  - `Clock.deadline(time, duration)`, `Clock.reached(time, deadline)`, and `Clock.remaining(time, deadline)` (whole steps left, for a readout). A deadline of a 60 Hz clock does not compile against a 30 Hz `Time`, and a raw number is not a deadline.
  - `Clock.isDeadline(step)` is the guard for a game's schema, like `Entity.isHandle`: any whole number of steps, 0 or more.
  - New lint rule `ritmo/no-float-timers` for simulation files: reports `timer -= dt`, `cooldown - time.dt`, and the like, and names `Clock.deadline` / `Clock.reached`. `position.x += velocity.x * dt` is integration and is not reported. Turn it on in the simulation override of `.oxlintrc.json`: `"ritmo/no-float-timers": "error"`.

- d01a735: **Zod schemas work with Ritmo: the schema back to the saved form is under `"~encode"`, not `encode`.** Zod (from 4.1) gives every schema an `encode()` method, which Ritmo read as its encode schema: `Descriptor.ConstructedComponent(z.object(...))` did not compile, and with a cast `runtime.snapshot()` threw `Cannot read properties of undefined (reading 'validate')`. The key now starts with `~`, like Standard Schema's own `~standard`, so no library's methods collide with it. A Zod, Valibot, or ArkType schema of plain data passes as it is; Ritmo's tests now save and load a schema of each, and of Effect, through JSON.

  - **Breaking: a codec carries its encode schema as `"~encode"`.** The Effect helper from the skill's `references/effect.md` (or a hand-written codec) renames the key:

    ```diff
     return {
       "~standard": Schema.toStandardSchemaV1(json)["~standard"],
    -  encode: Schema.toStandardSchemaV1(Schema.flip(json))
    +  "~encode": Schema.toStandardSchemaV1(Schema.flip(json))
     }
    ```

    A transforming schema without it fails with `give it a ~encode schema back to the saved form`.

  - **Values that transform** (a `Date`, a `Map`) save through a `"~encode"` from any library. Zod's comes from the new `references/zod.md` helper, built on Zod's own `safeEncode`: `Descriptor.ConstructedComponent(codec(z.codec(z.iso.datetime(), z.date(), { decode, encode })))`. With Valibot, ArkType, or any other Standard Schema library, write the reverse schema by hand:

    ```ts
    const Born = Descriptor.ConstructedComponent({
      "~standard": v.pipe(
        v.string(),
        v.isoTimestamp(),
        v.transform((text) => new Date(text))
      )["~standard"],
      "~encode": v.pipe(
        v.date(),
        v.transform((date) => date.toISOString())
      ),
    })("Game/Born");
    ```

  - **Handles and deadlines inside a game's schema** are built from their guards with a schema that narrows to the guard's type: `z.unknown().refine(Entity.isHandle(Root))` in Zod, `v.pipe(v.unknown(), v.guard(...))` in Valibot, `type("unknown").narrow(...)` in ArkType, `Schema.declare(...)` in Effect. The docs said `z.custom(guard)`, which types the value as `unknown`.

- 45458dc: **A stream of the relation edges a target's despawn dropped.** When the target of a `Descriptor.Relation` despawns, the runtime removes every edge to it. A system now reads those edges once, with the same rules as `readRelationFailures`: each reader sees what was dropped since its own previous run, a reader gated by `when` drops what was published meanwhile, one under `pauseWhen` reads it later, a reader that fell behind by more than `Runtime.streamCapacity` records sees `lagged() === true`, and checkpoints rewind it.

  ```ts
  const DropTargets = Game.System(
    "Game/DropTargets",
    {
      droppedRelations: { lost: Game.System.readDroppedRelations(Targeting) },
      commands: Game.System.commands(Game.System.inserts(Idle)),
    },
    ({ droppedRelations, commands }) => {
      for (const { source } of droppedRelations.lost.all())
        commands.insert(source, [Idle, {}]);
    }
  );
  ```

  - Records are `Relation.Relation.Dropped`: `{ relation, source, target }` as entity ids. Only a target's despawn records an edge: `commands.unrelate`, relating the source elsewhere, and the source's own despawn record nothing. A `Descriptor.Hierarchy` records nothing, since its children despawn with their parent.
  - Inspectors can read `droppedRelations` too.
  - Debug traces carry a `relationDropped` effect on the despawn that dropped the edge, and devtools journals it as `Game/Targeting from e7 to e12 dropped: e12 despawned`. `describe()` lists a system's `droppedRelations` (`reads dropped relations: ...` in devtools), and `streams()` reports the `droppedRelation` streams.
  - **Breaking for code that switches over debug types:** `Debug.Effect` has a new `relationDropped` kind, `Debug.StreamStatus["kind"]` and `Debug.MissedRead["kind"]` have a new `droppedRelation` kind, and `Debug.SystemDescription` has a new `droppedRelations` field. Add the case to an exhaustive `switch`, and the field to a hand-built `SystemDescription`.

- c75daff: **Breaking: `Ops` and `Random` moved from `@typeonce/ritmo-math` into `@typeonce/ritmo`.** Determinism belongs to the runtime: every simulation needs same-bits math and a seeded generator, with or without the 2D helpers. The modules are unchanged; only the import path moves, and `@typeonce/ritmo-math` no longer exports them. The `Ops` header now states that its list is closed: the 22 functions engines may approximate and `**`; everything else on `Math` is already exact. `@typeonce/ritmo-devtools` and `@typeonce/ritmo-netcode` no longer depend on `@typeonce/ritmo-math`.

  ```diff
  - import { Ops, Random } from "@typeonce/ritmo-math"
  + import { Ops, Random } from "@typeonce/ritmo"
  - import * as Random from "@typeonce/ritmo-math/Random"
  + import * as Random from "@typeonce/ritmo/Random"
  - import * as Ops from "@typeonce/ritmo-math/Ops"
  + import * as Ops from "@typeonce/ritmo/Ops"
  ```

  `oxlint --fix` with `ritmo/use-ops-for-math` adds the new import where a `Math` call is rewritten; other imports need the path changed by hand.

- b77b17d: **A library that keeps its own world (Rapier, Box2D) can run inside a rewound schedule: `Checkpoint.rewindable`.** `runtime.checkpoint(simulate)` refused any service that is not a `snapshot()` source or plain data, since a rewind would call it again for every tick run again. A rewindable service gives a typed `save` and `restore`: every checkpoint keeps its `save` output (freed when the checkpoint is released), and `runtime.rewind` restores it and makes the result `current`.

  ```ts
  const physics = Checkpoint.rewindable(world, {
    save: (world) => world.takeSnapshot(),
    restore: (bytes) => {
      const restored = RAPIER.World.restoreSnapshot(bytes);
      return restored === undefined
        ? Result.failure({ _tag: "CorruptSnapshot" as const })
        : Result.success(restored);
    },
  });
  const Physics = Descriptor.Service<typeof physics>()("Game/Physics");
  // Systems read `services.physics.current` each run; `runtime.checkpoint(simulate)` compiles.
  ```

  - Cost: one `save` per checkpoint for each rewindable service the runtime was given, one `restore` per rewind. A runtime without one pays nothing.
  - A failing `restore` fails the rewind with the new `RewindError` member `RestoreFailed { service, error }`, changing nothing. `runtime.rewind` types it by each service's name and `restore` error; a runtime without rewindable services never returns it. `RewindError` takes the failures as a parameter (`RewindError<never>` for none); bare `RewindError` covers every runtime. Netcode reports it as `CheckpointLost`.
  - Not in saves or checksums: `runtime.snapshot()` does not include a rewindable service, `runtime.restore(save)` (and a netcode resync) leaves it as it is, and `runtime.checksum()` does not cover it. Mirror what gameplay reads from the library into components.

  **Breaking (types only):** bare `Checkpoint.RewindError` (and so `Netcode.CheckpointLost["error"]`) now includes `RestoreFailed`. An exhaustive `switch` on its `_tag` adds the case; one over `runtime.rewind(...)`'s own result needs nothing for a runtime without rewindable services:

  ```diff
    switch (error._tag) {
      case "OtherRuntime": ...
      case "Released": ...
  +   case "RestoreFailed": console.error(error.service, error.error); break
    }
  ```

- c20f20b: **Descriptor metadata: a field's unit, range, and hint next to its schema.** Every component and resource constructor (`Component`, `ConstructedComponent`, `TransientComponent`, `Resource`, `ConstructedResource`, `TransientResource`) takes an optional `meta` option keyed by the value's top-level fields. Each field gets `unit?: string`, `range?: readonly [min, max]` (number fields only), and `hint?: string` (one sentence an agent reads).

  ```ts
  const Health = Descriptor.ConstructedComponent(z.object({ hp: z.number() }))(
    "Game/Health",
    {
      meta: {
        hp: {
          unit: "points",
          range: [0, 100],
          hint: "Hit points left; 0 despawns the entity.",
        },
      },
    }
  );
  const Tuning = Descriptor.Resource<{ speed: number }>()("Game/Tuning", {
    meta: { speed: { unit: "px/s", range: [0, 400] } },
  });
  ```

  - A key that is not a field of the value does not compile (`not a field of this value`, with the value's fields under `fields`); `range` on a non-number field does not compile (`` `range` is only for number fields``); a key other than `unit`, `range`, or `hint` does not compile. A malformed option from an unchecked caller throws, naming the descriptor.
  - Metadata never replaces validation: the schema still decides what is valid, and snapshots do not save it. It is checked once at the constructor, frozen, and listed by `runtime.debug.describe()` as `meta` on every `ComponentDescription` and `ResourceDescription` (`{}` when none).
  - Resource constructors now take an options argument (`ResourceOptions`); `ComponentOptions` gains `meta`. New types: `FieldMeta`, `MetaField`, `CheckedMeta`, `CheckedOptions`, `MetaInput`.
  - Devtools: `session.report()` raises an `out-of-range` warning for every write (system writes, resources, spawns, inserts) of a number outside its declared range: `e1 Game/Health.hp written as 120, declared range [0, 100] by Game/Heal at frame 42`. The scan runs only in debug sessions; production runtimes never read the metadata.
  - Devtools: `session.describe()` lists each field's metadata under its component or resource; `Format.fieldMeta(field, meta)` prints one field's line. The monitor's Entity tab shows units next to values and each field's unit, range, and hint in the value's tooltip.

- 01959dd: Step one frame a system at a time.

  - `session.step(name)` begins one frame of a named schedule and returns a `SteppedFrame`: `until(System)` runs the steps before that system and stops there, `next()` runs exactly one step (a system or a marker), `check()` asks the invariants mid-frame, and `finish()` runs the rest and returns the same `RunResult` as `run(name, { frames: 1 })`, with labels and invariants evaluated at the end of the frame. `until` takes the system value, and only a system the schedule runs as a step compiles. `journal`, `why`, and `dump` show the partial frame.
  - Core: `runtime.debug.beginFrame(schedule)` returns a `Debug.FrameCursor` (`next()`, `remaining()`) for the frame `tryTick(schedule)` would run, with the same commits, markers, reader cursors, and trace and host events. While a frame is open, `tick`, `tryTick`, `send`, `snapshot`, `checksum`, `restore`, `checkpoint`, `rewind`, and another `beginFrame` throw; `session.run` and `session.step` throw until `finish()`.
  - `Format.step` prints one schedule step.
  - `Session.Session` takes a third type parameter, the record of schedules, which `Session.make` infers.

### Patch Changes

- 637fa1f: **Adaptive input delay.** `inputDelay` is a fixed number of ticks, and the right value depends on a connection that changes during a match. Give `adaptiveDelay` instead and the session moves the delay within the bounds from the measured round trip:

  ```ts
  Netcode.rollback(runtime, { ...options, adaptiveDelay: { min: 1, max: 4 } });
  session.status().inputDelay; // the delay in use
  ```

  - The delay starts at `max` and moves to `ceil(roundTripMS / 2 / step ms)` for the slowest other seat (the smoothed round trip), clamped to the bounds, once that target held for 4 measurements in a row (one every 250 ms).
  - Each seat moves only its own delay. Every input message already names its tick, so a change needs no agreement and no protocol change; seats may run different delays. A rise leaves the ticks it skips idle (`seats.idle`); a fall drops the local input for as many frames (`Advanced.input` is `undefined`), so no tick gets two inputs.
  - Every peer must give the same `inputDelay`, or the same `adaptiveDelay.max`: after a save, that many ticks are idle for every seat.
  - Giving both `inputDelay` and `adaptiveDelay` does not compile (`give inputDelay or adaptiveDelay, not both`). Bounds that are not whole numbers with `0 <= min <= max` fail with `InvalidOptions` (`field: "adaptiveDelay"`).
  - `Status` gains `inputDelay` (the delay in use) and `delayChanges` (how many times it moved).
  - `MemoryNetworkLink` links gain `setLatency(ms)`, to change a peer's latency mid-match in tests.
  - The netcode playbook recommends `adaptiveDelay` for play over the internet.
  - **Breaking: `inputDelay` moved from `Netcode.Options` to the new `Netcode.Delay`.** Options passed inline to `rollback` and `lockstep` are unchanged. Where options are typed by hand, add the delay type:

    ```diff
    - const options: Netcode.Options<PlayerInput> = { seats, seat, links, hostClock, step, inputDelay: 3 }
    + const options: Netcode.Options<PlayerInput> & Netcode.Delay = { seats, seat, links, hostClock, step, inputDelay: 3 }
    ```

- 44e9b42: **Effects under rollback: `session.events(Event)` hands host code the simulation's events as confirmed, predicted, and withdrawn streams.** A rolled-back tick runs again and publishes its events again, so a sound played from an event played once per run, and every game de-duplicated events by confirmed tick by hand. A session now owns that: each `session.events(descriptor)` call is one host reader, pulled after the session advanced.

  ```ts
  const hits = session.events(Hit); // an event of the runtime's schema
  for (const { tick } of hits.withdrawn()) particles.cancel(tick); // a rollback undid this tick's hits
  for (const { tick, value } of hits.predicted())
    particles.burst(tick, value.at); // may still be undone
  for (const { value } of hits.confirmed()) sounds.play(value.kind); // exactly once per hit
  const lost = hits.lost(); // EventsLost when the reader fell more than Netcode.eventWindow ticks behind
  ```

  - `confirmed()` hands out each event once, when its tick can no longer run again (a lockstep session confirms every tick it runs). `predicted()` hands out events of ticks that may still be rolled back, stamped with the tick. A tick a rollback runs again keeps what was handed out when its events are the same (plain data, compared by value); otherwise `withdrawn()` names it and its new events are predicted again. A resync withdraws every predicted tick.
  - An event outside the runtime's schema does not compile. `Netcode.Session` takes the schema's events as a third type parameter (`never` by default): a session annotated as `Netcode.Session<Input, TickError>` reads none. Annotate it with the events to read, `Netcode.Session<Input, TickError, typeof Hit>`, or let `Netcode.rollback(...)` infer it.
  - New exports: `EventStreams`, `EventRecord`, `Withdrawn`, `EventsLost`, `eventWindow`.
  - Replaces acting on events once `status().confirmed` passed their tick: the `Checkpoint` docs and the netcode playbook now point to `session.events(...)`.

## 0.14.0

### Minor Changes

- 70d054e: **Rewind a runtime in memory, for rollback netcode and client prediction.** `runtime.checkpoint(simulate)` marks the world between ticks, and `runtime.rewind(checkpoint)` puts it back exactly: ticking `simulate` again gives the same results, bit for bit, as a runtime that never rewound (entity ids, values and their change ticks, relations, scopes, resources, machines, queued commands, unread events, and the read positions of `simulate`'s systems). See the `Checkpoint` module, and the skill's new `playbooks/netcode.md`.

  ```ts
  const history = new Map<number, Checkpoint.Checkpoint<typeof Root>>();
  history.set(tick, runtime.checkpoint(simulate));
  runtime.tick(simulate);

  // Real input for an earlier tick differs from the guess: go back and run again.
  const rewound = runtime.rewind(history.get(wrongTick)!);
  if (!rewound.ok) resync(rewound.error); // Released: older than the window
  ```

  - Taking a checkpoint copies only resources, machines, and queues; the first change to a page of values, an entity, a relation, or a scope after it keeps what it replaced. The runtime keeps the last `checkpoints` (a new option of `Game.Runtime.make`, `Checkpoint.defaultWindow` = 16 by default); an older one, one newer than a checkpoint rewound to, and every one taken before a `restore` fail with `Released`. A checkpoint of another runtime fails with `OtherRuntime`.
  - A schedule that would not rewind does not compile, and the error (`__fixCheckpoint__`) names the fix: a service that is neither an input source (`snapshot()`) nor plain data, a system with `local` state (in its state transitions too), or a schedule widened to a schedule type.
  - Systems and inspectors outside the rewound schedule, like renderers, see a rewind as ordinary changes. An entity the rewind took away and the ticks after it brought back under the same id is seen as changed, never as despawned and spawned again, so `RenderSync` keeps its node.
  - **`runtime.checksum()`**: a fingerprint of what `snapshot()` saves, as 16 hex digits, that does not depend on how the world was built (component order, object key order). Peers compare it to catch a desync; gated like `snapshot`, and returns a `Result`.
  - `Schedule.Source<Data>` and `Schedule.IsPlain<T>`: the input-source shape and the plain-data check that replays and checkpoints share. `Schedule.SystemsIn` is exported.

  **Devtools:**

  - **Breaking: `Replay.Source` and `Replay.IsPlain` moved to core**, as `Schedule.Source` and `Schedule.IsPlain`.

    ```diff
    -const Controls = Descriptor.Service<Replay.Source<Input>>()("Game/Controls")
    +import type * as Schedule from "@typeonce/ritmo/Schedule"
    +const Controls = Descriptor.Service<Schedule.Source<Input>>()("Game/Controls")
    ```

  - **Breaking: replay checkpoint hashes are `runtime.checksum()`.** Replays recorded with an earlier version report every checkpoint as diverged; record them again. A runtime passed to `Replay.recorder` or `Replay.session` needs `checksum`, which every runtime with `snapshot` has.

  **Lint:** `handle-tick-result` also reports a dropped `runtime.rewind(...)` result: a released checkpoint changes nothing, and the ticks meant to run again would run on top of the present.

- dbfbd9d: **New package: `@typeonce/ritmo-netcode`, online multiplayer.** A session per peer exchanges inputs over a `NetworkLink` and ticks the simulation with every seat's input: `Netcode.rollback` runs at once on guesses and rolls back with the runtime's checkpoints when real input contradicts one; `Netcode.lockstep` waits for every seat. Seat 0 starts the match and every resync from one save that every peer restores at the same tick; `session.rate` slows the peer that runs ahead; peers compare checksums of confirmed ticks, and a mismatch stops the session with `Desynced` until `resync()`.

  ```ts
  const seats = Netcode.seats(PlayerInput, { count: 2, idle })                       // the simulation's input source
  const session = Netcode.rollback(runtime, { simulate, seats: seats.value, seat, links: [WebSocketNetworkLink.make(socket)], hostClock, step })
  FixedLoop.start({ ..., rate: session.value.rate, update: session.value.update({ input: readInput, onHalted: report }) })
  ```

  - Transports: `WebSocketNetworkLink.make(socket)` (a relay; the browser's, Node's, Deno's, or Bun's WebSocket), `WebRtcNetworkLink.make(channel)` (between peers), `MemoryNetworkLink.make(...)` (seeded latency, jitter, and loss, for headless tests), or any `{ send, receive, status }`.
  - What does not compile: a rollback simulation that cannot be rewound, one whose requirements the runtime does not provide, and a runtime that cannot save. What fails at construction, as a typed `Result`: a seat out of range, seats another session took or the runtime does not provide, and a `maxRollback` beyond the checkpoints the runtime keeps.
  - The skill's `playbooks/netcode.md` now drives the package instead of a hand-written loop.

  **Core:**

  - `FixedLoop.start` takes `rate`, read once per frame, within `FixedLoop.rateRange` (0.9 to 1.1): how fast host time runs into the accumulator, for a networked session's pacing. A value outside the range stops the loop with an `InvalidRate` failure, a new member of `FixedLoop.Failure`.
  - **`runtime.restore` sets the next entity id to the save's**, where it used to keep the higher of the save's and the runtime's own. The same save restored in two runtimes now allocates the same ids afterwards, whatever each held before; peers of a networked game need it. A handle kept from before a restore may now name an entity spawned after it: drop handles across a restore, as their ids could already name restored entities.

  **Lint:** `keep-simulation-headless` reports `WebSocket`, `RTCPeerConnection`, and `RTCDataChannel` with their own message: online play runs the simulation under a netcode session, and remote input goes through `Netcode.seats`, never `runtime.send(...)`.

  **Devtools:** `Desync.compare(mine, theirs)` lists every difference between two saves of a tick, entities by id and values by path: the report for a `Desynced` session made with `keepSnapshots: true`.

- 8aa1e85: **Component values are stored per component, in pages of entity ids**, and a system's run keeps the old values of only the slots it writes. This is the storage layout unboxed numbers build on. Performance is about the same as before; queries, cells and snapshots keep their API.

  - **Breaking: `changed` means the value differs.** A write counts as a change only when the new value differs from the one before the system's run: a different number or string (`NaN` equals `NaN`), or a different object. Writing back the value you read, or an equal number, no longer counts. Inserting a component still counts as added and changed. The devtools journal records only these writes.

    ```diff
    -// re-set every frame to mark it changed
    -data.position.set(data.position.get())
    +// write a new value when it moves; keep writing back the same one when it does not
    +data.position.set({ x: position.x + velocity.x, y: position.y + velocity.y })
    ```

  - **Breaking: a query match is valid during the run that produced it.** Its cells throw when used later. This covers a match kept in `local` state, captured in a closure, or returned from an inspector: before, such a match kept reading the entity's current values, even after it left the query. Keep the id or a handle, and resolve it again.

    ```diff
    -local.target ??= queries.enemies.each()[0]
    -const at = local.target?.data.position.get()
    +local.target ??= queries.enemies.each()[0]?.entity.id
    +const found = local.target === undefined ? undefined : queries.enemies.get(local.target)
    +const at = found?.ok ? found.value.data.position.get() : undefined
    ```

  - **Breaking: `runtime.inspect(...)` throws while a schedule is running**, like `snapshot` and `restore`. Read the world from a system, or inspect between ticks.

### Patch Changes

- c3719a5: **Faster component writes and spawns, with the same semantics.** A write through a query cell now stamps its change tick as it happens, and committing a system run no longer replays its writes; a system still does not see its own writes in its `changed` filters, and a rolled-back run or transition phase still restores the values and their change ticks. An entity's storage is sized to the components it holds, not to every component in the schema. On the community ECS benchmark cases, iteration with writes is 1.3–1.8× faster and spawning and despawning 1.4× faster.
- adb4066: **An event the host sends with `runtime.send` reaches a reader that has not run yet.** A reader starts holding events on its first run, so until then a sent event was kept for only two `runtime.tick(...)` calls: a request sent before the first fixed step (a menu setting, a title card holding the clock) was dropped when the render schedule ticked first, with `lagged()` reporting nothing. A sent event now waits for the first reader of its stream to run, up to `Runtime.streamCapacity` entries, as the `runtime.send` docs promised. A game that placed its request handlers in `setup` too, only so they listen before the host sends, can keep them in `update` alone.

  - **Behaviour:** a run that sent an event before its reader first ran now delivers it. A recorded replay or fingerprint of such a run plays differently: re-record it with the upgrade.
  - Events systems emit are unchanged, and so is a second reader that first runs after the first reader read the event: it does not see it.

- 97e95fb: JSDoc: `QueryMatch` shows how to type a game helper that takes query matches (`QueryMatch<typeof Game.schema, typeof PlayerRead>`), and `each()` points to it. The `FixedLoop` module lists servers as a host and shows a server loop that wraps `setInterval` with `FixedLoop.source`, with no renderer.
- 343660e: **Numbers are stored unboxed.** A component value that is a number (a plain or branded number such as `Scalar.Finite`, a number literal union, an entity id) is kept in a typed array in its page. Reading one returns the number and writing one copies it in: nothing is allocated, and change detection and rollback compare plain numbers. Nothing to declare: the runtime stores each value by what it is, so a component whose value is sometimes a number (`number | { x: number }`) works too. Queries, cells, commands and snapshots keep their API. On the community ECS benchmark cases, iteration with number writes is about 1.4× faster than before, and reading object values through a query is about 25% faster.
- d24258e: **The `RuntimeServices` docs show how to pass services through a game's own function.** Bound it by `RuntimeServices`, not `RuntimeServices<any>`: every service set satisfies the bound, `const` keeps the exact one, and a missing service still fails at `tick`.

  ```ts
  export const makeRuntime = <const Services extends RuntimeServices>(
    services: Services
  ) => Game.Runtime.make({ services, resources: { Score: 0 } });
  ```

- cfe332a: **Skill and JSDoc: recognise flat mode records and same-run despawns.** The mechanic and state playbooks and the self-check name the symptoms of state that should be a machine: a system that returns early on a mode field (gate it with `Game.Condition.inState` in `when` on a `Game.StateMachine`), and a nullable or kind-only field next to a `kind` or `phase` field (split it into `Descriptor.EntityState` or `Game.StateMachine` states). `commands.despawn`'s JSDoc says the entity still matches this system's queries for the rest of its run, and to skip the ids it despawned with a local `Set`.

## 0.13.0

### Minor Changes

- 791b52a: **Each state of a `Descriptor.EntityState` carries its own fields, so a value can never pair a state with data from another one.**

  - **Breaking: `Descriptor.EntityState(name, states, options?)` takes a record of states**, each `{}` (no data) or one schema for all of its data. The value is a tagged union: `_tag` names the state, next to that state's fields. Snapshots and `setRaw` decode each state's data with its schema, and `_tag` is the only field Ritmo adds. The `transitions` graph is unchanged. Number states are gone: state names are the record's keys.

    ```diff
    -const Phase = Descriptor.EntityState("Game/Phase", ["ready", "windup"] as const, { transitions: { ready: ["windup"], windup: ["ready"] } })
    +const Phase = Descriptor.EntityState("Game/Phase", { ready: {}, windup: z.object({ frames: z.int() }) }, { transitions: { ready: ["windup"], windup: ["ready"] } })
    -Game.Command.spawn([Phase, "ready"])
    +Game.Command.spawn([Phase, { _tag: "ready" }])
    -if (data.phase.get() === "windup")
    +if (data.phase.get()._tag === "windup")
    ```

    A closed set of values with no moves between them (a team, a direction) is not an entity state: declare it with `Descriptor.ConstructedComponent(z.literal(["Down", "Up"]))("Game/Facing")`, with your schema library's literal schema.

  - **Breaking: the write cell moves with `transition({ from, to, data })`**, which takes all of `to`'s fields, so nothing carries over from `from`. A state without fields takes no `data`. With a union `from`, `to` must be a move every one of them allows.

    ```diff
    -data.phase.transition("ready", "windup")
    +data.phase.transition({ from: "ready", to: "windup", data: { frames: 12 } })
    ```

  - **`update({ state, data })`** changes the fields of the current state without leaving it: `data` maps the current value to the new fields, and a field the state does not have does not compile, spread or not. Like `transition`, it writes only while the entity is in `state`, and otherwise returns `EntityStateMismatch`. **Breaking:** it replaces the cell's `update(f)` and `updateRaw(f)`, which could write any state; `set(value)` and `setRaw(raw)` stay for resets. `EntityStateMismatchError`'s `expected` and `actual` are now state names.

  - **`Descriptor.EntityStateOf<typeof Contact, "air">`** is the value of one state (or, without the state, of the component), for game functions that take or return it. `EntityStateValue` is removed.

- b3d6502: **Each state of a `Game.StateMachine` carries its own fields, so a game-wide mode and the data only it has are one value: a dialogue with its pages, a game over with its winner.**

  - **Breaking: `Game.StateMachine(name, states, options?)` takes a record of states**, each `{}` (no data) or one schema for all of its data, the same way `Descriptor.EntityState` declares states. The value is a tagged union: `_tag` names the state, next to that state's fields. The array form and number states are gone.

    ```diff
    -const Flow = Game.StateMachine("Game/Flow", ["Menu", "Playing", "GameOver"])
    +const Flow = Game.StateMachine("Game/Flow", { Menu: {}, Playing: {}, GameOver: z.object({ winner: z.string() }) })
    -Game.Runtime.machine(Flow, "Menu")
    +Game.Runtime.machine(Flow, { _tag: "Menu" })
    -nextMachines.flow.set("GameOver")
    +nextMachines.flow.set({ _tag: "GameOver", winner: "Red" })
    -if (machines.flow.get() === "Playing")
    +if (machines.flow.is("Playing"))   // or machines.flow.get()._tag === "Playing"
    ```

    A machine kept next to a resource that must agree with it (`Mode` plus a `Dialogue` that is `null` while not talking) becomes one machine whose state holds the resource's data.

  - **Breaking: a queued move takes the target's full value.** `nextMachines.x.set(value)` and `setIfChanged(value)` take the state with all of its fields, and nothing carries over from the current state; the state and its fields commit together at `applyStateTransitions(...)`. `getPending()` returns the full value. `setIfChanged` skips only a value equal to the current one; the same state with other fields re-enters, like `set`.

  - **`Game.System.updateMachine(M)`**, declared in `machines`, reads the machine and changes the fields of its current state at once: `machines.x.update({ state, data })`, a compare-and-set like the entity-state `update` that returns `MachineStateMismatch` (and, for a sub-state without a value, `SubStateInactive`) instead of writing. A field the state does not have does not compile, spread or not. It never changes the state, runs no enter or exit schedules, and publishes no transition event; it is rolled back with a failed system or exit phase. The state name changes only at the commit; the current state's fields change immediately. Inspectors and `Condition.check` keep only `Game.System.machine(M)`, and a system declares one slot per machine.

    ```ts
    machines: {
      mode: Game.System.updateMachine(Mode);
    }
    machines.mode.update({
      state: "Talking",
      data: (talking) => ({ ...talking, typed: talking.typed + 1 }),
    });
    ```

  - **`Machine.StateOf<typeof Mode, "Talking">`** is the value of one state (or, without the state, of the machine), like `Descriptor.EntityStateOf`. Both build on the shared `Descriptor.StateFields`, `StateDefinitions`, `StateName`, and `StateValueOf`, which replace the `EntityState*` names of the same types.

  - **Unchanged, by state name:** `machines.x.is(state)`, `Game.Condition.inState(M, state)`, `stateChanged`, `onEnter` / `onExit` / `onTransition`, `despawnOnEnter` / `despawnOnExit`, and sub-states' `within: [Parent, state]`. Transition snapshots and events keep `from` and `to` as state names; read the entered state's fields with `machines.x.get()` (in `onExit`, it is still the state being left).

  - **Breaking: snapshots are format version 3.** A machine is saved as its tagged value and restored through its state codecs; `InvalidMachineState` carries the schema's issues (each `path` says which field), and `InactiveSubState.requires` is a state name. A version 2 save is rejected with `UnsupportedVersion`.

  - **Breaking, debug output:** `Debug.MachineDescription.current`, `MachineDump`, `NextStateWrite.value`, and `NextStateReplacement` values are machine values (`Machine.AnyValue`), and `TransitionEvent.from` / `to` are state names. `SystemEvent.machines` lists each `update` as a `Debug.MachineWrite`, and `SystemDescription.machines.updates` lists the machines a system updates. This fails only at run time: a test that compared `dump().machines["Game/Round"].current` to a state name now compares an object, so read `.current._tag` for the state name.

- 835f6ba: **Values are validated and saved through the game's own Standard Schemas. Ritmo ships no validators.** Any [Standard Schema](https://standardschema.dev) works (Zod, Valibot, ArkType, Effect through `Schema.toStandardSchemaV1`); a value that changes shape when saved takes a schema with an `encode` back to its saved form, `Descriptor.Codec<Type, Encoded>`.

  - **Breaking: `Decode` is removed.** Use the game's schema library. With Zod: `Decode.struct({ x: Decode.number })` becomes `z.object({ x: z.number() })`. With Effect, write the `codec` helper from the skill's `references/effect.md` once and pass every schema through it: `codec(Schema.Struct({ x: Schema.Finite }))`.

    ```diff
    -const Position = Descriptor.ConstructedComponent(Decode.struct({ x: Decode.number, y: Decode.number }))("Game/Position")
    +const Position = Descriptor.ConstructedComponent(z.object({ x: z.number(), y: z.number() }))("Game/Position")
    ```

    Each `Decode` codec and its replacement (Effect through the `codec` helper):

    | `Decode`               | Zod                                                 | Effect                                          |
    | ---------------------- | --------------------------------------------------- | ----------------------------------------------- |
    | `number` (finite)      | `z.number()`                                        | `Schema.Finite`                                 |
    | `integer`              | `z.int()`                                           | `Schema.Int`                                    |
    | `string`               | `z.string()`                                        | `Schema.String`                                 |
    | `boolean`              | `z.boolean()`                                       | `Schema.Boolean`                                |
    | `literal("a", "b")`    | `z.literal(["a", "b"])`                             | `Schema.Literals(["a", "b"])`                   |
    | `nullable(c)`          | `c.nullable()`                                      | `Schema.NullOr(c)`                              |
    | `array(c)`             | `z.array(c).readonly()`                             | `Schema.Array(c)`                               |
    | `struct({ ... })`      | `z.object({ ... })`                                 | `Schema.Struct({ ... })`                        |
    | `handle(Root, Intent)` | `z.unknown().refine(Entity.isHandle(Root, Intent))` | `Schema.declare(Entity.isHandle(Root, Intent))` |

  - **Breaking: `ConstructedComponent` and `ConstructedResource` take a schema**, not a `{ result }` constructor. `Descriptor.fromStandardSchema` is gone: pass the schema itself. Raw input (`setRaw`, `updateRaw`, `Game.Command.entryRaw`, raw values given to `Game.Runtime.make`) is in the schema's saved form. A schema whose value is not its saved form (a `Map`, an `Option`, a class) or whose saved form is not plain data does not compile, and the error says to give it an `encode`. Validation is synchronous: a schema that answers with a promise fails. Failures are `{ _tag: "SchemaIssues", issues }`, the library's own issues with their paths.

  - **Breaking: each state of `Descriptor.EntityState` and `Game.StateMachine` is `{}` or one object schema for all of its data**, instead of a record of field codecs. Ritmo adds only `_tag`. `set`, `update`, `get`, and `is` are unchanged.

    ```diff
    -Game.StateMachine("Game/Flow", { Menu: {}, GameOver: { winner: Decode.string } })
    +Game.StateMachine("Game/Flow", { Menu: {}, GameOver: z.object({ winner: z.string() }) })
    ```

  - **Breaking: `runtime.snapshot()` returns `Result<WorldSnapshot, SnapshotError>`.** It runs each schema's `encode`, and fails with `UnencodableComponent`, `UnencodableResource`, or `UnencodableMachineState` when one rejects a value. `restore` decodes with the same schemas. A descriptor without a schema makes `snapshot` uncallable, with `"<Name> needs a schema"`. The format stays at version 3. Fix: `const saved = runtime.snapshot(); if (saved.ok) store(saved.value)`.

  - **Breaking: `Entity.decodeHandle` and `InvalidHandle` are replaced by the guard `Entity.isHandle(Root, Intent?)`**, `(raw: unknown) => raw is Handle<Root, Intent>`. Build a handle schema from it with the library: `Schema.declare(Entity.isHandle(Root, Health))`, `z.unknown().refine(Entity.isHandle(Root, Health))` (`z.custom` would type the value as `unknown`).

  - **Breaking: `Brand.refine`, `Brand.all`, and `Brand.Constructor` are removed;** `Brand.Brand` and `Brand.Branded` stay. Brand values through the schema library (`z.number().brand(...)`, `Schema.brand(...)`).

  - **Breaking: `Clock.InvalidTime` is removed.** A time saved at another rate fails restore with `SchemaIssues` whose message names both rates.

## 0.12.0

### Minor Changes

- 04a2ac7: **Transition reads say when they are empty, and inspectors cannot drain input.**

  - **Breaking: `transitions.x.get()` returns `TransitionSnapshot | undefined`.** A system declaring `transitions: { x: Game.System.transition(M) }` reads the transition being applied, which exists only inside the machine's transition schedules (`onEnter` / `onExit` / `onTransition`). Anywhere else the runtime returned `undefined` while the type promised a value. Narrow it, or use `Game.System.readTransitionEvent(M)` from a regular schedule:

    ```diff
    -const { from, to } = transitions.app.get()
    +const transition = transitions.app.get()
    +if (transition === undefined) return
    +const { from, to } = transition
    ```

  - **An inspector that declares a drained service does not compile.** `Game.Inspector(..., { services: { input: Game.System.consumeService(Input) } }, ...)` reports `an inspector must not drain a service`: an inspector reading the world (devtools, the host's view) would steal the game's input for that tick. Declare the service with `Game.System.service`, and drain it in one system.

## 0.11.0

### Minor Changes

- 778301a: **Draining a service is declared, checked at compile time, and observed at run time.**

  - **`System.Consumes<"snapshot">`** marks the methods of a service type that drain it. A system that declares the service with `Game.System.service` sees those methods as a compile error naming the fix (`snapshot() drains Game/Controls: declare it with Game.System.consumeService, or read the resource its capture writes`); `Game.System.consumeService` calls them. Its other methods stay available through `service` (a settings screen can still `rebind`).
  - Every input source is marked: `Keyboard.Actions`, `Keyboard.Presses`, `Gamepad.Actions`, `Gamepad.Pads`, `Touch.Actions`, `Pointer.Actions`, `Controls.Device`, `Controls.Controls`, `Controls.Pool`, and `InputCapture.Source`. **Breaking:** a system that called `snapshot()` through `Game.System.service` no longer compiles; read the resource `InputCapture.system` writes instead (or, for a system that must drain the source itself, declare it with `Game.System.consumeService`).
  - `Game.System.service` returns `ServiceRead<D, false>` and `consumeService` returns `ServiceRead<D, true>`.
  - The `service-consumed-twice` lint also reports what a debug runtime saw: a consumed service whose consumers ran at more than one placement in the session, in unnamed schedules too (`Game/Drain (schedule#2, step 0, unnamed)`). Named schedules are reported once, by the static lint.

- 866bcff: **`Controls` merges several input devices into one source, every device snapshot shares one shape, and capturing input is checked at compile time and by `describe()`.**

  - **`Controls.actions({ buttons: [...] })`** declares the game's actions once. Its `merge({ keyboard, gamepad, touch })` builds one input source: an action is `held` while any device holds it, `pressed` when any device pressed it, and `released` when a device released it and none holds it now (the same rules as one device with all the bindings). Each device binds every declared action; a device that cannot is passed as `lacking(device, ["pause"])`, which must name exactly the actions it lacks (autocomplete offers them). A device binding an undeclared action, a device missing an action, and an action no device binds do not compile.
  - The merged snapshot has `actions`, `vectors`, `available` (whether the last used device binds each action, so a game can offer a lacking action another way), `devices` (each device's own snapshot, keyed by the merge names: sticks, triggers, touch aim), and `lastUsed` (`null` until a device is used). The merged source exposes `rebind.<device>` for devices that can rebind, and `dispose()`. `idle({ keyboard: Keyboard.idle(...), ... })` initializes the input resource. Reading an action on a device that lacks it does not compile.
  - **Breaking: `Keyboard.Snapshot` is `{ actions, vectors, used }`.** Read `input.actions.jump.pressed` instead of `input.jump.pressed`. Hand-written timelines and bindings are unchanged.
  - **Breaking: `Touch.Snapshot` renames `buttons` to `actions`** (each still a `ButtonState` with `aim` and `cancelled`) **and replaces `touched` with `used`.** Read `input.actions.fire` instead of `input.buttons.fire`. `Layout.buttons` and `View.buttons` are unchanged.
  - Every device snapshot (`Keyboard`, `Gamepad`, `Pointer`, `Touch`) has `used`: something pressed in this window or held, or a stick or swipe in use. Releases do not count, so a blur or a disconnect does not change `lastUsed`.
  - **`Game.System.consumeService(Service)`** declares a service a system drains on each run (an input source's `snapshot()`, a message queue); it is the only way to call the draining methods (see `System.Consumes`). `describe()` warns with the new `service-consumed-twice` lint when a consumed service has more than one placement, for example the same input captured in a fixed and a render schedule, where each capture sees only the presses since the other ran. `SystemDescription.consumes` lists them.
  - **Breaking: `InputCapture.system` keeps its declared access**: it consumes the source and writes the resource, so a `Game.System.thisTick` reader of the resource placed before the capture no longer compiles (the error names both systems and the fix: place the reader after the capture), and capturing one source twice is reported by `describe()`. The exported `InputCapture.CaptureSystem` type is removed: let the system's type be inferred.
  - **`Debug.serviceLints`** lets a service value add findings to `describe()` lints, reported as `service-lint` with the service as subject; `Controls` uses it to list every device that lacks an action.

### Patch Changes

- e46f284: **Documentation pass over every public module.** Every export has JSDoc saying what it is for and which neighbouring API to use instead; examples that no longer compiled (`Session.make` without `hostClock`, `Replay.session`, the `Pointer` rebind) are fixed; `Debug.Lint` lists every lint code the runtime emits. The `stale-target` lint's fix now names `queries.x.getHandle(handle)`.

## 0.10.0

### Patch Changes

- 7002f4d: **Everything a game's agent needs now ships with the packages, and `ritmo-devtools lint` reports simulation modules the lint rules miss.**

  - **Breaking: `ritmo-devtools lint` fails on an uncovered simulation module.** Every module the entry loads that the `ritmo/keep-simulation-headless` override in `.oxlintrc.json` does not cover is reported as `uncovered-simulation-module`, and the command exits 1. Add the module (or its folder) to the simulation override's `"files"`, or stop importing values from it. Modules loaded only inside `lintTarget` are not checked. Requires Node 22.15 or newer (`engines.node` is now `>=22.15`).
  - **An agent skill ships with `@typeonce/ritmo`** in `skills/ritmo/SKILL.md`, for every change: where the docs are, and principles for where a game's code and state belong. Link it into the folder the game's agent reads skills from, for example `ln -s ../../node_modules/@typeonce/ritmo/skills/ritmo .agents/skills/ritmo`. `SETUP.md` in `@typeonce/ritmo` is the one-time setup: the base packages and checks every game uses, the add-ons, and linking the skill.
  - **Every package ships its `CHANGELOG.md`.** The upgrade notes for 0.8.0 and 0.9.0 are in the `@typeonce/ritmo` changelog.
  - **JSDoc corrections.** Examples no longer provide randomness or time as services (use the `Random` resource and `Clock`), the `Command` module example declares its commands, inspector docs state that `added`/`changed` reads report records since the inspector's previous evaluation, and every example uses prefixed names (`"Game/Position"`). Guidance that lived only in the repository's guides (spawn order, `ReadonlyValue` helpers, re-entering a state, `thisTick` and plugin systems, service effects and rollback) is now in the JSDoc.
  - Package READMEs link other packages' READMEs by GitHub URL, so the links work on npm.

- 388a696: **The Ritmo skill routes each change to a playbook, and simulation code names no renderer type.**

  - **Breaking: `ritmo/keep-simulation-headless` reports type-only renderer imports** (`import type { Container } from "pixi.js"`, `export type ... from "three"`) and subpath imports of `@typeonce/ritmo-render` and `@typeonce/ritmo-pixi`. A schema that names a renderer type ties the simulation to that renderer. Move the renderer service (a `Descriptor.Service<NodeRegistry.NodeRegistry<Sprite>>()(...)`) and the systems that use it into render code; services are not registered in the schema, so nothing else changes:

    ```diff
    -// src/game/schema.ts
    -import type { Sprite } from "pixi.js"
    -export const Sprites = Descriptor.Service<NodeRegistry.NodeRegistry<Sprite>>()("Game/Sprites")
    +// src/render/sprites.ts
    +import type { Sprite } from "pixi.js"
    +export const Sprites = Descriptor.Service<NodeRegistry.NodeRegistry<Sprite>>()("Game/Sprites")
    ```

  - **The skill in `skills/ritmo` now has playbooks**: one per kind of change (a mechanic, content, UI and rendering, a bug fix, a refactor, state and upgrades), each a short list of steps that ends with the check that proves it. `SKILL.md` routes to them and keeps the principles. A game that already links the skill folder gets them on upgrade.

## 0.9.0

### Upgrading

0.9.0 rejects several calls that compiled before but were always wrong.
Fix each error where it is reported; the messages name the fix.

- **`Runtime.make` always returns a `Result`.** When nothing provided can
  fail, its type is `Success`: read `.value`. When a constructed resource
  may be provided, check it as before.

  ```diff
  -const runtime = Game.Runtime.make({ services, resources: { Score: 0 } })
  +const runtime = Game.Runtime.make({ services, resources: { Score: 0 } }).value
  ```

- **A query match is valid only during its run.** Keeping a match in
  `local` and reading or writing it later throws once its entity was
  despawned or lost the component. Keep the entity id or a handle, and
  resolve it with `queries.x.get(id)` / `getHandle(handle)`.
- **A look-alike descriptor must behave like the registered one.** A
  descriptor built elsewhere with the same kind and name but different
  behaviour (an entity state, a constructor, `immutable`, transient) throws
  when its query first runs; use the descriptor the schema registers.
- **New lint `next-state-replaced`.** On a debug runtime, two systems
  queuing different next states for one machine before the same marker are
  reported. Decide in one system, or check `nextMachines.x.getPending()`
  before setting.

- **Draft relations need `relates`.** A system that spawns a draft built
  with `Game.Command.relate(...)` declares the relation:

  ```diff
  -commands: Game.System.commands(Game.System.spawns(Errand))
  +commands: Game.System.commands(Game.System.spawns(Errand), Game.System.relates(WalkerOf))
  ```

  The `relation-failure-never-read` lint then sees these relations: read
  their failures (`Game.System.readRelationFailures(WalkerOf)`) and handle
  them, for example by despawning a child whose parent was gone when it
  spawned.

- **A command target picked from several queries must be valid for each.**
  `commands.despawn(cond ? a.entity : b.entity)` needs both queries to prove
  a `despawns` component; resolve the entity through one query, or branch
  and call the command in each branch. A raw id is never a target, not even
  as one side of a conditional.
- **Conditional and spread entries count as maybe present.** A requirer a
  draft may hold needs its requirements surely held:
  `spawn(Game.Command.spawn(...parts))` with a widened array fails when a
  part requires another; list the required components as fixed entries.
- **`Runtime.make` names unknown resource keys.** Fix the spelling, or
  remove the key.
- **Queries that can never match fail to compile.** Remove the component
  from `without` or from the required side.
- **A bundle's transition schedules require their machine.** Provide it with
  `Game.Runtime.machine(...)`, or drop the schedule.
- **Registries take their own kind.** Move a resource out of `components`,
  and so on.
- **Type-level:** `EntityRef` / `EntityMut` `Proves` and `Lacks` parameters
  are contravariant and default to `never`; `EntityDraft` has a fourth
  parameter (`Relates`). Code that names these types with explicit
  arguments updates them; inferred code is unchanged.
- **Removed duplicates.** Use `Descriptor.Hierarchy` / `Descriptor.Relation`
  instead of `Relation.Hierarchy` / `Relation.Relation`, and
  `Schema.fragment({})` instead of `Schema.empty()`.
- **Permissions name at least one entry**, and a system declares one slot
  per resource (a write or changed view reads too).
- **Optional slots read with `value()`**: `cell.value()` replaces
  `cell.present ? cell.get() : undefined`.
- **A `SpawnedId` is valid only in the run that spawned it.** A `despawn`
  or `remove` given one kept from an earlier run is skipped and reported
  by the `stale-target` lint. Keep the entity id or a handle and resolve it
  through a query (`queries.x.get(id)`), then pass `match.entity`.
- **Descriptor values cannot be `any` or `never`.** Give the value a type;
  use `unknown` for a value no system reads, and `Descriptor.Tag` for a
  marker.
- **A saved component cannot require a transient one.** Make the requirer
  transient too, or give the required component a constructor.
- **Filtered queries have no lookups.** Resolve entities through a second
  query without `added` / `changed` filters:

  ```diff
  -Game.System("Follow", { queries: { moved: Moved } }, ({ queries }) => {
  -  const target = queries.moved.getHandle(handle)
  +Game.System("Follow", { queries: { moved: Moved, targets: Targets } }, ({ queries }) => {
  +  const target = queries.targets.getHandle(handle)
  ```

- **`onExit` / `onTransition` schedules cannot contain `applyDeferred()`.**
  Their commands are applied at the next `applyDeferred()` after the
  marker; a failure in the exit phase now undoes the whole phase.
- **Provide each service and machine once** in `Runtime.services(...)` /
  `Runtime.machines(...)`.
- **Snapshots carry `gameVersion`.** Saves without it restore as version 0. Code that builds a `Snapshot.WorldSnapshot` by hand adds
  `gameVersion: 0`. To change a game's save format, pass
  `saves: Snapshot.migrations(...)` to `Game.Runtime.make` instead of editing
  raw saves before `restore`.
- **Keep random state with `Random.draw`.** Declare the resource with
  `Descriptor.ConstructedResource(Random)`, start it with `Random.seed(n)`
  (the runtime is then made as a `Result`), and draw with
  `Random.draw(resources.rng)` instead of `Random.make(state)` plus a `set`.
  `Random.integer` / `range` now throw on bounds with nothing to draw, and
  `SpatialGrid` on non-finite input.
- **New lints `stale-target` and `stream-loss-unread`** on debug runtimes.
  For the second, check `lagged()` where a missed entry matters and rebuild
  from queries when it is true.
- **Behaviour:** `Collide2` now stops a circle that starts exactly touching
  a wall and moves into it. A game that fingerprints its simulation
  re-records the fingerprints with the upgrade.

- **`FixedLoop` moved to `@typeonce/ritmo`.** Import it from core. The
  browser's animation-frame source is now `BrowserTickSource.make(window)`;
  a source wrapped with `FixedLoop.source(...)` is unchanged.

  ```diff
  -import { FixedLoop } from "@typeonce/ritmo-browser"
  -const source = FixedLoop.animationFrames(window)
  +import { FixedLoop } from "@typeonce/ritmo"
  +import { BrowserTickSource } from "@typeonce/ritmo-browser"
  +const source = BrowserTickSource.make(window)
  ```

### Minor Changes

- c2c32e0: **API additions from a second review.**

  - **Writes take what reads return.** `set`, `update`, `emit`, `runtime.send`, `Command.entry`, and plain `[Descriptor, value]` entries accept `ReadonlyValue<T>`, so a value read from one cell (deeply readonly) can be written to another without a copy or a cast.
  - **`Clock.durationOfSteps(step, n)`** builds a duration from a whole number of steps, instead of a round trip through seconds and `durationRaw`. A literal zero, negative, or fractional count does not compile; a computed one throws.
  - **`Game.Entity.id(handle)`** returns the entity id a handle names, so games no longer store the id beside the handle.
  - **Save migrations.** `Game.Runtime.make({ saves: Snapshot.migrations(Snapshot.migration(1, ...), Snapshot.migration(2, ...)) })`: snapshots carry a `gameVersion` (the last step; 0 without migrations and for older saves), and `restore` runs every step after the save's version in order, checking the structure after each, before validating as usual. A save newer than the last step fails with `NewerGameVersion`. Steps must be numbered 1, 2, 3, ... in order (checked at compile time and at runtime).
  - **Docs** now state that a system does not see its own writes as changes (it does see its own events), how long `Condition.stateChanged` holds, that a sub-state value set at the marker its parent leaves is dropped, and that `restore` keeps a current resource the save lacks.

- 9cca78b: **One shape for `Runtime.make`, and runtime guards from a review of 0.8.0.** See Upgrading above.

  - **Breaking: `Runtime.make` always returns a `Result`.** It returned the bare runtime or a `Result` depending on the resource values present at runtime, while its type decided from the keys of the provided type, so resources typed `{ Score?: ... }` produced a bare runtime the type called a `Result`. The type is now `Success<Runtime>` when nothing provided can fail (read `.value`), and a `Result` to check when a constructed resource may be provided.
  - **`thisTick` checks a writer that shares its reader's display name.** Systems may share a display name; the static check skipped any writer named like the reader. It now tells the reader apart by its system type.
  - **New lint `next-state-replaced`** (warning, debug runtimes): a next state one system queued and another replaced with a different value before the same `applyStateTransitions(...)`, naming both. Observed lints (this one and `requirement-violated`) no longer need `nameSchedules` to appear. `Debug.NextStateReplacement` describes an entry.
  - **A query match used after its run throws a named error.** Reading through a match kept past its run (in `local`) returned the internal absent marker once the entity was despawned, and writing put a removed component back without the insert path.
  - **A query descriptor that behaves unlike the registered one throws**: a look-alike (same kind and name) that adds or drops entity-state transitions, a constructor, immutability, or transience. Look-alikes that behave the same keep working.
  - `Scalar.Finite` and the `Vector2` / `Scalar` arithmetic helpers document that results keep the brand without re-validating, finite while they stay within `±Number.MAX_VALUE`.

- 6c09482: **`FixedLoop` moves to core, so any host can drive it.** See Upgrading above.

  - **`FixedLoop` is now exported from `@typeonce/ritmo`** (`import { FixedLoop } from "@typeonce/ritmo"`). Its API is unchanged. `@typeonce/ritmo-browser` no longer exports it.
  - **`BrowserTickSource.make(window)`** in `@typeonce/ritmo-browser` replaces `FixedLoop.animationFrames(window)`. It is the browser's `TickSource`, named like `BrowserHostClock`. Native shells, desktop runtimes, and renderer tickers wrap their own frames with `FixedLoop.source(...)`.
  - **Package sources compile without DOM types.** Core, math, render, browser, and pixi reach no DOM global, and the compiler now rejects one. Published code is unchanged.

- ecfd0f1: **One way to do each thing, and docs that match the code.** See Upgrading above.

  - **Removed** `Relation.Hierarchy` / `Relation.Relation` (use `Descriptor.Hierarchy` / `Descriptor.Relation`), `Schema.empty()` (use `Schema.fragment({})`), and `Debug.MemberFor` (described the removed `debug: true`). `Relation.PairBrand` is now exported as a type.
  - **Command permissions need at least one entry**: `Game.System.spawns()` with nothing no longer compiles (it made `commands.spawn` say spawn is not declared).
  - **Redundant resource and event slots are rejected**: a `readResource` next to another slot of the same resource, or one resource or event twice in the same mode. A `changedResource` next to a `writeResource`, and reading the events a system emits, stay allowed.
  - **`value()` on optional query cells** returns the value, or `undefined` when the entity does not hold the component.
  - JSDoc now matches the code: `Game.Command.spawn` and `entryRaw` name `extend`, `Schedule.when` says bundle transition schedules are not gated, `Clock.every` is false on step 0, and `EntityStateWriteCell.transition` says when to use `set` instead.

- 330246e: **Safety follow-ups from a second review.** Each closes a way a game could go wrong silently; see Upgrading above.

  - **A `SpawnedId` is valid only in the run that spawned it.** Kept in a closure or resource and passed to `commands.despawn` / `commands.remove` in a later run, it could name an entity despawned meanwhile whose id was reused. Such a command is now skipped, traced as a `staleTarget` effect, and reported by the new `stale-target` lint (`Debug.StaleTarget`). Keep the entity id or a handle and resolve it through a query.
  - **`any` and `never` are not descriptor values.** `Descriptor.Component<any>()`, `Resource`, `Event`, `Service`, and the transient variants fail at the constructor: `any` turned off every check on the descriptor, and `never` erased the fragment listing it.
  - **A saved component cannot require a transient one.** `Schema.bind` rejects `Schema.requires(Ghost, Trail)` when only `Trail` is transient: a restore brought `Ghost` back without it. A transient requirer may still require a transient component.
  - **Queries with `added` / `changed` filters have no lookups.** `get`, `getHandle`, `single`, `children`, and `descendants` failed with `QueryMismatch` whenever the target had not changed since the system's previous run; they no longer compile there. Declare a second query without filters to resolve entities. `each()` and `singleOptional()` are unchanged. The handle types are now `QueryIteration` and `QueryLookups` (`QueryHandle` combines them).
  - **A transition's exit phase is one transaction.** When a system in `onExit` / `onTransition` fails, everything the phase did (component writes, resources, events, queued next states and commands, stream positions) is undone and the transition stays queued, so the retry starts from the same state instead of running the earlier exit systems twice. These schedules can no longer contain `applyDeferred()`.
  - **A service or machine provided twice does not compile.** `Runtime.services` / `Runtime.machines` kept the last of two provisions; the second now fails, naming it.
  - **`RenderSync` recovers from dropped removals.** After a pause longer than a stream keeps entries, the removals it missed left nodes on screen; when its removal stream reports `lagged()`, it now destroys every node whose entity no longer matches. Give each `RenderSync.system` its own registry.
  - **New lint `stream-loss-unread`.** On a debug runtime, a reader of events, transition events, removed, despawned, or relation failures that lost entries without checking `lagged()` is a warning, and one reading under `pauseWhen` without checking it is noted (`Debug.StreamLoss`).

- 7f2b2dd: **Stricter types from a review of 0.8.0.** Each change rejects code that was always wrong; see Upgrading above.

  - **A command target chosen from several queries is checked for every one of them.** `commands.despawn(cond ? a.entity : b.entity)`, `insert`, and `remove` compiled when either target was allowed, and a raw id joined with a match (`cond ? match.entity : match.entity.id`) passed as a match. `EntityRef` / `EntityMut` proof parameters are now contravariant (proving nothing is `never`), so a union of refs keeps only what all of them prove.
  - **Drafts and inserts check components they may hold.** A conditional or spread entry holding a component with requirements now needs those requirements surely present, in `commands.spawn` and `commands.insert`. Fixed entries before or after a spread count as held.
  - **Spawning a draft that stages relations needs `relates`.** `Game.Command.relate(draft, ChildOf, parent)` now requires `Game.System.relates(ChildOf)` on the spawning system, like `commands.relate`. `EntityDraft` gains a fourth type parameter, the relations it stages.
  - **`thisTick` counts components named inside `Query.anyOf`** at compile time, as `tryTick` already did.
  - **`Runtime.make` rejects an unknown resource key** next to known ones, naming it.
  - **A query that can never match is rejected:** a component in `without` that a read or write slot, `with`, or a plain `added` / `changed` filter requires.
  - **A plain `added` / `changed` filter proves its component** (`Query.Proven`, `ProvesComponent`): its matches hold it, so `despawn`, `insert`, and `getHandle` accept them. A `Query.anyOf` member proves nothing alone.
  - **A transition schedule requires its machine**: `applyStateTransitions(transitions(onEnter(M, ...)))` on a runtime without `M` fails with `Missing machine`, and `tryTick` reports it.
  - **A descriptor in the registry of another kind is rejected** (`components: { Score }` with a resource), naming where it belongs, at compile time and when an erased fragment is built.

### Patch Changes

- d47a4f9: **Runtime fixes from a review of 0.8.0.** No API changes; each fix restores what the docs already promised.

  - **Sub-states enter with their parent.** A sub-state now gets its entry value at the parent's commit, before any `onEnter` schedule runs. A failing `onEnter` of the parent no longer leaves it without a value (`inState` false and `set` failing with `SubStateInactive` until the parent came back), and its `despawnOnEnter` scopes no longer despawn what the parent's `onEnter` just spawned. The `onEnter` schedules still run parents first.
  - **A queued transition survives a transition schedule setting the same machine.** A value queued before `applyStateTransitions(...)` is committed there even when an `onEnter` / `onExit` of an earlier machine also calls `set` on it; that newer value waits for the next marker.
  - **`snapshot` and `restore` throw while a schedule is running**, like `send`. A restore from a system let its queued spawns overwrite restored entities, and a snapshot captured writes a failing system then rolled back. `tryTick` now sets the same guard, so `send` inside `tryTick` throws too.
  - **`restore` rejects an unknown scope name** with the new `UnknownScope` error, instead of putting entities in a scope nothing can name.
  - **`describe()` counts reads inside `Query.anyOf`**, so `component-never-read` no longer fires for a component read only through `anyOf`, and `read-before-write` sees it. A system placed directly and under `Schedule.when` / `pauseWhen` is one entry with both placements and the conditions of each.
  - **`Collide2` stops a circle that starts exactly touching a wall** and moves into it, instead of moving it through the wall: `sweepCircleBox` / `sweepCircleBoxes` now report a hit at time 0, and `moveCircle` blocks. This happens whenever a game places a body exactly at a wall without a skin (a snapped spawn point, or a projectile set to a sweep's contact point). Moving away from the wall or sliding along it is unchanged. A game that fingerprints its simulation will see fights that touched a wall this way play differently: re-record the fingerprints with the upgrade.
  - **Replays carry input into their window.** A replay saved after unchanged input (holding a direction longer than `keep`) had no input on its first ticks and handed systems `undefined` when played.
  - **`Session.run` stops with `invariant-threw`** when an invariant throws, naming the invariant and the error, instead of throwing out of `run` and losing the run's text.
  - The `Snapshot` docs now say that unread `runtime.send` events survive a restore, as they always did.

## 0.8.0

### Upgrading

0.8.0 adds component requirements (`Schema.requires`) and changes how
`commands.insert` and `commands.remove` take their target.

- **`remove` takes a query match, not a raw id.** Pass `match.entity` (or the
  id `commands.spawn` returned in the same run). With only a stored id,
  resolve it first.

  ```diff
  -for (const match of queries.marked.each()) commands.remove(match.entity.id, Marker)
  +for (const match of queries.marked.each()) commands.remove(match.entity, Marker)

  -commands.remove(storedId, Sprite)
  +const found = queries.sprites.get(storedId)
  +if (found.ok) commands.remove(found.value.entity, Sprite)
  ```

  A raw id fails with an error that first prints the id's type (the whole
  schema), then the fix: `remove needs an entity from a query (pass
match.entity) or the id spawn returned in this run, not a raw id`.

- **`remove` takes several components.** Removing a component together with
  the components that require it must happen in one call:
  `commands.remove(match.entity, Player, Velocity)`.
- **`insert` takes `match.entity` too.** A raw id still works for components
  that require nothing; a component with requirements needs a target whose
  query proves them, or the requirements inserted in the same call.
- **A query's `without` proves absence.** `remove(match.entity, Velocity)`
  compiles when every component that requires `Velocity` is excluded by the
  query (`without: [Player]`) or removed in the same call.
- **Hand-kept part lists can go.** Declare what always comes together in the
  schema, and give `spawns` the main component:

  ```diff
  -export const PlayerParts = [Position, Velocity, Collider, Player] as const
  -commands: Game.System.commands(Game.System.spawns(...PlayerParts))
  +Schema.fragment({ components: { ... }, requires: [Schema.requires(Player, Position, Velocity, Collider)] })
  +commands: Game.System.commands(Game.System.spawns(Player))
  ```

  - Put a requirement on the component that needs it, not on widely shared
    ones. If many components require `Position` or `Renderable`, every
    `remove` of those needs a query with `without` for each requirer.
  - Only `spawns(...)` expands requirements. `inserts(...)`, `removes(...)`,
    and `remove(...)` do not, so a list such as "every part of a body" stays a
    plain array: `removes(...BodyParts)` and `remove(match.entity, ...BodyParts)`.
  - Components a draft may hold that no requirement covers (optional parts)
    are still listed in `spawns(...)` next to the main component.

- **New optional descriptor option.** `{ immutable: true }` on a component
  makes `Game.Query.write` of it a compile error; replace it with `insert`.
- **Debug output.** `describe()` component entries gain `immutable` and
  `requires`; a new effect kind `requirementViolated` and lint
  `requirement-violated` report commands skipped at apply time. Replay schema
  hashes are unchanged.

### Minor Changes

- 0b22113: **Immutable components.** `Descriptor.Component`, `ConstructedComponent`, and `TransientComponent` take an optional `{ immutable: true }` for data that says what an entity is (a kind, a team, a tile). Queries can only read such a component: `Game.Query.write(Kind)` is a compile error naming the fix (`replace it with commands.insert(entity, Game.Command.entry(Kind, ...))`), and it throws the same message when an erased type reaches it. Replacing the component with `commands.insert` still marks it changed for `Game.Query.changed(Kind)`. Descriptors declared without the option keep their exact type.

  - `Descriptor.isImmutable(descriptor)` reports the option at runtime.
  - `describe()` component entries gain `immutable`, and the text report prints it.

- a0fac0a: **`Game.Query.anyOf`.** `anyOf(...filters)` takes two or more `added` / `changed` filters and matches an entity once when any of them passes since the reading system's previous run, for example to redraw when either the position or the sprite changed. Filters listed side by side in `filters: [...]` still all have to pass. `anyOf` does not nest, and `Game.Condition.check` rejects it like every other change filter.

  - `RenderSync.system` now builds one query per sync system (an `anyOf` of its added and changed filters) instead of one query per trigger plus deduplication.
  - `Debug.QueryDescription` gains `anyOf` (one entry per `anyOf` filter, with its `added` and `changed` components); code that builds a `QueryDescription` by hand must add it. The text report prints it as `any of (...)`, and Monitor counts its components as reads.

- 0b22113: **Breaking: required components; `insert` and `remove` take a query match.** See Upgrading above.

  A fragment declares what always comes together: `Schema.fragment({ components: { ... }, requires: [Schema.requires(Player, Position, Velocity)] })`. Requirements chain, may name components of other fragments of the same `Schema.bind` (checked there), and are never filled in with defaults.

  - `commands.spawn` / `spawnIn` reject a draft missing a required component, naming the requirer and the missing component. Drafts may be partial while they are built with `Game.Command.extend`.
  - `Game.System.spawns(Player)` also allows what `Player` requires, transitively, so hand-kept lists of a draft's components are no longer needed.
  - **Breaking:** `commands.remove` takes `match.entity` (or the id `commands.spawn` returned in this run), never a raw id, and removes several components in one call: `commands.remove(match.entity, Player, Velocity)`. Removing a required component compiles only when its requirers are removed in the same call or excluded by the query's `without`.
  - `commands.insert` takes `match.entity` (or a spawned id) as well as a raw id: the target's query proof plus the entries inserted together must cover what the inserted components require. A raw id still inserts components without requirements.
  - When commands are applied, a spawn, insert, or remove that would break a requirement (a query proof gone stale within one flush, erased types) is skipped whole, traced as a `requirementViolated` effect, and reported by the new `requirement-violated` lint.
  - `restore` rejects a saved entity missing a required component with the new `MissingRequiredComponent` error. Requirements on transient components are not checked there, since saves skip them.
  - `describe()` component entries gain `requires`. `Command.InternalWorld` now inserts and removes several components per call (`insertComponents`, `removeComponents`), and `spawnEntity` reports whether it spawned.

- a0fac0a: **Resource change detection.** `Game.System.changedResource(R)` declares a resource read whose view adds `changed()`: whether a committed write left a different value since this system's previous completed run. Use it for work worth doing only when a value moved, such as rewriting a HUD label, instead of keeping a "last value" in `local`.

  - A write of an equal value is not a change: primitives compare with `Object.is`, plain objects and arrays by their entries, other objects by reference. This differs from `Game.Query.changed`, where every component write counts.
  - The first run reports `true`. Writes rolled back by a failed system are not changes, a system does not see its own writes as changes, and a reader skipped by a run condition sees the change when it runs again.
  - `Game.Condition.check` rejects it ("changedResource consumes a per-reader cursor, which a check does not have: use Game.System.readResource here, and changedResource in the gated system"); writing a resource in a check now names `readResource` too.
  - `Game.System.thisTick(changedResource(R))` joins the compile-time and runtime order checks.
  - `describe()` lists these reads in `SystemDescription.resources.changed` (they stay in `reads`), the text report prints them as "reads resources when changed", and the new `resource-changed-never-written` lint warns when no described system writes a resource read with `changedResource`.

- a580c9c: **Scopes despawned by state changes.** `Game.EntityScope(name, { despawnOnExit: [Flow, "Playing"] })` (or `despawnOnEnter`) despawns every member of the scope when `applyStateTransitions(...)` commits that state change: after the `onExit` schedules, which still see the members, and before the `onEnter` schedules, so what they spawn survives. A restart no longer needs a despawn system, a `despawnsScope` permission, and an `applyDeferred()` placed between despawn and respawn. The despawn goes through the normal path (`readDespawned`, `RenderSync`, hierarchy cascades) and appears in the trace as `despawnScope <name>` from `onExit(<machine>=<state>)`.

  - Scopes register with the game when defined, so the runtime knows every trigger; scope names are now unique per game (`Duplicate entity scope name`).
  - A state that does not exist, or a machine of another game, fails to compile. `Game.Condition.inState` and `stateChanged` now reject another game's machine where the condition is built, with the message `<machine> is a state machine of another game: use a machine defined with this game's Game.StateMachine(...)`.
  - New lint `scope-trigger-never-applied`: a trigger whose machine the runtime does not provide, whose next state no described system queues, or that no described schedule applies. `describe()` gains `scopes` (each with its triggers), printed in the text report.

- a580c9c: **Sub-states.** `Game.StateMachine(name, values, { within: [Parent, state] })` declares a machine that exists only while `Parent` is in `state`. Each time the parent enters that state, the sub-state enters the value given to `Game.Runtime.machine(...)`; when the parent leaves it, the sub-state's `onExit` schedules run before the parent's and it loses its value. `Game.Condition.inState(Sub, x)` therefore implies the parent's state, replacing an `and(inState(Parent, ...), inState(Sub, ...))` on every system and the `onExit` system that reset the second machine.

  - For sub-states only: `machines.x.get()` is `Value | undefined`, `nextMachines.x.set` / `setIfChanged` return a `Result` failing with `SubStateInactive` (nothing is queued) while the parent is elsewhere, and transition snapshots use `undefined` for the side where it does not exist. Top-level machines keep their exact types.
  - Snapshots leave out an inactive sub-state; `restore` rejects a saved sub-state value whose parent is elsewhere with the new `InactiveSubState` error, and enters the entry value when a save has the parent in its state but no sub-state value.
  - `describe()` machine entries gain `provided` and `within`; the text report and traces print a missing value as `(inactive)`. `Debug.TransitionEvent` `from` / `to` may be `undefined`.
  - The unused `Machine.MachineView`, `NextMachineView`, `TransitionView`, and `TransitionEventView` interfaces are removed; system views are `System.MachineReadView`, `NextMachineWriteView`, `TransitionReadView`, and `TransitionEventReadView`.

## 0.7.0

### Minor Changes

- 84eac37: Add simulation time through `Clock.hz`, a validated `Clock.resource`, and a schedule built by `Clock.system`. A held clock sets `dt` to zero and preserves its step. Durations carry their rate, reject sub-step literals, and validate seconds from data through `durationRaw`. Restoring a clock saved at another rate fails validation.

  `FixedLoop.start` and `Replay.recorder` take `step: Clock.hz(...)` instead of `stepSeconds`, sharing one fixed step with the simulation. `HostClock` supplies host timing through an injected contract; browser hosts can use `BrowserHostClock.make(window)`. Debug runtimes use `debug: { hostClock }` and the monitor requires an explicit DOM host.

  Add `Determinism.check` over a factory of fresh headless debug runtimes and scripted inputs. It compares all component and resource values, including transient values, and reruns the first differing frame to name its system or schedule marker. Execution failures, defects, and reused runtimes fail explicitly. This checks repeatability on the current engine.

  New replay files and the lint CLI use the Ritmo name.

- 7ebd9af: One way to do each thing. Breaking changes, with no deprecated aliases:

  - **Systems fail with `Result.failure(error)`.** The `Fx` module is removed (`Fx.fail`, `succeed`, `sync`, `map`, `flatMap`, `access`, `accessService`, `provide`, `runSync`). A system returns nothing or a `Result`; returning `Result.failure(error)` rolls back its ECS writes, drops its commands and events, and types `error` into the tick result exactly like `Fx.fail` did. Replace `return Fx.fail(e)` with `return Result.failure(e)`; a returned lookup failure (`if (!found.ok) return found`) also works. `SystemDefinition` and `Schema.BoundSystem` lose their success type parameter: `SystemDefinition<Spec, E, Root, Name, Needs>`, `BoundSystem<S, Root, Spec, E, Name, Needs>`.
  - **`Feature` is removed** (`Schema.Feature.define` / `compose`). A plugin is a function `(Game, options) => System | Schedule`, like `RenderSync.system(Game, ...)`; list every fragment in one `Schema.bind(...)`.
  - **`Schema.merge` is removed**: use `Schema.bind(A, B, ...)`.
  - **A descriptor owns its validator.** `Definition` is removed: validate through the constructed descriptor (`Game.Command.entryRaw(Position, raw)`, for example in a draft built once at module load) or call the constructor (`Vector2.result(raw)`). `Command.entryResult` is removed: `entryRaw` is the one way to validate raw input at spawn. `setResult` / `updateResult` are removed from write cells: use `setRaw` / `updateRaw` on constructed descriptors. `Brand` is documented as a tool for packages that author validated value types.
  - **`Descriptor.State` is renamed `Descriptor.EntityState`** (per-entity state, not to be confused with the game-wide `Game.StateMachine`). Related names follow: `EntityStateDescriptor`, `EntityStateValue`, `EntityStateTransitions`, `isEntityState`, `EntityStateWriteCell`, and the transition failure `EntityStateMismatchError` with `_tag: "EntityStateMismatch"` and `component` (was `state`) naming the component.
  - **Silent failures are loud.** `RemovedReadView` and `DespawnedReadView` gain `lagged()`, like event readers. `describe()` reports a `relation-failure-never-read` warning for a relation that commands have related or reordered while no described system reads its failures.
  - **Devtools invariants are typed.** `Invariant.make(name, () => ...)` is replaced by `Invariant.fromInspector(Game.Inspector(name, access, check))`, where `check` returns a violation message or `undefined`. `Session.make` rejects at compile time an invariant that reads a resource, service, or machine the runtime does not provide. `Runtime.ValidateInspector` is exported for tools like this.
  - JSDoc now states when to use each of `EntityScope` / `Hierarchy`, `when` / `pauseWhen` (on a system and on `Schedule.when` / `Schedule.pauseWhen`), `tryTick` / `tick`, and `Game.StateMachine` / `Descriptor.EntityState`.
  - **`Game.System.thisTick(read)`**: wraps `readEvent(E)` or `readResource(R)` to require that every system writing it runs earlier in the same `runtime.tick(...)` call. `tick` checks it at compile time ("ApplyDamage needs Damage from this tick, but its writer UpdateFrostFields runs after it: move ..."), and calls whose order is not statically known (a read with no writer compiles); `tryTick` checks it at runtime (`TickOrderViolation`) and `describe()` reports `this-tick-order`. Schedule types gain a sixth parameter (`Order`); constraint positions accept any with `Schedule.AnyScheduleOrder`.
  - **Lint as a tool.** `ritmo-devtools lint <entry>` (and `Lint.run` in code) prints every lint of a game's schedules with its fix, and exits 1 on warnings (info does not fail). The entry module exports `lintTarget: () => { runtime, schedules, describe? }`. `Debug.Lint` gains `fix`, the change that resolves it.
  - **Replays.** `Replay.recorder(runtime, { schedule, name, keep, stepSeconds, sink, hostClock, saveOn? })` keeps the last seconds of one schedule's ticks (periodic snapshots, source-service values as changes, host sends) and saves them through a `Replay.Sink`: `Replay.memorySink`, `ReplayNodeSink` (files), `ReplayViteSink` with `ReplayVitePlugin` (dev server), and Monitor's new `replay` option ("Save replay" button). A recorded schedule whose services are not plain-data `snapshot()` sources or plain data is a compile error. `Replay.session`, `verify`, and `extract` replay a file headless. Core's `Debug.Handle` gains `observeHost` (tick start/end and sends, without tracing).
  - **`debug` takes a host clock: `debug: { hostClock }`** (`debug: true` is removed). Core and devtools read no platform clock or globals: the new core `HostClock` module is the injected contract (`HostClock.standard` is `Date.now`, `HostClock.test()` is a manual clock at 0 with `adjust(ms)` returning a `Result`, `HostClock.elapsed` clamps negative durations), and `BrowserHostClock.make(window)` in the browser package reads `window.performance`. A value that may be `undefined` (`debug: import.meta.env.DEV ? { hostClock } : undefined`) gives an optional `debug` handle that code must check, so a dev-only debug runtime needs no second runtime type; omitting `debug` attaches nothing. Devtools take the clock and host explicitly: `Session.make(runtime, { ..., hostClock })`, `Replay.recorder(runtime, { ..., hostClock })`, a replay target returns `hostClock`, and `Monitor.attach(runtime, { ..., host: window })`. With `HostClock.test()` every timing is 0, so session and replay text is identical across runs.
  - **Lookups go through declared queries.** `lookup.get(id, Q)`, `lookup.getHandle(h, Q)`, `lookup.childMatches(id, R, Q)`, and `lookup.descendantMatches(id, R, Q)` are removed: they let a system read or write components it never declared. Use `queries.x.get(id)`, `queries.x.getHandle(h)` (same intent proof), `queries.x.children(id, R)`, and `queries.x.descendants(id, R, options)` on a query in the spec. `lookup` keeps the id-returning helpers (`related`, `relatedSources`, `parent`, `ancestors`, `descendants`, `root`).
  - **Systems declare their commands.** A system has `commands` only when its spec declares them: `commands: Game.System.commands(Game.System.spawns(Position, Enemy), Game.System.inserts(Stunned), Game.System.removes(Stunned), Game.System.despawns(Enemy), Game.System.despawnsScope(Level), Game.System.relates(ChildOf))`. Each method exists only with its permission, and only for what it lists; errors name the fix ("Noise is not declared in this system's commands: add it to Game.System.spawns(...)"). Drafts built from spread arrays or conditional entries are checked over every component they may hold. `despawn` takes `match.entity` from a query proving one of the `despawns` components, or the `SpawnedId` that `spawn` / `spawnIn` returned in the same run, never a raw id. The draft builder `Game.Command.insert` is renamed `Game.Command.extend` (it clashed with `commands.insert`). Spawn-time relations in a draft (`Game.Command.relate(draft, ...)`) are part of the spawn and need no `relates`.
  - **`Game.System.thisTick(query)`**: a query that needs this tick's command changes. Its writers are systems whose declared commands can change what it matches (`spawns` covering every component it requires, or `inserts` / `removes` of any component it names, optional slots, `with`, `without`, and filters included; `despawns` never count). `runtime.tick(...)` rejects a writer that runs after the reader, and one before it with no `applyDeferred()` in between ("AimAtNewest needs this tick's commands for queries.enemies, but SpawnWave queues them with no applyDeferred() in between: add Game.Schedule.applyDeferred() after SpawnWave"). Transition bundles count at their `applyStateTransitions(...)` step (which applies queued commands first), as if every schedule in them runs, markers inside included; this now also holds for event and resource reads. `tryTick` and the `this-tick-order` lint check the same at runtime (`OrderIssue.kind` gains `"unflushedWriter"`); `tryTick` checks each schedule once. Transition schedules and bundles carry their order (a sixth / seventh type parameter, defaulting to any order).
  - **Fix: a `Game.Query(...)` written inline in a spec keeps omitted lists empty.** Without `with` (or `without`, `filters`, relation lists) an inline query in `queries: { ... }` took the spec's widened list type (every component), so it proved every component to `despawn` and `getHandle`. Omitted lists are now `[]` wherever the query is written.
  - **Devtools read declared command permissions.** `describe()` lists each system's permissions (`SystemDescription.commands`) and indexes `spawns` / `inserts` / `removes` as component writers, so `component-never-read` covers components only commands write. `relation-failure-never-read` also fires for a declared `relates` before any command ran. New `command-permission-unused` lint (info): on a debug runtime, "X may insert C but never did in this session" for systems that ran. `session.why(entity, Component)` names the systems whose `spawns` could have spawned the entity.
  - **Ignored tick failures are reported (debug only).** A failed `tick` / `tryTick` result whose `ok` nobody read is reported as a `failure.ignored` trace and host event (`frame`, `schedule`, `system`, `error`, `skipped`: the systems that did not run, `when: "next-tick" | "session-end"`) at the start of the next tick, or by the new `debug.checkIgnoredFailures()`. Core emits only. Devtools: `Session.run` stops with `reason: "ignored-failure"`, `report()` / `journal()` show "tick failure ignored: Load failed with "level file missing"; 2 later systems did not run (not read before the next tick)", the replay recorder saves on it (`saveOn.failure`), and the monitor raises an alert.

### Patch Changes

- 358401a: Link the bevy-ts migration guide from each published package README.

## 0.6.0

### Minor Changes

- 130cb6e: Rename the package family from `@typeonce/bevy-ts*` to `@typeonce/ritmo*`.
  Update imports, workspace dependencies, type identity markers, examples, and
  documentation together. There are no compatibility aliases; use the matching
  Ritmo package for each previous Bevy TS package. The separate release preparation
  change coordinates the repository rename and retirement of the generated
  documentation site.
  Use "The agent-first type safe ECS runtime" in package metadata,
  documentation, and brand assets.
- a1f18a8: Two fixes:

  - **Snapshots keep entity scopes.** `snapshot()` now saves scope membership (`scopes`: per scope name, its members' ids) and `restore()` rebuilds it, so `despawnScope` finds restored entities. The format moves to version 2. Version 1 snapshots had no scopes and are rejected with `UnsupportedVersion` instead of being restored with every scoped entity loose. Invalid membership (an id that is not a saved entity, or one in two scopes) fails with `InvalidScope`.
  - **RenderSync follows membership.** A node now exists exactly while its entity has the renderable, the transform, and every required `select` slot. It is created whichever of them arrives last, and destroyed when any of them is removed (before, only the renderable's arrival and removal counted). The redundant despawn read is gone, because despawns are recorded as removals.

### Patch Changes

- a8e0473: Retire the generated documentation site and point package homepages, source links,
  and issue links to the Ritmo repository in the Typeonce GitHub organization.
  Keep source JSDoc and repository guides, including the Pixi walkthrough in its
  example README.

## 0.5.0

## 0.4.0

### Minor Changes

- e2b2275: New package `@typeonce/bevy-ts-render`: the renderer-agnostic part of `@typeonce/bevy-ts-pixi`, the entity-keyed node registry (`NodeRegistry.make`) and the render sync systems (`RenderSync.system`, `RenderSync.interpolate`), for games drawn with Three.js, the DOM, or any other renderer.

  **Breaking:** import `NodeRegistry` and `RenderSync` from `@typeonce/bevy-ts-render`. Pixi exports only `PixiNodeRegistry`, with `make(container)` replacing `NodeRegistry.inContainer(container)`. The platform-prefixed adapter implements the generic registry contract and is provided through the existing typed runtime service API. The old Pixi modules and re-exports are removed immediately. Pixi depends only on the render package, dropping its unused browser and core dependencies.

  This combines the four planned steps into one 0.4.0 release of the fixed package group.

  - `Game.Schedule.pauseWhen` retains event-reader cursors during a pause. Ordinary `when` gates still discard messages across mode changes and take precedence over pause gates in either nesting order. Stream capacity bounds retention, and debug traces expose whether a skipped run held messages.
  - A system's optional `local` factory owns scratch state per runtime, shared by gated copies. Locals are neither rolled back nor snapshotted and are rebuilt after successful restore. Debug descriptions show which systems declare them.
  - Optional and conditional local factories preserve `undefined` in the callback type. Factories allocate fresh scratch state without side effects; mode changes preserve locals, and values needing cleanup belong in host-managed services.
  - `runtime.send` immediately publishes a schema event from the host at a fresh tick. Calls during a tick or with unknown descriptors throw. Unread host messages survive restore without replaying to readers that already consumed them. Devtools trace sends and include external producers in event lints.
  - **Breaking:** `EntityId` and `Handle` are branded numbers. Replace `id.value` and `handle.value` with `id` and `handle`. Handles now compare by numeric identity and work as `Set` keys without allocating objects. `decodeHandle` and `Decode.handle` accept only positive integer numbers. Object-shaped handles are rejected, including inside snapshots; snapshots write numbers.
  - The guides cover fallible lookups, inspector machine reads, `Query.Cells`, shared access objects, simulation-owned time, and seeded random state. `Feature` remains supported and is documented in the package-authoring guide.

## 0.3.0

### Minor Changes

- 2b0fb7e: Add `Game.Condition.check(name, access, predicate)` (types in `@typeonce/bevy-ts/Condition`): a run condition computed by ordinary code, so conditions need no growing set of combinators. A check declares its reads like a system and receives them read-only. It may read resources, machines, and queries with no write slots and no `added`/`changed` filters; events, transition events, removed/despawned reads, relation failures, and services are compile errors, as are other games' descriptors and non-boolean predicates. Its reads become requirements of whatever it gates, through `not`/`and`/`or`, a system's `when`, and `Schedule.when`. Checks are evaluated before each gated system against committed values, so they see writes from earlier systems in the same run, and they never advance the world tick or a reader cursor. A throwing predicate propagates like a throwing system. Devtools render checks as `check(name)` and count their reads as the gated system's reads.

  Conditions now carry their requirements in one type-level field, read with `ConditionNeeds` / `ConditionNeedsFromConditions`. `MachineNeedsFromCondition(s)` remain and extract only the machines. `InputCapture.system` and `RenderSync` (`system`, `interpolate`) pass a check's requirements through their `when` option.

- c4d1add: Debug visibility for risks that types cannot rule out.

  - `Debug.Handle.population()` returns the live entity count and the number of entities per component. It is cheap enough to sample every frame.
  - A new info lint, `read-before-write`, names systems that read a component, resource, or event earlier in a schedule than the first system that writes it there, so they see the previous run's value (for events, one run late).
  - Devtools sessions warn with `non-finite-value` when any traced component write, resource write, event, spawn, or insert contains NaN or an infinity. The warning names the system, the entity, and the path.
  - Runs sample the population every frame. They return `entities` (start, peak, end) and `growing`, and warn with `population-growing` when a component's lowest count rises through every quarter of a run of at least 60 frames.
  - `run()` lists the warnings it raised, both as text and in `warnings`. `report()` ends with the current population.

- 94bdc32: Add `Descriptor.State(name, states, { transitions? })`: a component whose value is one of a closed set of states. It behaves like any other component (queries, change detection, rollback), and its constructor validates the value, so `setRaw` and snapshot restore reject unknown states. Its write cell adds `transition(from, to)`, a compare-and-set that writes `to` only while the state is still `from` and otherwise returns a `StateMismatch` failure (`Query.StateMismatchError`) without writing. With a `transitions` graph, which must list every state, a pair the graph does not allow is a compile error. Without a graph, any pair of states is accepted.

### Patch Changes

- bd9bdd5: `Result.all([a, b])` now infers a tuple, so the success value keeps each position's type (`readonly [number, string]` instead of `readonly (string | number)[]`).
- bd9bdd5: Fix spawn and insert entries accepting a value of the wrong component. In a schema with two or more components, `spawn([Health, "a name"])` compiled because entries were typed as "any schema descriptor with any schema value". Each descriptor is now paired with its own value type, so these entries are compile errors. Code that compiled only because of this hole now reports the mismatch.
- bd9bdd5: Declare the supported TypeScript range: an optional `typescript >=5.9` peer dependency. The type tests now run on every TypeScript version from 5.9 up.

## 0.2.0

### Minor Changes

- 4b3a312: Removed-component and despawned-entity records are now kept until every system that reads them has run, like events. A render schedule ticked once after several fixed updates sees every despawn instead of only those from the last two `tick(...)` calls, so renderer mirrors such as `RenderSync` no longer leak nodes when the simulation catches up. A system skipped by its run conditions keeps its position and sees the removals when it runs again, matching `added`/`changed`. Each log is capped at `Runtime.streamCapacity` entries; the debug trace reports a `missed` read only when entries were dropped at that cap.
- 4b3a312: Add `Game.Schedule.when(conditions, ...entries)` (and `Schedule.when`): a schedule whose systems run only while every condition passes, in addition to their own `when`. It gates a whole group, nested schedules included, so a game-wide mode (playing, paused, hit-stop) no longer has to be repeated on each system. Marker steps in the group still run. The machines the conditions read become requirements of the schedule, so a runtime without them is rejected at compile time. A gated system shares change detection and event cursors with the original (`SystemDefinition.base`), so it is still one reader.

### Patch Changes

- 4b3a312: Building a schedule with an entry that is not a system, a schedule, or a marker step (for example an import that is `undefined` at runtime) now throws `Schedule entry N is not a system, a schedule, or a marker step: got …` instead of failing deep inside with `Cannot read properties of undefined`. The docs also show typing helpers that receive `get()` values as `ReadonlyValue<T>`, so they need no casts.

## 0.1.1

### Patch Changes

- c95a102: First release published from CI through npm trusted publishing, with provenance attestations. Declarations are now verified against consumers on both TypeScript 7 and TypeScript 6. No API or output changes.
