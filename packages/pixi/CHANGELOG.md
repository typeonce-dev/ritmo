# @typeonce/ritmo-pixi

## 0.30.0

### Patch Changes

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
- Updated dependencies [8a7704e]
- Updated dependencies [723d24a]
- Updated dependencies [409f36f]
  - @typeonce/ritmo-render@0.30.0

## 0.29.0

### Patch Changes

- @typeonce/ritmo-render@0.29.0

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

### Patch Changes

- Updated dependencies [a9fbb07]
- Updated dependencies [622a2be]
- Updated dependencies [0d75ad0]
- Updated dependencies [0dd9af9]
  - @typeonce/ritmo-render@0.28.0

## 0.27.0

### Patch Changes

- @typeonce/ritmo-render@0.27.0

## 0.26.0

### Patch Changes

- @typeonce/ritmo-render@0.26.0

## 0.25.0

### Patch Changes

- @typeonce/ritmo-render@0.25.0

## 0.24.0

### Patch Changes

- @typeonce/ritmo-render@0.24.0

## 0.23.0

### Patch Changes

- Updated dependencies [3037822]
- Updated dependencies [ca0544d]
- Updated dependencies [d2970e8]
- Updated dependencies [6704ce1]
  - @typeonce/ritmo-render@0.23.0

## 0.22.0

### Patch Changes

- @typeonce/ritmo-render@0.22.0

## 0.21.0

### Minor Changes

