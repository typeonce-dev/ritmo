# `@typeonce/ritmo`

The agent-first type safe ECS runtime

Closed schemas, declared system access, explicit schedule boundaries, typed
services, and no user-facing casts for normal usage.

```sh
pnpm add @typeonce/ritmo
```

For a uniform update across a query, use `queries.movers.transform("x", "vx", { addScaledBy: dt })`
with a writable number `x` and a required numeric input `vx`. It computes
`x + vx * dt` for each matching entity in order. A callback handles other
formulas, including object replacements. Use `each()` for per-entity decisions.
Both participate in the same change tracking, rollback and replay.

For example, these two independent updates can stay inline. Each callback
receives the current value first and the input from the same entity second.

<!-- example-check:
const X = Descriptor.ConstructedComponent(z.number())("Motion/X")
const Y = Descriptor.ConstructedComponent(z.number())("Motion/Y")
const VX = Descriptor.ConstructedComponent(z.number())("Motion/VX")
const VY = Descriptor.ConstructedComponent(z.number())("Motion/VY")
const Game = Schema.bind(Schema.fragment({ components: { X, Y, VX, VY } }), Schema.defineRoot("Motion"))
-->
```ts
const Move = Game.System("Motion/Move", {
  queries: { movers: Game.Query({ selection: {
    x: Game.Query.write(X), vx: Game.Query.read(VX),
    y: Game.Query.write(Y), vy: Game.Query.read(VY)
  } }) }
}, ({ queries: { movers } }) => {
  movers.transform("x", "vx", (x, vx) => x + vx)
  movers.transform("y", "vy", (y, vy) => y + vy)
})
```

This visits every matching X before the first Y. Keep one `each()` loop
when other work needs to observe both writes together for each actor.

