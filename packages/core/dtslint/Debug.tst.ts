import { Debug, Descriptor, HostClock, Result, Schema } from "@typeonce/ritmo"
import type { EntityStateMismatchError } from "@typeonce/ritmo/Query"
import type * as Runtime from "@typeonce/ritmo/Runtime"
import type * as System from "@typeonce/ritmo/System"
import { describe, expect, it } from "tstyche"
import * as Codecs from "../test/codecs.ts"

const Position = Descriptor.TransientComponent<{ readonly x: number }>()("DebugTypes/Position")
const Other = Descriptor.TransientComponent<{ readonly y: number }>()("DebugTypes/Other")
const Score = Descriptor.TransientResource<number>()("DebugTypes/Score")
const Root = Schema.defineRoot("DebugTypes")
const Game = Schema.bind(Schema.fragment({ components: { Position }, resources: { Score } }), Root)
const OtherRoot = Schema.defineRoot("DebugTypes/Other")
const OtherGame = Schema.bind(Schema.fragment({ components: { Other } }), OtherRoot)

describe("Runtime debug option", () => {
  it("adds the debug handle only when enabled", () => {
    const plain = Game.Runtime.make({ services: Game.Runtime.services() }).value
    expect(plain).type.not.toHaveProperty("debug")

    const debugged = Game.Runtime.make({ services: Game.Runtime.services(), debug: { hostClock: HostClock.standard } }).value
    expect(debugged).type.toHaveProperty("debug")
    expect(debugged.debug.describe()).type.toBe<Debug.Description>()
  })

  it("keeps the handle inside the Result of fallible runtimes", () => {
    const Viewport = Descriptor.ConstructedResource(Codecs.number)("DebugTypes/Viewport")
    const Fallible = Schema.bind(Schema.fragment({ resources: { Viewport } }), Root)
    const made = Fallible.Runtime.make({ services: Fallible.Runtime.services(), resources: { Viewport: 1 }, debug: { hostClock: HostClock.standard } })
    if (made.ok) {
      expect(made.value.debug.frame()).type.toBe<number>()
    }
  })

  it("types the handle as optional when the option may be undefined (a dev build)", () => {
    const dev: boolean = Math.random() > 2
    const maybe = Game.Runtime.make({ services: Game.Runtime.services(), debug: dev ? { hostClock: HostClock.standard } : undefined }).value
    expect(maybe.debug).type.toBe<Debug.Handle<typeof Game.schema, typeof Root> | undefined>()
    // @ts-expect-error 'maybe.debug' is possibly 'undefined'.
    maybe.debug.describe()
    const off = Game.Runtime.make({ services: Game.Runtime.services(), debug: undefined }).value
    expect(off).type.not.toHaveProperty("debug")
  })

  it("rejects the removed boolean form and a debug option without a host clock", () => {
    // @ts-expect-error Type 'boolean' is not assignable to type 'Option'.
    Game.Runtime.make({ services: Game.Runtime.services(), debug: true }).value
    // @ts-expect-error Property 'hostClock' is missing
    Game.Runtime.make({ services: Game.Runtime.services(), debug: {} }).value
  })

  it("filters dumps by the runtime's own components", () => {
    const runtime = Game.Runtime.make({ services: Game.Runtime.services(), debug: { hostClock: HostClock.standard } }).value
    expect(runtime.debug.dump).type.toBeCallableWith({ with: [Position] })
    expect(runtime.debug.dump).type.not.toBeCallableWith({ with: [Other] })
    expect(OtherGame.schema.components.Other).type.toBe<typeof Other>()
  })

  it("names only schedules of the runtime's schema", () => {
    const runtime = Game.Runtime.make({ services: Game.Runtime.services(), debug: { hostClock: HostClock.standard } }).value
    const own = Game.Schedule(Game.System("DebugTypes/Own", {}, () => {}))
    const foreign = OtherGame.Schedule(OtherGame.System("DebugTypes/Foreign", {}, () => {}))
    expect(runtime.debug.nameSchedules).type.toBeCallableWith({ own })
    expect(runtime.debug.nameSchedules).type.not.toBeCallableWith({ foreign })
  })
})

