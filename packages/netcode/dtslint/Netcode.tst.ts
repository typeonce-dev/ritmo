import { Clock, Descriptor, FixedLoop, HostClock, Result, Schema } from "@typeonce/ritmo"
import type * as Runtime from "@typeonce/ritmo/Runtime"
import { BrowserVisibility, InputCapture } from "@typeonce/ritmo-browser"
import type * as Snapshot from "@typeonce/ritmo/Snapshot"
import type { SystemFailure } from "@typeonce/ritmo/System"
import { MemoryNetworkLink, MemoryVisibility, Netcode, NetworkLink, Visibility, WebRtcNetworkLink, WebSocketNetworkLink } from "@typeonce/ritmo-netcode"
import { describe, expect, it } from "tstyche"

interface Input {
  readonly dx: number
}
const InputSchema: Descriptor.StandardSchema<Input, Input> = { "~standard": { version: 1, vendor: "types", validate: (value) => ({ value: value as Input }) } }
const Whole: Descriptor.StandardSchema<number, number> = { "~standard": { version: 1, vendor: "types", validate: (value) => ({ value: value as number }) } }
const Transforming: Descriptor.StandardSchema<string, Date> = { "~standard": { version: 1, vendor: "types", validate: (value) => ({ value: new Date(value as string) }) } }

const step = Clock.hz(60)
const Seats = Descriptor.Service<Netcode.Source<Input>>()("NetTypes/Seats")
const Inputs = Descriptor.TransientResource<InputCapture.SnapshotOf<typeof Seats>>()("NetTypes/Inputs")
const Score = Descriptor.ConstructedResource(Whole)("NetTypes/Score")
const Sound = Descriptor.Service<{ readonly play: () => void }>()("NetTypes/Sound")
const Hit = Descriptor.Event<{ readonly seat: number; readonly at: { readonly x: number } }>()("NetTypes/Hit")
const Elsewhere = Descriptor.Event<{ readonly seat: number }>()("NetTypes/Elsewhere")

const Root = Schema.defineRoot("NetTypes")
const Game = Schema.bind(Schema.fragment({ resources: { Inputs, Score }, events: { Hit } }), Root)
const Capture = InputCapture.system(Game, { name: "NetTypes/Capture", source: Seats, resource: Inputs })
const Fail = Game.System("NetTypes/Fail", {}, () => Result.failure("Overflow" as const))
const Remember = Game.System("NetTypes/Remember", { local: () => ({ runs: 0 }) }, ({ local }) => {
  local.runs++
})
const Noisy = Game.System("NetTypes/Noisy", { services: { sound: Game.System.service(Sound) } }, ({ services }) => services.sound.play())
const Draw = Game.System("NetTypes/Draw", { resources: { score: Game.System.readResource(Score) } }, ({ resources }) => {
  void resources.score.get()
})
const ReadHitSystem = Game.System("NetTypes/ReadHit", { events: { hit: Game.System.readEvent(Hit) } }, ({ events }) => {
  void events.hit.all()
})
const ReadScore = Game.Inspector("NetTypes/ReadScore", { resources: { score: Game.System.readResource(Score) } }, ({ resources }) => resources.score.get())
const ReadHitInspector = Game.Inspector("NetTypes/ReadHitInspector", { events: { hit: Game.System.readEvent(Hit) } }, ({ events }) => events.hit.all())

const simulate = Game.Schedule(Capture, Fail)
const render = Game.Schedule(Draw)
const badRender = Game.Schedule(ReadHitSystem)

const seats = Netcode.seats(InputSchema, { count: 2, idle: { dx: 0 } })
declare const theSeats: Netcode.Seats<Input>
const makeRuntime = (source: Netcode.Source<Input>) => {
  const made = Game.Runtime.make({
    services: Game.Runtime.services(Game.Runtime.service(Seats, source), Game.Runtime.service(Sound, { play: () => {} })),
    resources: { Inputs: [], Score: 0 }
  })
  if (!made.ok) throw new Error("the resources are valid")
  return made.value
}
const hostClock = HostClock.test()
declare const link: NetworkLink.NetworkLink
declare const theLinks: ReadonlyArray<MemoryNetworkLink.MemoryNetworkLink>
const options = { seats: theSeats, seat: 0, links: [link], hostClock, step, hidden: "none" as const }

