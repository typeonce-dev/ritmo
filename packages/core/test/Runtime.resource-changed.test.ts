import { describe, expect, it } from "vitest"
import { Condition, Debug, Descriptor, HostClock, Machine, Result, Schema, Snapshot } from "@typeonce/ritmo"
import * as Codecs from "./codecs.ts"
import * as Runtime from "@typeonce/ritmo/internal/modules/Runtime"
import { worldOf } from "./saved.ts"

const hostClock = HostClock.test()

const Score = Descriptor.ConstructedResource(Codecs.number)("Changed/Score")
const Hud = Descriptor.ConstructedResource(Codecs.struct({ label: Codecs.string, tags: Codecs.array(Codecs.string) }))("Changed/Hud")
const Open = Descriptor.ConstructedResource(Codecs.boolean)("Changed/Open")

const Root = Schema.defineRoot("Changed")
const Game = Schema.bind(Schema.fragment({ resources: { Score, Hud, Open } }), Root)

const unwrap = <A>(made: { readonly ok: true; readonly value: A } | { readonly ok: false }): A => {
  if (!made.ok) throw new Error("invalid fixture")
  return made.value
}

const makeRuntime = () => unwrap(
  Game.Runtime.make({
    services: Runtime.services(),
    resources: { Score: 0, Hud: { label: "a", tags: ["x"] }, Open: true },
    debug: Debug.enable({ hostClock })
  }))

/** A writer whose next value is set by the test. */
const writer = () => {
  const state = { score: 0, hud: { label: "a", tags: ["x"] } as { readonly label: string; readonly tags: ReadonlyArray<string> }, fail: false }
  const system = Game.System("Changed/Write", {
    resources: { score: Game.System.writeResource(Score), hud: Game.System.writeResource(Hud) }
  }, ({ resources }) => {
    resources.score.set(state.score)
    resources.hud.set(state.hud)
    return state.fail ? Result.failure("boom") : Result.success(undefined)
  })
  return { state, system }
}

const reader = (name: string) => {
  const seen: Array<readonly [boolean, boolean]> = []
  const system = Game.System(`Changed/${name}`, {
    resources: { score: Game.System.changedResource(Score), hud: Game.System.changedResource(Hud) }
  }, ({ resources }) => {
    seen.push([resources.score.changed(), resources.hud.changed()])
  })
  return { seen, system }
}

