---
"@typeonce/ritmo": minor
---

**Breaking: Opt-in standalone `Query` module for change filters (`Query.added`, `Query.changed`, `Query.anyOf`) and detached row materialization (`Query.rows`).**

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