type OwnedRuntime = ReturnType<typeof makeRuntime>
type OwnedServices = OwnedRuntime extends Runtime.Runtime<any, infer Services, any, any, any> ? Services : never
type OwnedResources = OwnedRuntime extends Runtime.Runtime<any, any, infer Resources, any, any> ? Resources : never
type OwnedMachines = OwnedRuntime extends Runtime.Runtime<any, any, any, any, infer Machines> ? Machines : never
type OwnedSession<TickError> = Netcode.Session<Input, TickError, typeof Game.schema, OwnedServices, OwnedResources, typeof Root, OwnedMachines>
type OwnedSyncTest<TickError> = Netcode.SyncTest<Input, TickError, typeof Game.schema, OwnedServices, OwnedResources, typeof Root, OwnedMachines>

describe("Netcode.seats", () => {
  it("infers the input type from the schema and exposes no shared source", () => {
    expect(seats).type.toBe<Result.Result<Netcode.Seats<Input>, Netcode.InvalidOptions>>()
    // @ts-expect-error Property 'source' does not exist on type 'Seats<Input>'
    void theSeats.source
  })

  it("rejects an idle input of another type", () => {
    // @ts-expect-error Type 'string' is not assignable to type 'number'
    Netcode.seats(InputSchema, { count: 2, idle: { dx: "left" } })
  })

  it("rejects a schema that transforms without an encode, like a constructed descriptor", () => {
    // @ts-expect-error give it a ~encode schema back to the saved form
    Netcode.seats(Transforming, { count: 2, idle: new Date(0) })
  })

  it("takes the input of a seat that left, of the schema's type, and carries it", () => {
    expect(Netcode.seats(InputSchema, { count: 4, idle: { dx: 0 }, left: { dx: -1 } })).type.toBe<Result.Result<Netcode.Seats<Input>, Netcode.InvalidOptions>>()
    expect(theSeats.left).type.toBe<Input>()
    // @ts-expect-error Type 'string' is not assignable to type 'number'
    Netcode.seats(InputSchema, { count: 4, idle: { dx: 0 }, left: { dx: "gone" } })
  })
})