describe("Debug descriptions", () => {
  it("describe each system's declared command permissions by kind", () => {
    expect<Debug.SystemDescription["commands"]>().type.toBe<Debug.CommandPermissions>()
    expect<Debug.CommandPermissions["spawns"]>().type.toBe<ReadonlyArray<string>>()
    expect<Extract<Debug.Lint["code"], "command-permission-unused">>().type.toBe<"command-permission-unused">()
  })
})

describe("Ignored tick failures", () => {
  it("are trace and host events, and a session end checks them", () => {
    expect<Extract<Debug.TraceEvent, { readonly type: "failure.ignored" }>>().type.toBe<Debug.FailureIgnoredEvent>()
    expect<Extract<Debug.HostEvent, { readonly type: "failure.ignored" }>>().type.toBe<Debug.FailureIgnoredEvent>()
    expect<Debug.FailureIgnoredEvent["when"]>().type.toBe<"next-tick" | "session-end">()
    expect<Debug.Handle["checkIgnoredFailures"]>().type.toBe<() => void>()
  })
})

describe("Rewinds", () => {
  it("are trace and host events, and a tick's start says the change tick a rewind compares with", () => {
    expect<Extract<Debug.TraceEvent, { readonly type: "rewind" }>>().type.toBe<Debug.RewindEvent>()
    expect<Extract<Debug.HostEvent, { readonly type: "rewind" }>>().type.toBe<Debug.RewindEvent>()
    expect<Debug.RewindEvent>().type.toBe<{
      readonly type: "rewind"
      readonly frame: number
      readonly tick: number
      readonly toTick: number
      readonly ok: boolean
    }>()
    expect<Extract<Debug.HostEvent, { readonly type: "tick.start" }>["tick"]>().type.toBe<number>()
  })

  it("carry no schedules: a host listener narrows by type before reading them", () => {
    expect<Debug.RewindEvent>().type.not.toHaveProperty("schedules")
    const listener = (event: Debug.HostEvent) => {
      // @ts-expect-error Property 'schedules' does not exist on type 'RewindEvent'
      void event.schedules
    }
    void listener
  })
})

describe("Debug.serviceLints", () => {
  it("types the findings a service reports", () => {
    const Reporting = Descriptor.Service<Debug.ReportsLints>()("DebugTypes/Reporting")
    expect(Game.Runtime.service).type.toBeCallableWith(Reporting, { [Debug.serviceLints]: () => [{ severity: "info", message: "m", fix: "f" }] })
    expect(Game.Runtime.service).type.not.toBeCallableWith(Reporting, { [Debug.serviceLints]: () => [{ severity: "error", message: "m", fix: "f" }] })
  })
})


describe("debug.beginFrame", () => {
  it("returns a cursor typed with the schedule's failures, or why the frame did not begin", () => {
    const debugged = Game.Runtime.make({ services: Game.Runtime.services(), debug: { hostClock: HostClock.standard } }).value
    const Fail = Game.System("DebugTypes/Fail", {}, () => Result.failure("Broken" as const))
    const begun = debugged.debug.beginFrame(Game.Schedule(Fail))
    expect(begun).type.toBe<Result.Result<Debug.FrameCursor<System.SystemFailure<"DebugTypes/Fail", "Broken">>, Runtime.MissingRuntimeRequirements | Runtime.TickOrderViolation>>()
    if (begun.ok) {
      expect(begun.value.next()).type.toBe<Result.Result<Debug.StepOutcome, System.SystemFailure<"DebugTypes/Fail", "Broken">>>()
      expect(begun.value.remaining()).type.toBe<ReadonlyArray<Debug.StepDescription>>()
    }
  })

  it("rejects a schedule of another schema", () => {
    const debugged = Game.Runtime.make({ services: Game.Runtime.services(), debug: { hostClock: HostClock.standard } }).value
    const foreign = OtherGame.Schedule(OtherGame.System("DebugTypes/ForeignStep", {}, () => {}))
    expect(debugged.debug.beginFrame).type.not.toBeCallableWith(foreign)
    expect(debugged.debug.beginFrame).type.toBeCallableWith(Game.Schedule(Game.System("DebugTypes/OwnStep", {}, () => {})))
  })
})

