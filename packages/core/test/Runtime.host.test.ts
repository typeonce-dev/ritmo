import { describe, expect, it } from "vitest"
import { Descriptor, Entity, HostClock, Result, Schema } from "@typeonce/ritmo"
import * as Codecs from "./codecs.ts"
import * as Runtime from "@typeonce/ritmo/Runtime"
import { worldOf } from "./saved.ts"

const hostClock = HostClock.test()

const Ping = Descriptor.Event<number>()("Host/Ping")
const Ready = Descriptor.TransientResource<boolean>()("Host/Ready")
const Count = Descriptor.ConstructedResource(Codecs.number)("Host/Count")
const Root = Schema.defineRoot("Host")
const Game = Schema.bind(Schema.fragment({ events: { Ping }, resources: { Ready, Count } }), Root)
const Flow = Game.StateMachine("Host/Flow", { Playing: {}, Menu: {} })
const ready = Game.Condition.check("Host/Ready", { resources: { ready: Game.System.readResource(Ready) } }, ({ resources }) => resources.ready.get())
const playing = Game.Condition.inState(Flow, "Playing")
const notReady = Game.Condition.not(ready)
const make = () => {
  const made = Game.Runtime.make({
    services: Game.Runtime.services(),
    resources: { Ready: true, Count: 0 },
    machines: Game.Runtime.machines(Game.Runtime.machine(Flow, { _tag: "Playing" })),
    debug: { hostClock }
  })
  if (!made.ok) throw new Error("invalid fixture")
  return made.value
}
const setReady = (value: boolean) => Game.System(`Host/Ready/${value}`, { resources: { ready: Game.System.writeResource(Ready) } }, ({ resources }) => { resources.ready.set(value) })
const setFlow = (value: "Playing" | "Menu") => Game.System(`Host/Flow/${value}`, { nextMachines: { flow: Game.System.nextState(Flow) } }, ({ nextMachines }) => { nextMachines.flow.set({ _tag: value }) })
const read = (name: string, log: Array<ReadonlyArray<number>>) => Game.System(name, { events: { ping: Game.System.readEvent(Ping) } }, ({ events }) => { log.push(events.ping.all()) })