describe("Netcode.rollback", () => {
  it("owns its runtime via a factory and returns a session without checkpoint/rewind/send/restore", () => {
    const made = Netcode.rollback(makeRuntime, { ...options, simulate })
    expect(made).type.toBe<Result.Result<OwnedSession<SystemFailure<"NetTypes/Fail", "Overflow">>, Netcode.InvalidOptions>>()
    if (!made.ok) return
    expect(made.value.inspect(ReadScore)).type.toBe<number>()
    expect(made.value.render(render)).type.toBe<Result.Result<void, never>>()
    // @ts-expect-error Property 'checkpoint' does not exist
    void made.value.checkpoint
    // @ts-expect-error Property 'rewind' does not exist
    void made.value.rewind
    // @ts-expect-error Property 'send' does not exist
    void made.value.send
    // @ts-expect-error Property 'restore' does not exist
    void made.value.restore
  })

  it("infers source in an inline runtime factory with no annotations", () => {
    const made = Netcode.rollback(
      (source) => {
        expect(source).type.toBe<Netcode.Source<Input>>()
        return makeRuntime(source)
      },
      { ...options, simulate }
    )
    expect(made).type.toBe<Result.Result<OwnedSession<SystemFailure<"NetTypes/Fail", "Overflow">>, Netcode.InvalidOptions>>()
  })

  it("accepts a makeRuntime factory returning Game.Runtime.make's Result directly without .value or throw", () => {
    const fromMake = Netcode.rollback(
      (source) => Game.Runtime.make({
        services: Game.Runtime.services(Game.Runtime.service(Seats, source), Game.Runtime.service(Sound, { play: () => {} })),
        resources: { Inputs: [], Score: 0 }
      }),
      { ...options, simulate }
    )
    if (fromMake.ok) {
      expect(fromMake.value).type.toBe<OwnedSession<SystemFailure<"NetTypes/Fail", "Overflow">>>()
    } else if (fromMake.error._tag === "RuntimeFailed") {
      expect(fromMake.error.error.resources.Score).type.toBe<Descriptor.SchemaIssues | undefined>()
    } else {
      expect(fromMake.error).type.toBe<Netcode.InvalidOptions>()
    }

    const fallible = Netcode.rollback(
      (source): Result.Result<OwnedRuntime, "InitFailed"> => {
        if (source) return Result.failure("InitFailed" as const)
        return Result.success(makeRuntime(source))
      },
      { ...options, simulate }
    )
    expect(fallible).type.toBe<Result.Result<OwnedSession<SystemFailure<"NetTypes/Fail", "Overflow">>, Netcode.InvalidOptions | Netcode.RuntimeFailed<"InitFailed">>>()
    if (!fallible.ok && fallible.error._tag === "RuntimeFailed") {
      expect(fallible.error.error).type.toBe<"InitFailed">()
    }
  })

  it("narrows what advance did, and why it failed", () => {
    const session = Netcode.rollback(makeRuntime, { ...options, simulate })
    if (!session.ok) return
    const advanced = session.value.advance({ dx: 1 })
    if (advanced.ok && advanced.value._tag === "Ran") expect(advanced.value.input).type.toBe<number | undefined>()
    if (!advanced.ok && advanced.error._tag === "TickFailed") expect(advanced.error.error.error).type.toBe<"Overflow">()
    if (!advanced.ok && advanced.error._tag === "InvalidLocalInput") expect(advanced.error.reason).type.toBe<string>()
    if (!advanced.ok && advanced.error._tag === "OptionsMismatch") {
      expect(advanced.error.option).type.toBe<Netcode.AgreedOption>()
      expect(advanced.error.seat).type.toBe<number>()
    }
    expect(session.value.advance).type.not.toBeCallableWith({ dx: "left" })
  })

  it("rejects a schedule that cannot be rewound", () => {
    // @ts-expect-error NetTypes/Remember keeps local state, which a rewind cannot put back
    Netcode.rollback(makeRuntime, { ...options, simulate: Game.Schedule(Capture, Remember) })
    // @ts-expect-error NetTypes/Sound is neither a snapshot() source, plain data, nor Checkpoint.rewindable
    Netcode.rollback(makeRuntime, { ...options, simulate: Game.Schedule(Capture, Noisy) })
  })

  it("rejects a schedule whose requirements the runtime does not provide", () => {
    const Missing = Descriptor.Service<{ readonly speed: number }>()("NetTypes/Missing")
    const Needs = Game.System("NetTypes/Needs", { services: { missing: Game.System.service(Missing) } }, () => {})
    // @ts-expect-error the runtime is missing service NetTypes/
    Netcode.rollback(makeRuntime, { ...options, simulate: Game.Schedule(Capture, Needs) })
  })

  it("rejects a runtime that cannot save", () => {
    const Loose = Descriptor.Resource<number>()("NetTypes/Loose")
    const Unsaved = Schema.bind(Schema.fragment({ resources: { Inputs, Loose } }), Root)
    const makeUnsaved = (source: Netcode.Source<Input>) =>
      Unsaved.Runtime.make({ services: Unsaved.Runtime.services(Unsaved.Runtime.service(Seats, source)), resources: { Inputs: [], Loose: 0 } }).value
    const capture = InputCapture.system(Unsaved, { name: "NetTypes/UnsavedCapture", source: Seats, resource: Inputs })
    // @ts-expect-error NetTypes/Loose needs a schema
    Netcode.rollback(makeUnsaved, { ...options, simulate: Unsaved.Schedule(capture) })
  })

  it("rejects host render schedules and inspectors that read world events", () => {
    const session = Netcode.rollback(makeRuntime, { ...options, simulate })
    if (!session.ok) return
    // @ts-expect-error NetTypes/ReadHit reads event NetTypes/Hit: under a netcode session
    session.value.render(badRender)
    // @ts-expect-error NetTypes/ReadHitInspector reads event NetTypes/Hit: under a netcode session
    session.value.inspect(ReadHitInspector)
  })
})

