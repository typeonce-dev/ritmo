# `@typeonce/ritmo-browser`

Browser integrations for ritmo:

- `BrowserTickSource`: animation frames as a tick source for the core fixed-step loop.
- `BrowserVisibility`: the Page Visibility API as the `Visibility` of a networked session's `hidden` option, so a hidden tab tells the other peers instead of going silent (see [Hidden tabs](https://github.com/typeonce-dev/ritmo/blob/main/packages/netcode/README.md#hidden-tabs)).
- Devices, each built with `X.actions(...)` from its host and bindings (a layout for `Touch`) and reporting a snapshot of `actions`, `vectors`, `analogs`, and `used`: `Keyboard` (keys by character or physical key; a key pressed with Ctrl or Cmd is left to the browser as a shortcut unless the game binds Control or Meta, and a key the page is using is left to the page: one in a form field, any key while a modal dialog is open, or one already handled by a widget, and Enter, Space, and Tab on a control reached by keyboard, whose other keys stay with the game, while a button clicked with the mouse keeps none; an action is `pressed` once per press, never on the keyboard's auto-repeat, so to repeat one while its key is held the simulation acts on `held` each time a `Clock` deadline it saves is reached, as the `Keyboard` module's JSDoc shows), `Gamepad` (standard-mapping button names, sticks, and triggers; a pad without the standard mapping is read by its buttons only, and says so in `standard`; `rumble({ duration, strong, weak })` shakes the pad and returns a `Result` that says whether it was sent, `no-motor` for a pad or browser that cannot), `Pointer` (mouse and pen buttons, chords included, position, wheel, pointer lock), and `Touch` (on-screen controls with named floating sticks, one per vector, and drag-to-aim buttons; a control the game hides is `null` in the layout and lets go of its finger). Keyboard, gamepad, and pointer bindings are rebindable at runtime for a controls settings screen (validate saved ones with `parseRebinding`); every device has scripted timelines for tests. To record a play session for a replay, use `Replay.recorder` from [`@typeonce/ritmo-devtools`](https://github.com/typeonce-dev/ritmo/blob/main/packages/devtools/README.md): it records every input service with the world.
- `Controls`: the game's actions declared once, as buttons, vectors (movement with length at most 1, from keys, d-pad, stick, or touch stick), and analogs (a value from 0 to 1 for a pedal or a charge: `Gamepad.analog` reads a trigger's pull, `Keyboard.analog` a key and `Pointer.analog` a mouse or pen button as 0 or 1, a `Touch` button listed in its `analogs` option likewise), and the devices merged into one input source (an analog is the highest value any device reports, so gameplay reads a pedal through an analog action and never from a device's raw trigger; each device's raw snapshot in `devices` is for what an action cannot express: one device's stick shaped differently, capturing a button to rebind, a settings-screen meter); devices used together (keyboard and mouse) are grouped as one. It also holds the types every device shares: `Controls.ActionState` (a button's `held` / `pressed` / `released`) and `Controls.Vector`. `Controls.players` and `Gamepad.pads`: local multiplayer, where players join a slot by pressing a button on any pooled device, every pad on its own; `pool.rumble(slot, ...)` shakes that player's own pad, so two pads of one model each get their own motors (and a merge's `rumble.gamepad(...)` the followed pad). Call rumble from the host, reading the game's events, so the simulation stays replayable; scripted pads record what they were asked to play (`rumbles()`) for tests.
- `InputCapture`: the system that drains an input source once per update into a resource. Systems read that resource; a system that calls `snapshot()` itself declares the source with `Game.System.consumeService`. Declare the source service as `InputCapture.SourceOf<typeof device>` (the device's, merge's, or pool's `snapshot()` only), so one descriptor is provided by the live devices in the page, scripted ones in tests, and the recorded or fuzzed input of [`@typeonce/ritmo-devtools`](https://github.com/typeonce-dev/ritmo/blob/main/packages/devtools/README.md) (`Replay`, `Fuzz`); the page keeps the device to rebind and dispose it.

<!-- example-check:
const Actions = Controls.actions({ buttons: ["jump"], vectors: ["move"] })
const keys = { jump: [" "], move: Keyboard.vector({ up: ["w"], down: ["s"], left: ["a"], right: ["d"] }) } as const
const pad = { jump: ["south"], move: Gamepad.vector({ stick: "left" }) } as const
-->
```ts
const makeControls = (devices: { readonly keyboard: Keyboard.Actions<typeof keys>; readonly gamepad: Gamepad.Actions<typeof pad> }) =>
  Actions.merge(devices)
const ControlsInput = Descriptor.Service<InputCapture.SourceOf<ReturnType<typeof makeControls>>>()("Game/Controls")
const devices = { keyboard: Keyboard.idle(keys), gamepad: Gamepad.idle(pad) }

// page:   Game.Runtime.service(ControlsInput, makeControls({ keyboard: Keyboard.actions(window, keys), gamepad: Gamepad.actions(window, pad) }))
// test:   Game.Runtime.service(ControlsInput, makeControls({ keyboard: Keyboard.scripted(keys, timeline), gamepad: Gamepad.scripted(pad, []) }))
// replay: Game.Runtime.service(ControlsInput, playback.source(ControlsInput))
// fuzz:   input a real merge could report, idle device data, nobody last used
const Fuzzed = Fuzz.input(ControlsInput, { generate: (random) => Actions.random(random, devices), neutral: Actions.idle(devices) })
```

A `Controls.players` pool is one source carrying every slot: one `snapshot()` drains every pooled device and decides joins across them, so it is replayed and fuzzed whole. `Players.random(random, frame, { devices, seats: { p1: "keyboard" } })` seats the listed slots from frame 1 (reporting `event: "joined"` there, as `pool.seat` in setup does) and draws their input after. A system that calls the pool's `setJoining`, `seat`, or `leave` needs the whole pool as a service, which a replay cannot provide: call them from the host instead to keep the game replayable.

```sh
pnpm add @typeonce/ritmo-browser @typeonce/ritmo
```

The package owns browser plumbing only; schemas, resources, and schedules stay in your game.

Released together with [`@typeonce/ritmo`](https://github.com/typeonce-dev/ritmo/blob/main/packages/core/README.md), always with the same version.

Source: https://github.com/typeonce-dev/ritmo
