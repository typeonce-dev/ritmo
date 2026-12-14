// Two fighters, one bug. The "record" fighter keeps its body in one object
// ({ grounded, vy }), as a game might; a guard sets a small `vy` and leaves
// `grounded` true, and gravity skips a grounded body, so it drifts up for
// good. The Ritmo fighter keeps its body in a `Descriptor.EntityState`: on the
// ground there is no `vy` to set, so the same guard cannot lift it.
import { Command, Descriptor, Events, Inspector, Schema, Query } from "@typeonce/ritmo"
import { Schema as S } from "effect"

import { codec } from "../codec.ts"

/** Upward speed of a jump, gravity per step, and the hop the guard animation adds. */
export const JUMP = 9
export const GRAVITY = 0.45
export const GUARD_HOP = 2

// ── The record fighter: plain code, the bug as it was ────────────────────

export interface RecordBody {
  y: number
  vy: number
  grounded: boolean
}

export const recordBody = (): RecordBody => ({ y: 0, vy: 0, grounded: true })

export const recordStep = (body: RecordBody, input: { readonly jump: boolean; readonly guard: boolean }) => {
  if (input.jump && body.grounded) {
    body.grounded = false
    body.vy = JUMP
  }
  // The guard's small hop: it sets a speed and forgets that the body is grounded
  if (input.guard) body.vy = GUARD_HOP
  if (!body.grounded) body.vy -= GRAVITY
  body.y += body.vy
  if (!body.grounded && body.y <= 0) {
    body.y = 0
    body.vy = 0
    body.grounded = true
  }
}

// ── The Ritmo fighter: each state holds only its own fields ─────────────

export const Height = Descriptor.ConstructedComponent(codec(S.Finite))("States/Height")
export const Contact = Descriptor.EntityState("States/Contact", {
  ground: codec(S.Struct({ platform: S.NullOr(S.Int) })),
  air: codec(S.Struct({ vy: S.Finite }))
}, { transitions: { ground: ["air"], air: ["ground"] } })
export const Jump = Descriptor.Event<{}>()("States/Jump")
export const Guard = Descriptor.Event<{}>()("States/Guard")

const Root = Schema.defineRoot("States")
export const Game = Schema.bind(Schema.fragment({
  components: { Height, Contact },
  events: { Jump, Guard }
}), Root)

const Bodies = Game.Query({
  selection: { height: Game.Query.write(Height), contact: Game.Query.write(Contact) }
})

const Spawn = Game.System(
  "States/Spawn",
  { commands: Command.allow(Command.spawns(Height, Contact)) },
  ({ commands }) => {
    commands.spawn(Game.Command.spawn(
      [Height, 0],
      [Contact, { _tag: "ground", platform: null }]
    ))
  }
)

/** Jump leaves the ground; a guard in the air keeps falling, on the ground it has nothing to lift. */
const Act = Game.System(
  "States/Act",
  {
    queries: { bodies: Bodies },
    events: { jump: Game.System.readEvent(Jump), guard: Game.System.readEvent(Guard) }
  },
  ({ queries, events }) => {
    const jumped = events.jump.all().length > 0
    const guarded = events.guard.all().length > 0
    for (const { count, contact } of queries.bodies.each()) {
      for (let i = 0; i < count; i++) {
        if (jumped && contact[i]!._tag === "ground") {
          contact.transition(i, { from: "ground", to: "air", data: { vy: JUMP } })
        }
        // The guard's hop exists only in the air: on the ground there is no vy to set
        if (guarded && contact[i]!._tag === "air") {
          contact.update(i, { state: "air", data: (air) => ({ vy: Math.max(air.vy, GUARD_HOP) }) })
        }
      }
    }
  }
)

const Fall = Game.System("States/Fall", { queries: { bodies: Bodies } }, ({ queries }) => {
  for (const { count, height, contact } of queries.bodies.each()) {
    for (let i = 0; i < count; i++) {
      const current = contact[i]!
      if (current._tag !== "air") continue
      const vy = current.vy - GRAVITY
      const y = height[i]! + vy
      if (y <= 0) {
        height[i] = 0
        contact.transition(i, { from: "air", to: "ground", data: { platform: null } })
      } else {
        height[i] = y
        contact.update(i, { state: "air", data: () => ({ vy }) })
      }
    }
  }
})

export const setup = Game.Schedule(Spawn, Game.Schedule.applyDeferred())
export const update = Game.Schedule(Act, Fall)

const Seen = Game.Query({
  selection: { height: Game.Query.read(Height), contact: Game.Query.read(Contact) }
})

export const ReadBody = Game.Inspector("States/ReadBody", { queries: { bodies: Seen } }, ({ queries }) => {
  const found = Query.rows(queries.bodies)[0]
  if (found === undefined) return { y: 0, contact: { _tag: "ground" as const, platform: null } }
  return { y: found.values.height, contact: found.values.contact }
})

export const makeFighter = () => {
  const made = Game.Runtime.make({ services: Game.Runtime.services() })
  if (!made.ok) throw new Error("The states demo could not build the world.")
  const runtime = made.value
  runtime.tick(setup)
  return {
    step: (input: { readonly jump: boolean; readonly guard: boolean }) => {
      if (input.jump) Events.send(runtime, Jump, {})
      if (input.guard) Events.send(runtime, Guard, {})
      runtime.tick(update)
    },
    read: () => Inspector.run(runtime, ReadBody)
  }
}
