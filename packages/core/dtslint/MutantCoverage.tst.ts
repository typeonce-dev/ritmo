import { Clock, Command, Condition, Descriptor, Inspector, Machine, Schema } from "@typeonce/ritmo"
import type * as Runtime from "@typeonce/ritmo/Runtime"
import { describe, expect, it } from "tstyche"
import { z } from "zod"

// The unbound functions under test are internal: the public modules export their types only.
declare const InspectorValues: typeof import("../src/internal/modules/Inspector.ts")

const Root = Schema.defineRoot("MutCov")
const step = Clock.hz(60)
const Pos = Descriptor.ConstructedComponent(z.object({ x: z.number() }))("MutCov/Pos")
const Score = Descriptor.ConstructedResource(z.int())("MutCov/Score")
const Hit = Descriptor.Event<{ readonly amount: number }>()("MutCov/Hit")
const Svc = Descriptor.Service<{ readonly ok: boolean }>()("MutCov/Svc")
const Game = Schema.bind(Schema.fragment({ components: { Pos }, resources: { Score }, events: { Hit } }), Root)
const Mode = Machine.make(Game, "MutCov/Mode", { Menu: {}, Playing: {} })

const DupA = Descriptor.TransientComponent(0)("MutCov/Dup")
const DupB = Descriptor.TransientComponent<string>()("MutCov/Dup")

declare const badResourceRt: Runtime.Runtime<
  typeof Game.schema,
  {},
  { readonly Score: string },
  typeof Root
>
declare const badServiceRt: Runtime.Runtime<
  typeof Game.schema,
  { readonly "MutCov/Svc": { readonly ok: number } },
  {},
  typeof Root
>
declare const badMachineRt: Runtime.Runtime<
  typeof Game.schema,
  {},
  {},
  typeof Root,
  { readonly "MutCov/Mode": { readonly _tag: "Other" } }
>
declare const dupFrag: Schema.SchemaDefinition<{ readonly DupA: typeof DupA; readonly DupB: typeof DupB }>

describe("Core mutant-killing type coverage", () => {
  it("Clock.duration rejects union durations and non-literal steps", () => {
    const unionSeconds = 0.5 as 0.5 | 1
    // @ts-expect-error Clock.duration needs one literal duration: use Clock.durationRaw for data
    Clock.duration(step, unionSeconds)

    const wideStep = step as Clock.Step
    // @ts-expect-error Clock.duration needs a step built with Clock.hz(literal)
    Clock.duration(wideStep, 1)
  })

  it("Condition.check rejects excess access keys", () => {
    Condition.check(Game, "MutCov/Cond",
      {
        // @ts-expect-error 'events' does not exist in type
        events: { hit: Game.System.readEvent(Hit) }
      },
      () => true)
  })

  it("Descriptor rejects wrong ~encode input, array state data, and bad resource meta", () => {
    const wrongEncodeInput = {
      "~standard": z.number()["~standard"],
      "~encode": z.string()
    }
    // @ts-expect-error its ~encode does not take the value the schema decodes
    Descriptor.ConstructedComponent(wrongEncodeInput)("MutCov/WrongEncode")

    Descriptor.EntityState("MutCov/ArrayState", {
      // @ts-expect-error a state's data is an object of fields: decode it with an object schema
      bad: z.array(z.number())
    })

    Descriptor.ConstructedResource(z.object({ hp: z.number() }))("MutCov/BadResMeta1", {
      // @ts-expect-error not a field of this value: meta keys are the value's top-level fields
      meta: { bogus: { unit: "hp" } }
    })

    Descriptor.TransientResource<{ readonly hp: number }>()("MutCov/BadResMeta2", {
      // @ts-expect-error not a field of this value: meta keys are the value's top-level fields
      meta: { bogus: { unit: "hp" } }
    })
  })

  it("low-level Inspector.make rejects excess access keys", () => {
    InspectorValues.make(
      "MutCov/BadInspector",
      {
        schema: Game.schema,
        // @ts-expect-error 'commands' does not exist in type
        commands: Command.allow()
      },
      () => 1
    )
  })

  it("Runtime.make error preserves schema error type and rejects incompatible provisions", () => {
    const made = Game.Runtime.make({ services: Game.Runtime.services(), resources: { Score: 1 } })
    if (!made.ok) {
      expect(made.error.resources.Score).type.toBe<Descriptor.SchemaIssues | undefined>()
    }

    const ReadScore = Game.System("MutCov/ReadScore", { resources: { s: Game.System.readResource(Score) } }, () => {})
    const UseSvc = Game.System("MutCov/UseSvc", { services: { s: Game.System.service(Svc) } }, () => {})
    const ReadMode = Game.System("MutCov/ReadMode", { machines: { m: Game.System.machine(Mode) } }, () => {})

    // @ts-expect-error the runtime provides resource MutCov/Score with another type than its descriptor
    badResourceRt.tick(Game.Schedule(ReadScore))

    // @ts-expect-error the runtime provides service MutCov/Svc with another type than its descriptor
    badServiceRt.tick(Game.Schedule(UseSvc))

    // @ts-expect-error the runtime provides machine MutCov/Mode with another type than its descriptor
    badMachineRt.tick(Game.Schedule(ReadMode))

    const missingRt = Game.Runtime.make({ services: Game.Runtime.services() }).value
    const ReadScoreInspector = Game.Inspector("MutCov/InspScore", { resources: { s: Game.System.readResource(Score) } }, ({ resources }) => resources.s.get())
    // @ts-expect-error the runtime is missing resource MutCov/Score
    Inspector.run(missingRt, ReadScoreInspector)
  })

  it("Schedule rejects widened array schedules containing thisTick reads", () => {
    const Writer = Game.System("MutCov/Writer", { resources: { s: Game.System.writeResource(Score) } }, () => {})
    const Reader = Game.System("MutCov/Reader", { resources: { s: Game.System.thisTick(Game.System.readResource(Score)) } }, () => {})
    const widened: Array<typeof Writer | typeof Reader> = [Writer, Reader]
    const sched = Game.Schedule(...widened)
    const rt = Game.Runtime.make({ services: Game.Runtime.services(), resources: { Score: 0 } })
    if (rt.ok) {
      // @ts-expect-error order
      rt.value.tick(sched)
    }
  })

  it("Schema rejects services in fragment registries, duplicate names in one fragment, and empty sub-machines", () => {
    Schema.fragment({
      // @ts-expect-error Svc is a service, not a component: provide services to Game.Runtime.make({ services })
      components: { Svc }
    })

    // @ts-expect-error __schemaConflicts__
    Schema.bind(dupFrag, Root)

    // @ts-expect-error a state machine needs at least one state
    Machine.make(Game, "MutCov/EmptySub", {}, { within: [Mode, "Playing"] })
  })
})
