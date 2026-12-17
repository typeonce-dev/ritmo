# @typeonce/ritmo-render

## 0.30.0

### Patch Changes

- 8a7704e: Use `System.readRemoved(...)` in `RenderSync` to match `@typeonce/ritmo`'s opt-in lifecycle reads.
- 723d24a: Use standalone `Query.added`, `Query.changed`, and `Query.anyOf` from `@typeonce/ritmo/Query` in `RenderSync.system`.
- 409f36f: Migrate internal query iteration to `@typeonce/ritmo`'s chunked SoA columnar batch API and hoist steady-state `RenderSync` iteration for lower frame time and allocations.
  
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
- Updated dependencies [b39d680]
- Updated dependencies [8a7704e]
- Updated dependencies [723d24a]
- Updated dependencies [409f36f]
- Updated dependencies [be80b05]
- Updated dependencies [e37bb90]
- Updated dependencies [76772a5]
- Updated dependencies [409f36f]
- Updated dependencies [afa6ce2]
- Updated dependencies [e0bbee9]
- Updated dependencies [6d8874e]
- Updated dependencies [4397842]
- Updated dependencies [2ff6778]
- Updated dependencies [cc178f3]
- Updated dependencies [5e42d50]
  - @typeonce/ritmo@0.30.0

## 0.29.0

### Patch Changes