describe("session.events", () => {
  const session = Netcode.rollback(makeRuntime, { ...options, simulate })
  if (!session.ok) throw new Error("the options are valid")

  it("reads an event of the runtime's schema, with its value type and the tick", () => {
    const hits = session.value.events(Hit)
    expect(hits).type.toBe<Netcode.EventStreams<{ readonly seat: number; readonly at: { readonly x: number } }>>()
    expect(hits.confirmed()).type.toBe<ReadonlyArray<Runtime.EventRecord<{ readonly seat: number; readonly at: { readonly x: number } }>>>()
    expect(hits.predicted()).type.toBe<ReadonlyArray<Runtime.EventRecord<{ readonly seat: number; readonly at: { readonly x: number } }>>>()
    expect(hits.withdrawn()).type.toBe<ReadonlyArray<Netcode.Withdrawn>>()
    expect(hits.lost()).type.toBe<Netcode.EventsLost | undefined>()
    const lost = hits.lost()
    if (lost !== undefined) {
      expect(lost.reason).type.toBe<"unread" | "resync" | "save">()
      // @ts-expect-error and '"rollback"' have no overlap
      if (lost.reason === "rollback") throw new Error("not a reason")
    }
    for (const { tick, value } of hits.confirmed()) {
      expect(tick).type.toBe<number>()
      // @ts-expect-error Cannot assign to 'seat' because it is a read-only property
      value.seat = 1
    }
  })

  it("rejects an event outside the runtime's schema", () => {
    expect(session.value.events).type.toBeCallableWith(Hit)
    // @ts-expect-error Argument of type 'Descriptor<"event", "NetTypes/Elsewhere"
    session.value.events(Elsewhere)
  })
})

describe("Netcode.lockstep", () => {
  it("runs a schedule with local state: nothing is run again", () => {
    expect(Netcode.lockstep(makeRuntime, { ...options, simulate: Game.Schedule(Capture, Remember) })).type.toBe<Result.Result<OwnedSession<never>, Netcode.InvalidOptions>>()
  })

  it("takes no rollback options", () => {
    // @ts-expect-error 'maxRollback' does not exist
    Netcode.lockstep(makeRuntime, { ...options, simulate, maxRollback: 4 })
  })

  it("rejects a schedule whose requirements the runtime does not provide", () => {
    const Missing = Descriptor.Service<{ readonly speed: number }>()("NetTypes/LockstepMissing")
    const Needs = Game.System("NetTypes/LockstepNeeds", { services: { missing: Game.System.service(Missing) } }, () => {})
    // @ts-expect-error the runtime is missing service NetTypes/
    Netcode.lockstep(makeRuntime, { ...options, simulate: Game.Schedule(Capture, Needs) })
  })

  it("rejects a runtime that cannot save", () => {
    const Loose = Descriptor.Resource<number>()("NetTypes/LockstepLoose")
    const Unsaved = Schema.bind(Schema.fragment({ resources: { Inputs, Loose } }), Root)
    const makeUnsaved = (source: Netcode.Source<Input>) =>
      Unsaved.Runtime.make({ services: Unsaved.Runtime.services(Unsaved.Runtime.service(Seats, source)), resources: { Inputs: [], Loose: 0 } }).value
    const capture = InputCapture.system(Unsaved, { name: "NetTypes/LockstepUnsavedCapture", source: Seats, resource: Inputs })
    // @ts-expect-error NetTypes/LockstepLoose needs a schema
    Netcode.lockstep(makeUnsaved, { ...options, simulate: Unsaved.Schedule(capture) })
  })
})

