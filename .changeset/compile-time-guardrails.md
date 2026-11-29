---
"@typeonce/ritmo": minor
"@typeonce/ritmo-render": minor
"@typeonce/ritmo-pixi": minor
"@typeonce/ritmo-browser": minor
"@typeonce/ritmo-devtools": minor
---

Enforce core, render, browser, and devtools contracts at compile time and eliminate frozen-source crashes in `Replay.recorder`:

- **Breaking (`@typeonce/ritmo`):** `RuntimeServices<any>` is rejected at compile time. **Fix:** bound generic parameters by `RuntimeServices` with no `<any>` (`<const S extends RuntimeServices>(services: S) => ...`).
- **Breaking (`@typeonce/ritmo`):** `Game.Schedule(...)` / `Schedule.Schedule(...)` reject duplicate systems (including via nested schedules) at compile time; `Game.Schedule.onEnter` / `onExit` / `onTransition` reject nested `applyStateTransitions()` (and nested `applyDeferred()` in `onExit`/`onTransition`) at compile time. **Fix:** list each system once per schedule (with a distinct name if needed) and remove forbidden markers from transition schedules.
- **Breaking (`@typeonce/ritmo`):** `Runtime.make({ checkpoints })` and `Descriptor` `meta` (`unit`, `hint`, `range`) require valid literal values at compile time (rejecting both invalid literals and unvalidated dynamic `number`/`string` values); `Random.range(min, max)` and `Random.integer(min, maxExclusive)` reject invalid literal bounds at compile time. **Fix:** pass valid literals directly, or validate dynamic checkpoints with `Checkpoint.window(size)` (returning `Result`).
- **Breaking (`@typeonce/ritmo`):** `Game.Inspector` rejects returning live query entities or query `data` at compile time. **Fix:** return plain data such as `entity.id` or `queries.x.rows()`.
- **Breaking (`@typeonce/ritmo-render`, `@typeonce/ritmo-pixi`):** `NodeRegistry.make` splits root and child attachment into `attach(node)` and optional `attachChild(node, parent)`. Passing `attachChild` returns `HierarchicalNodeRegistry<Node>` (which `PixiNodeRegistry.make` also returns), required by `RenderSync.system` when `hierarchy` is set. **Fix:** pass `attachChild: (node, parent) => ...` to `NodeRegistry.make` and declare hierarchical registry services as `Descriptor.Service<NodeRegistry.HierarchicalNodeRegistry<Node>>()`.
- **Breaking (`@typeonce/ritmo-browser`):** `InputCapture.system` rejects whole-device service descriptors (such as `Keyboard.Actions` or `Controls`). **Fix:** declare the source service as `Descriptor.Service<InputCapture.SourceOf<typeof device>>()`.
- **Breaking (`@typeonce/ritmo-devtools`):** `Replay.recorder` requires `hostClock: HostClock.WallClock` (`HostClock.standard` or `HostClock.test()`), rejecting page-relative clocks like `BrowserHostClock`. **Fix:** pass `hostClock: HostClock.standard` (or `HostClock.test()` in tests).
- **`@typeonce/ritmo-devtools`:** `Replay.recorder` wraps input sources on the runtime's service map via a non-mutating Proxy instead of mutating service objects, so frozen (`Object.freeze`) sources record and stop cleanly.
