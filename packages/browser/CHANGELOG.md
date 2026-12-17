# @typeonce/ritmo-browser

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

- 6c155dc: **Analog actions: a value from 0 to 1, for a pedal, a charge, or a variable-strength press.** `Controls.actions` takes `analogs` next to `buttons` and `vectors`, and every device snapshot, merge, and player slot reports them in `analogs`:
  
  ```ts
  const Driving = Controls.actions({ buttons: ["pause"], vectors: ["steer"], analogs: ["gas", "brake"] })
  const pad = Gamepad.actions(window, { gas: Gamepad.analog(["rightTrigger", "south"]), brake: Gamepad.analog(["leftTrigger"]), steer: Gamepad.vector({ stick: "left" }), pause: ["start"] })
  const keys = Keyboard.actions(window, { gas: Keyboard.analog(["w"]), brake: Keyboard.analog(["s"]), steer: Keyboard.vector({ up: ["i"], down: ["k"], left: ["a"], right: ["d"] }), pause: ["Escape"] })
  const throttle = Driving.merge({ keyboard: keys, gamepad: pad }).snapshot().analogs.gas // 0.5 on a half pull
  ```
  
  - `Gamepad.analog(buttons)`: a trigger gives how far it is pulled (1 while pressed on a pad without the standard mapping, or in a timeline that only presses it), any other button 1 while held. `triggerThreshold` still decides only a button action's `held`. A trigger bound to an analog action counts as use once pulled past `deadZone` (0.15 by default), so with two pads connected a light pull on the second one makes it the followed pad.
  - `Keyboard.analog(keys)`: 1 while one of the keys is held. Keyboard timelines press and release an analog action by name.
  - `Pointer.analog(buttons)`: mouse or pen buttons (`primary`, `secondary`, ..., not the wheel, which never holds), 1 while one is held. `rebind` and `parseRebinding` take it as `{ buttons }`, and pointer timelines and recordings cover it through the buttons they already press.
  - `Touch.actions(target, window, layout, { analogs: ["gas"] })`: those layout buttons are pedals, 1 while a finger is on them, reported in `analogs` instead of `actions` (`Touch.idle` and `Touch.scripted` take the same `analogs` list).
  - A merge reports the highest value any device gives. A device that binds an analog action as a button or a vector, or the other way round, does not compile, and the error names the fix (`gamepad binds gas as a button, but it is an analog action: bind it with analog(...)`). `rebind` and `parseRebinding` take analog bindings (`{ buttons }` for a pad or a pointer, `{ keys }` for a keyboard, as the constructors save), `join: "any"` also joins on an analog pushed past half way, and `random` draws analogs from 0 to 1.
  
  A snapshot written by hand (a test double for `Keyboard.Snapshot`, a custom `Controls.Device`) now needs the `analogs` field, `{}` when it binds none:
  
  ```diff
  - { actions: { jump: idle }, vectors: {}, used: false }
  + { actions: { jump: idle }, vectors: {}, analogs: {}, used: false }
  ```
- a9fbb07: Enforce core, render, browser, and devtools contracts at compile time and eliminate frozen-source crashes in `Replay.recorder`:
  
  - **Breaking (`@typeonce/ritmo`):** `RuntimeServices<any>` is rejected at compile time. **Fix:** bound generic parameters by `RuntimeServices` with no `<any>` (`<const S extends RuntimeServices>(services: S) => ...`).
  - **Breaking (`@typeonce/ritmo`):** `Game.Schedule(...)` / `Schedule.Schedule(...)` reject duplicate systems (including via nested schedules) at compile time; `Game.Schedule.onEnter` / `onExit` / `onTransition` reject nested `applyStateTransitions()` (and nested `applyDeferred()` in `onExit`/`onTransition`) at compile time. **Fix:** list each system once per schedule (with a distinct name if needed) and remove forbidden markers from transition schedules.
  - **Breaking (`@typeonce/ritmo`):** an invalid literal no longer compiles in `Game.Runtime.make({ checkpoints })` (`0`, negative, or fractional), in `Descriptor` `meta` (an empty `unit` or `hint`, a `range` with min above max), or as `Random.range(min, max)` / `Random.integer(min, maxExclusive)` bounds. A computed value (`checkpoints: window`, `range: [-TUNING.speed, TUNING.speed]`) compiles as before and throws at run time when it is wrong. **Fix:** correct the literal the error points at.
  - **Breaking (`@typeonce/ritmo`):** `Game.Inspector` rejects returning live query entities or query `data` at compile time. **Fix:** return plain data such as `entity.id` or `queries.x.rows()`.
  - **Breaking (`@typeonce/ritmo-render`, `@typeonce/ritmo-pixi`):** `NodeRegistry.make` splits root and child attachment into `attach(node)` and optional `attachChild(node, parent)`. Passing `attachChild` returns `HierarchicalNodeRegistry<Node>` (which `PixiNodeRegistry.make` also returns), required by `RenderSync.system` when `hierarchy` is set. Options written for the earlier two-parameter `attach(node, parent)` do not compile, and the error names `attachChild`. **Fix:** move the two-parameter `attach(node, parent)` to `attachChild: (node, parent) => ...`, give `attach(node)` the root case, and declare hierarchical registry services as `Descriptor.Service<NodeRegistry.HierarchicalNodeRegistry<Node>>()`.
  - **Breaking (`@typeonce/ritmo-browser`):** `InputCapture.system` rejects whole-device service descriptors (such as `Keyboard.Actions` or `Controls`). **Fix:** declare the source service as `Descriptor.Service<InputCapture.SourceOf<typeof device>>()`.
  - **Breaking (`@typeonce/ritmo-devtools`):** `Replay.recorder` requires `hostClock: HostClock.WallClock` (`HostClock.standard` or `HostClock.test()`), rejecting page-relative clocks like `BrowserHostClock` with an error that names both. **Fix:** pass `hostClock: HostClock.standard` (or `HostClock.test()` in tests).
  - **`@typeonce/ritmo-devtools`:** `Replay.recorder` wraps input sources on the runtime's service map via a non-mutating Proxy instead of mutating service objects, so frozen (`Object.freeze`) sources record and stop cleanly.
- c685baf: - **Breaking (`@typeonce/ritmo-browser`):** `Keyboard.recording`, `Gamepad.recording`, and `Pointer.recording` (with their `Recording` types), and `Keyboard.parseTimeline`, `Gamepad.parseTimeline`, and `Pointer.parseTimeline` (with their `InvalidTimeline` errors) are removed: `Replay.recorder` from `@typeonce/ritmo-devtools` is the one way to record a play session, and it records every input service with the world. `scripted(bindings, timeline)` and the `Timeline` types stay, for timelines a test writes by hand. **Fix:** record the session with `Replay.recorder` instead of wrapping a device, and replay the file with `Replay.session`:
  
    ```diff
    - const keyboard = Keyboard.recording(Keyboard.actions(window, bindings))
    - copy(JSON.stringify(keyboard.timeline()))
    + const keyboard = Keyboard.actions(window, bindings)
    + const recorder = Replay.recorder(runtime, { schedule: simulate, name: "simulate", keep: 30, step, sink, hostClock: HostClock.standard })
    ```
  - **`@typeonce/ritmo-devtools`:** the README's "Recording a browser session" section, which taught device timelines, is gone; "Replays" is the way.
