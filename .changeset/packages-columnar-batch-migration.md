---
"@typeonce/ritmo-render": patch
"@typeonce/ritmo-pixi": patch
"@typeonce/ritmo-browser": patch
"@typeonce/ritmo-devtools": patch
"@typeonce/ritmo-netcode": patch
---

Migrate internal query iteration to `@typeonce/ritmo`'s chunked SoA columnar batch API and hoist steady-state `RenderSync` iteration for lower frame time and allocations.

When upgrading games that use `Invariant.fromInspector`, `Session.make({ labels })`, or `RenderSync.system` alongside `@typeonce/ritmo`, update your game-side inspectors and components for the columnar batch API:

- **`queries.x.data` and `each()` in inspectors / invariants** (or use `queries.x.rows()` for detached plain `{ id, values }` entries):

  ```diff
  - const health = queries.player.each().map((entity) => queries.player.data.health.get(entity))
  + const bad: Array<number> = []
  + for (const { count, health } of queries.player.each()) {
  +   for (let i = 0; i < count; i++) if (health[i]! < 0) bad.push(health[i]!)
  + }
  ```

- **`entity.id` / `match.id` in label inspectors** (`entities[i]!` and `match` are the entity id itself):

  ```diff
  - new Map(queries.players.each().map((entity) => [entity.id, "player"] as const))
  + new Map(queries.players.rows().map((row) => [row.id, "player"] as const))
  ```

- **Optional component columns and presence checks (`data.x.has(match)`):** an optional component column is `undefined` for the whole batch when absent (`if (batch.burning !== undefined)`); on a resolved match from `get`/`single`, use `queries.x.read(match, "burning") !== undefined`.

- **`each().length` in invariants and inspectors** now counts batches (one per set of components, split every 4096 entities):

  ```diff
  - const total = queries.buildings.each().length
  + const total = queries.buildings.count()
  ```

- **Plain number ids** stored in game data need `Entity.isHandle(Root)` before passing them to `queries.x.get(handle)` (or `Game.Entity.id(handle)` for `lookup.*` / `commands.*`).

- **Numeric transient components** (such as animation frame counters in `RenderSync`) pass `0`:

  ```diff
  - const Frame = Descriptor.TransientComponent<number>()("Game/Frame")
  + const Frame = Descriptor.TransientComponent(0)("Game/Frame")
  ```
