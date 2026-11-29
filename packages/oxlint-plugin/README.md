# `@typeonce/oxlint-plugin-ritmo`

[Oxlint](https://oxc.rs/docs/guide/usage/linter) rules for Ritmo games.

Ritmo's types reject wrong calls, and its devtools lints reject wrong runs. These rules catch the source patterns neither can see:

- simulation code that reads the wall clock, `Math.random`, engine-dependent math, or the page, or plays sound;
- simulation code that asks how a language orders, cases, or writes a value;
- timers counted in floats;
- data that cannot be saved;
- casts that claim a brand's check without running it;
- state values that keep a previous state's fields;
- query entities and data kept past their run;
- runtime results that are dropped;
- host key listeners that take keys from the page's buttons, links, and dialogs.

Every report says what goes wrong and which Ritmo API to use instead.

```sh
pnpm add -D @typeonce/oxlint-plugin-ritmo oxlint
```

Released together with [`@typeonce/ritmo`](https://github.com/typeonce-dev/ritmo/blob/main/packages/core/README.md), always with the same version. Requires oxlint 1.86 or newer.

## Setup

Register the plugin and turn the rules on in `.oxlintrc.json`. The simulation rules go in an `overrides` entry that lists the game's simulation files: the code its fixed-step schedules run, which must replay exactly and run headless. Host, render, UI, tool, and unrelated files are not listed, so they keep using the platform freely. A file the override does not list gets no simulation checks, so list folders rather than single files, and run `ritmo-devtools lint` from `@typeonce/ritmo-devtools`: it reports every module the simulation loads that the override misses.

```jsonc
{
  "jsPlugins": ["@typeonce/oxlint-plugin-ritmo"],
  "rules": {
    "ritmo/handle-runtime-result": "error",
    "ritmo/prefix-descriptor-and-system-names": "error",
    "ritmo/no-duplicate-name": "error",
    "ritmo/no-state-spread": "error",
    "ritmo/no-kept-query-values": "error",
    "ritmo/no-runtime-call-in-system": "error",
    "ritmo/no-object-values-on-input-snapshot": "error",
    "ritmo/no-intl-in-function": "error",
    "ritmo/use-keyboard-for-game-keys": "error"
  },
  "overrides": [
    {
      // The game's simulation: systems, schema, and the pure rules they call.
      "files": ["src/sim/**", "src/rules/**", "src/schema.ts"],
      "rules": {
        "ritmo/use-clock-for-time": "error",
        "ritmo/use-random-for-randomness": "error",
        "ritmo/use-ops-for-math": "error",
        "ritmo/keep-simulation-headless": "error",
        "ritmo/no-infinity-in-simulation-data": "error",
        "ritmo/no-float-timers": "error",
        "ritmo/no-brand-cast": "error",
        "ritmo/no-locale-in-simulation": "error",
        "ritmo/no-module-state-in-simulation": "error",
        "ritmo/no-mutate-after-write": "error",
        "ritmo/no-rows-in-system": "error",
        "ritmo/check-stream-lagged": "error"
      }
    }
  ]
}
```

Rules are named `ritmo/<rule>`. `ritmo/use-ops-for-math` fixes itself with `oxlint --fix`.

A deliberate exception, such as a host-time module inside a simulation folder, takes a disable comment with the reason:

```ts
// oxlint-disable-next-line ritmo/use-clock-for-time -- host time for the frame budget, never read by systems
const started = performance.now()
```

| Rule | Where | Catches | Use instead |
|---|---|---|---|
| [`use-clock-for-time`](#ritmouse-clock-for-time) | simulation | `Date.now()`, `performance.now()`, `new Date()`, `Temporal.Now`, timers | `Clock` |
| [`use-random-for-randomness`](#ritmouse-random-for-randomness) | simulation | `Math.random()`, `crypto` randomness | `Random.draw(resources.rng)` |
| [`use-ops-for-math`](#ritmouse-ops-for-math) | simulation | `Math.sin`, `Math.hypot`, `a ** b`, `const { sin } = Math`, ... | `Ops` |
| [`keep-simulation-headless`](#ritmokeep-simulation-headless) | simulation | page globals, host I/O, audio, renderer imports | input and data from the host, drawing and sound in a render schedule |
| [`no-infinity-in-simulation-data`](#ritmono-infinity-in-simulation-data) | simulation | `Infinity` / `NaN` in object and array literals | `null` |
| [`no-float-timers`](#ritmono-float-timers) | simulation | `timer -= dt`, `cooldown = cooldown - time.dt` | `Clock.deadline` / `Clock.reached` |
| [`no-brand-cast`](#ritmono-brand-cast) | simulation | `raw as UserId`, `1 as Random.State` | the schema or constructor that brands it |
| [`no-locale-in-simulation`](#ritmono-locale-in-simulation) | simulation | `a.localeCompare(b)`, `label.toLocaleLowerCase()`, `coins.toLocaleString()`, `Intl.*` | a number the world holds or the strings themselves to order, `toLowerCase()`, and words chosen in view code |
| [`no-module-state-in-simulation`](#ritmono-module-state-in-simulation) | simulation | mutating module-level or closed-over variables inside `Game.System` / `Game.Inspector` | components, resources, `local`, or reading `Checkpoint.rewindable`'s `.current` fresh each run |
| [`no-mutate-after-write`](#ritmono-mutate-after-write) | simulation | mutating a local object/array after passing it to `set`, `setRaw`, `emit`, or spawn/insert commands | build a new value instead of mutating a value handed to the world |
| [`no-rows-in-system`](#ritmono-rows-in-system) | simulation | `queries.x.rows()` inside a `Game.System` | `queries.x.each()` and `queries.x.data`, or a `Game.Inspector` |
| [`check-stream-lagged`](#ritmocheck-stream-lagged) | simulation | `removed.x.all()` or `despawned.x.all()` without checking `.lagged()` | check `.lagged()` and rebuild mirrored state from queries |
| [`handle-runtime-result`](#ritmohandle-runtime-result) | everywhere | a dropped or unchecked `runtime.tick/tryTick/restore/rewind/snapshot/checksum` or `session.advance/drop/render/snapshot/checksum` result | check `.ok` |
| [`prefix-descriptor-and-system-names`](#ritmoprefix-descriptor-and-system-names) | everywhere | `"Position"`, `Game.System("Move", ...)` | `"Game/Position"` |
| [`no-duplicate-name`](#ritmono-duplicate-name) | everywhere | declaring two `Game.StateMachine` or `Game.EntityScope` values with the same literal name in one scope | give each state machine and entity scope a unique name |
| [`no-state-spread`](#ritmono-state-spread) | everywhere | `{ ...ground, _tag: "air", vy }` | `data.state.transition(entity, { from, to, data })`, `nextMachines.x.transition({ from, to, data })`, or the new state's fields written out |
| [`no-kept-query-values`](#ritmono-kept-query-values) | everywhere | `local.target = queries.x.each()[0]`, `local.slots = queries.x.data` | `entity.id` and `queries.x.get(id)`, or plain values from `queries.x.rows()` |
| [`no-runtime-call-in-system`](#ritmono-runtime-call-in-system) | everywhere | calling `runtime.tick/send/snapshot/restore/...` inside a system or its helper | call runtime methods between ticks in host code |
| [`no-object-values-on-input-snapshot`](#ritmono-object-values-on-input-snapshot) | everywhere | `Object.values(snapshot)` / `Object.keys` / `Object.entries` on an input snapshot | `snapshot.actions` or `snapshot.used` |
| [`no-intl-in-function`](#ritmono-intl-in-function) | everywhere | `new Intl.NumberFormat(...)` inside a message or render function | create each `Intl` formatter once at module level |
| [`use-keyboard-for-game-keys`](#ritmouse-keyboard-for-game-keys) | everywhere | `window.addEventListener("keydown", (e) => { ...; e.preventDefault() })` | `Keyboard.actions(window, bindings)` and its `pressed` edges, or a listener on the UI element |

## Simulation rules

The five rules that read globals (`use-clock-for-time`, `use-random-for-randomness`, `use-ops-for-math`, `keep-simulation-headless`, `no-locale-in-simulation`) find a global however the file reaches it: by name, as a member of `globalThis`, `self`, or `window` (`globalThis.Date.now()`, `self.Math.sin(x)`), through a `const` that holds it (`const M = Math; M.random()`), or destructured (`const { now } = Date`, `const { Math: { random } } = globalThis`), reported once where the global is read. A local, parameter, or import of the same name, a field of another object (`config.Date.now()`), and a type (`let at: Date`) are not the global. A value passed through a function or another module is not followed.

### `ritmo/use-clock-for-time`

The wall clock differs on every run, so a simulation that reads it cannot replay, and a timer fires between ticks at a moment no replay can reproduce.

<!-- example-check: skip oxlint before/after illustration -->
```ts
if (Date.now() - started > 3000) open()        // reported
setTimeout(() => spawnWave(), 500)              // reported

// instead
const time = resources.time.get()
if (Clock.elapsed(time) > 3) open()                                     // seconds since the start
const due = Clock.deadline(time, Clock.duration(step, 0.5))             // store it, Clock.reached(time, due) each tick
if (Clock.every(time, waveEvery)) spawnWave()                           // repeats
```

Catches `Date.now()`, `performance.now()`, `performance.timeOrigin`, `performance.mark()`, `process.hrtime()` (and `.bigint()`), `Temporal.Now`, `new Date()` with no arguments (`new Date(timestamp)` only formats a value it was given), `Date()` called without `new` (the current time as a string, whatever its arguments), `getTimezoneOffset()` on any date (the host's time zone), and `setTimeout`, `setInterval`, `setImmediate`, `requestAnimationFrame`, `requestIdleCallback`, and `queueMicrotask`. When a rule needs today's date (a daily reward), read it in host code and pass it in with `runtime.send(...)` or a resource, so the replay records it.

### `ritmo/use-random-for-randomness`

`Math.random()` and `crypto` cannot be seeded or saved, so the run cannot replay. The world's `Random` resource is seeded, saved with the world, and rolled back with a failed system.

<!-- example-check: skip oxlint before/after illustration -->
```ts
const crit = Math.random() < 0.1                                       // reported

// instead: declare rng: Game.System.writeResource(Rng) in the system
const random = Random.draw(resources.rng)
const crit = random.next() < 0.1
const kind = random.pick(kinds)
```

Catches `Math.random()`, `crypto.getRandomValues()`, and `crypto.randomUUID()`, also destructured (`const { random } = Math`). For an id, the world already has one: use the entity's id (`entity.id`, kept as `Game.Entity.handle(...)`) or a counter in a resource. An id that must be unique across devices or runs (an account item, a save slot) is made in host code, where `crypto.randomUUID()` is fine, and passed in with `runtime.send(...)`.

### `ritmo/use-ops-for-math`

The spec lets engines approximate `Math.sin`, `cos`, `tan`, `asin`, `acos`, `atan`, `atan2`, `exp`, `expm1`, `log`, `log2`, `log10`, `log1p`, `cbrt`, `pow`, `hypot`, `sinh`, `cosh`, `tanh`, `asinh`, `acosh`, `atanh`, and `a ** b`, and they do: Chrome, Safari, macOS, and Linux disagree in the last bit, and a simulation grows that bit into a different run. [`Ops`](https://github.com/typeonce-dev/ritmo/blob/main/packages/core/README.md) from `@typeonce/ritmo` has each of them as a port that returns the same bits everywhere.

<!-- example-check: skip oxlint before/after illustration -->
```ts
const turn = Math.atan2(Math.sin(b - a), Math.cos(b - a))     // reported
const beauty = base * repeat ** n                              // reported

// instead
import { Ops } from "@typeonce/ritmo"
import { Angle } from "@typeonce/ritmo-math"
const turn = Angle.wrap(b - a)       // the signed turn from a to b, exact
const beauty = base * Ops.pow(repeat, n)
```

Before porting a formula to `Ops`, look for the helper that names it: `Angle.wrap` and `Angle.turnToward` in [`@typeonce/ritmo-math`](https://github.com/typeonce-dev/ritmo/blob/main/packages/math/README.md) need no transcendental call at all.

`Math.sqrt`, `abs`, `min`, `max`, `floor`, `ceil`, `round`, `trunc`, `sign`, `+ - * /`, and `x ** 2` are exact everywhere and are not reported (`Math.PI`, `Math["floor"]`, and `const { abs, PI } = Math` neither).

`oxlint --fix` does the whole change in one run: it rewrites `Math.sin(x)` to `Ops.sin(x)`, `a ** b` to `Ops.pow(a, b)`, and `x **= y` to `x = Ops.pow(x, y)`, and adds `import { Ops } from "@typeonce/ritmo"` once, after the last import (`const { Ops } = require("@typeonce/ritmo")` in a CommonJS file). It uses `Ops` where the file already imports it, under any name (`import { Ops as M }`, `import * as Ops from "@typeonce/ritmo/Ops"`). It leaves the report unfixed where a rewrite could change the code: `body.speed **= y` (the rewrite would evaluate `body` twice), and a file or function where the name `Ops` already means something else (a type-only import included).

The global Math handed on as a value hides the calls made through it from the rule, so it is reported too (without a fix): an alias (`const M = Math`), a destructured function or rest element (`const { sin } = Math`), an argument (`apply(Math, "sin", x)`), a computed key (`Math[name]`), and `globalThis.Math` or `self.Math` used the same ways (`const { Math: M } = globalThis` too). `self.Math.sin(x)` is reported and fixed like `Math.sin(x)`. Call `Ops.sin` directly, and read exact members by name. A local named `Math` is not the global and is not reported.

### `ritmo/keep-simulation-headless`

The simulation runs in tests, bots, replays, and on servers, where there is no page and no renderer. The host gives it what it needs and draws what it holds.

| Reported | Setup instead |
|---|---|
| Page globals: `window`, `document`, `navigator`, `matchMedia`, ... | Capture input in the host with `Keyboard`, `Gamepad`, `Pointer`, or `Touch` (merged with `Controls`) from `@typeonce/ritmo-browser` and `InputCapture` into a resource that systems read. Pass page state (size, settings) in with `runtime.send(...)` or a resource. |
| Host I/O: `localStorage`, `fetch`, `location`, ... | Do the I/O in host code and pass the result in with `runtime.send(...)` or a resource. Save and load the world in the host with `runtime.snapshot()` and `runtime.restore(...)`. |
| Sound: `Audio`, `AudioContext` | Publish what happened as an event (`Game.System.writeEvent(Hit)`), and play the sound from a render or host system that reads it (`Game.System.readEvent(Hit)`) and requests the game's audio as a service (`Game.System.service(Audio)`), so a headless test can provide one that records. Under a netcode session, play it from `session.events(Hit)`, so a rolled-back tick does not play it twice. |
| Connections to other peers: `WebSocket`, `RTCPeerConnection`, `RTCDataChannel` | For online play, run the simulation under a [`@typeonce/ritmo-netcode`](https://github.com/typeonce-dev/ritmo/blob/main/packages/netcode/README.md) session: host code opens the connection and wraps it in a link, and remote input reaches the simulation through `Netcode.seats`. |
| Renderer and UI imports, types included: `pixi.js`, `three`, `@typeonce/ritmo-render`, `react`, `preact`, ... | Draw from a render schedule in render code: mirror entities into nodes with `RenderSync` and a `NodeRegistry` from `@typeonce/ritmo-render`, and declare renderer services (a node registry) and their types there; renderer nodes stay in the registry. The schema and simulation systems name no renderer type, so another renderer can replace this one. |

Locals and fields with these names (`term.window`, a `location` parameter) are not globals and are not reported.

Options: `{ "packages": ["@my-game/canvas"] }` adds the game's own renderer or UI packages (a name, or a prefix ending in `/`).

### `ritmo/no-infinity-in-simulation-data`

`JSON.stringify` turns `Infinity` and `NaN` into `null`, and a number schema rejects `null`, so a world holding them saves but no longer loads (devtools also warns `non-finite-value`).

<!-- example-check: skip oxlint before/after illustration -->
```ts
dash: { remaining: 0, since: Infinity }                          // reported
{ remaining: Infinity, duration: Infinity, permanent: true }     // reported

// instead
dash: { remaining: 0, since: null }                              // since: number | null, with a nullable number schema
{ timer: null }                                                  // timer: { remaining: number; duration: number } | null
```

Catches `Infinity`, `-Infinity`, `NaN`, `Number.POSITIVE_INFINITY` / `NEGATIVE_INFINITY` / `NaN`, `1 / 0`, and `Math.min()` / `Math.max()` of nothing, as a property value of an object literal or an element of an array literal in simulation files, including values built in helpers before they are spawned. In the same places it also catches a call given one of them (`{ dash: make(Infinity) }`; `Math.*` and `Number.*` calls give finite numbers back), a `const` declared as one (`{ max: LIMIT }`), and a search seed stored unchecked (`{ distance: best }` after `let best = Infinity`), which stays Infinity when the search finds nothing; comparing the seed with `Infinity` or passing it to `Number.isFinite` anywhere in the file counts as the check.

Local scratch is not reported: a search seed in a `let`, a literal one too (`let nearest = { distance: Infinity, id: -1 }`); a fallback in a function whose fields are only compared (`const hit = sweep ?? { time: Infinity }`, then `hit.time < limit`); and values a `for...of` tries one by one (`for (const size of [0, Infinity])`). A value passed straight to a write (`resources.best.set(best)`) is not checked.

### `ritmo/no-float-timers`

A timer counted down by `dt` adds a rounded float every tick, so it ends a step early or late, and the float it saves means nothing once the fixed step changes. A deadline is the step the timer ends on: written once, exact, and valid after a restore or a rollback, since the clock it is measured against is saved and rewound with it.

<!-- example-check: skip oxlint before/after illustration -->
```ts
cooldown.remaining -= dt                                               // reported
data.buff.set(entity, { ...buff, left: buff.left - time.dt })          // reported

// instead: ready: Clock.Deadline<60> | null, its schema narrowing with Clock.isDeadline(step)
const cooldown = Clock.duration(step, 0.5)
const time = resources.time.get()
const { ready } = data.weapon.get(entity)
if (ready === null || Clock.reached(time, ready)) {
  fire()
  data.weapon.set(entity, { ready: Clock.deadline(time, cooldown) })
}
const bar = ready === null ? 0 : Clock.remaining(time, ready) / Clock.steps(cooldown)   // a readout
```

A timer that must stop while the world clock keeps running (gameplay frozen in hit-stop, a menu over the level) is measured against a second clock that holds, instead of against the world clock:

<!-- example-check: skip oxlint before/after illustration -->
```ts
const GameplayTime = Clock.resource("Game/GameplayTime", step)
const gameplayClock = Clock.system(Game, { name: "Game/GameplayClock", resource: GameplayTime, hold: [inHitStop] })

// A deadline on GameplayTime waits while inHitStop passes, and saves and rolls back like any deadline
data.enemy.set(entity, { attackAt: Clock.deadline(gameplay, windup) })
```

Time scaled by a fraction (a 0.3x slow motion) has no whole step to end on, so a float is right there: keep it and disable the line with the reason (`// oxlint-disable-next-line ritmo/no-float-timers -- scaled by slow motion`). A value counted up by `dt` is reported too, since it drifts the same way: `Clock.elapsed(time)` is the exact seconds of a clock.

Catches a value updated by a step's length in seconds, so it counts across ticks: `x -= dt` and `x += dt`, and `x - dt` / `x + dt` written back where `x` came from: to a target of the same name (`x = x - dt`, `let cooldown = Math.max(0, state.cooldown - dt)`, `{ left: buff.left - dt }`, `resources.timer.set(timer - dt)`), or as an `update` callback's result (`resources.timer.update((left) => left - dt)`).

A step's length is:
- a local, a field (`time.dt`), or a resource read (`resources.deltaTime.get()`) named `dt`, `deltaTime`, `deltaSeconds`, `dtSeconds`, `fixedDt`, `fixedDelta`, `fixedDeltaTime`, `fixedDeltaSeconds`, `fixedStep`, `stepSeconds`, `fixedStepSeconds`, `timeStep`, `fixedTimeStep`, `secondsPerStep`, `secondsPerTick`, `tickSeconds`, or `frameSeconds`, in any case and with or without `_` (`STEP_SECONDS`);
- `delta` of `time`, `clock`, `frame`, `tick`, or `step`, and `seconds` of `frame`, `tick`, or `step` (`step.seconds`); a bare `delta` only when subtracted (`x -= delta`);
- `1 / 60` (one over a whole number), one of the above scaled by a number (`dt * 1000`) or clamped (`Math.min(dt, 0.1)`), or a `const` that holds one.

Not reported: a rate scaled by `dt` (`position.x += velocity.x * dt`, integration), a step's length added and kept elsewhere (`const until = horizon + dt`, `if (accumulator - dt >= 0)`), a count of whole steps (`cooldown - 1`), and a `delta` that is not time (`pending[axis] += delta`, `pointer.delta`).

### `ritmo/no-brand-cast`

A branded type (`UserId`, `Random.State`, `Clock.Deadline<60>`) stands for a check the value passed. A cast claims the brand without running the check, so an invalid value travels as a valid one: a save holding it fails to load, or the simulation computes with it.

<!-- example-check: skip oxlint before/after illustration -->
```ts
const UserId = z.string().uuid().brand("UserId")
type UserId = z.infer<typeof UserId>
const id = raw as UserId                                       // reported
const Rng = Descriptor.ConstructedResource(Random.codec)("Game/Rng")
const made = Game.Runtime.make({ services, resources: { Rng: 1 as Random.State } })   // reported

// instead
const id = UserId.parse(raw)                                   // Effect: Schema.decodeUnknownSync(UserId)(raw)
const made = Game.Runtime.make({ services, resources: { Rng: Random.seed(1) } })
```

Oxlint has no type information, so the rule reads the brand from the code: a cast (`x as T` or `<T>x`) to
- a brand helper: `Brand.Branded<...>`, Effect's `Brand.Brand<...>`, Zod's `z.BRAND<...>` / `z.$brand<...>`, or a `Brand<...>` / `Branded<...>` of any library;
- an object type with a brand key: `T & { readonly __brand: "UserId" }` (also `_brand`, `__type`), or a key declared as `declare const brand: unique symbol`;
- a type alias or interface in the same file that is one of these, or the type of a schema in the same file built with `.brand(...)` / `Schema.brand(...)` (`z.infer<typeof UserId>`, `typeof Gold.Type`, `Schema.Schema.Type<typeof Gold>`);
- a branded Ritmo export imported from `@typeonce/ritmo` (or a subpath such as `@typeonce/ritmo/Clock`): `Clock.Deadline`, `Clock.Step`, `Clock.Duration`, `Clock.ClockResource`, `Entity.Handle`, `Entity.EntityId`, `Random.State`, `Checkpoint.Checkpoint`, `Checkpoint.Rewindable`.

Make the value through its check: decode at the boundary with the game's schema, or with Ritmo's constructor or guard (`Random.seed` / `Random.result`, `Clock.deadline` / `Clock.isDeadline`, `Game.Entity.handle` / `Entity.isHandle`). `as const`, `satisfies`, and casts to types without a brand are not reported, nor are brands imported from another file of the game (the rule cannot see them).

### `ritmo/no-locale-in-simulation`

How a language orders, cases, and writes a value comes from two things a replay does not share: the machine's language settings, and the language data its engine ships, which differs between browsers and Node versions. The simulation holds ids and numbers, and view code puts them into words.

<!-- example-check: skip oxlint before/after illustration -->
```ts
const order = heroes.sort((a, b) => a.name.localeCompare(b.name))   // reported: "Ärla, Zara" on an English machine, "Zara, Ärla" on a Swedish one
const kind = kinds[label.toLocaleLowerCase()]                       // reported: "FIRE" is "fıre" on a Turkish machine, and the lookup misses
log.lines.push(`Earned ${coins.toLocaleString()} coins`)            // reported: "1,234.5" or "1.234,5", saved as written

// instead
const order = heroes.sort((a, b) => a.rank - b.rank)                                      // a number the world holds
const byName = heroes.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))   // or the strings themselves
const kind = kinds[label.toLowerCase()]
log.lines.push({ _tag: "earned", coins })                                                 // the value; view code words it
```

Catches every member of `Intl` (`Intl.Collator`, `Intl.NumberFormat`, `Intl.PluralRules`, `Intl.ListFormat`, `Intl.DateTimeFormat`, ...), and `localeCompare`, `toLocaleLowerCase`, `toLocaleUpperCase`, `toLocaleString`, `toLocaleDateString`, and `toLocaleTimeString` on any value. A call that names its language (`a.localeCompare(b, "en")`, `new Intl.NumberFormat("en-US")`) is reported too: the name settles which language, not which version of its data the engine ships.

`toLowerCase()`, `toUpperCase()`, `sort()` with no comparator, `<` between strings, `toFixed()`, and `String(n)` answer the same on every engine and are not reported.

Oxlint has no type information, so the methods are found by name on any value: a method of the game's own with one of these names is reported where it is called. A method defined (`class Score { toLocaleString() { ... } }`, `score.toLocaleString = ...`), a key of that name in an object, and a type (`let format: Intl.NumberFormat`) are not reported. Neither is a method taken off a value by destructuring and called later (`const { localeCompare } = name`). `navigator.language` is the page, which `keep-simulation-headless` reports.

View, UI, and host files are outside the simulation override, so these calls are fine there. For a game in several languages, the `ritmo` skill's [`playbooks/languages.md`](https://github.com/typeonce-dev/ritmo/blob/main/packages/core/skills/ritmo/playbooks/languages.md) has the setup.

### `ritmo/no-module-state-in-simulation`

Module-level and closed-over mutable variables sit outside the ECS world: they survive `runtime.restore(save)`, ignore `runtime.rewind(checkpoint)` and failed-system rollback, and are shared across every runtime instance in tests and netcode matches.

<!-- example-check: skip oxlint before/after illustration -->
```ts
let nextWave = 0
const Spawn = Game.System("Game/Spawn", {}, () => {
  nextWave++                                         // reported
})

// instead: saved state in a resource or component, unsaved per-system state in `local`
const SpawnFixed = Game.System("Game/Spawn", {
  resources: { wave: Game.System.writeResource(Wave) }
}, ({ resources }) => {
  resources.wave.update((n) => n + 1)
})
```

Catches assignments (`=`, `+=`, ...), `++`/`--`, and mutating collection methods (`push`, `pop`, `shift`, `unshift`, `splice`, `sort`, `reverse`, `fill`, `set`, `add`, `delete`, `clear`) inside a `Game.System` or `Game.Inspector` callback (or a function in the same file passed to one by name) when the mutated root identifier is declared outside that system.

### `ritmo/no-mutate-after-write`

Once a value is passed to `set`, `setRaw`, `emit`, or a `commands.spawn` / `commands.insert` entry, the world owns it. Mutating the same object or array in place afterwards bypasses change detection and rollback, and throws a `TypeError` on a debug runtime (which freezes written values).

<!-- example-check: skip oxlint before/after illustration -->
```ts
const pos = { x: 1, y: 2 }
queries.bodies.data.pos.set(entity, pos)
pos.x = 3                                            // reported

// instead: build a fresh value
queries.bodies.data.pos.set(entity, { x: 1, y: 2 })
queries.bodies.data.pos.set(entity, { x: 3, y: 2 })
```

Catches property/element assignments, `++`/`--`, and mutating array/map/set methods on a local variable inside a `Game.System` or `Game.Inspector` after that variable was passed to `set`, `setRaw`, `emit`, `commands.spawn`, or `commands.insert` (until the variable is reassigned to a new value).

### `ritmo/no-rows-in-system`

`queries.x.rows()` allocates a plain row object for every matching entity on each call. Inside a per-tick `Game.System`, that creates garbage every frame; `each()` with `data` reads and writes without allocating rows.

<!-- example-check: skip oxlint before/after illustration -->
```ts
const Move = Game.System("Game/Move", { queries: { bodies } }, ({ queries }) => {
  for (const row of queries.bodies.rows()) {         // reported
    ...
  }
})

// instead
const MoveFast = Game.System("Game/Move", { queries: { bodies } }, ({ queries }) => {
  const { data } = queries.bodies
  for (const entity of queries.bodies.each()) {
    const pos = data.pos.get(entity)
    ...
  }
})
```

Reports `queries.<slot>.rows()` inside `Game.System` callbacks only; `Game.Inspector` callbacks are intentionally allowed to return plain rows.

### `ritmo/check-stream-lagged`

After `runtime.restore(save)` or ring-buffer overflow, `removed` and `despawned` streams report `lagged() === true` instead of listing every entity from the replaced world. Reading `.all()` without checking `.lagged()` leaves mirrored state stale.

<!-- example-check: skip oxlint before/after illustration -->
```ts
const Cleanup = Game.System("Game/Cleanup", {
  despawned: { gone: Game.System.despawned(Enemy) }
}, ({ despawned }) => {
  for (const id of despawned.gone.all()) dropCache(id)   // reported
})

// instead
const CleanupSafe = Game.System("Game/Cleanup", {
  despawned: { gone: Game.System.despawned(Enemy) }
}, ({ despawned }) => {
  if (despawned.gone.lagged()) rebuildCache()
  for (const id of despawned.gone.all()) dropCache(id)
})
```

Reports `removed.<slot>.all()` or `despawned.<slot>.all()` in a `Game.System` or `Game.Inspector` when the same system does not also call `.lagged()` on that stream.

## Rules for every file

### `ritmo/handle-runtime-result`

`runtime.tick(...)`, `tryTick(...)`, `restore(...)`, `rewind(...)`, `snapshot()`, and `checksum()` return a `Result`, and so do a netcode session's or sync test's `advance(...)`, `drop(...)`, `render(...)`, `snapshot()`, and `checksum()`. Dropping any of them hides the failure (`InvalidSeat`, `Desynced`, `TickFailed`, `InvalidSnapshot`, `Released`, `QueuedCommands`), and passing one on where any value is accepted stores or logs the `{ ok, value }` wrapper instead of the value.

<!-- example-check: skip oxlint before/after illustration -->
```ts
runtime.tick(update)                                             // reported
runtime.restore(save)                                            // reported
if (!runtime.restore(save)) showLoadError()                      // reported: a Result is an object, always true
runtime.rewind(checkpoint)                                       // reported
persist(runtime.snapshot())                                      // reported
log(`hash ${runtime.checksum()}`)                                // reported
session.drop(seat)                                               // reported
session.advance(input)                                           // reported

// instead
const ran = runtime.tick(update)
if (!ran.ok) console.error(ran.error)                            // names the system and why
const restored = runtime.restore(save)
if (!restored.ok) showLoadError(restored.error)
const rewound = runtime.rewind(checkpoint)
if (!rewound.ok) resync(rewound.error)                           // Released or OtherRuntime
const saved = runtime.snapshot()
if (saved.ok) persist(saved.value)
const dropped = session.drop(seat)
if (!dropped.ok) console.error(dropped.error)                    // InvalidSeat
void runtime.tick(render)                                        // ignored on purpose
```

A runtime is a receiver named like one (`runtime`, `game.runtime`, `worldRuntime`), the `.value` of a `Game.Runtime.make(...)` held in a `const` of the same file (`made.value`, or `game` after `const game = made.value`), or a method destructured from one in a `const` (`const { tick } = runtime`). A netcode session or sync test is matched the same way: a receiver named like one (`session`, `netSession`, `match.session`, `syncTest`), the `.value` of `Netcode.rollback(...)`, `Netcode.lockstep(...)`, or `Netcode.syncTest(...)` held in a `const`, or a method destructured from one.

Catches these calls used as a statement, as the value an arrow returns to a caller that drops it (`forEach`, `addEventListener`, `requestAnimationFrame`, `requestIdleCallback`, `setTimeout`, `setInterval`, `setImmediate`, `queueMicrotask`), as any but the last expression of a sequence (`runtime.tick(update), draw()`), tested as a condition (`!`, `if`, `while`, `for`, `? :`, the left of `&&` / `||`), or passed on unchecked: as a call argument, inside a template string, an object or array literal, a spread, or an operand, also through `??`, `? :`, and `as`. A variable, a field, a `return`, `.ok`, and `void` keep the `Result` for the code to check (`() => void runtime.tick(update)` ignores it on purpose). A `tick`, `tryTick`, `restore`, `rewind`, `advance`, `drop`, or `render` result passed to a function is left to that function (a test's `expectOk(runtime.tick(update))`), unless it only prints or encodes (`JSON.stringify`, `String`, `console.*`). A `snapshot()` or `checksum()` result is data on its way somewhere, so passing it to any function unchecked is reported; a helper that takes that `Result` itself gets it once it is named: `const checksum = runtime.checksum(); helper(checksum)`. Options: `{ "runtimePattern": "^(runtime|world)$", "sessionPattern": "^(session|peer)$" }` (case-insensitive regular expressions; defaults `runtime$` and `(?:session|syncTest)$`).

### `ritmo/prefix-descriptor-and-system-names`

Ritmo registers names given to descriptors, systems, state machines, scopes, and plugin systems; `Schema.bind` and `ritmo/no-duplicate-name` reject clashes. A `Game/` prefix keeps a game's names apart from its packages' and fragments'.

<!-- example-check: skip oxlint before/after illustration -->
```ts
const Position = Descriptor.Component<Vec2>()("Position")       // reported
const Move = Game.System("Move", ...)                             // reported

// instead
const Position = Descriptor.Component<Vec2>()("Town/Position")
const Move = Game.System("Town/Move", ...)
```

Checks the names given to `Descriptor.*`, `*.System`, `*.StateMachine`, `*.EntityScope`, `Clock.resource`, and the `name` of `Clock.system`, `InputCapture.system`, and `RenderSync.system` / `interpolate`.

### `ritmo/no-duplicate-name`

State machines and entity scopes are keyed by name in snapshots and runtimes: declaring two with the same literal name compiles and throws when the game binds or constructs the runtime.

<!-- example-check: skip oxlint before/after illustration -->
```ts
const A = Game.StateMachine("Game/Phase", { Idle: {} })
const B = Game.StateMachine("Game/Phase", { Running: {} })   // reported

// instead
const Phase = Game.StateMachine("Game/Phase", { Idle: {} })
const Turn = Game.StateMachine("Game/Turn", { Running: {} })
```

Reports two `*.StateMachine("...", ...)` or `*.EntityScope("...", ...)` declarations in the same lexical scope that share the same owner and literal name.

### `ritmo/no-state-spread`

A tagged value, such as the value of a `Descriptor.EntityState` component or of a `Game.StateMachine`, changes state with the new state's own fields. Setting `_tag` over a spread of the previous state keeps every field of that state at runtime, while the new state's type hides them: they come back when the value is saved, compared, or spread again.

<!-- example-check: skip oxlint before/after illustration -->
```ts
const pop = (contact: Contact): Contact =>
  contact._tag === "ground" ? { ...contact, _tag: "air", vy: 2, coyote: 0 } : contact   // reported: `platform` survives in the air

// instead
data.contact.transition(entity, { from: "ground", to: "air", data: { vy: 2, coyote: 0 } })
nextMachines.mode.transition({ from: "Talking", to: "Exploring" })   // a machine's move, not { ...talking, _tag: "Exploring" }
const pop = (contact: Contact): Contact =>
  contact._tag === "ground" ? { _tag: "air", vy: 2, coyote: 0 } : contact   // in a pure function
```

The compiler already rejects an `update` callback that changes `_tag` and `set` on a state declared with `transitions`, so the rule guards the rest: a value built in a pure function, or written with `set` to a state declared without `transitions`. It reports a `_tag` set over a spread when the file shows the spread value is a state: read from a state machine (`machines.x.get()`, `nextMachines.x.getPending()`) or from an entity state's slot the same function moves (`data.contact.get(entity)` next to `data.contact.transition(...)` or `data.contact.update(entity, { state, data })`), directly or through the variable holding it, or a value whose `_tag` the same function reads (`if (body._tag === "ground")`, `switch (state._tag)`, `const { _tag } = previous`). It reads `Object.assign({}, ground, { _tag: "air" })` and `{ ...ground, ...{ _tag: "air" } }` the same way, and also reports a rest that took the tag out given a named one (`const { _tag, ...rest } = ground`, then `{ _tag: "air", ...rest }`).

Not reported: a value nothing in the file shows to be a state, such as a plain value tagged for an event (`events.explosion.emit({ ...position, _tag: "Explosion" })`); spreading the previous value to change fields of the same state (`{ ...air, vy: air.vy - 1 }`); and a `_tag` written before the spread (`{ _tag: to, ...data }`).

### `ritmo/no-kept-query-values`

An entity from `queries.x.each()` and a query's `data` live for one run. Kept past it, the data throws in the next run, and the entity is not checked against its query again: a runtime without `debug` keeps reading it after it left the query (gained a `without` component, lost a `with` one), and a debug runtime throws. The rule reports an entity or `data` stored in `local` state (directly, in a field or element of a literal, pushed or set into a collection there, merged in with `Object.assign(local, ...)`, or captured by a closure stored there) or in a variable declared outside the system's function: the callback of `Game.System` or `Game.Inspector`, or a function of the same file passed to one by name (`Game.System(name, spec, run)`). It follows entities copied (`Array.from(queries.x.each())`, `const [first] = queries.x.each()`) or returned by a `map` or `reduce` callback, and a context destructured or renamed (`({ queries: q })`, `({ queries: { x } })`, `({ local: kept })`, `ctx.queries.x`).

<!-- example-check: skip oxlint before/after illustration -->
```ts
local.target ??= queries.targets.each()[0]       // reported
local.slots = queries.targets.data               // reported

// instead
local.target ??= queries.targets.each()[0]?.id
const found = local.target === undefined ? undefined : queries.targets.get(local.target)
if (found?.ok) aimAt(queries.targets.data.position.get(found.value))
local.rows = queries.targets.rows()              // plain values, safe to keep
```

Ids (`entity.id`, `.map((entity) => entity.id)`), values read from `data`, and rows are not reported, nor are variables of the run itself (`let best` in the system's body). An entity handed to a service (`services.cache.remember(entity)`) is not judged: the rule cannot see what the service keeps.

### `ritmo/no-runtime-call-in-system`

Calling runtime methods (`tick`, `tryTick`, `send`, `snapshot`, `checksum`, `restore`, `checkpoint`, `rewind`, `inspect`, `events`) while a schedule is running throws at runtime.

<!-- example-check: skip oxlint before/after illustration -->
```ts
const Bad = Game.System("Game/Bad", {}, () => {
  runtime.snapshot()                                 // reported
})

// instead: call runtime methods between ticks in host code
const ran = runtime.tick(update)
if (ran.ok) {
  const saved = runtime.snapshot()
}
```

Catches calls to those methods on a runtime receiver (named `*runtime` or `.value` of `Runtime.make(...)`) directly inside a `Game.System` / `Game.Inspector` or inside a same-file function called by one.

### `ritmo/no-object-values-on-input-snapshot`

Keyboard, pointer, gamepad, touch, and controls snapshots group their fields (`{ actions, vectors, used, ... }`). Walking the top-level snapshot with `Object.values`, `Object.keys`, or `Object.entries` walks those groups instead of the actions.

<!-- example-check: skip oxlint before/after illustration -->
```ts
const snap = keyboard.snapshot()
const anyDown = Object.values(snap).some((a) => a.pressed)          // reported

// instead
const anyDownFixed = Object.values(snap.actions).some((a) => a.pressed)
// or simply:
const used = snap.used
```

Catches `Object.values`, `Object.keys`, and `Object.entries` given a `.snapshot()` call (or a variable assigned from one) whose receiver is not a runtime or netcode session.

### `ritmo/no-intl-in-function`

Constructing `new Intl.NumberFormat(...)` (or any other `Intl.*` formatter) on every call is expensive compared to reusing one formatter and calling `.format(...)`.

<!-- example-check: skip oxlint before/after illustration -->
```ts
const coinsLabel = (n: number) =>
  new Intl.NumberFormat("en").format(n)              // reported

// instead: create the formatter once at module level (or in a one-time locale factory)
const numberFormat = new Intl.NumberFormat("en")
const coinsLabelFast = (n: number) => numberFormat.format(n)
```

Catches `new Intl.NumberFormat`, `DateTimeFormat`, `Collator`, `PluralRules`, `ListFormat`, `RelativeTimeFormat`, `DisplayNames`, `Segmenter`, and `DurationFormat` inside functions, while allowing one-time locale factories that construct a formatter and return closures referencing it.

### `ritmo/use-keyboard-for-game-keys`

A `keydown` listener on the whole page runs for every key, whatever has focus, so one that calls `preventDefault()` for Enter, Space, or the arrows also stops them on a focused button, link, tab, or open dialog: a player who reaches a menu by keyboard cannot press it, and Escape does not close a modal `<dialog>`. Games then hide it with `tabIndex = -1` on every button or `blur()` after each click. [`Keyboard.actions`](https://github.com/typeonce-dev/ritmo/blob/main/packages/browser/README.md) leaves keys the page is using to the page (a form field, a control reached by keyboard, an open modal dialog, a key a widget already handled) and keeps them when a control only kept focus after a click.

<!-- example-check: skip oxlint before/after illustration -->
```ts
window.addEventListener("keydown", (event) => {    // reported
  if (event.key === "Escape") togglePause()
  else if (event.key === " ") jump()
  else return
  event.preventDefault()
})

// instead
const keys = Keyboard.actions(window, { pause: ["Escape"], jump: [" "] })
// once per frame, or through InputCapture / Controls:
const snapshot = keys.snapshot()
if (snapshot.actions.pause.pressed) togglePause()
// a key for one piece of UI listens on that element:
dialog.addEventListener("keydown", (event) => { if (event.key === "ArrowDown") { event.preventDefault(); focusNext() } })
```

Reports a `keydown`, `keyup`, or `keypress` listener added to `window`, `document`, `document.body`, or `document.documentElement` (also as `globalThis.addEventListener` or a bare `addEventListener`) whose function calls `preventDefault()` on its event, written inline or declared in the same file by name. A listener that leaves the default alone (opening audio on the first key) and a listener on another element are not reported. A listener reached through a class member or another function (`window.addEventListener("keydown", this.onKey)`) is not followed. For "press any key", use `Keyboard.presses(window)`.

## Built-in rules that pair well

Some of oxlint's own rules catch Ritmo mistakes too. They are optional; turn on the ones the game wants.

| Rule | Catches in a Ritmo game |
|---|---|
| `typescript/no-unnecessary-condition` | a `Result` checked as a boolean instead of with `.ok` where `ritmo/handle-runtime-result` cannot see the runtime (`if (!game.restore(save))` never fires), an object compared to `undefined` |
| `typescript/switch-exhaustiveness-check` | a switch over a closed set (a role, a kind, a state's `_tag`) that misses a member added later |
| `typescript/no-floating-promises`, `typescript/no-misused-promises` | host code that never awaits an asset load or a replay upload, or passes an async callback where a plain one is called |
| `typescript/restrict-template-expressions`, `typescript/no-base-to-string` | `[object Object]` in HUD or log text |
| the default `correctness` category (with `no-unused-vars`) | dead code and likely bugs; oxlint runs it unless the config turns it off |

The `typescript/*` rules above read types: install `oxlint-tsgolint` and turn them on with `"options": { "typeAware": true }` in `.oxlintrc.json` (or `oxlint --type-aware`).

```jsonc
{
  "options": { "typeAware": true },
  "rules": {
    "typescript/no-unnecessary-condition": "error",
    "typescript/switch-exhaustiveness-check": "error",
    "typescript/no-floating-promises": "error",
    "typescript/no-misused-promises": "error",
    "typescript/restrict-template-expressions": "error",
    "typescript/no-base-to-string": "error"
  }
}
```

Source: https://github.com/typeonce-dev/ritmo
