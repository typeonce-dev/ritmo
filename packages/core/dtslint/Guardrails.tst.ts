import { Descriptor, Random, Schema } from "@typeonce/ritmo"
import type { RuntimeServices } from "@typeonce/ritmo/Runtime"
import { describe, expect, it } from "tstyche"
import { z } from "zod"

const Root = Schema.defineRoot("GuardrailTypes")
const Pos = Descriptor.ConstructedComponent(z.object({ x: z.number(), y: z.number() }))("GuardrailTypes/Pos")
const Game = Schema.bind(Schema.fragment({ components: { Pos } }), Root)

describe("Cluster 4 compile-time guardrails", () => {
  it("rejects RuntimeServices<any> while accepting plain RuntimeServices", () => {
    const ok = <const S extends RuntimeServices>(services: S) => Game.Runtime.make({ services }).value
    expect(ok(Game.Runtime.services())).type.not.toRaiseError()

    const bad = (services: RuntimeServices<any>) =>
      // @ts-expect-error bound the parameter by RuntimeServices (with no <any>)
      Game.Runtime.make({ services })
    void bad
  })

  it("rejects invalid literal checkpoints in Runtime.make", () => {
    expect(Game.Runtime.make({ services: Game.Runtime.services(), checkpoints: 8 }).ok).type.toBe<true>()
    // @ts-expect-error checkpoints must be a positive whole number
    Game.Runtime.make({ services: Game.Runtime.services(), checkpoints: 0 })
    // @ts-expect-error checkpoints must be a positive whole number
    Game.Runtime.make({ services: Game.Runtime.services(), checkpoints: -3 })
    // @ts-expect-error checkpoints must be a positive whole number
    Game.Runtime.make({ services: Game.Runtime.services(), checkpoints: 1.5 })
  })

  it("rejects invalid literal bounds in Random.range and Random.integer", () => {
    const rng = Random.make(1)
    expect(rng.range(0, 10)).type.toBe<number>()
    expect(rng.range(5, 5)).type.toBe<number>()
    expect(rng.range(-5, -2)).type.toBe<number>()
    expect(rng.integer(0, 5)).type.toBe<number>()
    expect(rng.integer(-5, -2)).type.toBe<number>()

    // @ts-expect-error Random.range needs finite bounds with min <= max
    rng.range(10, 5)
    // @ts-expect-error Random.range needs finite bounds with min <= max
    rng.range(-2, -5)
    // @ts-expect-error Random.integer needs whole bounds with min < maxExclusive
    rng.integer(5, 5)
    // @ts-expect-error Random.integer needs whole bounds (integers)
    rng.integer(1.5, 5)
    // @ts-expect-error Random.integer needs whole bounds (integers)
    rng.integer(1, 5.5)
  })

  it("rejects empty unit/hint and inverted range in Descriptor meta", () => {
    expect(Descriptor.ConstructedComponent(z.object({ hp: z.number() }))("GuardrailTypes/OkHp", {
      meta: { hp: { unit: "points", range: [0, 100], hint: "Remaining health" } }
    })).type.not.toRaiseError()

    Descriptor.ConstructedComponent(z.object({ hp: z.number() }))("GuardrailTypes/BadRange", {
      // @ts-expect-error `range` must be [min, max] with min <= max
      meta: { hp: { range: [100, 0] } }
    })
    Descriptor.ConstructedComponent(z.object({ hp: z.number() }))("GuardrailTypes/EmptyUnit", {
      // @ts-expect-error `unit` and `hint` must be non-empty strings
      meta: { hp: { unit: "" } }
    })
    Descriptor.ConstructedComponent(z.object({ hp: z.number() }))("GuardrailTypes/EmptyHint", {
      // @ts-expect-error `unit` and `hint` must be non-empty strings
      meta: { hp: { hint: "" } }
    })
  })

  it("rejects returning live query entities or query data from Game.Inspector", () => {
    const All = Game.Query({ selection: { pos: Game.Query.read(Pos) } })
    expect(Game.Inspector("GuardrailTypes/OkRows", { queries: { all: All } }, ({ queries }) => queries.all.rows())).type.not.toRaiseError()
    expect(Game.Inspector("GuardrailTypes/OkIds", { queries: { all: All } }, ({ queries }) => queries.all.each().map((e) => e.id))).type.not.toRaiseError()

    Game.Inspector(
      "GuardrailTypes/BadEntity",
      { queries: { all: All } },
      // @ts-expect-error return plain data (such as entity.id or queries.x.rows()) from Game.Inspector
      ({ queries }) => queries.all.each()
    )
    Game.Inspector(
      "GuardrailTypes/BadData",
      { queries: { all: All } },
      // @ts-expect-error return plain data (such as entity.id or queries.x.rows()) from Game.Inspector
      ({ queries }) => ({ data: queries.all.data })
    )
  })

  it("rejects nested applyStateTransitions and nested applyDeferred in transition schedules", () => {
    const Flow = Game.StateMachine("GuardrailTypes/Flow", { Menu: {}, Playing: {} })
    const Step = Game.System("GuardrailTypes/Step", {}, () => {})
    const withTransitions = Game.Schedule(Step, Game.Schedule.applyStateTransitions())
    const withDeferred = Game.Schedule(Step, Game.Schedule.applyDeferred())

    // @ts-expect-error transition schedules cannot contain applyStateTransitions()
    Game.Schedule.onEnter(Flow, "Playing", [withTransitions])
    // @ts-expect-error onExit and onTransition schedules cannot contain applyDeferred()
    Game.Schedule.onExit(Flow, "Playing", [withDeferred])
    // @ts-expect-error onExit and onTransition schedules cannot contain applyDeferred()
    Game.Schedule.onTransition(Flow, ["Playing", "Menu"], [withDeferred])
  })
})
