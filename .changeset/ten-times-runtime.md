---
"@typeonce/ritmo": minor
"@typeonce/ritmo-browser": patch
"@typeonce/ritmo-render": patch
---

Speed up core ECS storage, query execution, command queueing, resource/machine access, schedule dispatch, browser input snapshots, and render interpolation:

- Replace per-entity `Map` records, per-entity held component arrays, and per-component `Set` membership tables with paged record arrays, 32-bit `heldMask` (+ lazy overflow words for >32 components), sorted page traversal with live-page bounds, and pooled page buffers.
- Share structural query caches (`StructuralCache`) across queries with identical component masks, share cross-system `changed(X)` results via `ChangedQueryCache`, precompile bitmask matchers, specialize monomorphic `rows()` builders, and page-cache `optional` slot accessors.
- Replace per-command closures and `Set` tracking with a flat structure-of-arrays command buffer (`CommandBuffer`), shared phantom draft proof, and contiguous same-run spawn range tracking.
- Index runtime resources, committed machine states, and emitted event batches into flat slots; precompile schedule steps with constant-folded conditions; convert `QueryHandle` to a class to eliminate `wrong call target` deoptimizations across rewinds; and skip snapshot encoder passes and rewind diffing when unused.
- Cache steady-state input snapshots across idle/held frames in `@typeonce/ritmo-browser` (`Keyboard`, `Pointer`, `Gamepad`, `Controls`) and hoist the `blend` branch out of the entity loop in `@typeonce/ritmo-render` (`RenderSync.interpolate`).