- d1d864d: **Breaking: the packages require Node 22 or newer (Node 20 reached end of life on 2026-04-30).** `engines.node` is `>=22` for `@typeonce/ritmo`, `-browser`, `-render`, `-pixi`, `-math`, and `-netcode`; `>=22.12` for `@typeonce/oxlint-plugin-ritmo` (oxlint's own floor); `>=22.15` for `@typeonce/ritmo-devtools` (unchanged); and `>=22.19` for `@typeonce/ritmo-tools` (what `@effect/platform-node` needs). On Node 20, upgrade Node: `nvm install 22` (or 24), or `"node": ">=22"` in your CI's setup step.

### Patch Changes

- Updated dependencies [d1d864d]
- Updated dependencies [87466e9]
  - @typeonce/ritmo-render@0.21.0

## 0.20.0

### Patch Changes

- @typeonce/ritmo-render@0.20.0

## 0.19.1

### Patch Changes

- @typeonce/ritmo-render@0.19.1

## 0.19.0

### Patch Changes

- @typeonce/ritmo-render@0.19.0

## 0.18.0

### Patch Changes

- @typeonce/ritmo-render@0.18.0

## 0.17.0

### Patch Changes

- Updated dependencies [39aeaf4]
- Updated dependencies [9346953]
  - @typeonce/ritmo-render@0.17.0

## 0.16.1

### Patch Changes

- @typeonce/ritmo-render@0.16.1

## 0.16.0

### Patch Changes

- 9b0379e: **Every JSDoc `@example` now compiles against the current API.** Examples are type-checked in CI as a game would import them, so they no longer cite exports that do not exist or call them with the wrong arguments. What changed in meaning:

  - `Game.Runtime.make(...)` with a constructed resource (a `Clock.resource`, a `Descriptor.ConstructedResource`) returns a `Result` that may fail: the examples check `ok` instead of reading `.value`.
  - A captured input resource is typed from its source: `Descriptor.TransientResource<InputCapture.SnapshotOf<typeof KeyboardInput>>()`, not `Keyboard.Snapshot<...>`.
  - `Netcode.seats(...)` returns a `Result`: check it instead of `.value!`.
  - `Lint.Target<typeof Game.schema, typeof Root>` takes the schema root second.
  - `NodeRegistry.make` infers the node type from `attach`'s parameter, with no explicit generic.

- Updated dependencies [9b0379e]
  - @typeonce/ritmo-render@0.16.0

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

- Updated dependencies [b58d75b]
  - @typeonce/ritmo-render@0.15.0

## 0.14.0

### Patch Changes

- @typeonce/ritmo-render@0.14.0

## 0.13.0

### Patch Changes

- @typeonce/ritmo-render@0.13.0

## 0.12.0

### Patch Changes

- @typeonce/ritmo-render@0.12.0

## 0.11.0

### Patch Changes

- e46f284: **Documentation pass over every public module.** Every export has JSDoc saying what it is for and which neighbouring API to use instead; examples that no longer compiled (`Session.make` without `hostClock`, `Replay.session`, the `Pointer` rebind) are fixed; `Debug.Lint` lists every lint code the runtime emits. The `stale-target` lint's fix now names `queries.x.getHandle(handle)`.
- Updated dependencies [e46f284]
  - @typeonce/ritmo-render@0.11.0

## 0.10.0

### Patch Changes

- 7002f4d: **Everything a game's agent needs now ships with the packages, and `ritmo-devtools lint` reports simulation modules the lint rules miss.**

  - **Breaking: `ritmo-devtools lint` fails on an uncovered simulation module.** Every module the entry loads that the `ritmo/keep-simulation-headless` override in `.oxlintrc.json` does not cover is reported as `uncovered-simulation-module`, and the command exits 1. Add the module (or its folder) to the simulation override's `"files"`, or stop importing values from it. Modules loaded only inside `lintTarget` are not checked. Requires Node 22.15 or newer (`engines.node` is now `>=22.15`).
  - **An agent skill ships with `@typeonce/ritmo`** in `skills/ritmo/SKILL.md`, for every change: where the docs are, and principles for where a game's code and state belong. Link it into the folder the game's agent reads skills from, for example `ln -s ../../node_modules/@typeonce/ritmo/skills/ritmo .agents/skills/ritmo`. `SETUP.md` in `@typeonce/ritmo` is the one-time setup: the base packages and checks every game uses, the add-ons, and linking the skill.
  - **Every package ships its `CHANGELOG.md`.** The upgrade notes for 0.8.0 and 0.9.0 are in the `@typeonce/ritmo` changelog.
  - **JSDoc corrections.** Examples no longer provide randomness or time as services (use the `Random` resource and `Clock`), the `Command` module example declares its commands, inspector docs state that `added`/`changed` reads report records since the inspector's previous evaluation, and every example uses prefixed names (`"Game/Position"`). Guidance that lived only in the repository's guides (spawn order, `ReadonlyValue` helpers, re-entering a state, `thisTick` and plugin systems, service effects and rollback) is now in the JSDoc.
  - Package READMEs link other packages' READMEs by GitHub URL, so the links work on npm.

- Updated dependencies [7002f4d]
  - @typeonce/ritmo-render@0.10.0

## 0.9.0

### Patch Changes

- Updated dependencies [330246e]
  - @typeonce/ritmo-render@0.9.0

## 0.8.0

### Patch Changes

- Updated dependencies [a0fac0a]
  - @typeonce/ritmo-render@0.8.0

## 0.7.0

### Patch Changes

- 358401a: Link the bevy-ts migration guide from each published package README.
- Updated dependencies [358401a]
  - @typeonce/ritmo-render@0.7.0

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

### Patch Changes

- a8e0473: Retire the generated documentation site and point package homepages, source links,
  and issue links to the Ritmo repository in the Typeonce GitHub organization.
  Keep source JSDoc and repository guides, including the Pixi walkthrough in its
  example README.
- Updated dependencies [a8e0473]
- Updated dependencies [c20bbc0]
- Updated dependencies [130cb6e]
- Updated dependencies [a1f18a8]
  - @typeonce/ritmo-render@0.6.0

## 0.5.0

### Patch Changes

- @typeonce/bevy-ts-render@0.5.0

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
  - @typeonce/bevy-ts-render@0.4.0

## 0.3.0

### Patch Changes

- 2b0fb7e: Add `Game.Condition.check(name, access, predicate)` (types in `@typeonce/bevy-ts/Condition`): a run condition computed by ordinary code, so conditions need no growing set of combinators. A check declares its reads like a system and receives them read-only. It may read resources, machines, and queries with no write slots and no `added`/`changed` filters; events, transition events, removed/despawned reads, relation failures, and services are compile errors, as are other games' descriptors and non-boolean predicates. Its reads become requirements of whatever it gates, through `not`/`and`/`or`, a system's `when`, and `Schedule.when`. Checks are evaluated before each gated system against committed values, so they see writes from earlier systems in the same run, and they never advance the world tick or a reader cursor. A throwing predicate propagates like a throwing system. Devtools render checks as `check(name)` and count their reads as the gated system's reads.

  Conditions now carry their requirements in one type-level field, read with `ConditionNeeds` / `ConditionNeedsFromConditions`. `MachineNeedsFromCondition(s)` remain and extract only the machines. `InputCapture.system` and `RenderSync` (`system`, `interpolate`) pass a check's requirements through their `when` option.

- Updated dependencies [2b0fb7e]
- Updated dependencies [c4d1add]
- Updated dependencies [bd9bdd5]
- Updated dependencies [bd9bdd5]
- Updated dependencies [94bdc32]
- Updated dependencies [421a727]
- Updated dependencies [f196f48]
- Updated dependencies [bd9bdd5]
  - @typeonce/bevy-ts@0.3.0
  - @typeonce/bevy-ts-browser@0.3.0

## 0.2.0

### Minor Changes

- 4b3a312: `InputCapture.system(...)` and `RenderSync.system(...)` accept `when`, run conditions like a system's own. A gated capture takes no snapshots meanwhile, so presses stay in the device until it resumes (pauses, hit-stop); a gated render sync catches up on additions, changes, and removals when it runs again. The machines the conditions read are requirements of the generated system.
- 4b3a312: `RenderSync.system`'s `transform` is optional: without it, `apply` runs on creation and on `redrawOn` changes only (callbacks see `transform: undefined`), for games that place nodes every frame some other way. New `RenderSync.interpolate(Game, { registry, previous, current, clock, place })` draws fixed-step movement smoothly: every run it places each node at `previous + (current - previous) * alpha`, with `alpha` from a clock service such as `FixedLoop`'s render callback. Both components must hold `{ x, y }` and the clock must provide `alpha`, checked at compile time.

### Patch Changes

- Updated dependencies [4b3a312]
- Updated dependencies [4b3a312]
- Updated dependencies [4b3a312]
- Updated dependencies [4b3a312]
- Updated dependencies [4b3a312]
- Updated dependencies [4b3a312]
  - @typeonce/bevy-ts-browser@0.2.0
  - @typeonce/bevy-ts@0.2.0

## 0.1.1

### Patch Changes

- c95a102: First release published from CI through npm trusted publishing, with provenance attestations. Declarations are now verified against consumers on both TypeScript 7 and TypeScript 6. No API or output changes.
- Updated dependencies [c95a102]
  - @typeonce/bevy-ts@0.1.1
  - @typeonce/bevy-ts-browser@0.1.1
