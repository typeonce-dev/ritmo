---
"@typeonce/ritmo": minor
---

**Breaking: five holes in the columnar batch API are closed at compile time.** Each was code that compiled and then read or wrote the wrong data. This extends the columnar batch API of this release; none of the fixes it gave change.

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