describe("Netcode.syncTest", () => {
  const syncOptions = { seats: theSeats, rewind: 4 }

  it("returns a sync test of the seats' input and the schedule's failure", () => {
    expect(Netcode.syncTest(makeRuntime, { ...syncOptions, simulate })).type.toBe<Result.Result<OwnedSyncTest<SystemFailure<"NetTypes/Fail", "Overflow">>, Netcode.InvalidOptions>>()
  })

  it("narrows what advance ran, and why it failed", () => {
    const test = Netcode.syncTest(makeRuntime, { ...syncOptions, simulate })
    if (!test.ok) return
    const advanced = test.value.advance({ dx: 1 })
    if (advanced.ok) expect(advanced.value._tag).type.toBe<"Ran">()
    if (!advanced.ok) expect(advanced.error._tag).type.toBe<"RewindDiffers" | "CheckpointLost" | "TickFailed" | "SyncFailed" | "InvalidLocalInput">()
    if (!advanced.ok && advanced.error._tag === "RewindDiffers") {
      expect(advanced.error.tick).type.toBe<number>()
      expect(advanced.error.snapshots).type.toBe<{ readonly expected: Snapshot.WorldSnapshot; readonly actual: Snapshot.WorldSnapshot } | undefined>()
    }
    expect(test.value.status()).type.toBe<Netcode.SyncTestStatus>()
    expect(test.value.advance).type.not.toBeCallableWith({ dx: "left" })
  })

  it("rejects a schedule that cannot be rewound, with rollback's fix", () => {
    // @ts-expect-error NetTypes/Remember keeps local state, which a rewind cannot put back
    Netcode.syncTest(makeRuntime, { ...syncOptions, simulate: Game.Schedule(Capture, Remember) })
    // @ts-expect-error NetTypes/Sound is neither a snapshot() source, plain data, nor Checkpoint.rewindable
    Netcode.syncTest(makeRuntime, { ...syncOptions, simulate: Game.Schedule(Capture, Noisy) })
  })

  it("rejects a schedule whose requirements the runtime does not provide", () => {
    const Missing = Descriptor.Service<{ readonly speed: number }>()("NetTypes/SyncMissing")
    const Needs = Game.System("NetTypes/SyncNeeds", { services: { missing: Game.System.service(Missing) } }, () => {})
    // @ts-expect-error the runtime is missing service NetTypes/
    Netcode.syncTest(makeRuntime, { ...syncOptions, simulate: Game.Schedule(Capture, Needs) })
  })

  it("rejects a runtime that cannot save", () => {
    const Loose = Descriptor.Resource<number>()("NetTypes/SyncLoose")
    const Unsaved = Schema.bind(Schema.fragment({ resources: { Inputs, Loose } }), Root)
    const makeUnsaved = (source: Netcode.Source<Input>) =>
      Unsaved.Runtime.make({ services: Unsaved.Runtime.services(Unsaved.Runtime.service(Seats, source)), resources: { Inputs: [], Loose: 0 } }).value
    const capture = InputCapture.system(Unsaved, { name: "NetTypes/SyncUnsavedCapture", source: Seats, resource: Inputs })
    // @ts-expect-error NetTypes/SyncLoose needs a schema
    Netcode.syncTest(makeUnsaved, { ...syncOptions, simulate: Unsaved.Schedule(capture) })
  })

  it("takes no network options and needs a rewind depth", () => {
    // @ts-expect-error 'links' does not exist
    Netcode.syncTest(makeRuntime, { ...syncOptions, simulate, links: [link] })
    // @ts-expect-error Property 'rewind' is missing
    Netcode.syncTest(makeRuntime, { seats: theSeats, simulate })
  })
})

describe("NetworkLink", () => {
  it("is three methods any transport implements", () => {
    expect<NetworkLink.NetworkLink>().type.toBe<{
      readonly send: (message: string) => void
      readonly receive: () => ReadonlyArray<string>
      readonly status: () => NetworkLink.Status
    }>()
    expect(MemoryNetworkLink.make({ peers: 2, hostClock, seed: 1, latencyMS: 0 })).type.toBe<Result.Result<ReadonlyArray<MemoryNetworkLink.MemoryNetworkLink>, MemoryNetworkLink.InvalidOptions>>()
  })
})

