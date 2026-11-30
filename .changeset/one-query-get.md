---
"@typeonce/ritmo": minor
"@typeonce/oxlint-plugin-ritmo": patch
---

- **Breaking (`@typeonce/ritmo`):** `queries.x.getHandle(handle)` is removed: `queries.x.get(...)` takes an entity id or a stored handle, in systems and inspectors alike, with the same check `getHandle` made (a handle with an intent component needs a query that proves it, or the call does not compile with `this query does not prove the handle's intent component: select it, or add it to with`). **Fix:** rename the call, and pass the handle itself rather than `Game.Entity.id(handle)`, which skips the intent check:

  ```diff
  - const owner = queries.players.getHandle(shot.owner)
  + const owner = queries.players.get(shot.owner)
  ```

  `Game.Entity.id(handle)` stays, to compare a handle with an entity id.
- **`@typeonce/oxlint-plugin-ritmo`:** `ritmo/no-kept-query-values` tells a game to keep the entity id or store a handle, and resolve either with `queries.x.get(...)`.
