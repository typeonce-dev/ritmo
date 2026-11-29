---
"@typeonce/ritmo": minor
"@typeonce/ritmo-browser": patch
"@typeonce/ritmo-render": patch
---

Add `Descriptor.NumericRecord` for unboxed planar numeric record components, and speed up core ECS storage, query execution, command queueing, resource/machine access, schedule dispatch, browser input snapshots, and render interpolation:

- Add `Descriptor.NumericRecord(name, fields, options?)` for flat 1–8 field numeric records (`["x", "y"]`, `["x", "y", "z"]`, etc.) stored in planar `Float64Array` pages identically in debug and release runtimes, with or without options (`meta`, `immutable`). All writes (`set`, `update`, `spawn`, `insert`) reject extra or optional fields at compile time; `Game.Query.changed` compares each declared field by value (`NaN` equals `NaN`, `+0` equals `-0`), so **an equal value written again as a new object is not a change**; and snapshots/`setRaw`/`updateRaw` validate exact keys and finite numbers out of the box. It is not faster everywhere: snapshots and checkpoints of it are cheaper, but each `get()` builds a new object where an ordinary component hands out the one it stores, so it pays in loops over thousands of entities that read and write in place, and can make the tick slower in a game with few entities or one that keeps or passes on the values (the `numeric/read-kept-10k-of-20k` bench case measures that). Time the game's tick on a runtime made without `debug` before and after converting, and keep the faster. Existing `Descriptor.Component` and `Descriptor.ConstructedComponent` descriptors keep their exact `origin/main` boxed reference semantics in both debug and release.

  ```ts
  // Before (boxed object per entity; writing an equal new object counts as changed)
  const Position = Descriptor.ConstructedComponent(z.object({ x: z.number(), y: z.number() }))("Game/Position")

  // After (unboxed planar Float64Array columns in debug and release; writing an equal value is not a change)
  const Position = Descriptor.NumericRecord("Game/Position", ["x", "y"])
  ```
- Replace per-entity `Map` records, per-entity held component arrays, and per-component `Set` membership tables with paged record arrays, 32-bit `heldMask` (+ lazy overflow words for >32 components), sorted page traversal with live-page bounds, and pooled page buffers.
- Share structural query caches (`StructuralCache`) across queries with identical component masks, share cross-system `changed(X)` results via `ChangedQueryCache`, precompile bitmask matchers, specialize monomorphic `rows()` builders, and page-cache `optional` slot accessors.
- Replace per-command closures and `Set` tracking with a flat structure-of-arrays command buffer (`CommandBuffer`), shared phantom draft proof, and contiguous same-run spawn range tracking.
- Index runtime resources, committed machine states, and emitted event batches into flat slots; precompile schedule steps with constant-folded conditions; convert `QueryHandle` to a class to eliminate `wrong call target` deoptimizations across rewinds; and skip snapshot encoder passes and rewind diffing when unused.
- Cache steady-state input snapshots across idle/held frames in `@typeonce/ritmo-browser` (`Keyboard`, `Pointer`, `Gamepad`, `Controls`) and hoist the `blend` branch out of the entity loop in `@typeonce/ritmo-render` (`RenderSync.interpolate`).