describe("WebSocketNetworkLink and WebRtcNetworkLink", () => {
  it("take the platform's own socket and channel", () => {
    expect(WebSocketNetworkLink.make).type.toBeCallableWith(new WebSocket("wss://relay.example.com"))
    expect(WebRtcNetworkLink.make).type.toBeCallableWith(new RTCPeerConnection().createDataChannel("ritmo"))
    expect(WebSocketNetworkLink.make(new WebSocket("wss://relay.example.com"))).type.toBe<NetworkLink.NetworkLink>()
  })

  it("share one socket between a session and the game's own messages, rejecting reserved prefix literals", () => {
    const split = WebSocketNetworkLink.shared(new WebSocket("wss://relay.example.com"))
    expect(split).type.toBe<WebSocketNetworkLink.Shared>()
    expect(split.link).type.toBe<NetworkLink.NetworkLink>()
    expect(split.channel.send("{\"ready\":true}")).type.toBe<Result.Result<void, WebSocketNetworkLink.ReservedPrefix>>()
    // @ts-expect-error reserved for session framing
    split.channel.send("\u0001reserved")
    expect(WebSocketNetworkLink.shared).type.not.toBeCallableWith({ send: (_: string) => {} })
    expect(split.channel.send).type.not.toBeCallableWith({ ready: true })
  })

  it("tell a relay which texts are the session's", () => {
    expect(WebSocketNetworkLink.isSession("text")).type.toBe<boolean>()
    expect(WebSocketNetworkLink.isSession).type.not.toBeCallableWith(new Uint8Array(1))
  })

  it("reject what is not a socket", () => {
    expect(WebSocketNetworkLink.make).type.not.toBeCallableWith({ send: (_: string) => {} })
    expect(WebRtcNetworkLink.make).type.not.toBeCallableWith(new WebSocket("wss://relay.example.com"))
  })
})

describe("session.update", () => {
  it("is a FixedLoop update, inline, whose loop fails only when the session ended or local input failed", () => {
    const session = Netcode.rollback(makeRuntime, { ...options, simulate })
    if (!session.ok) return
    FixedLoop.start({
      source: FixedLoop.source(() => ({ stop() {} })), step, maxFrameSeconds: 0.25, maxStepsPerFrame: 5,
      rate: session.value.rate,
      update: session.value.update({
        input: () => ({ dx: 0 }),
        onHalted: (error) => {
          expect(error).type.toBe<Netcode.Halted<SystemFailure<"NetTypes/Fail", "Overflow">>>()
        }
      }),
      render: () => {},
      onFailure: (failure) => {
        expect(failure).type.toBe<FixedLoop.Failure<Netcode.Ended | Netcode.InvalidLocalInput>>()
      }
    })
    expect(session.value.update).type.not.toBeCallableWith({ input: () => ({ dx: "left" }), onHalted: () => {} })
  })

  it("needs the loop's step, to send once per frame, when called from the game's own update", () => {
    const session = Netcode.rollback(makeRuntime, { ...options, simulate })
    if (!session.ok) return
    const tick = session.value.update({ input: () => ({ dx: 0 }), onHalted: () => {} })
    FixedLoop.start({
      source: FixedLoop.source(() => ({ stop() {} })), step, maxFrameSeconds: 0.25, maxStepsPerFrame: 5,
      update: (seconds, at) => tick(seconds, at),
      render: () => {},
      onFailure: () => {}
    })
    // @ts-expect-error Expected 2 arguments, but got 0
    tick()
  })

  it("narrows a halt from an end or invalid input", () => {
    const error = {} as Netcode.SessionError<"Overflow">
    if (Netcode.isHalted(error)) expect(error).type.toBe<Netcode.Halted<"Overflow">>()
    else expect(error).type.toBe<Netcode.Ended | Netcode.InvalidLocalInput>()
  })
})