describe("host events and pause gates", () => {
  it.each(["when-outside", "pause-outside"])("holds a pause backlog and discards it across a mode change: %s", (order) => {
    const runtime = make()
    const seen: Array<ReadonlyArray<number>> = []
    const reader = read("Host/Read", seen)
    const gated = order === "when-outside"
      ? Game.Schedule.when([playing], Game.Schedule.pauseWhile([notReady], reader))
      : Game.Schedule.pauseWhile([notReady], Game.Schedule.when([playing], reader))
    runtime.tick(gated)
    runtime.tick(Game.Schedule(setReady(false)))
    runtime.send(Ping, 1)
    for (let index = 0; index < 4; index++) runtime.tick(gated)
    runtime.tick(Game.Schedule(setReady(true), gated))
    expect(seen).toEqual([[], [1]])
    runtime.tick(Game.Schedule(setReady(false)))
    runtime.send(Ping, 2)
    runtime.tick(gated)
    runtime.tick(Game.Schedule(setFlow("Menu"), Game.Schedule.applyStateTransitions(), gated))
    runtime.tick(Game.Schedule(setFlow("Playing"), Game.Schedule.applyStateTransitions(), setReady(true), gated))
    expect(seen).toEqual([[], [1], []])
  })

  it("pauses while any of its pauseWhile conditions holds, holding the events published meanwhile", () => {
    const runtime = make()
    const seen: Array<ReadonlyArray<number>> = []
    const reader = Game.System("Host/PausedWhileEither", {
      events: { ping: Game.System.readEvent(Ping) },
      pauseWhile: [notReady, Game.Condition.inState(Flow, "Menu")]
    }, ({ events }) => { seen.push(events.ping.all()) })
    const update = Game.Schedule(reader)
    runtime.tick(update)
    runtime.tick(Game.Schedule(setReady(false)))
    runtime.send(Ping, 1)
    runtime.tick(update)
    runtime.tick(Game.Schedule(setReady(true), setFlow("Menu"), Game.Schedule.applyStateTransitions(), reader))
    runtime.send(Ping, 2)
    runtime.tick(Game.Schedule(setFlow("Playing"), Game.Schedule.applyStateTransitions(), reader))
    expect(seen).toEqual([[], [1, 2]])
  })

  it("discards events even when the first run is skipped", () => {
    const runtime = make()
    const seen: Array<ReadonlyArray<number>> = []
    const gated = Game.Schedule.when([ready], read("Host/InitiallySkipped", seen))
    runtime.send(Ping, 3)
    runtime.tick(Game.Schedule(setReady(false), gated))
    runtime.tick(Game.Schedule(setReady(true), gated))
    expect(seen).toEqual([[]])
  })

  it("registers a reader during its first pause and traces held skips", () => {
    const runtime = make()
    const seen: Array<ReadonlyArray<number>> = []
    const traces: Array<boolean> = []
    runtime.debug.observe((event) => { if (event.type === "system.skipped") traces.push(event.held) })
    const gated = Game.Schedule.pauseWhile([notReady], read("Host/InitiallyPaused", seen))
    runtime.tick(Game.Schedule(setReady(false), gated))
    runtime.send(Ping, 4)
    for (let index = 0; index < 4; index++) runtime.tick(gated)
    runtime.tick(Game.Schedule(setReady(true), gated))
    expect(seen).toEqual([[4]])
    expect(traces).toEqual([true, true, true, true, true])
  })

  it("reports capacity loss after a long pause", () => {
    const runtime = make()
    const seen: Array<{ count: number; lagged: boolean }> = []
    const reader = Game.System("Host/Lagged", { events: { ping: Game.System.readEvent(Ping) } }, ({ events }) => { seen.push({ count: events.ping.all().length, lagged: events.ping.lagged() }) })
    const gated = Game.Schedule.pauseWhile([notReady], reader)
    runtime.tick(Game.Schedule(setReady(false), gated))
    for (let value = 0; value <= Runtime.streamCapacity; value++) runtime.send(Ping, value)
    runtime.tick(Game.Schedule(setReady(true), gated))
    runtime.tick(gated)
    expect(seen).toEqual([{ count: Runtime.streamCapacity, lagged: true }, { count: 0, lagged: false }])
  })

  it("delivers a host event once to fixed and render readers at different rates", () => {
    const runtime = make()
    const fixedLog: Array<ReadonlyArray<number>> = []
    const renderLog: Array<ReadonlyArray<number>> = []
    const fixed = Game.Schedule(read("Host/Fixed", fixedLog))
    const render = Game.Schedule(read("Host/Render", renderLog))
    runtime.tick(fixed, render)
    runtime.send(Ping, 5)
    for (let index = 0; index < 4; index++) runtime.tick(render)
    runtime.tick(fixed)
    runtime.tick(fixed)
    expect(fixedLog).toEqual([[], [5], []])
    expect(renderLog).toEqual([[], [5], [], [], []])
  })

  it("keeps a host event for a reader that first runs after other schedules ticked", () => {
    const runtime = make()
    const seen: Array<{ values: ReadonlyArray<number>; lagged: boolean }> = []
    const reader = Game.System("Host/FirstRunLate", { events: { ping: Game.System.readEvent(Ping) } }, ({ events }) => {
      seen.push({ values: events.ping.all(), lagged: events.ping.lagged() })
    })
    runtime.send(Ping, 6)
    for (let index = 0; index < 4; index++) runtime.tick(Game.Schedule())
    runtime.tick(Game.Schedule(reader))
    runtime.tick(Game.Schedule(reader))
    expect(seen).toEqual([{ values: [6], lagged: false }, { values: [], lagged: false }])
  })

  it("drops a host event, once its first reader has read it, for a reader that runs later", () => {
    const runtime = make()
    const firstLog: Array<ReadonlyArray<number>> = []
    const laterLog: Array<ReadonlyArray<number>> = []
    runtime.send(Ping, 7)
    runtime.tick(Game.Schedule(read("Host/First", firstLog)))
    for (let index = 0; index < 3; index++) runtime.tick(Game.Schedule())
    runtime.tick(Game.Schedule(read("Host/Later", laterLog)))
    expect(firstLog).toEqual([[7]])
    expect(laterLog).toEqual([[]])
  })

  it("caps host events waiting for a first reader at the stream capacity", () => {
    const runtime = make()
    const seen: Array<{ count: number; first: number | undefined }> = []
    const reader = Game.System("Host/FirstRunCapped", { events: { ping: Game.System.readEvent(Ping) } }, ({ events }) => {
      const values = events.ping.all()
      seen.push({ count: values.length, first: values[0] })
    })
    for (let value = 0; value <= Runtime.streamCapacity; value++) runtime.send(Ping, value)
    runtime.tick(Game.Schedule())
    runtime.tick(Game.Schedule(reader))
    expect(seen).toEqual([{ count: Runtime.streamCapacity, first: 1 }])
  })

  it("rejects unknown descriptors and sends from inside a tick, including trace callbacks", () => {
    const runtime = make()
    const Unknown = Descriptor.Event<number>()("Host/Unknown")
    const erasedSend = runtime.send as (event: typeof Unknown, value: number) => void
    expect(() => erasedSend(Unknown, 1)).toThrow("not an event")
    const sendInside = Game.System("Host/SendInside", {}, () => runtime.send(Ping, 1))
    expect(() => runtime.tick(Game.Schedule(sendInside))).toThrow("while a schedule is running")
    const stop = runtime.debug.observe((event) => { if (event.type === "frame") runtime.send(Ping, 2) })
    expect(() => runtime.tick(Game.Schedule())).toThrow("while a schedule is running")
    stop()
    expect(() => runtime.send(Ping, 3)).not.toThrow()
  })

  it("rejects snapshot and restore from inside a tick, including trace callbacks", () => {
    const runtime = make()
    const saved = worldOf(runtime.snapshot())
    const snapshotInside = Game.System("Host/SnapshotInside", {}, () => { runtime.snapshot() })
    const restoreInside = Game.System("Host/RestoreInside", {}, () => { runtime.restore(saved) })
    expect(() => runtime.tick(Game.Schedule(snapshotInside))).toThrow("runtime.snapshot was called while a schedule is running")
    expect(() => runtime.tick(Game.Schedule(restoreInside))).toThrow("runtime.restore was called while a schedule is running")
    expect(() => runtime.tryTick(Game.Schedule(restoreInside))).toThrow("runtime.restore was called while a schedule is running")
    const sendInside = Game.System("Host/SendInsideTry", {}, () => runtime.send(Ping, 1))
    expect(() => runtime.tryTick(Game.Schedule(sendInside))).toThrow("while a schedule is running")
    const stop = runtime.debug.observe((event) => { if (event.type === "frame") runtime.restore(saved) })
    expect(() => runtime.tick(Game.Schedule())).toThrow("while a schedule is running")
    stop()
    expect(runtime.restore(saved)).toEqual({ ok: true, value: undefined })
  })

  it("rejects a tick or tryTick inside a running tick or tryTick, and rolls the outer failure back", () => {
    const Gold = Descriptor.ConstructedResource(Codecs.number)("Host/Gold")
    const Nested = Schema.bind(Schema.fragment({ resources: { Gold, Count } }), Root)
    const made = Nested.Runtime.make({ services: Nested.Runtime.services(), resources: { Gold: 0, Count: 0 } })
    if (!made.ok) throw new Error("invalid fixture")
    const runtime = made.value
    const Bump = Nested.System("Host/Bump", { resources: { count: Nested.System.writeResource(Count) } }, ({ resources }) => {
      resources.count.update((count) => count + 1)
    })
    const inner = Nested.Schedule(Bump)
    const nested: Array<string> = []
    const enter = (entry: "tick" | "tryTick") => {
      try {
        if (entry === "tick") runtime.tick(inner)
        else runtime.tryTick(inner)
        nested.push("ran")
      } catch (error) {
        nested.push(String(error))
      }
    }
    // The nested run used to commit its own system and clear the outer one's rollback journal.
    const Spend = (entry: "tick" | "tryTick") => Nested.System(`Host/Spend/${entry}`, { resources: { gold: Nested.System.writeResource(Gold) } }, ({ resources }) => {
      resources.gold.set(1)
      enter(entry)
      return Result.failure("outer fails after nesting" as const)
    })
    for (const outer of ["tick", "tryTick"] as const) {
      for (const entry of ["tick", "tryTick"] as const) {
        const result = outer === "tick" ? runtime.tick(Nested.Schedule(Spend(entry))) : runtime.tryTick(Nested.Schedule(Spend(entry)))
        expect(result.ok).toBe(false)
      }
    }
    expect(nested).toEqual([
      "Error: runtime.tick cannot run inside another tick",
      "Error: runtime.tryTick cannot run inside another tick",
      "Error: runtime.tick cannot run inside another tick",
      "Error: runtime.tryTick cannot run inside another tick"
    ])
    const State = Nested.Inspector("Host/NestedState", {
      resources: { gold: Nested.System.readResource(Gold), count: Nested.System.readResource(Count) }
    }, ({ resources }) => ({ gold: resources.gold.get(), count: resources.count.get() }))
    expect(runtime.inspect(State)).toEqual({ gold: 0, count: 0 })
  })

  it("preserves unread host sends through restore without replaying already consumed sends or simulation events", () => {
    const runtime = make()
    const fastLog: Array<ReadonlyArray<number>> = []
    const slowLog: Array<ReadonlyArray<number>> = []
    const fast = Game.Schedule(read("Host/Fast", fastLog))
    const slow = Game.Schedule(read("Host/Slow", slowLog))
    const emitter = Game.System("Host/Emit", { events: { ping: Game.System.writeEvent(Ping) } }, ({ events }) => events.ping.emit(8))
    runtime.tick(fast, slow)
    runtime.send(Ping, 6)
    runtime.tick(fast)
    runtime.tick(Game.Schedule(emitter))
    const saved = worldOf(runtime.snapshot())
    expect(runtime.restore(saved).ok).toBe(true)
    runtime.tick(fast, slow)
    runtime.tick(fast, slow)
    expect(fastLog).toEqual([[], [6], [], []])
    expect(slowLog).toEqual([[], [6], []])
  })

  it("reports external event producers to the debug lints", () => {
    const runtime = make()
    const reader = read("Host/ReadLint", [])
    const emitter = Game.System("Host/WriteLint", { events: { ping: Game.System.writeEvent(Ping) } }, ({ events }) => events.ping.emit(1))
    runtime.debug.nameSchedules({ update: Game.Schedule(reader, emitter) })
    expect(runtime.debug.describe().lints.some((lint) => lint.code === "read-before-write")).toBe(true)
    runtime.send(Ping, 9)
    const described = runtime.debug.describe()
    expect(described.access.events[0]?.writers).toContain("runtime.send")
    expect(described.lints.some((lint) => lint.code === "read-before-write" || lint.code === "event-never-written")).toBe(false)
  })
})