describe("Failed writes nobody read", () => {
  it("are two lint codes, each with the counts behind it", () => {
    expect<Extract<Debug.Lint["code"], "state-mismatch-unread" | "schema-failure-unread">>().type.toBe<"state-mismatch-unread" | "schema-failure-unread">()
    expect<Debug.UnreadStateMismatch>().type.toBe<{
      readonly system: string
      readonly component: string
      readonly expected: string
      readonly actual: string
      readonly count: number
    }>()
    expect<Debug.UnreadSchemaFailure>().type.toBe<{
      readonly system: string
      readonly subject: string
      readonly issue: string
      readonly count: number
    }>()
    // @ts-expect-error Type '"state-mismatch"' is not assignable to type
    const unknown: Debug.Lint["code"] = "state-mismatch"
    expect(unknown).type.toBe<Debug.Lint["code"]>()
  })

  it("leave the Result of a write typed as on a release runtime", () => {
    const Door = Descriptor.EntityState("DebugTypes/Door", { open: {}, closed: {} })
    const Hp = Descriptor.ConstructedComponent(Codecs.number)("DebugTypes/Hp")
    const Doors = Schema.bind(Schema.fragment({ components: { Door, Hp } }), Root)
    Doors.System("DebugTypes/Close", { queries: { doors: Doors.Query({ selection: { door: Doors.Query.write(Door), hp: Doors.Query.write(Hp) } }) } }, ({ queries }) => {
      for (const { count, door, entities } of queries.doors.each()) {
        for (let i = 0; i < count; i++) {
          const moved = door.transition(i, { from: "open", to: "closed" })
          expect(moved).type.toBe<Result.Result<void, EntityStateMismatchError<"open" | "closed">>>()
          // The error is reachable only once `ok` was read, which is what marks the Result read.
          // @ts-expect-error Property 'error' does not exist on type
          moved.error
          if (!moved.ok) expect(moved.error.actual).type.toBe<"open" | "closed">()
          expect(queries.doors.setRaw(entities[i]!, "hp", 1)).type.toBe<Result.Result<void, Descriptor.SchemaIssues>>()
        }
      }
    })
  })
})

describe("debug.saveRoundTrip", () => {
  const debugged = Game.Runtime.make({ services: Game.Runtime.services(), debug: { hostClock: HostClock.standard } }).value

  it("answers for a component or resource name with a typed result", () => {
    const kept = debugged.debug.saveRoundTrip("component", "DebugTypes/Position", { x: 1 })
    expect(kept).type.toBe<Result.Result<void, Debug.SaveRoundTripError>>()
    expect(debugged.debug.saveRoundTrip("resource", "DebugTypes/Score", 1)).type.toBe<Result.Result<void, Debug.SaveRoundTripError>>()
    if (!kept.ok) {
      expect(kept.error._tag).type.toBe<"Invalid" | "Unencodable" | "NotSaved" | "AsyncSchema">()
      expect(kept.error.kind).type.toBe<"component" | "resource">()
      expect(kept.error.name).type.toBe<string>()
      if (kept.error._tag === "Invalid" || kept.error._tag === "Unencodable") {
        expect(kept.error.error).type.toBe<Descriptor.SchemaIssues>()
      } else {
        // Nothing was decided about the value, so there are no issues to read.
        // @ts-expect-error Property 'error' does not exist on type
        kept.error.error
      }
    }
  })

  it("takes a kind that a save holds, and a name", () => {
    expect(debugged.debug.saveRoundTrip).type.toBeCallableWith("component", "DebugTypes/Position", 1)
    // An event, a machine, and a relation are not checked by it.
    expect(debugged.debug.saveRoundTrip).type.not.toBeCallableWith("event", "DebugTypes/Position", 1)
    // Traces and dumps give names, so it takes a name, not a descriptor.
    expect(debugged.debug.saveRoundTrip).type.not.toBeCallableWith("component", Position, 1)
    expect(debugged.debug.saveRoundTrip).type.not.toBeCallableWith("component", "DebugTypes/Position")
  })

  it("is on the debug handle only", () => {
    const plain = Game.Runtime.make({ services: Game.Runtime.services() }).value
    expect(plain).type.not.toHaveProperty("debug")
    expect<Debug.Handle["saveRoundTrip"]>().type.toBe<(kind: "component" | "resource", name: string, value: unknown) => Result.Result<void, Debug.SaveRoundTripError>>()
  })
})