describe("Game.System.changedResource", () => {
  it("reports true on the first run, then only for writes that leave a different value", () => {
    const w = writer()
    const r = reader("Reader")
    const runtime = makeRuntime()
    const schedule = Game.Schedule(w.system, r.system)

    runtime.tick(schedule) // first run, and writes equal the initial values
    w.state.score = 1
    runtime.tick(schedule) // score changed
    runtime.tick(schedule) // same values rewritten
    w.state.hud = { label: "a", tags: ["x"] }
    runtime.tick(schedule) // fresh but structurally equal object
    w.state.hud = { label: "a", tags: ["y"] }
    runtime.tick(schedule) // nested change

    expect(r.seen).toEqual([[true, true], [true, false], [false, false], [false, false], [false, true]])
  })

  it("keeps one cursor per reader", () => {
    const w = writer()
    const early = reader("Early")
    const late = reader("Late")
    const runtime = makeRuntime()

    runtime.tick(Game.Schedule(early.system, w.system, late.system))
    w.state.score = 5
    // Early runs before the write in this tick and sees it next tick; Late sees it now.
    runtime.tick(Game.Schedule(early.system, w.system, late.system))
    runtime.tick(Game.Schedule(early.system, w.system, late.system))

    expect(early.seen.map(([score]) => score)).toEqual([true, false, true])
    expect(late.seen.map(([score]) => score)).toEqual([true, true, false])
  })

  it("does not report a write rolled back by a failed system", () => {
    const w = writer()
    const r = reader("AfterFailure")
    const runtime = makeRuntime()
    const schedule = Game.Schedule(w.system, r.system)

    runtime.tick(schedule)
    w.state.score = 9
    w.state.fail = true
    expect(runtime.tryTick(schedule).ok).toBe(false)
    expect(r.seen.length).toBe(1)
    // The failure aborted the tick before the reader; rerun the reader alone.
    runtime.tick(Game.Schedule(r.system))
    expect(r.seen.at(-1)).toEqual([false, false])
  })

  it("lets a reader skipped by a run condition see the change when it runs again", () => {
    const Flow = Machine.make(Game, "Changed/Flow", { On: {}, Off: {} })
    const w = writer()
    const base = reader("Gated")
    // A gated copy shares the base system's cursor.
    const r = { seen: base.seen, system: Game.Schedule.when([Condition.inState(Flow, "On")], base.system) }
    const SetFlow = Game.System("Changed/SetFlow", { nextMachines: { flow: Game.System.nextState(Flow) } }, ({ nextMachines }) => {
      nextMachines.flow.set({ _tag: flowNext })
    })
    let flowNext: "On" | "Off" = "On"
    const runtime = unwrap(Game.Runtime.make({
      services: Runtime.services(),
      resources: { Score: 0, Hud: { label: "a", tags: ["x"] }, Open: true },
      machines: Runtime.machines(Runtime.machine(Flow, { _tag: "On" })),
      debug: Debug.enable({ hostClock })
    }))
    const schedule = Game.Schedule(SetFlow, Game.Schedule.applyStateTransitions(), w.system, r.system)

    runtime.tick(schedule) // On: first run
    flowNext = "Off"
    w.state.score = 3
    runtime.tick(schedule) // Off: reader skipped, write happens
    w.state.score = 3
    runtime.tick(schedule) // Off: no further change
    flowNext = "On"
    runtime.tick(schedule) // On: reader sees the write from two ticks ago

    expect(r.seen.map(([score]) => score)).toEqual([true, true])
  })

  it("marks every resource changed after restore", () => {
    const w = writer()
    const r = reader("Restore")
    const runtime = makeRuntime()
    runtime.tick(Game.Schedule(w.system, r.system))
    runtime.tick(Game.Schedule(r.system))
    const saved = worldOf(Snapshot.save(runtime))
    const restored = Snapshot.restore(runtime, JSON.parse(JSON.stringify(saved)))
    expect(restored).toEqual({ ok: true, value: undefined })
    runtime.tick(Game.Schedule(r.system))
    expect(r.seen).toEqual([[true, true], [false, false], [true, true]])
  })

  it("does not report a system's own writes to it", () => {
    const seen: Array<boolean> = []
    const Both = Game.System("Changed/Both", {
      resources: { score: Game.System.writeResource(Score), watched: Game.System.changedResource(Score) }
    }, ({ resources }) => {
      seen.push(resources.watched.changed())
      resources.score.update((score) => score + 1)
    })
    const runtime = makeRuntime()
    runtime.tick(Game.Schedule(Both))
    runtime.tick(Game.Schedule(Both))
    runtime.tick(Game.Schedule(Both))
    expect(seen).toEqual([true, false, false])
  })

  it("is listed under changed in describe(), with a lint when nothing writes it", () => {
    const w = writer()
    const r = reader("Described")
    const OpenReader = Game.System("Changed/OpenReader", { resources: { open: Game.System.changedResource(Open) } }, () => {})
    const runtime = makeRuntime()
    runtime.debug.nameSchedules({ update: Game.Schedule(w.system, r.system, OpenReader) })
    const described = runtime.debug.describe()
    const system = described.systems.find((entry) => entry.name === "Changed/Described")
    expect(system?.resources).toEqual({ reads: ["Changed/Score", "Changed/Hud"], changed: ["Changed/Score", "Changed/Hud"], writes: [] })
    expect(described.lints.filter((lint) => lint.code === "resource-changed-never-written").map((lint) => lint.subject)).toEqual(["Changed/Open"])
  })
})