describe("system local state", () => {
  it("keeps separate definitions independent even when their names match", () => {
    const seen: Array<number> = []
    const define = () => Game.System("Host/SameName", { local: () => ({ runs: 0 }) }, ({ local }) => { seen.push(++local.runs) })
    const first = define()
    const second = define()
    const runtime = make()
    runtime.tick(Game.Schedule(first))
    runtime.tick(Game.Schedule(second))
    runtime.tick(Game.Schedule(first))
    runtime.tick(Game.Schedule(second))
    expect(seen).toEqual([1, 1, 2, 2])
  })

  it("initializes on first encounter even while paused, and preserves state across gate changes", () => {
    let factories = 0
    const seen: Array<number> = []
    const system = Game.System("Host/GatedLocal", { local: () => { factories++; return { runs: 0 } } }, ({ local }) => { seen.push(++local.runs) })
    const runtime = make()
    const gated = Game.Schedule.when([playing], Game.Schedule.pauseWhile([notReady], system))
    runtime.tick(Game.Schedule(setReady(false), gated))
    expect(factories).toBe(1)
    expect(seen).toEqual([])
    runtime.tick(Game.Schedule(setReady(true), gated))
    runtime.tick(Game.Schedule(setFlow("Menu"), Game.Schedule.applyStateTransitions(), gated))
    runtime.tick(Game.Schedule(setFlow("Playing"), Game.Schedule.applyStateTransitions(), gated))
    expect(factories).toBe(1)
    expect(seen).toEqual([1, 2])
  })

  it("retries initialization after a factory throws without installing a partial slot", () => {
    let factories = 0
    const seen: Array<number> = []
    const system = Game.System("Host/RetryFactory", { local: () => {
      if (++factories === 1) throw new Error("initialization failed")
      return { runs: 0 }
    } }, ({ local }) => { seen.push(++local.runs) })
    const runtime = make()
    expect(() => runtime.tick(Game.Schedule(system))).toThrow("initialization failed")
    runtime.tick(Game.Schedule(system))
    runtime.tick(Game.Schedule(system))
    expect(factories).toBe(2)
    expect(seen).toEqual([1, 2])
  })

  it("is per runtime, shared by gated copies, and excluded from rollback and snapshots", () => {
    let factories = 0
    const seen: Array<number> = []
    const system = Game.System("Host/Local", {
      local: () => { factories++; return { runs: 0 } },
      resources: { count: Game.System.writeResource(Count) }
    }, ({ local, resources }) => {
      seen.push(++local.runs)
      resources.count.set(99)
      return Result.failure("retry" as const)
    })
    const first = make()
    const second = make()
    first.tick(Game.Schedule(system))
    first.tick(Game.Schedule.when([ready], Game.Schedule.pauseWhile([Game.Condition.not(playing)], system)))
    second.tick(Game.Schedule(system))
    expect(seen).toEqual([1, 2, 1])
    expect(factories).toBe(2)
    expect(worldOf(first.snapshot()).resources).toEqual({ "Host/Count": 0 })
    first.debug.nameSchedules({ update: Game.Schedule(system) })
    expect(first.debug.describe().systems[0]?.local).toBe(true)
    expect(first.restore(null).ok).toBe(false)
    expect(factories).toBe(2)
    expect(first.restore(worldOf(first.snapshot())).ok).toBe(true)
    first.tick(Game.Schedule(system))
    expect(seen).toEqual([1, 2, 1, 1])
    expect(factories).toBe(3)
  })

  it("leaves the world untouched if a local factory throws during restore", () => {
    const runtime = make()
    let fail = false
    const system = Game.System("Host/ThrowingFactory", { local: () => { if (fail) throw new Error("factory failed"); return {} } }, () => {})
    runtime.tick(Game.Schedule(system))
    const saved = worldOf(runtime.snapshot())
    fail = true
    expect(() => runtime.restore({ ...saved, resources: { "Host/Count": 100 } })).toThrow("factory failed")
    expect(worldOf(runtime.snapshot())).toEqual(saved)
  })

  it("keeps every existing local if a later factory throws during restore", () => {
    let fail = false
    const seen: Array<{ runs: number }> = []
    const first = Game.System("Host/FirstLocal", { local: () => ({ runs: 0 }) }, ({ local }) => { local.runs++; seen.push(local) })
    const second = Game.System("Host/SecondLocal", { local: () => {
      if (fail) throw new Error("second factory failed")
      return { runs: 0 }
    } }, ({ local }) => { local.runs++; seen.push(local) })
    const runtime = make()
    const schedule = Game.Schedule(first, second)
    runtime.tick(schedule)
    const saved = worldOf(runtime.snapshot())
    fail = true
    expect(() => runtime.restore(saved)).toThrow("second factory failed")
    expect(worldOf(runtime.snapshot())).toEqual(saved)
    runtime.tick(schedule)
    expect(seen[2]).toBe(seen[0])
    expect(seen[3]).toBe(seen[1])
    expect(seen.map((local) => local.runs)).toEqual([2, 2, 2, 2])
    fail = false
    expect(runtime.restore(saved).ok).toBe(true)
    runtime.tick(schedule)
    expect(seen[4]).not.toBe(seen[0])
    expect(seen[5]).not.toBe(seen[1])
    expect(seen.slice(4).map((local) => local.runs)).toEqual([1, 1])
  })
})

describe("numeric handles", () => {
  it("brands without allocating and compares by entity identity in sets", () => {
    // A number from a save or a message: the guard makes it a handle, the game names its id.
    const raw: unknown = JSON.parse("7")
    if (!Entity.isHandle(Root)(raw)) throw new Error("not a handle")
    const id = Game.Entity.id(raw)
    const first = Entity.handle(id)
    const second = Entity.handle(id)
    expect(first).toBe(id)
    expect(second).toBe(first)
    expect(new Set([first, second]).size).toBe(1)
    expect(JSON.stringify(first)).toBe("7")
  })
})
