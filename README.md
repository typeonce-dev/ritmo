<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./brand/assets/ritmo-lockup-padded-inverse.svg">
    <img alt="Ritmo" src="./brand/assets/ritmo-lockup-padded.svg" width="360">
  </picture>
</p>

# Ritmo

**The game framework that keeps your agent on track.**

The fastest type-safe TypeScript ECS runtime
([measured](https://ritmo.typeonce.dev/docs/comparison/#performance)). Made for
AI games that are meant to ship, not just look cool.

🎮 You direct the mechanics and feel. Your coding agent writes the game.

Ritmo keeps the agent on track: wrong code does not compile and the error
names the fix, and headless runs show lints, invariants, and why each value
changed.

Ritmo works with your renderer and game loop. Drawing stays in your game.

<p align="center">
  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcset="./brand/assets/ritmo-motion-still.svg">
    <img alt="Ritmo: The agent-first type safe ECS runtime" src="./brand/assets/ritmo-banner.gif" width="720">
  </picture>
</p>

## Quick start

```sh
pnpm add @typeonce/ritmo zod
```

Requires TypeScript 5.9 or newer. Leave `noErrorTruncation` off: errors name
the fix near their start, and an untruncated one can print a whole schema.

Every component and resource says whether a save keeps it: game state is
constructed from a schema the game brings (any
[Standard Schema](https://standardschema.dev): Zod, Valibot, ArkType, or
Effect), which validates it on load; what is rebuilt or belongs to the host
(a sprite, a cache) is transient and left out of saves.

```ts
import { Clock, Descriptor, Schema } from "@typeonce/ritmo"
import { z } from "zod"

const vec = { x: z.number(), y: z.number() }

// Define the world once: components, resources, and the fixed step.
const step = Clock.hz(60)
const Time = Clock.resource("Example/Time", step)
// Saved, and validated by its schema when a save is loaded (each field stored in a packed Float64Array).
const Position = Descriptor.ConstructedComponent(vec)("Example/Position")
const Velocity = Descriptor.ConstructedComponent(vec)("Example/Velocity")
// Not saved: the renderer's frame is set again after a load.
const Frame = Descriptor.TransientComponent(0)("Example/Frame")

const Root = Schema.defineRoot("Example")
// Bind the schema to its game-facing APIs.
const Game = Schema.bind(
  Schema.fragment({
    components: { Position, Velocity, Frame },
    resources: { Time }
  }),
  Root
)

const AdvanceTime = Clock.system(Game, {
  name: "Example/AdvanceTime",
  resource: Time
})

// Systems receive only the access they declare.
const Move = Game.System(
  "Example/Move",
  {
    queries: {
      moving: Game.Query({
        selection: {
          position: Game.Query.write(Position),
          velocity: Game.Query.read(Velocity)
        }
      })
    },
    resources: { time: Game.System.readResource(Time) }
  },
  ({ queries, resources }) => {
    const { dt } = resources.time.get()
    for (const { count, position, velocity } of queries.moving.each()) {
      for (let i = 0; i < count; i++) {
        position.x[i]! += velocity.x[i]! * dt
        position.y[i]! += velocity.y[i]! * dt
      }
    }
  }
)

// Starting can fail (the clock is a validated resource),
// and so can a tick: both return a Result.
const made = Game.Runtime.make({
  services: Game.Runtime.services(),
  resources: { Time: Clock.start(step) }
})
if (made.ok) {
  const runtime = made.value
  const ticked = runtime.tick(Game.Schedule(AdvanceTime, Move))
  if (!ticked.ok) console.error(ticked.error)
}
```

## Packages

All packages are released together with the same version.

| Package | Contents |
|---|---|
| `@typeonce/ritmo` | ECS runtime and fixed-step loop, seeded random, same-bits trig (`Ops`) |
| `@typeonce/ritmo-math` | 2D helpers on plain data: vectors, angles, swept circle collision, flow field |
| `@typeonce/ritmo-browser` | Animation-frame ticks; keyboard, gamepad, pointer, and touch actions, merged into one input or split across local players |
| `@typeonce/ritmo-render` | Entity-to-node sync for any renderer |
| `@typeonce/ritmo-pixi` | Pixi adapter for the render node registry |
| `@typeonce/ritmo-netcode` | Online multiplayer: rollback and lockstep sessions over WebSocket, WebRTC, or any transport, with resyncs and desync checks |
| `@typeonce/ritmo-devtools` | Headless debug sessions, reports, and `ritmo-devtools lint` |
| `@typeonce/oxlint-plugin-ritmo` | Lint rules for deterministic, headless simulation code |
| `@typeonce/ritmo-tools` | `ritmo-tools`, the asset command for agents: pixel art, animation sheets, pixel art effects, sound effects, and music |

Try the tools' pages in the browser: the [pixel fixer](https://ritmo.typeonce.dev/tools/pixel/),
the [effects lab](https://ritmo.typeonce.dev/tools/fx/), the [sound lab](https://ritmo.typeonce.dev/tools/sound/),
and the [music lab](https://ritmo.typeonce.dev/tools/music/).

## Get started with your agent

Paste this into your coding agent in the game's folder, then describe the game
you want:

```text
Set up Ritmo in this project by following
https://raw.githubusercontent.com/typeonce-dev/ritmo/main/packages/core/SETUP.md
```

[`SETUP.md`](./packages/core/SETUP.md) installs the packages and checks every
Ritmo game uses and links the [Ritmo skill](./packages/core/skills/ritmo/SKILL.md)
into the agent's skills folder. From then on, the agent follows the skill on
every change: where the docs are and how to structure the game.

To try a mechanic first, ask your agent for a prototype. The
[prototype skill](./packages/core/skills/ritmo-prototype/SKILL.md) gets a
playable toy in front of you every round, checks only that it compiles and
loads, and asks you one question you answer by playing; when you keep it, it
graduates to the full checks.

Before anyone else plays the game, ask your agent to make it teach itself. The
[onboarding skill](./packages/core/skills/ritmo-onboarding/SKILL.md) puts the
rule on screen in the first seconds, makes each lesson impossible to pass by
chance, and proves headless that a player who never learned the rule cannot
win; after each playtest, you tell it what the stranger did.

When the game is done and you want it to feel finished, ask your agent to polish
it. The [polish skill](./packages/core/skills/ritmo-polish/SKILL.md) audits what
the game already has, ranks the gaps (the core verb first), and lets you pick;
it keeps every effect out of the simulation, so the headless tests pass with the
effects on or off, and it never claims a touch feels good: you play, it listens.

## Games built with Ritmo

- [Inkline Town](https://typeonce.games/inkline-town): a town-builder drawn in
  ink, where you grow a busy town before your term as mayor runs out
  ([source](https://github.com/SandroMaglione/inkline-town)).
- [Spirit Call](https://typeonce.games/spirit-call): a top-down action game in
  four-minute runs, with a team of three spirits and moves to chain into combos
  ([source](https://github.com/SandroMaglione/spirit-call)).
- [Still Time](https://typeonce.games/still-time): a one-hit assassin game in
  30 dungeon rooms, where the world stops when you stand still
  ([source](https://github.com/SandroMaglione/still-time)).
- [Tabletop Champions](https://typeonce.games/tabletop-champions): a toy-car
  racer on a scale-model table, still in the works, with a demo out now.
- [Tabletop Grand Prix](https://tabletop-grand-prix.typeonce.games): a
  one-screen time-attack racer, the game Tabletop Champions grew out of
  ([source](https://github.com/SandroMaglione/tabletop-grand-prix)).
- [Grand Theft Auto: Lunigiana](https://github.com/mastro993/gta-lunigiana):
  an open-world car-theft game in isometric pixel art, set in the real valleys
  of Lunigiana.
- [Bug Killer](https://github.com/giovannilondero/bug-killer): a top-down
  shooter against a (fictional) backlog, where tickets are the enemies,
  with bosses, demanding clients and multiplayer for up to 4 developers.

Inkline Town, Spirit Call, Still Time, Tabletop Champions and Tabletop Grand
Prix are by Typeonce Games, and all of them are on
[typeonce.games](https://typeonce.games).

## Guarantees

- A schema rejects two descriptors of one kind with the same name at compile
  time.
- Commands and state transitions wait for an explicit `applyDeferred()` or
  `applyStateTransitions(...)` in the schedule.
- Each system sees what was published since its own previous run, exactly
  once.
- A failing system rolls back its writes, and the tick returns the failure.
- Queries iterate chunked Structure-of-Arrays (SoA) archetypes directly with
  zero per-entity allocation, and optional features (`Debug`, `Snapshot`,
  `Checkpoint`, `Machine`, `Condition`, `EntityScope`, `Command`, `Events`,
  `Inspector`, `Query`) tree-shake out when unused. On a pull request that
  changes measured code, CI runs the benchmarks against the base commit and
  fails when a case allocates over 10% more, or a `critical` case runs slower
  than its limit (25% by default).

<sub>[Brand assets and palette](./brand/README.md)</sub>