describe("hidden", () => {
  const visibility = MemoryVisibility.make()

  it("takes a visibility, a bound, and a policy, or 'none', in both sessions", () => {
    expect(Netcode.rollback(makeRuntime, { ...options, simulate, hidden: { visibility, afterMS: 10_000, policy: "resync-on-return" } })).type.toBe<Result.Result<OwnedSession<SystemFailure<"NetTypes/Fail", "Overflow">>, Netcode.InvalidOptions>>()
    expect(Netcode.lockstep(makeRuntime, { ...options, simulate, hidden: { visibility, afterMS: 10_000, policy: "stall" } })).type.toBe<Result.Result<OwnedSession<SystemFailure<"NetTypes/Fail", "Overflow">>, Netcode.InvalidOptions>>()
    expect<Netcode.HiddenPolicy>().type.toBe<"stall" | "resync-on-return">()
  })

  it("requires an explicit hidden choice, naming hidden even with an inline Result-returning runtime factory", () => {
    // The first line of the error prints the expected `hidden` as the fix.
    // @ts-expect-error readonly hidden?: "hidden is required: pass { visibility: BrowserVisibility.make(document), afterMS, policy } in browsers
    Netcode.rollback(makeRuntime, { seats: theSeats, seat: 0, links: [link], hostClock, step, simulate })
    expect(Netcode.rollback(makeRuntime, { seats: theSeats, seat: 0, links: [link], hostClock, step, simulate, hidden: "none" }).ok).type.toBe<boolean>()
    Netcode.rollback(
      (source) => Game.Runtime.make({
        services: Game.Runtime.services(Game.Runtime.service(Seats, source), Game.Runtime.service(Sound, { play: () => {} })),
        resources: { Inputs: [], Score: 0 }
      }),
      // @ts-expect-error hidden is required
      { seats: theSeats, seat: 0, links: [link], hostClock, step, simulate }
    )
    Netcode.lockstep(
      (source) => Game.Runtime.make({
        services: Game.Runtime.services(Game.Runtime.service(Seats, source), Game.Runtime.service(Sound, { play: () => {} })),
        resources: { Inputs: [], Score: 0 }
      }),
      // @ts-expect-error hidden is required
      { seats: theSeats, seat: 0, links: [link], hostClock, step, simulate }
    )
  })

  it("rejects a policy it does not know", () => {
    // @ts-expect-error Type '"drop"' is not assignable to type 'HiddenPolicy'
    Netcode.rollback(makeRuntime, { ...options, simulate, hidden: { visibility, afterMS: 10_000, policy: "drop" } })
  })

  it("rejects hidden without a visibility", () => {
    // @ts-expect-error Property 'visibility' is missing
    Netcode.rollback(makeRuntime, { ...options, simulate, hidden: { afterMS: 10_000, policy: "stall" } })
  })

  it("reports each seat's page in status", () => {
    const session = Netcode.rollback(makeRuntime, { ...options, simulate })
    if (!session.ok) return
    expect(session.value.status().hidden).type.toBe<ReadonlyArray<boolean>>()
  })
})

describe("Visibility", () => {
  it("is two methods any platform implements, and the browser's document is one", () => {
    expect<Visibility.Visibility>().type.toBe<{
      readonly hidden: () => boolean
      readonly subscribe: (listener: (hidden: boolean) => void) => () => void
    }>()
    expect(BrowserVisibility.make(document)).type.toBeAssignableTo<Visibility.Visibility>()
    expect(MemoryVisibility.make()).type.toBe<MemoryVisibility.MemoryVisibility>()
    expect(MemoryVisibility.make()).type.toBeAssignableTo<Visibility.Visibility>()
  })
})

describe("adaptiveDelay", () => {
  it("takes bounds in place of inputDelay, on both sessions", () => {
    expect(Netcode.rollback(makeRuntime, { ...options, simulate, adaptiveDelay: { min: 1, max: 4 } })).type.toBe<Result.Result<OwnedSession<SystemFailure<"NetTypes/Fail", "Overflow">>, Netcode.InvalidOptions>>()
    expect(Netcode.lockstep(makeRuntime, { ...options, simulate, adaptiveDelay: { min: 1, max: 4 } })).type.toBe<Result.Result<OwnedSession<SystemFailure<"NetTypes/Fail", "Overflow">>, Netcode.InvalidOptions>>()
    expect(Netcode.rollback(makeRuntime, { ...options, simulate, inputDelay: 3 })).type.toBe<Result.Result<OwnedSession<SystemFailure<"NetTypes/Fail", "Overflow">>, Netcode.InvalidOptions>>()
  })

  it("reports the delay in use and how often it moved", () => {
    expect<Netcode.Status["inputDelay"]>().type.toBe<number>()
    expect<Netcode.Status["delayChanges"]>().type.toBe<number>()
  })

  it("rejects inputDelay and adaptiveDelay together", () => {
    // @ts-expect-error give inputDelay or adaptiveDelay, not both
    Netcode.rollback(makeRuntime, { ...options, simulate, inputDelay: 2, adaptiveDelay: { min: 1, max: 4 } })
    // @ts-expect-error give inputDelay or adaptiveDelay, not both
    Netcode.lockstep(makeRuntime, { ...options, simulate, inputDelay: 2, adaptiveDelay: { min: 1, max: 4 } })
  })

  it("needs both bounds", () => {
    // @ts-expect-error Property 'max' is missing
    Netcode.rollback(makeRuntime, { ...options, simulate, adaptiveDelay: { min: 1 } })
  })
})

