import { Descriptor, Inspector, Random, Result, Schema } from "@typeonce/ritmo"
import type { Runtime, RuntimeServices } from "@typeonce/ritmo/Runtime"
import { describe, expect, it } from "tstyche"
import { z } from "zod"

// The unbound functions under test are internal: the public modules export their types only.
declare const InspectorValues: typeof import("../src/internal/modules/Inspector.ts")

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

  it("rejects invalid literal checkpoints in Runtime.make and accepts a computed number", () => {
    expect(Game.Runtime.make({ services: Game.Runtime.services(), checkpoints: 8 }).ok).type.toBe<true>()
    const dynamicSize: number = 8
    expect(Game.Runtime.make({ services: Game.Runtime.services(), checkpoints: dynamicSize }).ok).type.toBe<true>()
    const fromParameter = (window: number) => Game.Runtime.make({ services: Game.Runtime.services(), checkpoints: window })
    expect(fromParameter(4).ok).type.toBe<true>()
    // @ts-expect-error checkpoints must be a positive whole number
    Game.Runtime.make({ services: Game.Runtime.services(), checkpoints: 0 })
    // @ts-expect-error checkpoints must be a positive whole number
    Game.Runtime.make({ services: Game.Runtime.services(), checkpoints: -3 })
    // @ts-expect-error checkpoints must be a positive whole number
    Game.Runtime.make({ services: Game.Runtime.services(), checkpoints: 1.5 })
  })

  it("rejects inverted or non-whole literal bounds in Random.range and Random.integer", () => {
    const rng = Random.make(1)
    expect(rng.range(0, 10)).type.toBe<number>()
    expect(rng.range(5, 5)).type.toBe<number>()
    expect(rng.range(-5, -2)).type.toBe<number>()
    expect(rng.integer(0, 5)).type.toBe<number>()
    expect(rng.integer(-5, -2)).type.toBe<number>()
    const dynamicMin: number = 0
    const dynamicMax: number = 10
    expect(rng.range(dynamicMin, dynamicMax)).type.toBe<number>()
    expect(rng.integer(dynamicMin, dynamicMax)).type.toBe<number>()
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

  it("rejects empty or inverted literal unit/hint/range in Descriptor meta and accepts computed values", () => {
    expect(Descriptor.ConstructedComponent(z.object({ hp: z.number() }))("GuardrailTypes/OkHp", {
      meta: { hp: { unit: "points", range: [0, 100], hint: "Remaining health" } }
    })).type.not.toRaiseError()

    const dynamicUnit: string = "points"
    const dynamicBound: number = 100
    const TUNING = { player: { speed: 120 } } as const
    expect(Descriptor.ConstructedComponent(z.object({ hp: z.number() }))("GuardrailTypes/DynamicUnit", {
      meta: { hp: { unit: dynamicUnit, hint: dynamicUnit } }
    })).type.not.toRaiseError()
    expect(Descriptor.ConstructedComponent(z.object({ hp: z.number() }))("GuardrailTypes/DynamicRange", {
      meta: { hp: { range: [0, dynamicBound] } }
    })).type.not.toRaiseError()
    expect(Descriptor.ConstructedComponent(z.object({ vx: z.number() }))("GuardrailTypes/NegatedConstant", {
      meta: { vx: { unit: "px/s", range: [-TUNING.player.speed, TUNING.player.speed] } }
    })).type.not.toRaiseError()
    Descriptor.ConstructedComponent(z.object({ hp: z.number() }))("GuardrailTypes/BadRange", {
      // @ts-expect-error `range` must be [min, max] with min <= max
      meta: { hp: { range: [100, 0] } }
    })
    const bounds: Array<number> = [0, 100]
    Descriptor.ConstructedComponent(z.object({ hp: z.number() }))("GuardrailTypes/NotAPair", {
      // @ts-expect-error `range` must be a pair [min, max] of finite numbers
      meta: { hp: { range: bounds } }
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

  it("rejects returning live query batches or cells from Game.Inspector, and allows ids and matches", () => {
    const Score = Descriptor.TransientResource<number>()("GuardrailTypes/Score")
    const WithRes = Schema.bind(Schema.fragment({ components: { Pos }, resources: { Score } }), Schema.defineRoot("GuardrailInspector"))
    const All = WithRes.Query({ selection: { pos: WithRes.Query.read(Pos) } })
    expect(WithRes.Inspector("GuardrailTypes/OkRows", { queries: { all: All } }, ({ queries }) => queries.all.rows())).type.not.toRaiseError()
    expect(WithRes.Inspector("GuardrailTypes/OkIds", { queries: { all: All } }, ({ queries }) => {
      const ids: Array<number> = []
      for (const { count, entities } of queries.all.each()) {
        for (let i = 0; i < count; i++) ids.push(entities[i]!)
      }
      return ids
    })).type.not.toRaiseError()
    expect(WithRes.Inspector("GuardrailTypes/OkMatch", { queries: { all: All } }, ({ queries }) => queries.all.single())).type.not.toRaiseError()

    WithRes.Inspector(
      "GuardrailTypes/BadBatchArray",
      { queries: { all: All } },
      // @ts-expect-error return plain data (such as entity ids or queries.x.rows()) from Game.Inspector, never live query batches, matches, or cells
      ({ queries }) => queries.all.each()
    )
    WithRes.Inspector(
      "GuardrailTypes/BadCell",
      { resources: { score: WithRes.System.readResource(Score) } },
      // @ts-expect-error return plain data (such as entity ids or queries.x.rows()) from Game.Inspector, never live query batches, matches, or cells
      ({ resources }) => resources.score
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

  it("enforces ExactInspectorAccess on Inspector.make, RuntimeConstructionError, and incompatible runtime provisions", () => {
    const Gold = Descriptor.ConstructedResource(z.number())("GuardrailTypes/Gold")
    const Svc = Descriptor.Service<{ readonly run: () => void }>()("GuardrailTypes/Svc")
    const RichGame = Schema.bind(Schema.fragment({ components: { Pos }, resources: { Gold } }), Schema.defineRoot("GuardrailRich"))
    const RichFlow = RichGame.StateMachine("GuardrailRich/Flow", { Idle: {}, Active: {} })

    // Inspector.make rejects unknown access keys (ExactInspectorAccess)
    InspectorValues.make(
      "GuardrailRich/BadSpec",
      // @ts-expect-error Object literal may only specify known properties
      { schema: RichGame.schema, extra: true },
      () => 1
    )

    // RuntimeConstructionError preserves Descriptor.SchemaIssues (not unknown)
    const made = RichGame.Runtime.make({ services: RichGame.Runtime.services(), resources: { Gold: 1 } })
    if (!made.ok) {
      expect(made.error.resources.Gold).type.toBe<Descriptor.SchemaIssues | undefined>()
    }

    // Incompatible resource, service, and machine types on a Runtime reject schedules naming the mismatch
    const NeedsAll = RichGame.System("GuardrailRich/NeedsAll", {
      resources: { gold: RichGame.System.readResource(Gold) },
      services: { svc: RichGame.System.service(Svc) },
      machines: { flow: RichGame.System.machine(RichFlow) }
    }, () => {})
    const sched = RichGame.Schedule(NeedsAll)
    const WrongSvcRuntime = {} as Runtime<
      typeof RichGame.schema,
      { readonly "GuardrailTypes/Svc": number },
      { readonly Gold: number },
      typeof RichGame extends { readonly Runtime: { readonly make: (...args: any) => Result.Result<Runtime<any, any, any, infer R, any>, any> } } ? R : never,
      { readonly "GuardrailRich/Flow": { readonly _tag: "Idle" } | { readonly _tag: "Active" } }
    >
    const WrongResRuntime = {} as Runtime<
      typeof RichGame.schema,
      { readonly "GuardrailTypes/Svc": { readonly run: () => void } },
      { readonly Gold: string },
      typeof RichGame extends { readonly Runtime: { readonly make: (...args: any) => Result.Result<Runtime<any, any, any, infer R, any>, any> } } ? R : never,
      { readonly "GuardrailRich/Flow": { readonly _tag: "Idle" } | { readonly _tag: "Active" } }
    >
    const WrongMachRuntime = {} as Runtime<
      typeof RichGame.schema,
      { readonly "GuardrailTypes/Svc": { readonly run: () => void } },
      { readonly Gold: number },
      typeof RichGame extends { readonly Runtime: { readonly make: (...args: any) => Result.Result<Runtime<any, any, any, infer R, any>, any> } } ? R : never,
      { readonly "GuardrailRich/Flow": { readonly _tag: "Other" } }
    >
    // @ts-expect-error the runtime provides service GuardrailTypes/Svc with another type than its descriptor
    WrongSvcRuntime.tick(sched)
    // @ts-expect-error the runtime provides resource GuardrailTypes/Gold with another type than its descriptor
    WrongResRuntime.tick(sched)
    // @ts-expect-error the runtime provides machine GuardrailRich/Flow with another type than its descriptor
    WrongMachRuntime.tick(sched)
  })
})