- Updated dependencies [191f14d]
  - @typeonce/ritmo@0.29.0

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
- 622a2be: Add static schedule/render devtools lints and two oxlint rules to close the remaining guardrail gaps:
  
  - **`@typeonce/ritmo` & `@typeonce/ritmo-devtools` & `@typeonce/ritmo-render`:**
    - `debug.describe()` / `ritmo-devtools lint` now warns on `queued-commands-unapplied` (schedule queues commands without trailing `applyDeferred()` / `applyStateTransitions()`), `rendersync-written-renderable` (a simulation system writes a component used as `RenderSync`'s renderable), and `render-writes-saved-world` (a `describe`-only render schedule writes saved components/resources/machines), and promotes `read-before-write` on transient resources to a warning.
  - **`@typeonce/oxlint-plugin-ritmo`:**
    - `ritmo/no-duplicate-name`: reports duplicate literal `Game.StateMachine` / `Game.EntityScope` names in the same scope.
    - `ritmo/no-mutate-after-write`: reports mutating a local object/array after passing it to `set`, `setRaw`, `emit`, or spawn/insert commands.

### Patch Changes

- 0d75ad0: The README and JSDoc examples declare each component with `Descriptor.ConstructedComponent(schema)` (saved) or `Descriptor.TransientComponent<T>()` (not saved).
- 0dd9af9: Speed up core ECS storage, query execution, command queueing, resource/machine access, schedule dispatch, browser input snapshots, and render interpolation:
  
  - Replace per-entity `Map` records, per-entity held component arrays, and per-component `Set` membership tables with paged record arrays, 32-bit `heldMask` (+ lazy overflow words for >32 components), sorted page traversal with live-page bounds, and pooled page buffers.
  - Share structural query caches (`StructuralCache`) across queries with identical component masks, share cross-system `changed(X)` results via `ChangedQueryCache`, precompile bitmask matchers, specialize monomorphic `rows()` builders, and page-cache `optional` slot accessors.
  - Replace per-command closures and `Set` tracking with a flat structure-of-arrays command buffer (`CommandBuffer`), shared phantom draft proof, and contiguous same-run spawn range tracking.
  - Index runtime resources, committed machine states, and emitted event batches into flat slots; precompile schedule steps with constant-folded conditions; convert `QueryHandle` to a class to eliminate `wrong call target` deoptimizations across rewinds; and skip snapshot encoder passes and rewind diffing when unused.
  - Cache steady-state input snapshots across idle/held frames in `@typeonce/ritmo-browser` (`Keyboard`, `Pointer`, `Gamepad`, `Controls`) and hoist the `blend` branch out of the entity loop in `@typeonce/ritmo-render` (`RenderSync.interpolate`).
- Updated dependencies [a9fbb07]
- Updated dependencies [1028e89]
- Updated dependencies [f90a68a]
- Updated dependencies [622a2be]
- Updated dependencies [6ad99bc]
- Updated dependencies [ac949dc]
- Updated dependencies [568ff57]
- Updated dependencies [497364e]
- Updated dependencies [f791874]
- Updated dependencies [3d42a23]
- Updated dependencies [322f61d]
- Updated dependencies [b75a7d6]
- Updated dependencies [72c7da6]
- Updated dependencies [0dd9af9]
- Updated dependencies [84591c9]
  - @typeonce/ritmo@0.28.0

## 0.27.0

### Patch Changes

- Updated dependencies [7828818]
  - @typeonce/ritmo@0.27.0

## 0.26.0

### Patch Changes

- Updated dependencies [67cf6be]
  - @typeonce/ritmo@0.26.0

## 0.25.0

### Patch Changes

- Updated dependencies [ddfca6f]
- Updated dependencies [cd6bb2e]
- Updated dependencies [989049f]
- Updated dependencies [3481d8f]
- Updated dependencies [bec95ec]
  - @typeonce/ritmo@0.25.0

## 0.24.0

### Patch Changes

- Updated dependencies [2bbc1ef]
- Updated dependencies [d2f2543]
  - @typeonce/ritmo@0.24.0

## 0.23.0

### Minor Changes

- 3037822: **Breaking, and it still compiles: a renderable a system writes with a new value now destroys and makes its node again on every write.** Count your `create` calls after upgrading: a town whose houses, trees, and fields kept writing their renderables went from 142 nodes made in 5 minutes of play to 59,445, and every effect on those nodes restarted each time.
  
  **A `RenderSync` node follows its renderable.** A node used to be made once per entity id from the renderable's value at that time and only applied after, so an entity whose renderable a system changed (a relabel, an evolve) kept the node of its old value, and after a rewind an entity spawned under an id already drawn (an enemy where a predicted bullet was) was drawn with the other entity's node for its whole life. Now, when an entity's renderable value is no longer the one its node was made from, `RenderSync.system` destroys the node, calls `create` with the new value, and then `apply`. Writing an equal value keeps the node and runs no extra `apply`: values are compared as plain data (arrays and plain objects by their entries). Nothing changes for a renderable that is set at spawn and never written.
  
  What a game sees differently: a renderable written with a new value each tick now makes its node again each tick. Move data that changes while the node lives (an animation `frame`, a `tint`, a facing) out of the renderable into its own component, list it in `redrawOn`, and set it in `apply`:
  
  ```diff
  -const Sprite = Descriptor.Component<{ texture: string; frame: number }>()("Game/Sprite")
  +const Sprite = Descriptor.Component<{ texture: string }>()("Game/Sprite")
  +const Frame = Descriptor.Component<number>()("Game/Frame")
  
   RenderSync.system(Game, {
     renderable: Sprite,
  +  select: { frame: Game.Query.read(Frame) },
  +  redrawOn: [Frame],
  -  apply: (node, { renderable }) => node.gotoAndStop(renderable.frame)
  +  apply: (node, { data }) => node.gotoAndStop(data.frame.get())
   })
  ```
  
  Or key the sync on a component that never changes after spawn, and read the one systems write through a required `select` slot:
  
  ```diff
   RenderSync.system(Game, {
  -  renderable: House,
  +  renderable: Tile,
  +  select: { house: Game.Query.read(House) },
  +  redrawOn: [House],
  -  apply: (node, { renderable }) => node.update(renderable)
  +  apply: (node, { data }) => node.update(data.house.get())
   })
  ```
  
  A game that listed its renderable in `redrawOn` and wrote an `apply` redoing what `create` did can drop both: a new value makes the node again.

### Patch Changes

- ca0544d: `RenderSync` finds a node's parent with `lookup.related`, since core removed `lookup.parent`. No change for games.
- d2970e8: `RenderSync` stays correct across `runtime.restore`, which no longer reports the replaced world's entities as despawned: when its removal reads are lagged it destroys every node whose entity no longer matches, as before, and also the node of every entity added since, so an id the save gave to another entity gets a new node made from that entity's values. No change for games.
- 6704ce1: The `RenderSync.interpolate` example declares its game's root and passes it to `Schema.bind`, which now takes one.
- Updated dependencies [5a16a40]
- Updated dependencies [148ec5f]
- Updated dependencies [4df0496]
- Updated dependencies [4df0496]
- Updated dependencies [0dd0a84]
- Updated dependencies [51a0b7f]
- Updated dependencies [dff932a]
- Updated dependencies [dfe3432]
- Updated dependencies [52d6a6f]
- Updated dependencies [02ca2a4]
- Updated dependencies [7e416f5]
- Updated dependencies [40f60e7]
- Updated dependencies [51efba5]
- Updated dependencies [5f9fe33]
- Updated dependencies [1b83e0c]
- Updated dependencies [ca0544d]
- Updated dependencies [4a32ad1]
- Updated dependencies [917001b]
- Updated dependencies [0f4a5fe]
- Updated dependencies [4df0496]
- Updated dependencies [02b8683]
- Updated dependencies [791517f]
- Updated dependencies [4fc0728]
- Updated dependencies [207e611]
- Updated dependencies [d2970e8]
- Updated dependencies [c99b968]
- Updated dependencies [08c0c91]
- Updated dependencies [78683e7]
- Updated dependencies [04d2a9d]
  - @typeonce/ritmo@0.23.0

## 0.22.0

### Patch Changes

- Updated dependencies [82a11f4]
  - @typeonce/ritmo@0.22.0

## 0.21.0

### Minor Changes

- d1d864d: **Breaking: the packages require Node 22 or newer (Node 20 reached end of life on 2026-04-30).** `engines.node` is `>=22` for `@typeonce/ritmo`, `-browser`, `-render`, `-pixi`, `-math`, and `-netcode`; `>=22.12` for `@typeonce/oxlint-plugin-ritmo` (oxlint's own floor); `>=22.15` for `@typeonce/ritmo-devtools` (unchanged); and `>=22.19` for `@typeonce/ritmo-tools` (what `@effect/platform-node` needs). On Node 20, upgrade Node: `nvm install 22` (or 24), or `"node": ">=22"` in your CI's setup step.

### Patch Changes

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
  
  `Entity.EntityRef` now takes `<S, Root, Proves, Lacks, Relates>`. `Entity.EntityMut`, `Entity.ref`, and `Entity.mut` are removed: only a query produces an entity.
  
  The type checks are the same or stricter: a read slot has no `set`, a slot rejects an id or an entity whose query does not prove its component, and entities carry their proofs to `commands`.
  
  **Kept values changed.** `queries.x.data` kept past its run throws, as a kept match did. A kept entity no longer throws by itself: it keeps naming its entity, reading its current value, and throws once the entity no longer holds the component. It never reads another entity, since ids are never reused, but it does not re-check the query, so an entity that left through `without` stays readable. To follow an entity across runs and re-check the query, keep `entity.id` and resolve it with `queries.x.get(id)`, as before.
  
  `RenderSync` callbacks are unchanged: `context.data.x.get()` still works. Lint messages name the new forms.
- Updated dependencies [50597a8]
- Updated dependencies [15e5aa9]
- Updated dependencies [6b7df96]
- Updated dependencies [d1d864d]
- Updated dependencies [f30c9c6]
- Updated dependencies [d989c0b]
- Updated dependencies [027634b]
- Updated dependencies [87466e9]
  - @typeonce/ritmo@0.21.0

## 0.20.0

### Patch Changes

- Updated dependencies [b5f78e7]
- Updated dependencies [7b0dcd2]
- Updated dependencies [b101512]
- Updated dependencies [7853fea]
- Updated dependencies [72f2c40]
  - @typeonce/ritmo@0.20.0

## 0.19.1

### Patch Changes

- @typeonce/ritmo@0.19.1

## 0.19.0

### Patch Changes

- Updated dependencies [6e69a51]
- Updated dependencies [612c30a]
- Updated dependencies [832169a]
- Updated dependencies [818ad0b]
- Updated dependencies [1a36354]
  - @typeonce/ritmo@0.19.0

## 0.18.0

### Patch Changes

- Updated dependencies [8322cd7]
  - @typeonce/ritmo@0.18.0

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

### Patch Changes

- 9346953: The `@typeonce/oxlint-plugin-ritmo` README lists built-in oxlint rules that pair well with Ritmo, each with the Ritmo mistake it catches: a `Result` checked with `if` instead of `.ok`, a switch over a closed set that misses a new member, an asset load or upload that is never awaited, `[object Object]` in HUD text, and oxlint's default `correctness` rules. The type-aware ones need `oxlint-tsgolint` and `oxlint --type-aware`.

  The packages' sources pass these rules: unnecessary type assertions and default type arguments are gone, unused imports are removed, and switches over closed sets name every member. The published types are the same types, written without their default arguments.

- Updated dependencies [15c55ac]
- Updated dependencies [39aeaf4]
- Updated dependencies [9346953]
- Updated dependencies [db0804a]
- Updated dependencies [3d1f862]
  - @typeonce/ritmo@0.17.0

## 0.16.1

### Patch Changes

- @typeonce/ritmo@0.16.1

## 0.16.0

### Patch Changes

- 9b0379e: **Every JSDoc `@example` now compiles against the current API.** Examples are type-checked in CI as a game would import them, so they no longer cite exports that do not exist or call them with the wrong arguments. What changed in meaning:

  - `Game.Runtime.make(...)` with a constructed resource (a `Clock.resource`, a `Descriptor.ConstructedResource`) returns a `Result` that may fail: the examples check `ok` instead of reading `.value`.
  - A captured input resource is typed from its source: `Descriptor.TransientResource<InputCapture.SnapshotOf<typeof KeyboardInput>>()`, not `Keyboard.Snapshot<...>`.
  - `Netcode.seats(...)` returns a `Result`: check it instead of `.value!`.
  - `Lint.Target<typeof Game.schema, typeof Root>` takes the schema root second.
  - `NodeRegistry.make` infers the node type from `attach`'s parameter, with no explicit generic.

- Updated dependencies [9b0379e]
- Updated dependencies [be9af72]
- Updated dependencies [9b0379e]
- Updated dependencies [9290521]
- Updated dependencies [9290521]
- Updated dependencies [1b55d21]
  - @typeonce/ritmo@0.16.0

## 0.15.0

### Minor Changes

- b58d75b: **Child entities' nodes attach under their parent's node.** `RenderSync.system(Game, { ..., hierarchy: Attached })` takes a `Descriptor.Hierarchy` of the game: a child's node is added under its parent's node instead of the root, so the renderer composes the transforms and `apply` sets the child's local transform. A child moves when its parent changes, is removed, or gains or loses its node, in the same run; parents move before their children. Despawning a parent despawns its children, so their nodes go with it. A parent that only loses its renderable hands its children's nodes back to the root.

  ```ts
  const { relation: Attached } = Descriptor.Hierarchy(
    "Game/Attached",
    "Game/Attachments"
  );
  const Render = RenderSync.system(Game, {
    name: "Game/Render",
    renderable: Body,
    transform: Position,
    registry: Sprites,
    hierarchy: Attached,
    create,
    apply,
  });
  ```

  - A `Descriptor.Relation` as `hierarchy` does not compile (`hierarchy must be a Descriptor.Hierarchy relation`), and neither does a relation missing from the schema (`hierarchy must be a relation of the game's schema`).
  - `NodeRegistry` keeps the node tree: `ensure(entity, create, parent?)` creates a node under a parent's node, `reparent(entity, parent)` moves one (and refuses a loop), and `parents` maps each nested node's entity to its parent's. `remove` moves a removed node's children back to the root before detaching it, and `clear` detaches children before their parents.
  - `PixiNodeRegistry.make(container)` adds a node with `(parent ?? container).addChild(node)`. Its nodes must be able to hold children (`addChild` and `removeChild`, as every Pixi display object has); otherwise it does not compile (`each node must be a container`).
  - **Breaking: `RegistryOptions.attach` receives the parent node**, `(node, parent: Node | undefined)`, `undefined` meaning the root, and is also called to move an attached node, so it must take the node out of its current parent. A one-parameter `attach` still compiles but puts every node on the root, so a game passing `hierarchy` sees children unattached. Update a custom registry:

    ```diff
     NodeRegistry.make<Mesh>({
    -  attach: (mesh) => scene.add(mesh),
    -  detach: (mesh) => scene.remove(mesh)
    +  attach: (mesh, parent) => (parent ?? scene).add(mesh),
    +  detach: (mesh) => mesh.removeFromParent()
     })
    ```

  - **Breaking: a hand-written `NodeRegistry<Node>` object needs `reparent` and `parents`**, and `ensure` takes an optional `parent`. Build registries with `NodeRegistry.make` instead of implementing the interface.
  - **Breaking: `PixiNodeRegistry.make`'s nodes must have `addChild` and `removeChild`.** Pixi display objects already do; a test double adds the two methods.

### Patch Changes

- Updated dependencies [3a195b7]
- Updated dependencies [d01a735]
- Updated dependencies [45458dc]
- Updated dependencies [c75daff]
- Updated dependencies [b77b17d]
- Updated dependencies [c20f20b]
- Updated dependencies [01959dd]
- Updated dependencies [637fa1f]
- Updated dependencies [44e9b42]
  - @typeonce/ritmo@0.15.0

## 0.14.0

### Patch Changes

- Updated dependencies [c3719a5]
- Updated dependencies [70d054e]
- Updated dependencies [adb4066]
- Updated dependencies [97e95fb]
- Updated dependencies [dbfbd9d]
- Updated dependencies [343660e]
- Updated dependencies [d24258e]
- Updated dependencies [cfe332a]
- Updated dependencies [8aa1e85]
  - @typeonce/ritmo@0.14.0

## 0.13.0

### Patch Changes

- Updated dependencies [791b52a]
- Updated dependencies [b3d6502]
- Updated dependencies [835f6ba]
  - @typeonce/ritmo@0.13.0

## 0.12.0

### Patch Changes

- Updated dependencies [04a2ac7]
  - @typeonce/ritmo@0.12.0

## 0.11.0

### Patch Changes

- e46f284: **Documentation pass over every public module.** Every export has JSDoc saying what it is for and which neighbouring API to use instead; examples that no longer compiled (`Session.make` without `hostClock`, `Replay.session`, the `Pointer` rebind) are fixed; `Debug.Lint` lists every lint code the runtime emits. The `stale-target` lint's fix now names `queries.x.getHandle(handle)`.
- Updated dependencies [778301a]
- Updated dependencies [866bcff]
- Updated dependencies [e46f284]
  - @typeonce/ritmo@0.11.0

## 0.10.0

### Patch Changes

- 7002f4d: **Everything a game's agent needs now ships with the packages, and `ritmo-devtools lint` reports simulation modules the lint rules miss.**

  - **Breaking: `ritmo-devtools lint` fails on an uncovered simulation module.** Every module the entry loads that the `ritmo/keep-simulation-headless` override in `.oxlintrc.json` does not cover is reported as `uncovered-simulation-module`, and the command exits 1. Add the module (or its folder) to the simulation override's `"files"`, or stop importing values from it. Modules loaded only inside `lintTarget` are not checked. Requires Node 22.15 or newer (`engines.node` is now `>=22.15`).
  - **An agent skill ships with `@typeonce/ritmo`** in `skills/ritmo/SKILL.md`, for every change: where the docs are, and principles for where a game's code and state belong. Link it into the folder the game's agent reads skills from, for example `ln -s ../../node_modules/@typeonce/ritmo/skills/ritmo .agents/skills/ritmo`. `SETUP.md` in `@typeonce/ritmo` is the one-time setup: the base packages and checks every game uses, the add-ons, and linking the skill.
  - **Every package ships its `CHANGELOG.md`.** The upgrade notes for 0.8.0 and 0.9.0 are in the `@typeonce/ritmo` changelog.
  - **JSDoc corrections.** Examples no longer provide randomness or time as services (use the `Random` resource and `Clock`), the `Command` module example declares its commands, inspector docs state that `added`/`changed` reads report records since the inspector's previous evaluation, and every example uses prefixed names (`"Game/Position"`). Guidance that lived only in the repository's guides (spawn order, `ReadonlyValue` helpers, re-entering a state, `thisTick` and plugin systems, service effects and rollback) is now in the JSDoc.
  - Package READMEs link other packages' READMEs by GitHub URL, so the links work on npm.

- Updated dependencies [7002f4d]
- Updated dependencies [388a696]
  - @typeonce/ritmo@0.10.0

## 0.9.0

### Patch Changes

- 330246e: **Safety follow-ups from a second review.** Each closes a way a game could go wrong silently; see Upgrading under 0.9.0 in the `@typeonce/ritmo` CHANGELOG.md.

  - **A `SpawnedId` is valid only in the run that spawned it.** Kept in a closure or resource and passed to `commands.despawn` / `commands.remove` in a later run, it could name an entity despawned meanwhile whose id was reused. Such a command is now skipped, traced as a `staleTarget` effect, and reported by the new `stale-target` lint (`Debug.StaleTarget`). Keep the entity id or a handle and resolve it through a query.
  - **`any` and `never` are not descriptor values.** `Descriptor.Component<any>()`, `Resource`, `Event`, `Service`, and the transient variants fail at the constructor: `any` turned off every check on the descriptor, and `never` erased the fragment listing it.
  - **A saved component cannot require a transient one.** `Schema.bind` rejects `Schema.requires(Ghost, Trail)` when only `Trail` is transient: a restore brought `Ghost` back without it. A transient requirer may still require a transient component.
  - **Queries with `added` / `changed` filters have no lookups.** `get`, `getHandle`, `single`, `children`, and `descendants` failed with `QueryMismatch` whenever the target had not changed since the system's previous run; they no longer compile there. Declare a second query without filters to resolve entities. `each()` and `singleOptional()` are unchanged. The handle types are now `QueryIteration` and `QueryLookups` (`QueryHandle` combines them).
  - **A transition's exit phase is one transaction.** When a system in `onExit` / `onTransition` fails, everything the phase did (component writes, resources, events, queued next states and commands, stream positions) is undone and the transition stays queued, so the retry starts from the same state instead of running the earlier exit systems twice. These schedules can no longer contain `applyDeferred()`.
  - **A service or machine provided twice does not compile.** `Runtime.services` / `Runtime.machines` kept the last of two provisions; the second now fails, naming it.
  - **`RenderSync` recovers from dropped removals.** After a pause longer than a stream keeps entries, the removals it missed left nodes on screen; when its removal stream reports `lagged()`, it now destroys every node whose entity no longer matches. Give each `RenderSync.system` its own registry.
  - **New lint `stream-loss-unread`.** On a debug runtime, a reader of events, transition events, removed, despawned, or relation failures that lost entries without checking `lagged()` is a warning, and one reading under `pauseWhen` without checking it is noted (`Debug.StreamLoss`).

- Updated dependencies [c2c32e0]
- Updated dependencies [9cca78b]
- Updated dependencies [6c09482]
- Updated dependencies [ecfd0f1]
- Updated dependencies [d47a4f9]
- Updated dependencies [330246e]
- Updated dependencies [7f2b2dd]
  - @typeonce/ritmo@0.9.0

## 0.8.0

### Minor Changes

- a0fac0a: **`Game.Query.anyOf`.** `anyOf(...filters)` takes two or more `added` / `changed` filters and matches an entity once when any of them passes since the reading system's previous run, for example to redraw when either the position or the sprite changed. Filters listed side by side in `filters: [...]` still all have to pass. `anyOf` does not nest, and `Game.Condition.check` rejects it like every other change filter.

  - `RenderSync.system` now builds one query per sync system (an `anyOf` of its added and changed filters) instead of one query per trigger plus deduplication.
  - `Debug.QueryDescription` gains `anyOf` (one entry per `anyOf` filter, with its `added` and `changed` components); code that builds a `QueryDescription` by hand must add it. The text report prints it as `any of (...)`, and Monitor counts its components as reads.

### Patch Changes

- Updated dependencies [0b22113]
- Updated dependencies [a0fac0a]
- Updated dependencies [0b22113]
- Updated dependencies [a0fac0a]
- Updated dependencies [a580c9c]
- Updated dependencies [a580c9c]
  - @typeonce/ritmo@0.8.0

## 0.7.0

### Patch Changes

- 358401a: Link the bevy-ts migration guide from each published package README.
- Updated dependencies [84eac37]
- Updated dependencies [7ebd9af]
- Updated dependencies [358401a]
  - @typeonce/ritmo@0.7.0

## 0.6.0

### Minor Changes

- c20bbc0: `RenderSync.interpolate` takes a `blend` option for values beyond a 2D position (3D positions, angles, scales), and `place` receives what `blend` returns. Without `blend` only `x` and `y` are blended, so `blend` is now required when a component is not `{ x, y }` or holds other numbers: a `{ x, y, z }` position no longer type-checks while its `z` is silently left unblended.
- 130cb6e: Rename the package family from `@typeonce/bevy-ts*` to `@typeonce/ritmo*`.
  Update imports, workspace dependencies, type identity markers, examples, and
  documentation together. There are no compatibility aliases; use the matching
  Ritmo package for each previous Bevy TS package. The separate release preparation
  change coordinates the repository rename and retirement of the generated
  documentation site.
  Use "The agent-first type safe ECS runtime" in package metadata,
  documentation, and brand assets.

### Patch Changes

- a8e0473: Retire the generated documentation site and point package homepages, source links,
  and issue links to the Ritmo repository in the Typeonce GitHub organization.
  Keep source JSDoc and repository guides, including the Pixi walkthrough in its
  example README.
- a1f18a8: Two fixes:

  - **Snapshots keep entity scopes.** `snapshot()` now saves scope membership (`scopes`: per scope name, its members' ids) and `restore()` rebuilds it, so `despawnScope` finds restored entities. The format moves to version 2. Version 1 snapshots had no scopes and are rejected with `UnsupportedVersion` instead of being restored with every scoped entity loose. Invalid membership (an id that is not a saved entity, or one in two scopes) fails with `InvalidScope`.
  - **RenderSync follows membership.** A node now exists exactly while its entity has the renderable, the transform, and every required `select` slot. It is created whichever of them arrives last, and destroyed when any of them is removed (before, only the renderable's arrival and removal counted). The redundant despawn read is gone, because despawns are recorded as removals.

- Updated dependencies [a8e0473]
- Updated dependencies [130cb6e]
- Updated dependencies [a1f18a8]
  - @typeonce/ritmo@0.6.0

## 0.5.0

### Patch Changes

- @typeonce/bevy-ts@0.5.0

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

### Patch Changes

- Updated dependencies [e2b2275]
  - @typeonce/bevy-ts@0.4.0