describe("MemoryNetworkLink.setLatency", () => {
  it("changes a link's latency, and can fail", () => {
    expect<MemoryNetworkLink.MemoryNetworkLink["setLatency"]>().type.toBe<(latencyMS: number) => Result.Result<void, MemoryNetworkLink.InvalidOptions>>()
    expect(theLinks[0]!.setLatency(80)).type.toBe<Result.Result<void, MemoryNetworkLink.InvalidOptions>>()
  })
})

describe("status().waiting", () => {
  it("names the seat and tick a stall waits for, and for how long, or nothing", () => {
    const session = Netcode.lockstep(makeRuntime, { ...options, simulate })
    if (!session.ok) return
    const waiting = session.value.status().waiting
    expect(waiting).type.toBe<{ readonly seat: number; readonly tick: number; readonly forMS: number } | undefined>()
    // @ts-expect-error 'waiting' is possibly 'undefined'
    waiting.seat.toFixed()
  })
})

describe("status().sent", () => {
  it("counts the messages and bytes handed to the links", () => {
    const session = Netcode.rollback(makeRuntime, { ...options, simulate })
    if (!session.ok) return
    expect(session.value.status().sent).type.toBe<{ readonly messages: number; readonly bytes: number }>()
  })
})

describe("a seat that leaves", () => {
  it("is dropped by its number, returning Result and rejecting invalid literal seats", () => {
    const session = Netcode.rollback(makeRuntime, { ...options, simulate })
    if (!session.ok) return
    expect(session.value.drop(1)).type.toBe<Result.Result<void, Netcode.InvalidSeat>>()
    // @ts-expect-error seat must be a whole number 0 or more
    session.value.drop(-1)
    // @ts-expect-error seat must be a whole number 0 or more
    session.value.drop(0.5)
    expect(session.value.drop).type.not.toBeCallableWith()
    expect(session.value.drop).type.not.toBeCallableWith("1")
  })

  it("leaves on purpose, with nothing to pass and nothing back, in both sessions", () => {
    const rolling = Netcode.rollback(makeRuntime, { ...options, simulate })
    const stepping = Netcode.lockstep(makeRuntime, { ...options, simulate })
    if (!rolling.ok || !stepping.ok) return
    expect(rolling.value.leave()).type.toBe<void>()
    expect(stepping.value.leave).type.toBe<() => void>()
    expect(rolling.value.leave).type.not.toBeCallableWith(1)
  })

  it("is named in status().left with why and when, or not at all", () => {
    const session = Netcode.lockstep(makeRuntime, { ...options, simulate })
    if (!session.ok) return
    const left = session.value.status().left
    expect(left).type.toBe<ReadonlyArray<Netcode.Left | undefined>>()
    expect<Netcode.Left>().type.toBe<{ readonly reason: Netcode.LeftReason; readonly lastInput: number; readonly tick: number }>()
    expect<Netcode.LeftReason>().type.toBe<"timeout" | "closed" | "dropped" | "restarted" | "left">()
    // @ts-expect-error Object is possibly 'undefined'
    left[1].tick.toFixed()
  })
})

describe("Disconnected", () => {
  it("says who is out of the match, which seat, and why", () => {
    expect<Netcode.Disconnected["who"]>().type.toBe<"self" | "others">()
    expect<Netcode.Disconnected["reason"]>().type.toBe<Netcode.LeftReason>()
    expect<Netcode.Disconnected["seat"]>().type.toBe<number>()
    const onFailure = (ended: Netcode.Ended): void => {
      // @ts-expect-error and '"rejoined"' have no overlap
      if (ended._tag === "Disconnected" && ended.reason === "rejoined") throw new Error("not a reason")
    }
    expect(onFailure).type.toBe<(ended: Netcode.Ended) => void>()
  })
})