- cfde5d9: **Gamepad rumble.** `Gamepad.actions(...).rumble({ duration, strong, weak })` shakes the followed pad's two motors (milliseconds, and each motor from 0 to 1, clamped at the boundary), `Gamepad.pads(...).rumble(place, ...)` one pad of the list by its own browser index, so two pads of the same model each rumble their own motors, and a player pool's `rumble(slot, ...)` the pad that player joined with. A merge lists `rumble` by device name next to `rebind` (`controls.rumble.gamepad(...)`). Before, a game had to call `navigator.getGamepads()[i].vibrationActuator.playEffect(...)` itself, and in a pool it could not tell two pads of one model apart, since a slot's snapshot carries the pad's `id` but not its browser index.
  
  ```ts
  const sent = pool.rumble("p2", { duration: 300, strong: 1, weak: 0.6 })
  if (!sent.ok && sent.error.reason === "no-motor") hideVibrationSetting("p2")
  ```
  
  Every rumble returns a `Gamepad.RumbleResult`: the rumble as sent, or a `RumbleFailure` with `no-pad` (nothing connected there, an empty slot, a slot on a keyboard) or `no-motor` (no `vibrationActuator` with `"dual-rumble"`, no older `hapticActuators`, or a browser that throws). It never throws, and the pad's own promise is settled inside. `Gamepad.scripted` and `scriptedPads` succeed while connected and record each rumble with its frame (`rumbles()`, `rumbles(place)`), so a test can assert that a crash shook the right player's pad; `Gamepad.scripted(bindings, timeline, { motors: false })` and `scriptedPads(bindings, timelines, { motors: [true, false] })` script pads without motors, which report `no-motor`, to test a game's fallback; a recording passes rumbles through to the live pad. A `Controls.Pads` written by hand now needs `rumble(place, rumble)`.

### Patch Changes