Every component and resource is either saved or transient. A saved one is
constructed from a schema the game brings (any
[Standard Schema](https://standardschema.dev): Zod, Valibot, ArkType, or
Effect), which validates raw input and saved values; a transient one has no
schema, and saves leave it out.

```ts
import { Descriptor, Schema } from "@typeonce/ritmo"
import { z } from "zod"

// Game state a save keeps.
const Position = Descriptor.ConstructedComponent(z.object({ x: z.number(), y: z.number() }))("Example/Position")
// Rebuilt after a load, never saved.
const Sprite = Descriptor.TransientComponent<{ frame: number }>()("Example/Sprite")
const Root = Schema.defineRoot("Example")
const Game = Schema.bind(Schema.fragment({ components: { Position, Sprite } }), Root)
```

A component or resource can say what its number fields mean with `meta`:
a unit, an expected range, and a one-sentence hint per top-level field.
Keys are checked against the value's fields, and `range` compiles only on
number fields. It is advisory, never validation: the schema decides what is
valid, `describe()` lists the metadata, and a
[devtools](https://github.com/typeonce-dev/ritmo/blob/main/packages/devtools/README.md)
session warns (`out-of-range`) when a write leaves the range. Snapshots do
not save it, and production runtimes never read it.

```ts
const Health = Descriptor.ConstructedComponent(z.object({ hp: z.number() }))("Example/Health", {
  meta: { hp: { unit: "points", range: [0, 100], hint: "Hit points left; 0 despawns the entity." } }
})
```

Modules are also importable by path, for example `@typeonce/ritmo/Result`.

## Determinism across devices

JavaScript engines may approximate `Math.sin`, `cos`, `tan`, `asin`, `acos`, `atan`, `atan2`, `exp`, `expm1`, `log`, `log2`, `log10`, `log1p`, `cbrt`, `pow`, `hypot`, `sinh`, `cosh`, `tanh`, `asinh`, `acosh`, `atanh`, and `a ** b`, and they do: Chrome, Safari, macOS, and Linux disagree in the last bit, and a simulation grows that bit into a different run, so a session recorded on a phone stops replaying on a server. `Ops` has the same functions as pure-JavaScript ports of fdlibm, built only from operations every engine rounds exactly, so they return the same bits everywhere (within an ulp of the exact value). The list is closed: `Math.abs`, `min`, `max`, `floor`, `ceil`, `round`, `trunc`, `sign`, `sqrt`, the constants, `+ - * /`, and `x ** 2` are already exact. The `ritmo/use-ops-for-math` rule of [`@typeonce/oxlint-plugin-ritmo`](https://github.com/typeonce-dev/ritmo/blob/main/packages/oxlint-plugin/README.md) reports the `Math` calls left in simulation code, and `oxlint --fix` rewrites them and adds the import.

<!-- example-check:
declare const target: { x: number; y: number }, position: { x: number; y: number }
declare const speed: number, friction: number, dt: number
-->
```ts
import { Ops } from "@typeonce/ritmo"

const heading = Ops.atan2(target.y - position.y, target.x - position.x)
const velocity = { x: Ops.cos(heading) * speed, y: Ops.sin(heading) * speed }
const damping = Ops.exp(-friction * dt)
```

Randomness is `Random`, a generator (mulberry32) whose whole state is one integer, kept in a resource so a run replays and saves with the world: `Descriptor.ConstructedResource(Random.codec)`, started with `Random.seed(n)`, drawn in a system with `Random.draw(resources.rng)`.

Agents: set up a project with `SETUP.md`, then follow the skill at `skills/ritmo/SKILL.md` on every change, or `skills/ritmo-prototype/SKILL.md` while the game is a prototype, `skills/ritmo-onboarding/SKILL.md` as well when strangers are about to play it, and `skills/ritmo-polish/SKILL.md` when a finished game gets polished; `skills/ritmo-pixel-art/SKILL.md`, `skills/ritmo-sounds/SKILL.md`, `skills/ritmo-music/SKILL.md`, and `skills/ritmo-fx/SKILL.md` cover pixel art, sounds, music, and effects with `@typeonce/ritmo-tools`.

Related packages, released together with the same version:

- [`@typeonce/ritmo-math`](https://github.com/typeonce-dev/ritmo/blob/main/packages/math/README.md): 2D helpers on plain data, built on `Ops`: vectors, angles, swept circle collision, and a flow field
- [`@typeonce/ritmo-browser`](https://github.com/typeonce-dev/ritmo/blob/main/packages/browser/README.md): animation-frame ticks for the fixed-step loop; keyboard, gamepad, pointer, and touch actions, merged into one input or split across local players
- [`@typeonce/ritmo-render`](https://github.com/typeonce-dev/ritmo/blob/main/packages/render/README.md): entity-to-node sync for any renderer
- [`@typeonce/ritmo-pixi`](https://github.com/typeonce-dev/ritmo/blob/main/packages/pixi/README.md): Pixi container adapter for the render-node registry
- [`@typeonce/ritmo-netcode`](https://github.com/typeonce-dev/ritmo/blob/main/packages/netcode/README.md): online multiplayer: rollback and lockstep sessions over any transport
- [`@typeonce/ritmo-devtools`](https://github.com/typeonce-dev/ritmo/blob/main/packages/devtools/README.md): headless debug sessions and trace reports
- [`@typeonce/oxlint-plugin-ritmo`](https://github.com/typeonce-dev/ritmo/blob/main/packages/oxlint-plugin/README.md): oxlint rules that keep simulation code deterministic and headless
- [`@typeonce/ritmo-tools`](https://github.com/typeonce-dev/ritmo/blob/main/packages/tools/README.md): the `ritmo-tools` command for game assets: pixel art and animation sheets fixed onto a true pixel grid and palette, sound effects as recipes, game music, and pixel art effects as code, each with a review page

Source: https://github.com/typeonce-dev/ritmo

### Saved IDs and live access

A saved ID is a positive safe integer below `Number.MAX_SAFE_INTEGER`.
The next-ID counter may reach that value to denote exhaustion. A runtime
can address up to 2³² records including reservations since its last load,
subject to memory. A system with spawn permission can fail with
`System.EntityIdExhausted`. When a reservation would exceed either limit,
`runtime.tick` returns a `SystemFailure` whose `error._tag` is
`"EntityIdExhausted"`. That system's writes, reservations and queued commands
roll back. Earlier successful systems stay committed. Let the compiler infer
the tick result and check `result.ok` before continuing.

A query entity belongs to one runtime. Restore replaces all live entities.
Rewind restores the entities of the checkpoint and invalidates entities
created on the abandoned branch. Keep the ID for later lookup and handle
the result of `queries.x.get(id)` in the current run. Read `queries.x.data`
in each system or inspector invocation. Reacquiring the same query never
reactivates an earlier slot.
