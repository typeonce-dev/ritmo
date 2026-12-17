# @typeonce/ritmo-devtools

## 0.30.0

### Minor Changes

- b39d680: Updated `Replay.recorder`, `Replay.session`, `Session`, and `Fuzz` to use `Snapshot.save`, `Snapshot.restore`, and `Snapshot.checksum` from `@typeonce/ritmo`. `Replay.Recordable` and `Replay.Target` no longer require `snapshot`, `checksum`, or `restore` methods on the runtime.
- 9312add: **A `Session` warns when a run leaves a value the save cannot load back: `save-breaking-value`.** A typed write (`column[i] = v`, `queries.x.write`, `update`, a resource's `set`, a spawn or insert) stores what the type allows and never runs the schema, so a schema's own rules (a minimum, an integer, a refinement, a codec's `"~encode"`) are checked only when the game is saved and loaded. `{ hp: -3 }` in a schema with a minimum of 0 was stored, saved by `runtime.snapshot()`, and rejected by `runtime.restore()` with `InvalidComponent`, long after the write.
  
  On each write to a constructed component or resource, the session records only the last writer (system and frame) for that saved place — keeping the cheap per-write scan for NaN and infinite numbers (`non-finite-value`) and declared ranges (`out-of-range`) — and runs the full save round trip (`runtime.debug.saveRoundTrip`) once per dirty saved place when results are read: at the end of `session.run()` (including `Fuzz.run`, `Replay.session().play()`, and `step().finish()`), on `session.report()`, and on `session.close()`. Already-checked immutable values (the same frozen object reference, or a primitive already validated for that schema) are skipped. It warns only for a value that is still stored then: a value corrected later in the run, an entity despawned in the run, a removed component, and a failed system's writes report nothing, and a correction that a transition phase rolled back restores the earlier writer and its warning. A stored `Map`, `Set`, `Date`, or typed array can change in place, so it is never cached as immutable and the schema is asked about what it holds when checked; one that a system breaks in place, with no write since the last check, is not reported. While commands are still queued when checked, `snapshot()` refuses the world (`QueuedCommands`) and the next `applyDeferred()` can still despawn the entity, so the dirty places wait for the first check without any. A value with a NaN or an infinite number has its `non-finite-value` warning, and gets this one too only when the schema also has an issue about something else in it, which the message then names. Transient components and resources are not saved and are never checked, and a schema that validates asynchronously or throws reports nothing. One warning per system and component or resource, with a count; the message names the entity, the value, the schema's first issue, which of `snapshot()` or `restore()` fails, the frame of the write, and the fix: write a value the schema accepts, or, when `setRaw` wrote the value, give the transforming schema a `"~encode"`.
  
  Because validation runs once per dirty saved place at the end of a run rather than on every write, its cost grows with the dirty places rather than ticks × saved size (and the session's check for NaN and infinite numbers allocates nothing for a number, an array of numbers, or an object of numbers). Measured on Node 24 against the earlier per-write check on `twin-lines` (a puzzle game that writes its full board and undo history to one Effect-schema resource on every tick with input, fuzzed over 1,500–3,000 frames per run), alternating three runs each: `test/fuzz.test.ts` dropped from 31.6–54.9 s (median 41.4 s) to 11.9–15.6 s (median 12.8 s, ~3.2× faster), `test/lessons.test.ts` dropped from 8.0–25.9 s (median 19.9 s) to 2.9–4.5 s (median 3.4 s), and the full test suite dropped from 55.1 s to 12.9 s (~4.3× faster).
  
  The report's lints also carry core's new code, `schema-failure-unread` (warning): a rejected `setRaw` or `updateRaw` whose `Result` nothing has read. `ritmo-devtools lint` and `Lint.run` fail on the warning, as on any other, when the lint target runs the ticks that make it: neither ticks the game itself.
  
  **Breaking** for code that lists every `Session.Warning["code"]` (an exhaustive `switch`, or a `Record` keyed by the code): add the new code.
  
  ```diff
    const label: Record<Session.Warning["code"], string> = {
      "out-of-range": "out of range",
  +   "save-breaking-value": "the save would not load it",
      // ...
    }
  ```

### Patch Changes

- 8a7704e: Use `Inspector.run(runtime, ...)` and `Events.send(runtime, ...)` internally in `Session`, `Replay`, and `Determinism` so `Target` and `Recordable` accept wave-2 runtimes without `runtime.inspect` or `runtime.send`.
- e37bb90: **The report's lints carry core's two new codes: `write-past-count` and `non-number-written` (both `warning`).** A session's `run` counts them in `lintWarnings`, `report()` prints them, and `ritmo-devtools lint` and `Lint.run` fail on them, as on any other warning, when the lint target runs the ticks that make them: neither ticks the game itself.
  
  `write-past-count` is a row of a batch column assigned at or past the batch's `count`. `non-number-written` is `null`, `undefined`, a boolean, or a string given to a component stored as numbers. The session's own warnings are unchanged, and one write still has one report: a non-number write that a session warning already names from the number the column then holds (a NaN that `write` or `update` stored, a number outside the declared range, a number the save refuses) is not counted by the lint. The README's "Report warnings" section has both codes and names the three warnings.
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
- 2ff6778: Fix `Replay.recorder` attached after the recorded schedule already ran: systems captured their services on their first run, so they kept calling the unwrapped `snapshot()` sources, the recorder saved no input, and the replay fed the game nothing. Systems now read their services from the runtime on every access.
- Updated dependencies [b39d680]
- Updated dependencies [b39d680]
- Updated dependencies [8a7704e]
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
- Updated dependencies [409f36f]
- Updated dependencies [4397842]
- Updated dependencies [2ff6778]
- Updated dependencies [cc178f3]
- Updated dependencies [5e42d50]
  - @typeonce/ritmo-netcode@0.30.0
  - @typeonce/ritmo@0.30.0

## 0.29.0

### Patch Changes

- Updated dependencies [191f14d]
  - @typeonce/ritmo@0.29.0
  - @typeonce/ritmo-netcode@0.29.0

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
- 29bbc9d: **`hostReads` in a lint target and a session.** Events the host reads with `runtime.events(...)` or a netcode session's `session.events(...)` are listed there and count as read, so `event-never-read` no longer reports an event only the host reads (the lint target does not run the host code that makes the readers). Until now a game added a system that read the event and was never run, only to quiet the lint; delete it and list the event instead:
  
  ```ts
  export const lintTarget = () => ({ runtime, schedules: { update }, hostReads: [Hit] })
  ```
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
- 79e402e: **`session.leave()`: a seat leaves the match on purpose.** A page that quit a match (back to the lobby, on a socket the lobby keeps) had no way to end its session: the others stalled behind its seat until `timeoutMS`, or until the room called `drop` on their side, and the session stayed subscribed to its `hidden` visibility. Now:
  
  ```ts
  loop.stop()
  session.leave()
  ```
  
  - The session tells the other peers at once (its last inputs, then that it leaves, a few times against loss) and ends: every later `advance` fails with `Disconnected` (`who: "self"`, `reason: "left"`), a `FixedLoop` driven by `update` stops, and it unsubscribes from the visibility. It closes no link. A second call does nothing.
  - The others count the seat out about one round trip later, as after a `drop`, with the new `LeftReason` `"left"` in `status().left`, and play on; when the host leaves, the next seat hosts. A peer that missed the message hears it from the others. The last other seat in the match ends with `Disconnected` (`who: "others"`, `reason: "left"`).
  - Before the match starts it ends the session too, and seat 0 forgets its hello: the match waits for a new session of that seat.
  
  **Breaking: every page of a match must run this version.** The session protocol changed (version 8): a peer on an older release ends with `ProtocolMismatch`. `LeftReason` (and `Disconnected["reason"]`) gained `"left"`: a `switch` over it that must be exhaustive gets a case for it, for example `case "left": return "left the race"`.
  
  `Fuzz.run` with `network.leave` in `@typeonce/ritmo-devtools` now makes about half the seats it draws quit with `session.leave()`, and the others close their link as before; `Found.left` names how each left (`how: "leave" | "close"`).
- f40e179: Enforce oxlint rule completeness in `ritmo-devtools lint`, extend `ritmo/handle-runtime-result` to netcode sessions, and add five guardrail rules to `@typeonce/oxlint-plugin-ritmo`:
  
  - **`ritmo-devtools lint`** now checks `.oxlintrc.json` against every rule exported by the installed `@typeonce/oxlint-plugin-ritmo` package and exits with 1 (`missing-oxlint-rule`) if any rule is omitted. Each finding says where the rule goes: the top-level `rules`, or the `overrides` entry that lists the game's simulation files. **Fix:** add each named rule there as `"error"`.
  - **`@typeonce/oxlint-plugin-ritmo`** exports `ruleScopes`: for every rule, `"simulation"` or `"everywhere"`, the place it belongs in `.oxlintrc.json`.
  - **`ritmo/use-keyboard-for-game-keys`** says that a key listener moved onto an element gets keys only while that element has focus (`tabIndex` and `focus()`).
  - **`ritmo/handle-runtime-result`** now also checks every `Result`-returning method on a netcode `Session` or `SyncTest` (`advance`, `drop`, `render`, `snapshot`, `checksum`).
  - New simulation rules: `ritmo/no-module-state-in-simulation` (forbids mutating module-level/closed-over state inside systems), `ritmo/no-rows-in-system` (forbids per-tick `queries.x.rows()` inside `Game.System`), `ritmo/check-stream-lagged` (requires `.lagged()` alongside `removed`/`despawned` `.all()`).
  - New everywhere rules: `ritmo/no-runtime-call-in-system` (forbids calling runtime methods inside systems or their callbacks), `ritmo/no-object-values-on-input-snapshot` (forbids walking input snapshots with `Object.values/keys/entries`).

### Patch Changes

- f90a68a: A debug runtime's declarations only add up, so no call loses one silently. `runtime.debug.nameSchedules({...})` and `runtime.debug.declareHostEvents([...])` replaced everything declared before, so a devtools `Session.make` or `Lint.run` that named its own schedules, or omitted `hostEvents`, wiped what the game had declared on the handle. Now each call adds: a schedule name given again moves to the new schedule and every other name stays, and host events stay declared. A game lists host events and host reads in `hostEvents` / `hostReads` of its devtools session or lint target, the one documented way; the handle methods are what devtools calls with them, and the lint fix texts name the options only.
- c685baf: - **Breaking (`@typeonce/ritmo-browser`):** `Keyboard.recording`, `Gamepad.recording`, and `Pointer.recording` (with their `Recording` types), and `Keyboard.parseTimeline`, `Gamepad.parseTimeline`, and `Pointer.parseTimeline` (with their `InvalidTimeline` errors) are removed: `Replay.recorder` from `@typeonce/ritmo-devtools` is the one way to record a play session, and it records every input service with the world. `scripted(bindings, timeline)` and the `Timeline` types stay, for timelines a test writes by hand. **Fix:** record the session with `Replay.recorder` instead of wrapping a device, and replay the file with `Replay.session`:
  
    ```diff
    - const keyboard = Keyboard.recording(Keyboard.actions(window, bindings))
    - copy(JSON.stringify(keyboard.timeline()))
    + const keyboard = Keyboard.actions(window, bindings)
    + const recorder = Replay.recorder(runtime, { schedule: simulate, name: "simulate", keep: 30, step, sink, hostClock: HostClock.standard })
    ```
  - **`@typeonce/ritmo-devtools`:** the README's "Recording a browser session" section, which taught device timelines, is gone; "Replays" is the way.
- 1028e89: Update `Fuzz.run` network fuzzing to construct sessions via the `makeRuntime(source)` factory and explicit `hidden: "none"` option.
- 2516865: `Netcode.rollback`, `Netcode.lockstep`, `Netcode.syncTest`, and `Fuzz.run` over a `network` no longer check at compile time that every component and resource has a schema or is transient: `@typeonce/ritmo` no longer has a descriptor that is neither, so every runtime can save and restore.
- Updated dependencies [a9fbb07]
- Updated dependencies [1028e89]
- Updated dependencies [f90a68a]
- Updated dependencies [622a2be]
- Updated dependencies [6ad99bc]
- Updated dependencies [ac949dc]
- Updated dependencies [79e402e]
- Updated dependencies [5a0c4d3]
- Updated dependencies [daaa155]
- Updated dependencies [6085350]
- Updated dependencies [568ff57]
- Updated dependencies [497364e]
- Updated dependencies [f791874]
- Updated dependencies [3d42a23]
- Updated dependencies [322f61d]
- Updated dependencies [2516865]
- Updated dependencies [b75a7d6]
- Updated dependencies [72c7da6]
- Updated dependencies [0dd9af9]
- Updated dependencies [84591c9]
  - @typeonce/ritmo@0.28.0
  - @typeonce/ritmo-netcode@0.28.0

## 0.27.0

### Patch Changes

- Updated dependencies [7828818]
- Updated dependencies [e7078d5]
- Updated dependencies [7828818]
  - @typeonce/ritmo@0.27.0
  - @typeonce/ritmo-netcode@0.27.0

## 0.26.0

### Minor Changes

- 67cf6be: `Fuzz.run` over a `network` makes seats leave: with `network: { ..., leave: { seats: 2 } }`, up to that many seats leave the match for good in each run, on frames drawn from the run's seed. A seat that leaves closes its link and runs no more, and the peers still playing are told with `session.drop` once the link's latency passed, as a relay that saw the socket close tells them. From the tick they agree on, the simulation reads the seats' `left` input for it (`Fuzz.seats` takes `left`, as `Netcode.seats` does), so a rule of the game that breaks without a driver, or a system that is not deterministic about it, is found and shrunk like any other bug. Invariants are checked on the peers still there. A `Found` names the seats and frames in `left`, and its replay holds the `left` input for them from those frames on; `leave.seats` is at most the seats' `count - 2`, so two peers always play on.
  
  **Breaking (types only):** `Fuzz.Found` has `left`, and `Fuzz.Seats` has `left`. Code that builds one by hand adds the field: `left: []` on a `Found`, `left: idle` on seats.

### Patch Changes

- Updated dependencies [67cf6be]
- Updated dependencies [67cf6be]
  - @typeonce/ritmo@0.26.0
  - @typeonce/ritmo-netcode@0.26.0

## 0.25.0

### Minor Changes

- 989049f: `ritmo-devtools keyboard [--url <url>] [--route <file>] [--json]` plays the game's page by keyboard in Chromium and fails on what breaks keyboard play: a menu open with focus outside it, Tab leaving an open menu, a control with no accessible name, Enter or Space not pressing the focused control, a press that drops focus to `<body>`, and a visible control the keyboard cannot reach. Each failure names the check, the screen, the control (role, name, selector), what was seen, and the fix; a check it cannot decide is printed as not checked, never as passed, and a screen on which nothing could be checked fails. Without `--url` it serves the working directory with the game's own Vite config. A route file lists the screens to visit and how to reach them (key presses, clicks, `waitFor` a named control, fixed waits); without one, the start page is the only screen. A loaded screen is walked as soon as it stops changing, and the real presses run on up to four pages at once, with any press that did not keep focus run again alone before it is reported. It presses controls for real to check focus, so a route marks what must not be pressed. It uses the optional `playwright` and `vite` peers `verify` already uses, at the same versions.
- 3481d8f: `ritmo-devtools layout [--url <url>] [--route <file>] [--screenshots <dir>] [--json]` opens each screen of a route in Chromium at several screen sizes (a small phone and an iPhone held sideways, an iPhone upright with its notch and home bar, and a desktop window, unless the route names its own) and reports what is broken in the layout the player sees. Errors fail the run: two things drawn over each other (`overlap`), text a box cuts with no ellipsis (`cut-text`), text or a control past the screen's edge (`off-screen`) or in the notch or home bar (`safe-area`), a tap area under 44 px (`small-target`, measured by hit tests, so a `::after` that extends it counts), something that moves while nothing is pressed (`layout-shift`), and a layout that never holds still (`never-settled`). Warnings never fail: text shortened with an ellipsis (`truncated-text`), a control half hidden at a scroll edge (`scroll-edge`), and what breaks only when every text is 40% longer. The buttons of a `Touch.actions` layout are checked too. A route's `allow` leaves out what the game means; `--screenshots` saves each screen with its findings boxed and numbered.
  
  The route file is shared with `ritmo-devtools keyboard`: it gains a `type` step (types text into the focused field), and `viewports`, `minTarget`, and `allow`, which only `layout` reads. A `click` step finds its control in the open menu first.

### Patch Changes

- 1fb5453: `ritmo-devtools scan` lists packages in the same order on every machine. It ordered their names with `localeCompare`, which follows the machine's language; it now compares the names themselves, so two names that differ in case or punctuation can change places in the output (and in `--json`'s `packages`).
- Updated dependencies [ddfca6f]
- Updated dependencies [cd6bb2e]
- Updated dependencies [989049f]
- Updated dependencies [3481d8f]
- Updated dependencies [bec95ec]
  - @typeonce/ritmo@0.25.0
  - @typeonce/ritmo-netcode@0.25.0

## 0.24.0

### Patch Changes

- Updated dependencies [2bbc1ef]
- Updated dependencies [d2f2543]
  - @typeonce/ritmo@0.24.0
  - @typeonce/ritmo-netcode@0.24.0

## 0.23.0

### Minor Changes

- cb56a2f: `ritmo-devtools lint` fails on Ritmo packages installed at different versions. Every package depends on `@typeonce/ritmo` at its own minor, so a game with core 0.23 and browser 0.22 got a second, hidden copy of core 0.22 inside browser, and then type errors between the two copies that named neither. From the working directory, the lint now finds every `@typeonce` package the game resolves and every copy those resolve in turn (npm and yarn trees, nested or hoisted, and pnpm's store), and when they are not one version prints one warning naming each copy and the fix, and exits with 1:
  
  ```
  warning mismatched-versions @typeonce packages: @typeonce/ritmo-browser 0.22.0 is installed with @typeonce/ritmo 0.23.0 (and a second @typeonce/ritmo 0.22.0 under @typeonce/ritmo-browser): ...
    fix: install the same version of every @typeonce package
  ```
- f17f675: A replay whose window starts from a save no longer reports a false divergence. Once a recording outlasts `keep` (or after `Replay.extract`), the file starts from a save of a later tick, and a save does not hold events in flight or what each `added()` / `changed()` reader had already seen, so an ordinary game replayed to other checksums and `play()` said `DIVERGED ...: the simulation is not deterministic, or the code changed since recording`. Neither was true. Such a replay now plays as before (stepping, `why`, invariants) and says `starts from a save at tick 14: checksums are not compared (a save does not hold events in flight or what each reader had already seen)`. A file that starts at tick 0, where the recorder started, is compared as before. `Verify.acrossEngines` and `ritmo-devtools verify` skip the recording's checkpoints for such a file in the same way and say so; they still compare the two Node runs and every engine.
  
  Breaking: `play().data.diverged` is replaced by `play().data.checkpoints`, which is `{ _tag: "Compared", diverged }` or `{ _tag: "NotCompared", reason }`, so a test can tell "not compared" from "compared and equal":
  
  ```diff
  - expect(played.data.diverged).toEqual([])
  + expect(played.data.checkpoints).toEqual({ _tag: "Compared", diverged: [] })
  ```
  
  `Verify.Verified` has `recording: "matched" | "notCompared"`.
- 2e4d02d: Sessions and replays understand rewinds (rollback netcode, client prediction):
  
  - `why`, `whyResource`, `journal`, and `system` show each `runtime.rewind` as a line between the frames it separates, under every filter: `f20   -  rewind to tick 81, undoing f13-f20`. A change whose `before` is not the previous line's `after` has the rewind above it; before, undone ticks read as real history. A filter's `limit` counts the other lines and keeps the rewinds between and after them. `report()` counts them (`Report.rewinds`) and lists the count in its first line. `Format.LineKind` has `"rewind"`, and `Format.rewind(event, undid)` renders one.
  - `Replay.recorder` forgets the ticks a rewind undid, so a file recorded on a rollback peer holds each tick as it last ran and replays without diverging. It used to record every run of a tick as a new tick.
  
  A `switch` over `Format.LineKind` that checks it is exhaustive needs a `case "rewind"`.

### Patch Changes

- d2970e8: `Desync.compare` lists the queued next states that differ between two saves (`next state Game/Round`), now that saves hold them. `Fuzz`'s `Unreplayable` and the recorder's "no tick could be saved" error name queued commands as a cause next to a rejected `"~encode"`. No change for games.
- dfe3432: A debug runtime freezes what it is handed about twice as fast. The freeze walks arrays by index and objects by their enumerable keys and own symbols, and no longer calls `Reflect.ownKeys` on every value: in a top-down shooter's crowd scene a debug step went from 0.40 ms to 0.25 ms (0.18 ms without `debug`), and in a stress scene of 2000 projectiles from 13.5 ms to 7.5 ms. What is frozen is unchanged for plain data; an own non-enumerable property is no longer walked.
  
  The docs say what `debug` costs: it freezes every value written to the world, with or without a listener. The `BrowserHostClock` example attaches the handle in development only (`import.meta.env.DEV ? { hostClock } : undefined`), and `Debug.Option` notes that the clock times trace events only, so a headless runtime shared by tests and long bot runs takes `debug` as a choice.
- 52d6a6f: An invariant or `labels` inspector that reads a resource, service, or machine the runtime does not provide fails with the same message as `runtime.tick`, naming every one and where to provide it: `the runtime is missing resource Game/Limit: add to Game.Runtime.make({ resources: { Key: value } })`. It used to be a cut union under `__fixInvariantRequirements__` or `__fixLabelsRequirements__`.
- f17f675: `Fuzz.run` finds only bugs its replay reproduces. A run used to tick `setup` and carry on with the live world, while its replay starts from a save of that world, so a bug that needed what setup left in flight (an event emitted in setup and read on the first frame) came back with `reproduces: false` and a replay that passed. Each run now loads its own save after `setup`, before the first fuzzed frame, so the run and its replay start from the same world. A game whose setup emits events for the first frame no longer has them in fuzz runs, as it never had them in the replays.
- cb56a2f: `ritmo-devtools lint` notes every skill `@typeonce/ritmo` ships that the project does not link, read from the installed package's `skills` folder. It checked only `ritmo`, `ritmo-prototype`, `ritmo-onboarding`, and `ritmo-polish`, so an unlinked or copied `ritmo-pixel-art`, `ritmo-fx`, `ritmo-sounds`, or `ritmo-music` went unnoticed. The README's replay recorder snippet now imports `ReplayViteSink` and `ReplayVitePlugin` from their subpaths and records with `HostClock.standard`, and its list of `run.data.stop` reasons is complete.
- 4a32ad1: Follows core's `pauseWhile`: a system description lists `pauses while` conditions, and a paused run reads `paused: <condition> is true (holding its stream entries)`, since a pause now names the condition that holds.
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
- Updated dependencies [c07e93e]
- Updated dependencies [c07e93e]
- Updated dependencies [1b83e0c]
- Updated dependencies [d2970e8]
- Updated dependencies [c07e93e]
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
  - @typeonce/ritmo-netcode@0.23.0

## 0.22.0

### Patch Changes

- Updated dependencies [82a11f4]
  - @typeonce/ritmo@0.22.0
  - @typeonce/ritmo-netcode@0.22.0

## 0.21.0

### Minor Changes

- d1d864d: **Breaking: the packages require Node 22 or newer (Node 20 reached end of life on 2026-04-30).** `engines.node` is `>=22` for `@typeonce/ritmo`, `-browser`, `-render`, `-pixi`, `-math`, and `-netcode`; `>=22.12` for `@typeonce/oxlint-plugin-ritmo` (oxlint's own floor); `>=22.15` for `@typeonce/ritmo-devtools` (unchanged); and `>=22.19` for `@typeonce/ritmo-tools` (what `@effect/platform-node` needs). On Node 20, upgrade Node: `nvm install 22` (or 24), or `"node": ">=22"` in your CI's setup step.

### Patch Changes

- Updated dependencies [50597a8]
- Updated dependencies [15e5aa9]
- Updated dependencies [6b7df96]
- Updated dependencies [d1d864d]
- Updated dependencies [f30c9c6]
- Updated dependencies [d989c0b]
- Updated dependencies [027634b]
- Updated dependencies [87466e9]
  - @typeonce/ritmo@0.21.0
  - @typeonce/ritmo-netcode@0.21.0

## 0.20.0

### Patch Changes

- b101512: **A skill for the first minute: `skills/ritmo-onboarding`.** When strangers are about to play a game (a playtest, a jam, a release), the agent reads it next to the `ritmo` skill. It says what teaches a game: the rule on screen in action before anything is asked, something at stake that the rule changes from the first seconds (a first contact that costs nothing, a second that is real), the rule told once in the game's own pieces at the player's pace and then the controls taught by doing, one thing per stretch of play, a lesson for what contradicts what a player of the genre expects, a lesson that cannot be passed by chance, a few words where the eyes are and never the only channel, a failure that names the rule, and the controls shown being done (a hand for a gesture, the key or button) with every input the game accepts given a result under the rule. It turns the strangers you watched into the game's checks: a bot per way of skipping the lesson (doing nothing, the obvious thing at full force, one input repeated, the input you did not mean) that must never clear a lesson or win what follows it, the rule's promise as a fuzzed invariant, and a playtest as a replay. After a playtest you tell the agent what the stranger did, not what they said; when rounds keep failing the same way it changes the lesson or the rule instead of the hints. `SETUP.md` step 2 links it; the `ritmo` skill points to it.

  `ritmo-devtools lint` notes `ritmo-onboarding` as well when the project does not link it (`note  skill-not-linked  ritmo-onboarding`), without changing the exit code, so a project set up before this release sees it until it adds the link.

- 72f2c40: **A skill for finishing a game: `skills/ritmo-polish`.** When a game is past its prototype and the user asks to polish it, make it feel better or more finished, add juice, or review its feedback, transitions, or UI, the agent reads it next to the `ritmo` skill. It says what polish is (every effect that changes what the player perceives without changing the simulation, so the headless tests and replays pass with the effects on or off), how to work (list what the game already has, walk the player's path, rank the gaps from the core verb out, let the human pick, one round at a time, never claim a touch feels good), and the principles that decide whether a touch reads right: every input gets an answer on the channel where the eyes are; the biggest answer goes to the rarest moment, scaled and capped; sound, visual and vibration for one event land on the same tick; motion says what it means; nothing reads as something else; each mode has its own language; the moments between play (death to retry at once, the results as the reward); never make the player wait for what they can skip; UI that holds still; shake, flash and vibration as the player's choice; and sound by the same rules. `SETUP.md` step 2 links it; the `ritmo` skill points to it.

  `ritmo-devtools lint` notes `ritmo-polish` as well when the project does not link it (`note  skill-not-linked  ritmo-polish`), without changing the exit code, so a project set up before this release sees it until it adds the link.

- Updated dependencies [b5f78e7]
- Updated dependencies [7b0dcd2]
- Updated dependencies [b101512]
- Updated dependencies [7853fea]
- Updated dependencies [72f2c40]
  - @typeonce/ritmo@0.20.0
  - @typeonce/ritmo-netcode@0.20.0

## 0.19.1

### Patch Changes

- @typeonce/ritmo@0.19.1
- @typeonce/ritmo-netcode@0.19.1

## 0.19.0

### Patch Changes

- Updated dependencies [6e69a51]
- Updated dependencies [612c30a]
- Updated dependencies [832169a]
- Updated dependencies [818ad0b]
- Updated dependencies [1a36354]
  - @typeonce/ritmo@0.19.0
  - @typeonce/ritmo-netcode@0.19.0

## 0.18.0

### Patch Changes

- Updated dependencies [8322cd7]
  - @typeonce/ritmo@0.18.0
  - @typeonce/ritmo-netcode@0.18.0

## 0.17.0

### Minor Changes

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

- 9346953: The `@typeonce/oxlint-plugin-ritmo` README lists built-in oxlint rules that pair well with Ritmo, each with the Ritmo mistake it catches: a `Result` checked with `if` instead of `.ok`, a switch over a closed set that misses a new member, an asset load or upload that is never awaited, `[object Object]` in HUD text, and oxlint's default `correctness` rules. The type-aware ones need `oxlint-tsgolint` and `oxlint --type-aware`.

  The packages' sources pass these rules: unnecessary type assertions and default type arguments are gone, unused imports are removed, and switches over closed sets name every member. The published types are the same types, written without their default arguments.

- Updated dependencies [15c55ac]
- Updated dependencies [39aeaf4]
- Updated dependencies [9346953]
- Updated dependencies [db0804a]
- Updated dependencies [3d1f862]
  - @typeonce/ritmo@0.17.0
  - @typeonce/ritmo-netcode@0.17.0

## 0.16.1

### Patch Changes

- @typeonce/ritmo@0.16.1
- @typeonce/ritmo-netcode@0.16.1

## 0.16.0

### Minor Changes

- be9af72: `ritmo-devtools lint` notes when the project does not link the Ritmo skill from the installed package (`skill-not-linked`: neither `.agents/skills/ritmo` nor `.claude/skills/ritmo` links `node_modules/@typeonce/ritmo/skills/ritmo`), or holds a copy that goes stale on upgrade (`skill-copied`). Both are notes: the exit code is unchanged.

### Patch Changes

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

- Updated dependencies [9b0379e]
- Updated dependencies [be9af72]
- Updated dependencies [9b0379e]
- Updated dependencies [9290521]
- Updated dependencies [9290521]
- Updated dependencies [9290521]
- Updated dependencies [1b55d21]
  - @typeonce/ritmo@0.16.0
  - @typeonce/ritmo-netcode@0.16.0

## 0.15.0

### Minor Changes

- 4c867ef: **Browser input replays and fuzzes through the one descriptor the page reads.** A game that declared its input service as the whole `Controls` merge (or a device) could not be opened from a replay or fuzzed: `playback.source(...)` hands back a plain `snapshot()` source, which has no `rebind` or `dispose`. Declare the service as `InputCapture.SourceOf<...>` the merge, device, or pool (its `snapshot()` only, still marked as draining, so systems keep reading the captured resource). The live merge provides it in the page, scripted devices in tests, `playback.source(ControlsInput)` in a replay, and `Fuzz.input` in the fuzzer; the page keeps the merge to rebind and dispose it.

  ```ts
  const ControlsInput =
    Descriptor.Service<
      InputCapture.SourceOf<ReturnType<typeof makeControls>>
    >()("Game/Controls");
  const devices = { keyboard: Keyboard.idle(keys), gamepad: Gamepad.idle(pad) };
  const Fuzzed = Fuzz.input(ControlsInput, {
    generate: (random) => Actions.random(random, devices),
    neutral: Actions.idle(devices),
  });
  ```

  - `Controls.actions(...).random(random, devices)` draws a merged snapshot a real merge could report: each button idle, held, just pressed, tapped, or just released, and each vector zero, one of eight directions, or a tilt shorter than 1. Device data stays as given, every action is available, and no device is last used.
  - `Controls.players(...).random(random, frame, { devices, seats })` draws a pool's snapshot with the listed slots seated from frame 1 (reporting `event: "joined"` there, with idle input, as `pool.seat` in setup does) and their input drawn after. A pool is one source carrying every slot, because one `snapshot()` drains every pooled device and decides joins across them.
  - `Replay.Playback.source` and `Fuzz.input` take any `snapshot()`-only source service, including ones that mark `snapshot()` with `System.Consumes` (`InputCapture.SourceOf`, `Netcode.Source`). A service declared as the whole device is a compile error naming the fix: "has more than snapshot(), so a replay cannot provide it". `Replay.SourceData<Value>` names the data a source returns.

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

- c8320b4: **Entity labels in devtools output.** `Session.make(runtime, { ..., labels: Labels })` takes a `Game.Inspector` returning a `ReadonlyMap<number, string>` (entity id to label), and every entity in the session's text prints as `player e12` instead of `e12`: journal and `why` lines, `dump`, report warnings, and invariant messages (write entities as `e${id}` in the message). Labels are evaluated after every frame of a `run`, so a line shows the label its entity had at the end of that frame, and a despawned entity keeps its last label. They run only in the debug session: the runtime and production builds do not change.

  ```ts
  const Labels = Game.Inspector(
    "labels",
    {
      queries: {
        players: Game.Query({
          selection: { position: Game.Query.read(Position) },
          with: [Player],
        }),
      },
    },
    ({ queries }) =>
      new Map(
        queries.players
          .each()
          .map((match) => [match.entity.id, "player"] as const)
      )
  );
  const session = Session.make(runtime, {
    hostClock,
    schedules: { update },
    labels: Labels,
  });
  session.why(12, Position); // "player e12 Game/Position is now {x:4}; ..."
  ```

  - An inspector returning anything else does not compile (`labels must return a ReadonlyMap<number, string> from entity id to label`); one reading a resource, service, or machine the runtime does not provide names it under `__fixLabelsRequirements__`, like invariants.
  - `Replay.session(make, file, { labels })` and `Determinism.check(make, { ..., labels })` take the same inspector. A determinism difference inside an entity now carries `entity` (its id) and `label`.
  - `Desync.compare(mine, theirs, { labels: runtime.inspect(Labels) })` names entities with the labels it is given. `Difference` gains `entity`.
  - `Format.entity(id, labels)` is the one way devtools prints an entity; `Format.lines` and `Format.dump` take labels, and `Format.Line` gains `label`.
  - A `run` whose labels inspector throws stops with `reason: "labels-threw"`.
  - **Breaking: `Desync.compare` text prints entities as `e12` (`player e12` with labels), not `entity 12`.** `Difference.path` is unchanged; match on it, or on the new `entity`, instead of the text.
  - **Breaking: `Determinism.check`'s factory returns the whole debug runtime** (`inspect`, `services`, `resourceValues`, `machineValues` as well as `debug` and `tryTick`), so `labels` is checked against its provisions. Return the `Game.Runtime.make(...).value` itself rather than an object picking `debug` and `tryTick`.
  - **Breaking: `Session.Stop` has a new `labels-threw` reason.** An exhaustive `switch` on `stop.reason` adds the case.

- 14fbe8f: **`Fuzz.run` finds a bug before anyone plays into it, and shrinks it to a replay.** It builds a fresh simulation per run with the same `make(playback)` factory `Replay.session` opens replays with, feeds each fuzzed `snapshot()` source a value drawn from a seeded `Random` (from `@typeonce/ritmo`) every frame, and ticks the schedule in a `Session` until an invariant breaks, a system fails, or something throws. The failing timeline is then shrunk by delta debugging (ranges of frames dropped, then each value moved toward the input's `neutral`), re-running the simulation for every candidate, and returned as a `Found` error carrying the shrunk `Replay.ReplayFile`, the run's seed, the failing frame, and the shrink statistics; `Flaky`, `InvalidOptions`, and `Unreplayable` are the other failures. Declare an input with `Fuzz.input(Source, { generate: (random, frame) => value, neutral })`; the value is typed as the source's. `Replay.session(make, file, { invariants })` now checks invariants on every replayed tick, so the shrunk replay plays to the same violation and becomes the regression test. `Replay.Target` gains optional type parameters for the schedules and provisions, so the invariants are checked against the runtime at compile time.

  ```ts
  const found = Fuzz.run(make, {
    schedule: "update",
    setup: "setup",
    inputs: [Fuzz.input(PadInput, { generate, neutral: { key: 0 } })],
    invariants: [Alive],
    frames: 3000,
    seed: 7,
  });
  if (!found.ok && found.error._tag === "Found") sink.save(found.error.replay);
  ```

- 7722666: **`Fuzz.run` fuzzes a rollback game over a faulty network with an optional `network`.** Declare every seat's input with `Fuzz.seats(Seats, { codec, count, idle, generate: (random, frame, seat) => input })` and pass `network: { seed, latencyMS, jitterMS, loss, step }`: each seat plays on its own peer (a fresh `make(playback)`, whose `playback.source(Seats)` is that peer's `seats.source`), joined by a seeded `MemoryNetworkLink` and driven by `Netcode.rollback` sessions, with invariants checked on every peer. A desync or any other session failure is the new `SessionFailed` violation (`seat`, and the `Netcode.SessionError`), and shrinking shrinks the input timeline one seat at a time with the network seed fixed. Over a network, a schedule that cannot be rewound or a runtime that cannot save does not compile, as for `Netcode.rollback`. Devtools now depends on `@typeonce/ritmo-netcode`.

  `Fuzz.Violation` gains `SessionFailed`: a `switch` over it that must be exhaustive needs the new case:

  ```diff
     case "Defect": return ...
  +  case "SessionFailed": return `seat ${violation.seat}: ${violation.error._tag}`
  ```

- a9159bc: **Breaking: the live browser monitor is removed.** `Monitor` (`Monitor.attach`, `Monitor.Collector`, `recentSystem`, `recentSchedule`, and their types) is gone, with no replacement export: debugging is headless and text-first, and the package no longer needs the `DOM` lib. Record the browser session as a replay and debug it with a `Session`:

  ```diff
  - Monitor.attach(runtime, { schedules, host: window, replay: recorder })
  + const recorder = Replay.recorder(runtime, { schedule: simulate, name: "simulate", keep: 30, step: STEP, sink: ReplayViteSink.make({ fetch: (url, init) => fetch(url, init) }), hostClock: BrowserHostClock.make(window), saveOn: { failure: true } })
  + // In Node: Replay.session(make, file.value) or Session.make(runtime, { hostClock: HostClock.test(), schedules }), then why / journal / report.
  ```

  To find an entity without clicking it, give the session a `labels` inspector and filter `session.dump({ with: [Player] })`.

  The monitor's "Save replay" button goes too. Bind `recorder.save(reason)` to a key or button in the host instead, so a playtester can still keep the last seconds: `window.addEventListener("keydown", (event) => { if (event.key === "F8") recorder.save("playtester pressed F8") })`.

- 01959dd: Step one frame a system at a time.

  - `session.step(name)` begins one frame of a named schedule and returns a `SteppedFrame`: `until(System)` runs the steps before that system and stops there, `next()` runs exactly one step (a system or a marker), `check()` asks the invariants mid-frame, and `finish()` runs the rest and returns the same `RunResult` as `run(name, { frames: 1 })`, with labels and invariants evaluated at the end of the frame. `until` takes the system value, and only a system the schedule runs as a step compiles. `journal`, `why`, and `dump` show the partial frame.
  - Core: `runtime.debug.beginFrame(schedule)` returns a `Debug.FrameCursor` (`next()`, `remaining()`) for the frame `tryTick(schedule)` would run, with the same commits, markers, reader cursors, and trace and host events. While a frame is open, `tick`, `tryTick`, `send`, `snapshot`, `checksum`, `restore`, `checkpoint`, `rewind`, and another `beginFrame` throw; `session.run` and `session.step` throw until `finish()`.
  - `Format.step` prints one schedule step.
  - `Session.Session` takes a third type parameter, the record of schedules, which `Session.make` infers.

- 89cc400: Add `ritmo-devtools verify <entry> <replay> --engines node,chromium,webkit,firefox`: plays a replay in Node (twice, and against its recording) and in real browser engines, and prints the first tick whose world differs with every value that differs there. Exit code 1 on a difference or an engine that did not run, 2 on a usage error; `--json` for JSON. `<entry>` exports `replayTarget`, the `make(playback)` factory `Replay.session` takes.

  The same check from code is the new `Verify` module (`Verify.acrossEngines(make, file, { engines })`, returning `Verified` or `ReplayInvalid` / `NotVerified` with one `Agreed`, `Diverged`, `EngineMissing`, or `EngineFailed` outcome per engine), and the new `PlaywrightEngine` module (Node host) runs Chromium, WebKit, and Firefox headless. `playwright` and `vite` are optional peer dependencies, needed only for browser engines; `--engines node` needs neither.

- c75daff: **Breaking: `Replay.verify` is removed.** `Verify.acrossEngines(make, file)` is the one replay check: with no engines it plays the replay twice in this process and against the recording, as `Replay.verify` did; with engines it also runs browsers. It is async and fails with `NotVerified` (each outcome names the engine, tick, and values) instead of returning `deterministic: false`.

  ```diff
  - const same = Replay.verify(make, file)
  - expect(same.ok && same.value.data.deterministic).toBe(true)
  + const same = await Verify.acrossEngines(make, file)
  + expect(same.ok).toBe(true) // same.error.text says where it differs
  ```

  **`ritmo-devtools scan <entry>` lists the determinism risks in dependencies.** oxlint skips `node_modules`, so a library the simulation calls can still use `Math.sin`. The scan resolves every file the simulation entry imports, `node_modules` included (with rolldown, which Vite 8 already brings), and runs `ritmo/use-ops-for-math`, `ritmo/use-clock-for-time`, and `ritmo/use-random-for-randomness` over them with the game's own oxlint. It prints the findings per package with `file:line:column`, or JSON with `--json`, and always exits 0 when it ran: it is a hint. `oxlint` and `rolldown` are optional peer dependencies.

  ```sh
  ritmo-devtools scan src/simulation/index.ts
  # fake-physics (2 findings)
  #   node_modules/fake-physics/index.js:4:17  ritmo/use-ops-for-math  Math.sin
  ```

- 233b93f: **`why` follows the reads behind a value.** `session.why(entity, Component, { depth })` and `session.whyResource(Resource, { depth })` indent, under each change, what the writing system declared it reads and the latest traced fact that could have produced the value it saw: an event's sends since the system's previous run and their sender, the latest change of a component of the same entity (read in the query that wrote it), of a resource, or of a machine. Each `depth` step goes one system further back; `depth: 1`, the default, prints exactly what it printed before.

  ```ts
  session.why(12, Health, { depth: 3 });
  // f181 update  Game/ApplyDamage  write e12 Game/Health 70 -> 40
  //   read Game/Damage [{amount:30}] (declared), emitted by Game/Hitscan at f181
  //     read resource Game/Aim {target:12} (declared), written by Game/AimAtNewest at f180
  ```

  - The trace records writes, not reads, so every such line ends in `(declared)`: a possible cause, not an observed read. A query over other entities prints only how many entities match it now (`read Game/Position of 14 matching entities now (declared; the trace does not say which it read)`).
  - A system already in the chain prints `(cycle: not followed)`. `limit` also caps the reads under each line.
  - `Session.WhyOptions` is the options type. `Format.Line` gains `depth` (0 for every journal line), `Format.LineKind` gains `read`, and `Format.line` prints a line with `depth` above 0 as its text, indented.

### Patch Changes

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

- Updated dependencies [3a195b7]
- Updated dependencies [d01a735]
- Updated dependencies [45458dc]
- Updated dependencies [c75daff]
- Updated dependencies [b77b17d]
- Updated dependencies [c20f20b]
- Updated dependencies [01959dd]
- Updated dependencies [637fa1f]
- Updated dependencies [44e9b42]
- Updated dependencies [6b0d73e]
- Updated dependencies [7722666]
  - @typeonce/ritmo@0.15.0
  - @typeonce/ritmo-netcode@0.15.0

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

### Patch Changes

- 01681a3: **The `ritmo-devtools lint` docs put the entry beside the simulation** (`src/lint.ts`), loading the render and audio schedules inside `lintTarget`. With the entry inside the simulation, `describe` made the simulation import host code, which a game's own import rules forbid. The CLI already treated the entry as host code; the docs now say so.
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

### Minor Changes

- b3d6502: **Machine values print with their fields.** Dumps, `describe()`, the monitor, and the journal print a machine as its state, then its fields (`Talking {speaker:"Mira",page:2}`), through the new `Format.state(value)`. A system's access lists `updates machine fields` for `Game.System.updateMachine`, and each immediate update is a journal line of the new kind `"machine"` (`machine Game/Mode {...} -> {...}`), filterable with `journal({ kinds: ["machine"] })`.
- 835f6ba: **Replays follow `runtime.snapshot()` returning a `Result`.** `Replay.Target`'s and `ReplaySession`'s `snapshot` return `Result<WorldSnapshot, SnapshotError>`, the recorder skips a tick whose world an `encode` rejects, and `extract` fails with the new `SnapshotFailed` when its start cannot be saved. **Breaking** for a custom `Replay.Target`: return the runtime's `snapshot()` result as it is.

### Patch Changes

- Updated dependencies [791b52a]
- Updated dependencies [b3d6502]
- Updated dependencies [835f6ba]
  - @typeonce/ritmo@0.13.0

## 0.12.0

### Minor Changes

- 04a2ac7: **A described-only schedule named like a runnable one is a type error, and system descriptions show who drains a service.**

  - **`Session.make` no longer throws for a name in both `schedules` and `describe`**: it does not compile (`already a runnable schedule in schedules`). Such a call already failed at runtime; rename the described-only schedule:

    ```diff
    -Session.make(runtime, { hostClock, schedules: { update }, describe: { update: render } })
    +Session.make(runtime, { hostClock, schedules: { update }, describe: { render } })
    ```

  - `Format.system` (and `session.system(name).text`) prints the services a system drains on their own line, `consumes (drains each run): ...`, apart from the `services` it only calls, so a "where did my input go" question has an answer in the description.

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

### Minor Changes

- 7002f4d: **Everything a game's agent needs now ships with the packages, and `ritmo-devtools lint` reports simulation modules the lint rules miss.**

  - **Breaking: `ritmo-devtools lint` fails on an uncovered simulation module.** Every module the entry loads that the `ritmo/keep-simulation-headless` override in `.oxlintrc.json` does not cover is reported as `uncovered-simulation-module`, and the command exits 1. Add the module (or its folder) to the simulation override's `"files"`, or stop importing values from it. Modules loaded only inside `lintTarget` are not checked. Requires Node 22.15 or newer (`engines.node` is now `>=22.15`).
  - **An agent skill ships with `@typeonce/ritmo`** in `skills/ritmo/SKILL.md`, for every change: where the docs are, and principles for where a game's code and state belong. Link it into the folder the game's agent reads skills from, for example `ln -s ../../node_modules/@typeonce/ritmo/skills/ritmo .agents/skills/ritmo`. `SETUP.md` in `@typeonce/ritmo` is the one-time setup: the base packages and checks every game uses, the add-ons, and linking the skill.
  - **Every package ships its `CHANGELOG.md`.** The upgrade notes for 0.8.0 and 0.9.0 are in the `@typeonce/ritmo` changelog.
  - **JSDoc corrections.** Examples no longer provide randomness or time as services (use the `Random` resource and `Clock`), the `Command` module example declares its commands, inspector docs state that `added`/`changed` reads report records since the inspector's previous evaluation, and every example uses prefixed names (`"Game/Position"`). Guidance that lived only in the repository's guides (spawn order, `ReadonlyValue` helpers, re-entering a state, `thisTick` and plugin systems, service effects and rollback) is now in the JSDoc.
  - Package READMEs link other packages' READMEs by GitHub URL, so the links work on npm.

### Patch Changes

- Updated dependencies [7002f4d]
- Updated dependencies [388a696]
  - @typeonce/ritmo@0.10.0

## 0.9.0

### Patch Changes

- c2c32e0: **API additions from a second review.**

  - **Writes take what reads return.** `set`, `update`, `emit`, `runtime.send`, `Command.entry`, and plain `[Descriptor, value]` entries accept `ReadonlyValue<T>`, so a value read from one cell (deeply readonly) can be written to another without a copy or a cast.
  - **`Clock.durationOfSteps(step, n)`** builds a duration from a whole number of steps, instead of a round trip through seconds and `durationRaw`. A literal zero, negative, or fractional count does not compile; a computed one throws.
  - **`Game.Entity.id(handle)`** returns the entity id a handle names, so games no longer store the id beside the handle.
  - **Save migrations.** `Game.Runtime.make({ saves: Snapshot.migrations(Snapshot.migration(1, ...), Snapshot.migration(2, ...)) })`: snapshots carry a `gameVersion` (the last step; 0 without migrations and for older saves), and `restore` runs every step after the save's version in order, checking the structure after each, before validating as usual. A save newer than the last step fails with `NewerGameVersion`. Steps must be numbered 1, 2, 3, ... in order (checked at compile time and at runtime).
  - **Docs** now state that a system does not see its own writes as changes (it does see its own events), how long `Condition.stateChanged` holds, that a sub-state value set at the marker its parent leaves is dropped, and that `restore` keeps a current resource the save lacks.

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

- 0b22113: **Immutable components.** `Descriptor.Component`, `ConstructedComponent`, and `TransientComponent` take an optional `{ immutable: true }` for data that says what an entity is (a kind, a team, a tile). Queries can only read such a component: `Game.Query.write(Kind)` is a compile error naming the fix (`replace it with commands.insert(entity, Game.Command.entry(Kind, ...))`), and it throws the same message when an erased type reaches it. Replacing the component with `commands.insert` still marks it changed for `Game.Query.changed(Kind)`. Descriptors declared without the option keep their exact type.

  - `Descriptor.isImmutable(descriptor)` reports the option at runtime.
  - `describe()` component entries gain `immutable`, and the text report prints it.

- a0fac0a: **`Game.Query.anyOf`.** `anyOf(...filters)` takes two or more `added` / `changed` filters and matches an entity once when any of them passes since the reading system's previous run, for example to redraw when either the position or the sprite changed. Filters listed side by side in `filters: [...]` still all have to pass. `anyOf` does not nest, and `Game.Condition.check` rejects it like every other change filter.

  - `RenderSync.system` now builds one query per sync system (an `anyOf` of its added and changed filters) instead of one query per trigger plus deduplication.
  - `Debug.QueryDescription` gains `anyOf` (one entry per `anyOf` filter, with its `added` and `changed` components); code that builds a `QueryDescription` by hand must add it. The text report prints it as `any of (...)`, and Monitor counts its components as reads.

- 0b22113: **Breaking: required components; `insert` and `remove` take a query match.** See Upgrading under 0.8.0 in the `@typeonce/ritmo` CHANGELOG.md.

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

### Patch Changes

- Updated dependencies [0b22113]
- Updated dependencies [a0fac0a]
- Updated dependencies [0b22113]
- Updated dependencies [a0fac0a]
- Updated dependencies [a580c9c]
- Updated dependencies [a580c9c]
  - @typeonce/ritmo@0.8.0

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
- Updated dependencies [84eac37]
- Updated dependencies [7ebd9af]
- Updated dependencies [358401a]
  - @typeonce/ritmo@0.7.0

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

## 0.3.0

### Minor Changes

- de2a112: Add `Monitor.attach(runtime, { schedules, pick?, locate? })`: a live browser panel that shows how a running game works, toggled with the backslash key or a corner button.

  - **Overview:** schedule tick times, the busiest systems, entity counts per component with sparklines, state machines, and alerts (failed systems, NaN or infinite writes, discarded messages).
  - **Systems:** each schedule's systems in order, grouped by run conditions. Each one shows its writes, events, spawns (learned while running), and reads, with a live working/idle/skipped status. Hover a name to highlight its writers and readers.
  - **Entity:** pick an entity on screen, by id, or by component, and follow its components and changes live.

  The monitor observes the runtime only while it is open. `Monitor.Collector` exposes the same data without DOM.

- c4d1add: Debug visibility for risks that types cannot rule out.

  - `Debug.Handle.population()` returns the live entity count and the number of entities per component. It is cheap enough to sample every frame.
  - A new info lint, `read-before-write`, names systems that read a component, resource, or event earlier in a schedule than the first system that writes it there, so they see the previous run's value (for events, one run late).
  - Devtools sessions warn with `non-finite-value` when any traced component write, resource write, event, spawn, or insert contains NaN or an infinity. The warning names the system, the entity, and the path.
  - Runs sample the population every frame. They return `entities` (start, peak, end) and `growing`, and warn with `population-growing` when a component's lowest count rises through every quarter of a run of at least 60 frames.
  - `run()` lists the warnings it raised, both as text and in `warnings`. `report()` ends with the current population.

### Patch Changes

- Updated dependencies [2b0fb7e]
- Updated dependencies [c4d1add]
- Updated dependencies [bd9bdd5]
- Updated dependencies [bd9bdd5]
- Updated dependencies [94bdc32]
- Updated dependencies [bd9bdd5]
  - @typeonce/bevy-ts@0.3.0

## 0.2.0

### Minor Changes

- 4b3a312: `Session.make(runtime, { schedules, describe })`: `describe` names more schedules for `describe()`, its lints, and the access maps without making them runnable. A headless session can now include a game's render schedule (which needs services the headless runtime lacks), so events and components only rendering reads are no longer reported as never read.

### Patch Changes

- Updated dependencies [4b3a312]
- Updated dependencies [4b3a312]
- Updated dependencies [4b3a312]
  - @typeonce/bevy-ts@0.2.0

## 0.1.1

### Patch Changes

- c95a102: First release published from CI through npm trusted publishing, with provenance attestations. Declarations are now verified against consumers on both TypeScript 7 and TypeScript 6. No API or output changes.
- Updated dependencies [c95a102]
  - @typeonce/bevy-ts@0.1.1