- 1028e89: Update `BrowserVisibility` JSDoc examples for `HiddenOptions.policy`.
- 2d52026: The `Controls` and `Gamepad` docs send a pedal to an analog action: gameplay reads `snapshot.analogs.<name>`, which merges a trigger's pull, held buttons, and other devices by the highest value, instead of rebuilding it from `devices.gamepad.rightTrigger`. Each device's raw snapshot in `devices` is for what an action cannot express (one device's stick shaped differently, capturing a button to rebind, a settings-screen meter). No API change.
- 84591c9: Document that `Keyboard.actions` never presses an action on the keyboard's auto-repeat, and show the shortest way to repeat one while its key is held (in the simulation, from `held` and a saved `Clock` deadline), in the `Keyboard` JSDoc and the README.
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

### Minor Changes

- cd6bb2e: **Breaking (a fix to 0.24's modal rule): `Keyboard.actions` leaves every key to the page while a modal dialog is open, wherever focus is.** In 0.24 a key was the page's only when its target was inside the modal. When a redraw deleted the focused button inside an open `<dialog>`, focus fell to `<body>` and the game took the keys again: Z and Space pressed game actions behind the menu, and Escape pressed the game's action and was `preventDefault`-ed, so the dialog did not close.
  
  A modal is now open when the key's document holds a `<dialog>` opened with `showModal()`, or an `aria-modal="true"` element that is shown (`checkVisibility({ visibilityProperty: true, opacityProperty: true })`). An `aria-modal` element still in the page but closed (`hidden`, `display: none`, `visibility: hidden`, a closed popover, inside a closed `<dialog>`) leaves the keys with the game, and so does one fading out at `opacity: 0`. `Keyboard.presses` is unchanged.
  
  What a game may need to change:
  
  - An `aria-modal="true"` element left shown during play now takes every key. Hide it when its menu closes, or remove the attribute:
  
    ```ts
    menu.hidden = true // or menu.hidePopover(), or menu.removeAttribute("aria-modal")
    ```
  
  - A script that hides an `aria-modal` menu on Escape runs before a `window` host hears the key, so the game still gets that Escape. Prevent the key it handled:
  
    ```ts
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && menu.matches(":popover-open")) {
        event.preventDefault()
        menu.hidePopover()
      }
    })
    ```
  
  - A game that merged a dialog's Escape with the game's Escape action (both arrived in one frame with focus on `<body>`) now gets only the dialog's.

### Patch Changes

- 3481d8f: While attached, `Touch.actions` leaves a function on its target that returns the layout at the target's current size, under `Symbol.for("@typeonce/ritmo-browser/Touch.layout")`, so `ritmo-devtools layout` can check the buttons the canvas draws. `dispose()` removes it. Nothing changes for a game.
- Updated dependencies [ddfca6f]
- Updated dependencies [cd6bb2e]
- Updated dependencies [989049f]
- Updated dependencies [3481d8f]
- Updated dependencies [bec95ec]
  - @typeonce/ritmo@0.25.0

## 0.24.0

### Minor Changes

- 838358f: **Breaking: `Keyboard.actions` leaves keys the page is using to the page.** Before, only a key typed into a form field was left alone: a bound Enter or Space on a focused `<button>` was `preventDefault`-ed, so a player who reached a menu with Tab could not press it, and Escape did not close a modal `<dialog>`. Now a key presses no action and is not `preventDefault`-ed when any of these holds:
  
  - the target is a form field (unchanged);
  - the key is Enter, Space, or Tab and the target took focus by keyboard: it matched `:focus-visible` when focus arrived (Tab to a button, link, `<summary>`, or any element with `tabindex`). Every other key on that control is still the game's, so movement and hotkeys keep working after the player tabbed to a button;
  - the target is inside an open modal dialog (`<dialog>` opened with `showModal()`, or `aria-modal="true"`), however it was opened;
  - a listener nearer the target already called `preventDefault()` on the key (a roving-focus group's arrows, a custom slider, a menu).
  
  A button the player clicked with the mouse keeps focus but not the keys: the game keeps playing and Space does not press it again. A focused `<canvas>`, or the element passed as the host, is the game. Releases are processed wherever focus is, as before.
  
  `Keyboard.presses` changes less, because the screen that waits for a key is usually a dialog: beyond form fields and browser shortcuts it now skips only Enter, Space, and Tab on a control reached by keyboard, and still offers a key pressed inside a modal dialog or one a widget handled.
  
  `KeyboardHost` gains `focusin` listeners (`window` and every element already have them), and `KeyEvent` gains an optional `defaultPrevented`. A test host whose `addEventListener` takes any `type: string` needs no change; a host written with one overload per event adds:
  
  ```ts
  addEventListener(type: "focusin", listener: (event: Keyboard.FocusInEvent) => void): void
  removeEventListener(type: "focusin", listener: (event: Keyboard.FocusInEvent) => void): void
  ```
  
  When a menu the player used by keyboard closes back into play, focus the game's canvas (`canvas.tabIndex = -1`, then `canvas.focus()`): a dialog hands focus back to the button that opened it, and the browser then counts that button as reached by keyboard, so Space would press it again.
  
  Remove the workarounds this replaces: `tabIndex = -1` on every HUD button and `button.blur()` after each click are no longer needed for the game to keep its keys. A game's own modal menu that it drove through `Keyboard.actions` (Escape or arrows while focus is inside an `aria-modal` element) now gets no actions there: handle those keys on the dialog element, or use a native `<dialog>`, whose Escape closes it. A raw `window` listener that calls `preventDefault()` on a key before the keyboard sees it now keeps that key from the game; bind the key with `Keyboard.actions` instead (`ritmo/use-keyboard-for-game-keys` reports such listeners).

### Patch Changes

- Updated dependencies [2bbc1ef]
- Updated dependencies [d2f2543]
  - @typeonce/ritmo@0.24.0

## 0.23.0

### Minor Changes

- 0b70fbc: **Breaking: a gamepad without the standard mapping is read by its buttons only.** Its axes cannot be mapped (many such pads report their triggers as axes resting at -1), so before, nobody touching an Xbox 360 pad on such a browser read as `lastUsed: "gamepad"` with the right stick pinned left, and `join: "any"` seated it by itself. For a pad whose `mapping` is not `"standard"`, the sticks and analog triggers now read as rest (`left`/`right` `{ x: 0, y: 0 }`, vector actions 0, `leftTrigger`/`rightTrigger` 0) and its axes never count toward `used`, `lastUsed`, or a join. Its buttons are read by index as before, a press still counts as use, and an action bound to `"rightTrigger"` follows the button at that index. The snapshot gains `standard: boolean`, `false` for such a pad (`true` for a standard pad, with no pad, and for `scripted` pads), so a game can tell the player the sticks are not supported and offer button bindings:
  
  ```ts
  const pad = input.snapshot().devices.gamepad
  if (pad.connected && !pad.standard) showNotice("This controller's sticks are not supported: bind its buttons in Controls")
  ```
  
  A `Gamepad.Snapshot` built by hand needs the new field; `Gamepad.idle(bindings)` has it:
  
  ```diff
  -const neutral = { ...rest, used: false, connected: false, id: null }
  +const neutral = { ...rest, used: false, standard: true, connected: false, id: null }
  ```
  
  `Pointer.actions` releases the pointer capture whenever it lets go of every button: a window blur, a `pointercancel`, leaving the pointer lock, and `dispose()` now call `releasePointerCapture` for the pointer the first press captured, where before only the last button's `pointerup` did. A pointer the browser no longer captures (after a cancel) is skipped instead of throwing.
  
  `Keyboard.actions` treats keys that type the same character as one key for a character binding. `run: ["Shift"]` stays held while either Shift key is down, with one press when the first goes down and one release when the last comes up; the same holds for both Ctrl and Alt keys and for a digit on the row and on the numpad. Before, letting go of left Shift released `run` while right Shift was still down. Bind `Keyboard.code("ShiftLeft")` to tell them apart. A host that sends no `code` behaves as before.
  
  A new press of a key whose keyup the page never saw (and no blur or Cmd release cleared) now matches its release by the character it types now, and lets go of the one it typed before. Before, W pressed again as "∑" with Option held kept the old "w" for its release, so an action bound to "∑" stayed held until a blur. Repeats are unchanged: a repeat presses a key only if it is neither held nor known to be down.
- a05002e: **Breaking: `Keyboard.actions` leaves browser shortcuts to the browser.** A key pressed with Cmd, or with Ctrl, is no longer `preventDefault`-ed and presses no action, so Ctrl+R / Cmd+R reload the page instead of firing a `restart` bound to `"r"`, and Ctrl+F, Ctrl+L, and Cmd+A work on bound keys. AltGr reports Ctrl and Alt together and types characters on many layouts, so a key pressed with both still presses its action. A game that binds Control or Meta to an action (`"Control"`, `"Meta"`, `Keyboard.code("ControlLeft")`, ...) keeps every key pressed with them, as before, for as long as its bindings hold one. `Keyboard.presses(...)` skips shortcuts too, so Ctrl+R on a settings screen binds nothing; Control pressed alone is still offered.
  
  `KeyEvent` gains optional `ctrlKey`, `metaKey`, and `altKey`, which a real `KeyboardEvent` has. A test host that sends none behaves as before.
  
  Two fixes for keys whose release the page never sees. macOS sends no keyup for a key released while Cmd is down, so the action stayed held until a blur: Cmd's own keyup now lets go of every held key but the modifiers. And a key still down after that, or after a window blur, is pressed again at its next auto-repeat, where before it stayed released until pressed again. A repeat of a held key is still no new press, and neither is one of a key that went down in a form field, as a shortcut, or before a rebind bound it.
  
  A game whose players press bound keys with Ctrl held (a sneak or modifier key on Ctrl, read alongside other actions) binds Control as an action, which keeps every key pressed with it the game's:
  
  ```diff
  -const keys = { jump: [" "], fire: ["f"] } as const
  +const keys = { jump: [" "], fire: ["f"], sneak: ["Control"] } as const
  ```

### Patch Changes

- 51a0b7f: The `BrowserTickSource` example writes its spawn entry as a `[Descriptor, value]` tuple, since core removed `Game.Command.entry`.
- dfe3432: A debug runtime freezes what it is handed about twice as fast. The freeze walks arrays by index and objects by their enumerable keys and own symbols, and no longer calls `Reflect.ownKeys` on every value: in a top-down shooter's crowd scene a debug step went from 0.40 ms to 0.25 ms (0.18 ms without `debug`), and in a stress scene of 2000 projectiles from 13.5 ms to 7.5 ms. What is frozen is unchanged for plain data; an own non-enumerable property is no longer walked.
  
  The docs say what `debug` costs: it freezes every value written to the world, with or without a listener. The `BrowserHostClock` example attaches the handle in development only (`import.meta.env.DEV ? { hostClock } : undefined`), and `Debug.Option` notes that the clock times trace events only, so a headless runtime shared by tests and long bot runs takes `debug` as a choice.
- 9ccc12b: `Pointer.actions` sees mouse chords. Browsers send `pointerdown` only for the first button down and `pointerup` only for the last one up; a button pressed or released while another is held arrives as a `pointermove`, which the pointer ignored. A left click while aiming with the right button was never seen, and the first button let go during a chord stayed held until a window blur. `PointerEventLike` now has an optional `buttons` (the `PointerEvent.buttons` bitmask), and every down, up, and move that carries it holds exactly those buttons, with the same press and release edges as a down or up (a tap of the second button shorter than a frame reports `pressed` and `released` once). The click that takes the pointer lock is still no press, and neither is any button that goes down while the pointer is not locked, until it comes up. A pen's barrel button is `secondary`, as before; its eraser presses nothing. Browsers always send `buttons`, so a game needs no change; a host that sends no `buttons` behaves as before. The pointer now takes capture on the first press only.
- 6704ce1: The `Controls` and `InputCapture` examples declare their game's root and pass it to `Schema.bind`, which now takes one.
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

- d322191: `Touch.actions` stops a held thumb from selecting the page on iOS. Holding a stick or button for a moment selected the canvas and the text around it, because iOS Safari does not treat `preventDefault()` on `pointerdown` as a reason to skip long-press selection. While attached, the module now sets `user-select: none`, `-webkit-user-select: none`, and `-webkit-touch-callout: none` on the element next to `touch-action: none`, and cancels the context menu a long press opens while a tracked finger is down (a mouse right-click keeps its menu). `dispose()` restores all four styles, and removes the ones the element did not have.

  **Breaking: `Touch.TouchTarget` also listens for `contextmenu`, and its `style` is read and written through `getPropertyValue` and `setProperty` instead of `touchAction`.** A DOM element still fits unchanged. A hand-written target (a test fake) adds `contextmenu` to its listeners and replaces `style: { touchAction }` with:

  ```ts
  const styles = new Map<string, string>();
  const style = {
    getPropertyValue: (property: string) => styles.get(property) ?? "",
    setProperty: (property: string, value: string) => {
      if (value === "") styles.delete(property);
      else styles.set(property, value);
    },
  };
  ```

### Patch Changes

- 15c55ac: Less garbage every frame, with no API change. A system run that queues no commands and writes no resource or machine now allocates nothing; before, it allocated about 400 bytes, because V8 allocates a new table on every `Map`/`Set` `clear()`, even of an empty one. A schedule of 100 small systems runs about 2.5× faster, and the top-down example game makes about 27% less garbage per frame. A frame that requests no state transition skips sorting the empty queue. `Keyboard`, `Gamepad`, and `Pointer` snapshots share one idle state object for every action not in use, as `Controls` already did.
- 9346953: The `@typeonce/oxlint-plugin-ritmo` README lists built-in oxlint rules that pair well with Ritmo, each with the Ritmo mistake it catches: a `Result` checked with `if` instead of `.ok`, a switch over a closed set that misses a new member, an asset load or upload that is never awaited, `[object Object]` in HUD text, and oxlint's default `correctness` rules. The type-aware ones need `oxlint-tsgolint` and `oxlint --type-aware`.

  The packages' sources pass these rules: unnecessary type assertions and default type arguments are gone, unused imports are removed, and switches over closed sets name every member. The published types are the same types, written without their default arguments.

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

### Minor Changes

- be9af72: `Touch.actions` infers which controls the layout function can hide, so `view().layout` has no `null` zone for a control it never hides. `Layout`, `View`, and `Actions` take a third parameter, the hideable names, which defaults to every name: an annotated `Touch.Actions<"dash", "move">` is unchanged and still accepts the inferred value.

  ```diff
   const touch = Touch.actions(canvas, window, ({ width, height }) => ({
     sticks: { move: { region: { left: 0, top: 0, width: width / 2, height }, radius: 56 } },
     buttons: { dash: { center: { x: width - 84, y: height - 150 }, radius: 36 } }
   }))
  -const dash = touch.view().layout.buttons.dash
  -if (dash !== null) drawButton(dash.center)
  +drawButton(touch.view().layout.buttons.dash.center)
  ```

  A test that compared `Touch.actions(...)` to `Touch.Actions<B, V>` with `toBe` compares it to `Touch.Actions<B, V, never>` (or the names it hides).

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

- Updated dependencies [9b0379e]
- Updated dependencies [be9af72]
- Updated dependencies [9b0379e]
- Updated dependencies [9290521]
- Updated dependencies [9290521]
- Updated dependencies [1b55d21]
  - @typeonce/ritmo@0.16.0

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

- 6b0d73e: **Hidden tabs announce themselves instead of timing out.** A browser stops a hidden tab's frames, so its peer went silent and the match ended with `Disconnected { reason: "timeout" }`. Sessions take an optional `hidden` option: the session hears the moment its page hides, tells the others, and they apply the declared policy and show it in the new `status().hidden` (one boolean per seat):

  ```ts
  import { BrowserVisibility } from "@typeonce/ritmo-browser";

  const session = Netcode.rollback(runtime, {
    ...options,
    hidden: {
      visibility: BrowserVisibility.make(document),
      afterMS: 30_000,
      then: "resync-on-return",
    },
  });
  // HUD: session.status().hidden[seat] → "waiting for Ada"
  ```

  - `"stall"`: the others wait for the hidden seat; it goes on from where it stopped when it returns.
  - `"resync-on-return"`: the others play on with idle input for it; on return, seat 0 sends a save and it restores it (its `advance` is `Waiting` meanwhile). While seat 0 itself is hidden, the others wait.
  - A hidden seat that never returns still ends the session with `Disconnected`, at most `afterMS + timeoutMS` after it hid.

  New in netcode: `Visibility` (the contract), `MemoryVisibility` (a page a test hides and shows), `Netcode.HiddenPolicy`, `Netcode.HiddenOptions`. New in browser: `BrowserVisibility.make(document)` over the Page Visibility API.

  **Breaking:** the session protocol is now version 2, so peers on an older version end with `ProtocolMismatch`. Fix: update every peer to the same release.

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

### Minor Changes

- 9831926: **A touch control the game hides is `null` in the layout, and lets go of its finger.** A finger kept the control it landed on until it lifted, and the layout was read only on a new touch, so a thumb resting on the walking stick when the game swapped in the driving buttons kept holding its direction: the car drove off on its own. The layout is now read on every snapshot and every new touch. A held control that turns `null` releases at once with `cancelled: true`, and its finger does nothing until it lifts; a `null` control takes no finger. Its name stays in `actions` and `vectors`, reported idle.

  ```ts
  Touch.actions(canvas, window, ({ width, height }) => ({
    sticks: {
      move: driving()
        ? null
        : { region: { left: 0, top: 0, width: width / 2, height }, radius: 56 },
    },
    buttons: {
      steerLeft: driving()
        ? { center: { x: 60, y: height - 60 }, radius: 40 }
        : null,
    },
  }));
  ```

  - **Breaking: `Layout.buttons` zones are `ButtonZone | null`, and `Layout.sticks` zones `StickZone | null`.** Code that reads zones from `view().layout` narrows them:

    ```diff
    -const dash = view.layout.buttons.dash
    -draw(dash.center, dash.radius)
    +const dash = view.layout.buttons.dash
    +if (dash !== null) draw(dash.center, dash.radius)
    ```

  - The layout function now runs once per `snapshot()` as well: keep it cheap.

- accd1d0: **Touch layouts have named sticks, so a twin-stick shooter moves on the left and aims on the right.** A stick's key is the vector it drives, as a button's key is the action it reports. Each stick floats under its own thumb, two thumbs drive two sticks at once, and each reports `vectors.<name>` with `active`. A finger goes to the button it lands on, otherwise to the first free stick (in key order) whose region contains it, otherwise the swipe area.

  ```ts
  Touch.actions(canvas, window, ({ width, height }) => ({
    sticks: {
      move: {
        region: { left: 0, top: 0, width: width / 2, height },
        radius: 56,
      },
      aim: {
        region: { left: width / 2, top: 0, width: width / 2, height },
        radius: 56,
      },
    },
    buttons: {
      dash: { center: { x: width - 84, y: height - 150 }, radius: 36 },
    },
  }));
  ```

  - **Breaking: `Layout.stick` (with `vector`) is `Layout.sticks`, keyed by the vector.** A buttons-only layout passes `sticks: {}`. A leftover `vector` field does not compile (`a stick drives the vector named by its key in sticks: remove vector`), and neither does a stick named like a button (`dash names both a stick and a button: give them different names`).

    ```diff
    -stick: { region, radius: 56, vector: "move" },
    +sticks: { move: { region, radius: 56 } },
    ```

  - **Breaking: `Snapshot.stick` and the `Stick` type are removed.** Each stick is in `vectors` as a `StickState`: a `Controls.Vector` plus `active` (a thumb is on it). `Controls` merges it as a plain vector.

    ```diff
    -if (snapshot.stick.active) walk(snapshot.stick.vector)
    +if (snapshot.vectors.move.active) walk(snapshot.vectors.move)
    ```

  - **Breaking: `View.stick` is `View.sticks`, by name** (each `{ origin, knob }` or `null`), and the radius is on `view.layout.sticks.<name>`.

    ```diff
    -if (view.stick !== null) draw(view.stick.origin, view.stick.knob, view.layout.stick.radius)
    +const stick = view.sticks.move
    +if (stick !== null) draw(stick.origin, stick.knob, view.layout.sticks.move.radius)
    ```

  - **Breaking: `Names.vector` is `Names.sticks`, required like `buttons`** (`[]` for buttons only), for `Touch.idle` and `Touch.scripted`.

    ```diff
    -Touch.idle({ buttons: ["dash"], vector: "move" })
    -Touch.idle({ buttons: ["jump"] })
    +Touch.idle({ buttons: ["dash"], sticks: ["move"] })
    +Touch.idle({ buttons: ["jump"], sticks: [] })
    ```

  - **Breaking: a timeline's `stick` is `sticks`, by name.** Naming a stick the names do not declare does not compile. `TimelineEntry` and `Timeline` take the stick names as a second type parameter.

    ```diff
    -{ frame: 0, stick: { x: 1, y: 0 } },
    -{ frame: 3, stick: null }
    +{ frame: 0, sticks: { move: { x: 1, y: 0 } } },
    +{ frame: 3, sticks: { move: null } }
    ```

  - `Controls` copies each merged vector, so a merged `vectors.move` is a plain `{ x, y }` whatever the device's vector carries.

### Patch Changes

- 9695562: **Keys typed into a form field are left to the field.** With `window` as the host, `Keyboard.actions` pressed bound actions and called `preventDefault()` for keys typed into an `<input>`, `<textarea>`, `<select>`, or contenteditable element, so typing "wasd" in a name field moved the player and the characters never reached the field. Now a keydown whose `target` is such a field presses no action and is not prevented, and `Keyboard.presses` skips it. Keyups are always processed, so a key held before focus moved into a field still releases. `KeyEvent` gains an optional `target` (a real `KeyboardEvent` fits as before). A game that wrapped `window` in a filtering `KeyboardHost` can pass `window` directly.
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

### Minor Changes

- 04a2ac7: **One home for the input types every device shares, and a checked pad count.**

  - **Breaking: `ActionState` and `Vector` are exported from `Controls` only.** They were declared or re-exported per device (`Keyboard.ActionState`, `Pointer.ActionState`, `Keyboard.Vector`, `Gamepad.Vector`, `Touch.Vector`), all with the same shape. Only the import changes:

    ```diff
    -import type { ActionState } from "@typeonce/ritmo-browser/Keyboard"
    -import type { Vector } from "@typeonce/ritmo-browser/Gamepad"
    +import type { ActionState, Vector } from "@typeonce/ritmo-browser/Controls"
    ```

  - **`Gamepad.pads(host, bindings, max)` takes a whole number literal of 1 or more.** `0`, `-2` and `2.5` do not compile (`max must be a whole number of pads, 1 or more`), and neither does a plain `number` (`max must be a number literal`). Correct calls are unchanged.
  - `Controls.Pads`, the pool entry `Gamepad.pads(...)` fills, is now marked with `System.Consumes<"snapshot">` like every other input source.
  - `Gamepad.scriptedPads` documents how it differs from live pads: every timeline is in the list from the first snapshot with its id, and a pad plugged in later is a timeline whose first entry comes later.

### Patch Changes

- Updated dependencies [04a2ac7]
  - @typeonce/ritmo@0.12.0

## 0.11.0

### Minor Changes

- 778301a: **Draining a service is declared, checked at compile time, and observed at run time.**

  - **`System.Consumes<"snapshot">`** marks the methods of a service type that drain it. A system that declares the service with `Game.System.service` sees those methods as a compile error naming the fix (`snapshot() drains Game/Controls: declare it with Game.System.consumeService, or read the resource its capture writes`); `Game.System.consumeService` calls them. Its other methods stay available through `service` (a settings screen can still `rebind`).
  - Every input source is marked: `Keyboard.Actions`, `Keyboard.Presses`, `Gamepad.Actions`, `Gamepad.Pads`, `Touch.Actions`, `Pointer.Actions`, `Controls.Device`, `Controls.Controls`, `Controls.Pool`, and `InputCapture.Source`. **Breaking:** a system that called `snapshot()` through `Game.System.service` no longer compiles; read the resource `InputCapture.system` writes instead (or, for a system that must drain the source itself, declare it with `Game.System.consumeService`).
  - `Game.System.service` returns `ServiceRead<D, false>` and `consumeService` returns `ServiceRead<D, true>`.
  - The `service-consumed-twice` lint also reports what a debug runtime saw: a consumed service whose consumers ran at more than one placement in the session, in unnamed schedules too (`Game/Drain (schedule#2, step 0, unnamed)`). Named schedules are reported once, by the static lint.

- 866bcff: **`Controls` merges several input devices into one source, every device snapshot shares one shape, and capturing input is checked at compile time and by `describe()`.**

  - **`Controls.actions({ buttons: [...] })`** declares the game's actions once. Its `merge({ keyboard, gamepad, touch })` builds one input source: an action is `held` while any device holds it, `pressed` when any device pressed it, and `released` when a device released it and none holds it now (the same rules as one device with all the bindings). Each device binds every declared action; a device that cannot is passed as `lacking(device, ["pause"])`, which must name exactly the actions it lacks (autocomplete offers them). A device binding an undeclared action, a device missing an action, and an action no device binds do not compile.
  - The merged snapshot has `actions`, `vectors`, `available` (whether the last used device binds each action, so a game can offer a lacking action another way), `devices` (each device's own snapshot, keyed by the merge names: sticks, triggers, touch aim), and `lastUsed` (`null` until a device is used). The merged source exposes `rebind.<device>` for devices that can rebind, and `dispose()`. `idle({ keyboard: Keyboard.idle(...), ... })` initializes the input resource. Reading an action on a device that lacks it does not compile.
  - **Breaking: `Keyboard.Snapshot` is `{ actions, vectors, used }`.** Read `input.actions.jump.pressed` instead of `input.jump.pressed`. Hand-written timelines and bindings are unchanged. Code that walks the snapshot still compiles and reads the wrong thing: `Object.values(snapshot)` now lists the three groups, so read `Object.values(snapshot.actions)`, or `snapshot.used` to tell whether the player touched this device.
  - **Breaking: `Touch.Snapshot` renames `buttons` to `actions`** (each still a `ButtonState` with `aim` and `cancelled`) **and replaces `touched` with `used`.** Read `input.actions.fire` instead of `input.buttons.fire`. `Layout.buttons` and `View.buttons` are unchanged.
  - Every device snapshot (`Keyboard`, `Gamepad`, `Pointer`, `Touch`) has `used`: something pressed in this window or held, or a stick or swipe in use. Releases do not count, so a blur or a disconnect does not change `lastUsed`.
  - **`Game.System.consumeService(Service)`** declares a service a system drains on each run (an input source's `snapshot()`, a message queue); it is the only way to call the draining methods (see `System.Consumes`). `describe()` warns with the new `service-consumed-twice` lint when a consumed service has more than one placement, for example the same input captured in a fixed and a render schedule, where each capture sees only the presses since the other ran. `SystemDescription.consumes` lists them.
  - **Breaking: `InputCapture.system` keeps its declared access**: it consumes the source and writes the resource, so a `Game.System.thisTick` reader of the resource placed before the capture no longer compiles (the error names both systems and the fix: place the reader after the capture), and capturing one source twice is reported by `describe()`. The exported `InputCapture.CaptureSystem` type is removed: let the system's type be inferred.
  - **`Debug.serviceLints`** lets a service value add findings to `describe()` lints, reported as `service-lint` with the service as subject; `Controls` uses it to list every device that lacks an action.

- deaed5a: **`Gamepad` reads controllers as named actions, and keyboard and gamepad bindings can change at runtime.**

  - **`Gamepad.actions(window, bindings, options)`** binds actions to buttons named by the browser's standard mapping (`"south"`, `"west"`, `"rightTrigger"`, `"dpadUp"`, `"start"`...). Each snapshot has `actions` (as `Keyboard`'s), every `buttons` state by name whatever the bindings (for menu navigation and for a settings screen waiting for the button to bind), the `left` and `right` sticks with a radial dead zone (`y` grows down, as `Touch`'s stick), how far each trigger is pulled, and the followed pad's `id`. It follows the pad used last and releases everything held when that pad disconnects. It reads the pads on every animation frame (and on every snapshot) until `dispose()`, so taps shorter than an update count with nothing to call; the lifecycle is `snapshot` / `rebind` / `dispose`, as for `Keyboard`. `Gamepad.idle`, `scripted`, `recording`, `parseTimeline`, and `isButton` match the other devices; timelines name buttons, so a replay follows the bindings, and an entry's `connected` records a disconnect or reconnect, so a replay drops and regains the pad on the same frames.
  - **`rebind(bindings)`** on `Keyboard.actions(...)` and `Gamepad.actions(...)` binds the same actions to new keys or buttons, for players who remap their controls. An action held only through a key it lost reports `released`; a key held across the rebind holds a newly bound action only after a fresh press, so an action never turns held without a press. It takes exactly the actions the source was made with: an extra action fails to compile with `<name> is not an action of these bindings`, even from an object not written inline. Scripted keyboard actions ignore it (their timeline names actions).
  - **`Keyboard.presses(window)`** reports every key that went down since the previous snapshot, bound or not, as `{ key, code }`, so a settings screen can wait for the key to bind (the gamepad equivalent is the snapshot's `buttons`).
  - **`Keyboard.parseRebinding(bindings, data)`** and **`Gamepad.parseRebinding(bindings, data)`** validate saved bindings (for example from `localStorage`) as a `Result` ready for `rebind`, with the offending `path` on failure.
  - **Timelines replay a release and press inside one update.** An action (keyboard) or button (gamepad) in both `press` and `release` of one entry is now a release then a new press when it was held, and still a tap when it was up, so `recording(...)` captures a quick double tap and the replay matches.
  - **Breaking: `InputCapture.system` requires the resource's value type to be exactly the source's snapshot type.** A resource that only matched both ways (for example one with an extra optional field) now fails with a message naming the fix: declare it as `Descriptor.TransientResource<InputCapture.SnapshotOf<typeof Source>>()`.
  - **Breaking for hand-written sources:** `Keyboard.Actions` now requires `rebind`. An object implementing it by hand adds `rebind() {}`.

- 57430bb: **Local multiplayer: players join slots by pressing a button on any pooled device.**

  - **`Controls.players(Actions, { slots, join, leave })`** declares the players: the slots (the most at once, in join order), the button action that joins (or `"any"` for any button), and the one that leaves while joining is open. A misspelled or vector action, no slot, a slot named `joining`, and a button action named `any` (it would read as `join: "any"`) do not compile.
  - **`pool(devices)`** on the declared players builds one input source from devices nobody holds yet. Pressing join on one gives it the first free slot; that snapshot reports `event: "joined"` with the player's input idle, so the press does nothing else (joining with the jump button does not jump). One device holds one slot; slots keep their names when another empties, and the next player fills the gap. Each pooled device binds every action (or is passed through `lacking`), and the join action always.
  - The snapshot has every slot by name (`input.p2`): `joined`, `device` (what it joined with), `connected`, `event` (`"joined"`, `"left"`, or `null`), and the player's `actions`, `vectors`, and `available`, idle while the slot is empty. A device's own snapshot is behind a check of `device` (`if (input.p2.device === "pads") input.p2.devices.pads.left`). The declared players' `idle(...)` initializes the resource.
  - Systems call `setJoining(open)` (closed at the start: open it on a join screen, or once for drop-in play), `seat(slot, device)` (a player in from the start, or picked on a menu: a pool name, or `{ pads: index }` for one pad; returns `{ ok: false, reason }` when the slot or device is taken), `leave(slot)` (a pause menu), and `rebind.<device>` through a plain service. Leaving by button works only while joining is open; otherwise `leave` is an ordinary action.
  - **`Gamepad.pads(host, bindings, max)`** reads every pad on its own, for a pool: each pad joins as its own player. An unplugged pad keeps its slot (`connected: false`) and returns to it when it comes back; two pads of one model share an id, so they are told apart by their place in the pad list. `Gamepad.scriptedPads(bindings, timelines)` drives one timeline per pad in tests.
  - `describe()` lints two keyboard devices that bind the same key, a device taken by two sources (a merge and a pool), and joining never opened.

- 97e39c5: **`Pointer` binds actions like `Keyboard` and `Gamepad` and merges into `Controls`, and `Controls.group` makes devices used together count as one.**

  - **Breaking: `Pointer.track(target, blurHost, options?)` is `Pointer.actions(target, blurHost, bindings, options?)`.** Bindings map actions to buttons (`{ fire: ["primary"] }`); a misspelled button or an empty list does not compile. Pass `{}` for position and raw buttons only. The `Pointer.Pointer` type is `Pointer.Actions<B>` and `TrackOptions` is `ActionsOptions`.
  - **Breaking: the snapshot is `{ actions, vectors, buttons, position, movement, wheel, over, locked, used }`.** Read `input.buttons.primary` (or a bound action) instead of `input.primary`. `used` is a press, a hold, or movement over the element; releases do not count. `movement`, `wheel`, and `locked` come with the wheel and the pointer lock.
  - **The `back` and `forward` side buttons** (`PointerEvent.button` 3 and 4) are reported and bindable. `Pointer.buttonNames` and `Pointer.isButton` list and check them.
  - `rebind(...)` swaps the buttons of the same actions; `Pointer.parseRebinding(bindings, data)` validates saved ones.
  - **Breaking: `Pointer.idle(bindings, position?)` and `Pointer.scripted(bindings, timeline, start?)`** take the bindings first. Timelines still name buttons, so a replay follows the bindings as live play does.
  - **`actions.group({ keyboard, mouse })`** groups devices into one merge entry: it binds what its devices bind between them, and `lastUsed` and `available` follow it as a whole, so walking with the keyboard while aiming with the mouse stays on one device. Grouped devices keep their own names in `devices`, `rebind`, and `idle`; `lastUsed` names the group. Pass the group to `lacking(...)` for actions none of its devices binds. A group of fewer than two devices, a `lacking` device or a group inside a group, a device binding an undeclared action, and a name used twice across devices and groups do not compile.

- bb371d4: **`Pointer` reads the wheel and the pointer lock, and `Touch.track` is `Touch.actions`, so every device is built the same way.**

  - **The wheel**, read two ways for two jobs. `wheel` is how far it scrolled since the previous snapshot, in CSS pixels (lines and pages are converted), for zoom. The `wheelUp`, `wheelDown`, `wheelLeft`, and `wheelRight` buttons pulse (pressed and released in one window) once per `Pointer.wheelStep` (100 px, one notch), so a stepping action binds them (`nextWeapon: ["wheelDown"]`) and merges with a gamepad bumper in `Controls`. The page does not scroll over the element unless `preventScroll: false`. `PointerTarget` gains the `wheel` listener.
  - **Mouse look:** `movement` is the raw motion since the previous snapshot (`movementX`/`movementY`), locked or not. With `lock: document`, a click on the element locks the pointer (the browser grants a lock only inside a click, so the module asks in its own listener); that click is not reported as a press. `locked` turns `false` when the player leaves with Escape, which releases what was held. `used` also counts motion and scrolling.
  - Timelines record and replay `wheel`, `movement`, and `locked`. Their `press`/`release` take `Pointer.PhysicalButton`s; wheel pulses come from `wheel`.
  - **Breaking: `Touch.track(target, blurHost, layout, options?)` is `Touch.actions(...)`, the `Touch.Touch<B>` type is `Touch.Actions<B>`, and `Touch.TrackOptions` is `Touch.ActionsOptions`,** matching `Keyboard.actions`, `Gamepad.actions`, and `Pointer.actions`. Arguments and behavior are unchanged.

- b3b16fd: **Movement is one vector action: declared once, bound per device, merged by `Controls`, and checked like every other action.**

  - **`Controls.actions({ buttons: [...], vectors: [...] })`** declares both kinds. A button action is pressed and held (jump); a vector action is a direction with length at most 1, `y` growing down (move). A name declared as both kinds does not compile. The declared names are listed in the set's `buttons` and `vectors`.
  - **`Keyboard.vector({ up, down, left, right })`** binds a vector to keys: opposite keys cancel and a diagonal has length 1. **`Gamepad.vector({ stick, up, down, left, right })`** binds it to a stick, the d-pad, or both (the longer wins). **A `Touch` layout's `stick.vector`** names the vector the stick drives. Every device snapshot has `vectors`; read `input.vectors.move` (`Pointer`'s is empty: it reports `position` and `movement`).
  - `Controls` merges a vector as the longest any device reports, so devices never add up past 1 or cancel each other. Vectors work with `lacking`, `available`, `idle`, and `lastUsed` (a vector in use counts as use). Binding a vector action as a button (or the reverse), missing a vector, and reading `actions.move` or `vectors.jump` do not compile, each with an error naming the fix.
  - `rebind` and `parseRebinding` take vector bindings (`Gamepad` can swap sticks).
  - Keyboard timelines name a vector by direction, `press: ["move.right"]`; `parseTimeline` validates it. Button actions are named as before.
  - **Breaking: `Touch.idle` and `Touch.scripted` take the names as an object**, `{ buttons, vector? }` (`vector` as the layout's `stick.vector`):

    ```diff
    -Touch.idle(["fire"])
    -Touch.scripted(["fire"], timeline)
    +Touch.idle({ buttons: ["fire"] })
    +Touch.scripted({ buttons: ["fire"] }, timeline)
    ```

  - Directions that step one tile at a time (a grid game reading taps) stay button actions.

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

### Minor Changes

- 6c09482: **`FixedLoop` moves to core, so any host can drive it.** See Upgrading under 0.9.0 in the `@typeonce/ritmo` CHANGELOG.md.

  - **`FixedLoop` is now exported from `@typeonce/ritmo`** (`import { FixedLoop } from "@typeonce/ritmo"`). Its API is unchanged. `@typeonce/ritmo-browser` no longer exports it.
  - **`BrowserTickSource.make(window)`** in `@typeonce/ritmo-browser` replaces `FixedLoop.animationFrames(window)`. It is the browser's `TickSource`, named like `BrowserHostClock`. Native shells, desktop runtimes, and renderer tickers wrap their own frames with `FixedLoop.source(...)`.
  - **Package sources compile without DOM types.** Core, math, render, browser, and pixi reach no DOM global, and the compiler now rejects one. Published code is unchanged.

### Patch Changes

- 6cd9771: **`Ops`: math that returns the same bits on every engine.**

  JavaScript engines may approximate `Math.sin`, `cos`, `tan`, `asin`, `acos`, `atan`, `atan2`, `exp`, `tanh`, `pow`, `hypot`, and `a ** b`, and they do: V8 on macOS arm64 and on Linux x64, and JavaScriptCore (Safari, every iOS browser), return different last bits, and a simulation grows that bit into a different run. `Ops` from `@typeonce/ritmo-math` has the same functions as pure-JavaScript ports of fdlibm (musl libm), built only from operations every engine rounds exactly, so a run replays bit for bit on any device. Each is within 1 ulp of the exact value (`tanh` within 2, like the native one); `Ops.hypot` takes exactly two numbers and never overflows.

  ```ts
  import { Ops } from "@typeonce/ritmo-math";

  const heading = Ops.atan2(dy, dx);
  const step = { x: Ops.cos(heading) * speed, y: Ops.sin(heading) * speed };
  ```

  Use `Ops` in simulation code instead of those `Math` functions; `Math.abs`, `min`, `max`, `floor`, `ceil`, `round`, `trunc`, `sign`, `sqrt`, `+ - * /`, and `x ** 2` are already exact everywhere.

  `Vec2.rotate`, `length`, `distance`, `normalizeOr`, `moveToward`, `clampLength`, `Collide2` corner normals, and `FlowField.way` now use `Ops`. Their results can differ from the previous version in the last bit, so a replay recorded on an earlier version may diverge. `Touch` (browser) measures stick and aim offsets with `Math.sqrt(x * x + y * y)` instead of `Math.hypot`, for the same reason.

- 886ba39: **Support package fixes from a second review.**

  - **Random state in a resource.** `Random` is now a validator for its own state (`Descriptor.ConstructedResource(Random)("Game/Rng")`, saved and checked like any constructed resource), `Random.seed(n)` is its starting value, and `Random.draw(resources.rng)` gives a generator over the system's write cell that writes every draw back, so a system no longer stores the state by hand and a failed run rolls its draws back. `Random.make(state)` stays for state kept outside the world.
  - **Preconditions are checked.** `Random.integer` throws unless both bounds are whole with `min < maxExclusive` (it drew outside both bounds), and `Random.range` throws when `min > max` or a bound is not finite (equal bounds still return `min`). `SpatialGrid.insert` / `forEachIn` throw on non-finite numbers (an infinite box never returned), and a box covering more cells than are occupied scans the occupied cells. `Random.weighted` calls `weight` once per item.
  - **Input edges.** `Touch`: a `pointerdown` for a pointer id still held (its up was lost) cancels what that id held first, instead of leaving a button held until blur. `Keyboard.scripted`: pressing an action that is already held is not a new press, as with a live keyboard.

- Updated dependencies [c2c32e0]
- Updated dependencies [9cca78b]
- Updated dependencies [6c09482]
- Updated dependencies [ecfd0f1]
- Updated dependencies [d47a4f9]
- Updated dependencies [330246e]
- Updated dependencies [7f2b2dd]
  - @typeonce/ritmo@0.9.0

## 0.8.0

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

### Patch Changes

- Updated dependencies [e2b2275]
  - @typeonce/bevy-ts@0.4.0

## 0.3.0

### Minor Changes

- 421a727: Add `Touch`: on-screen touch controls over an element.

  - A floating stick that appears where the thumb lands in its region, with a dead zone and a tilt of length 0 to 1.
  - Buttons with `held`/`pressed`/`released` edges that survive taps shorter than a frame. Buttons with an `aimRadius` aim by dragging (Brawl Stars style), and the aim is reported on the release. A cancelled touch (system gesture, window blur) releases with `cancelled: true`.
  - Each finger belongs to one control, so moving and attacking work at the same time. The layout is a function of the element's size.
  - `view()` returns live positions for drawing the controls, and `scripted(buttons, timeline)` plays timelines for tests.
  - Sets `touch-action: none` on the element while tracking.

  `Pointer.track` now ignores touch pointers by default (new `pointerTypes` option, default `["mouse", "pen"]`), so a finger on an on-screen control is not also a click.

- f196f48: `Touch` layouts take an optional `swipe` area: a finger landing there, and not on a button or the stick, reports how far it moved since the previous snapshot (`snapshot().swipe.delta`, in CSS pixels). This enables Genshin Impact-style controls: move with the stick on the left, and swipe anywhere else to turn or look around. Scripted timelines take `swipe` deltas per frame.

### Patch Changes

- 2b0fb7e: Add `Game.Condition.check(name, access, predicate)` (types in `@typeonce/bevy-ts/Condition`): a run condition computed by ordinary code, so conditions need no growing set of combinators. A check declares its reads like a system and receives them read-only. It may read resources, machines, and queries with no write slots and no `added`/`changed` filters; events, transition events, removed/despawned reads, relation failures, and services are compile errors, as are other games' descriptors and non-boolean predicates. Its reads become requirements of whatever it gates, through `not`/`and`/`or`, a system's `when`, and `Schedule.when`. Checks are evaluated before each gated system against committed values, so they see writes from earlier systems in the same run, and they never advance the world tick or a reader cursor. A throwing predicate propagates like a throwing system. Devtools render checks as `check(name)` and count their reads as the gated system's reads.

  Conditions now carry their requirements in one type-level field, read with `ConditionNeeds` / `ConditionNeedsFromConditions`. `MachineNeedsFromCondition(s)` remain and extract only the machines. `InputCapture.system` and `RenderSync` (`system`, `interpolate`) pass a check's requirements through their `when` option.

- Updated dependencies [2b0fb7e]
- Updated dependencies [c4d1add]
- Updated dependencies [bd9bdd5]
- Updated dependencies [bd9bdd5]
- Updated dependencies [94bdc32]
- Updated dependencies [bd9bdd5]
  - @typeonce/bevy-ts@0.3.0

## 0.2.0

### Minor Changes

- 4b3a312: Add `Pointer`: mouse and pen input over one element, with element-relative position, whether the pointer is over the element, and `primary`/`secondary`/`middle` button states with press/release edges that survive clicks shorter than a frame. It captures the pointer while a button is held, suppresses the context menu by default, and releases buttons on window blur. `Pointer.scripted`, `Pointer.recording`, and `Pointer.parseTimeline` mirror the keyboard timeline helpers for tests and replays.
- 4b3a312: Keyboard bindings can match physical keys: `Keyboard.code("KeyW")` binds by `KeyboardEvent.code`, so a position stays fixed across layouts (WASD on AZERTY) and modifiers cannot change the match (Option+W typing "∑" on macOS, Shift+1 typing "!"). Character and physical bindings mix freely on one action. Character bindings are also more robust: a key released while a modifier changed its character (W pressed, then Option, then W released as "∑") now releases its action instead of staying held. `KeyEvent` gains an optional `code`; the module docs list browser-reserved shortcuts (Ctrl/Cmd+W) that pages cannot block.
- 4b3a312: `InputCapture.system(...)` and `RenderSync.system(...)` accept `when`, run conditions like a system's own. A gated capture takes no snapshots meanwhile, so presses stay in the device until it resumes (pauses, hit-stop); a gated render sync catches up on additions, changes, and removals when it runs again. The machines the conditions read are requirements of the generated system.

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
