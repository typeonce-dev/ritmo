import { describe, expect, it } from "vitest"
import { Command, Debug, Descriptor, HostClock, Inspector, Machine, Result, Schema, Query } from "@typeonce/ritmo"
import * as Codecs from "./codecs.ts"

const Health = Descriptor.TransientComponent(0)("Numbers/Health")
const Speed = Descriptor.ConstructedComponent(Codecs.number)("Numbers/Speed")
const Shield = Descriptor.TransientComponent(0)("Numbers/Shield")
const Target = Descriptor.TransientComponent<number | { readonly x: number }>()("Numbers/Target")
const Label = Descriptor.ConstructedComponent(Codecs.string)("Numbers/Label")
const Root = Schema.defineRoot("Numbers")
const Game = Schema.bind(Schema.fragment({ components: { Health, Speed, Shield, Target, Label } }), Root)
const Flow = Machine.make(Game, "Numbers/Flow", { Playing: {}, Menu: {} })

const makeRuntime = (debug = false) => Game.Runtime.make({
  services: Game.Runtime.services(),
  machines: Game.Runtime.machines(Game.Runtime.machine(Flow, { _tag: "Playing" })),
  ...(debug ? { debug: Debug.enable({ hostClock: HostClock.test() }) } : {})
}).value

const Speeds = Game.Query({ selection: { speed: Game.Query.write(Speed) } })

const spawner = (count: number) =>
  Game.System("Numbers/Spawn", { commands: Command.allow(Command.spawns(Speed, Label)) }, ({ commands }) => {
    for (let index = 0; index < count; index++) {
      commands.spawn(Game.Command.spawn([Speed, index], [Label, `n${index}`]))
    }
  })

const AllSpeeds = Game.Inspector("Numbers/AllSpeeds", {
  queries: { all: Game.Query({ selection: { speed: Game.Query.read(Speed) } }) }
}, ({ queries }) => Query.rows(queries.all).map((row) => row.values.speed))

describe("number values", () => {
  it("validate raw input through the component's codec", () => {
    const runtime = makeRuntime()
    runtime.tick(Game.Schedule(spawner(1), Game.Schedule.applyDeferred()))
    const results: Array<boolean> = []
    const Raw = Game.System("Numbers/Raw", { queries: { all: Speeds } }, ({ queries }) => {
      for (const { count, entities } of queries.all.each()) {
        for (let i = 0; i < count; i++) {
          const entity = entities[i]!
          results.push(queries.all.setRaw(entity, "speed", 4).ok, queries.all.setRaw(entity, "speed", Number.POSITIVE_INFINITY).ok)
          const match = queries.all.get(entity)
          results.push(match.ok && queries.all.updateRaw(match.value, "speed", (speed) => speed + 1).ok)
        }
      }
    })
    runtime.tick(Game.Schedule(Raw))
    expect(results).toEqual([true, false, true])
    expect(Inspector.run(runtime, AllSpeeds)).toEqual([5])
  })

  it("roll a transition phase back with its change ticks", () => {
    const runtime = makeRuntime()
    const seen: Array<Array<number>> = []
    const Slow = Game.System("Numbers/Slow", { queries: { all: Speeds } }, ({ queries }) => {
      for (const { count, speed } of queries.all.each()) {
        for (let i = 0; i < count; i++) speed[i] = speed[i]! + 100
      }
    })
    const Fail = Game.System("Numbers/Fail", {}, () => Result.failure("busy"))
    const Watch = Game.System("Numbers/Watch", {
      queries: { changed: Game.Query({ selection: { speed: Game.Query.read(Speed) }, filters: [Query.changed(Speed)] }) }
    }, ({ queries }) => {
      seen.push(Query.rows(queries.changed).map((row) => row.values.speed))
    })
    const transitions = Machine.transitions(
      Machine.onExit(Game, Flow, "Playing", [Slow]),
      Machine.onTransition(Game, Flow, ["Playing", "Menu"], [Fail])
    )
    const ToMenu = Game.System("Numbers/ToMenu", { nextMachines: { flow: Game.System.nextState(Flow) } }, ({ nextMachines }) => {
      nextMachines.flow.set({ _tag: "Menu" })
    })
    runtime.tick(Game.Schedule(spawner(2), Game.Schedule.applyDeferred(), Watch))
    const failed = runtime.tick(Game.Schedule(ToMenu, Game.Schedule.applyStateTransitions(transitions)))
    runtime.tick(Game.Schedule(Watch))
    expect(failed.ok).toBe(false)
    expect(seen).toEqual([[0, 1], []])
    expect(Inspector.run(runtime, AllSpeeds)).toEqual([0, 1])
  })

  it("traces the same scaled pass in debug and restores a failed phase", () => {
    const runtime = makeRuntime(true)
    runtime.tick(Game.Schedule(spawner(300), Game.Schedule.applyDeferred()))
    const events: Array<Debug.TraceEvent> = []
    runtime.debug.observe((event) => events.push(event))
    const Scale = Game.System("Numbers/Scale", { queries: { all: Speeds } }, ({ queries }) => {
      for (const { count, speed } of queries.all.each()) {
        for (let i = 0; i < count; i++) speed[i] = speed[i]! + speed[i]! * 0.5
      }
    })
    expect(runtime.tick(Game.Schedule(Scale)).ok).toBe(true)
    const run = events.find((event): event is Debug.SystemEvent => event.type === "system")!
    expect(run.writes).toHaveLength(299)
    expect(run.writes).toContainEqual({ entity: 300, component: "Numbers/Speed", before: 299, after: 448.5 })
    const Fail = Game.System("Numbers/Reject", {}, () => Result.failure("busy"))
    const transitions = Machine.transitions(
      Machine.onExit(Game, Flow, "Playing", [Scale]),
      Machine.onTransition(Game, Flow, ["Playing", "Menu"], [Fail])
    )
    const Exit = Game.System("Numbers/Exit", { nextMachines: { flow: Game.System.nextState(Flow) } }, ({ nextMachines }) => {
      nextMachines.flow.set({ _tag: "Menu" })
    })
    expect(runtime.tick(Game.Schedule(Exit, Game.Schedule.applyStateTransitions(transitions))).ok).toBe(false)
    expect(Inspector.run(runtime, AllSpeeds)).toEqual(Array.from({ length: 300 }, (_, i) => i * 1.5))
  })

  it("trace a changed number with its value before and after", () => {
    const runtime = makeRuntime(true)
    runtime.tick(Game.Schedule(spawner(2), Game.Schedule.applyDeferred()))
    const events: Array<Debug.TraceEvent> = []
    runtime.debug.observe((event) => events.push(event))
    // Entity 1 keeps its speed (an equal write is not a change); entity 2 doubles.
    const Double = Game.System("Numbers/Double", { queries: { all: Speeds } }, ({ queries }) => {
      for (const { count, speed } of queries.all.each()) {
        for (let i = 0; i < count; i++) speed[i] = speed[i]! * 2
      }
    })
    runtime.tick(Game.Schedule(Double))
    const run = events.find((event): event is Debug.SystemEvent => event.type === "system")!
    expect(run.writes).toEqual([{ entity: 2, component: "Numbers/Speed", before: 1, after: 2 }])
  })

  it("keep a component whose value is sometimes a number, through commits, rollbacks, and phases", () => {
    const runtime = makeRuntime()
    const Targets = Game.Query({ selection: { target: Game.Query.write(Target) } })
    const AllTargets = Game.Inspector("Numbers/AllTargets", {
      queries: { all: Game.Query({ selection: { target: Game.Query.read(Target) } }) }
    }, ({ queries }) => Query.rows(queries.all).map((row) => row.values.target))
    const changed: Array<number> = []
    const Watch = Game.System("Numbers/WatchTargets", {
      queries: { changed: Game.Query({ selection: { target: Game.Query.read(Target) }, filters: [Query.changed(Target)] }) }
    }, ({ queries }) => {
      changed.push(queries.changed.count())
    })
    const Spawn = Game.System("Numbers/SpawnTargets", { commands: Command.allow(Command.spawns(Target)) }, ({ commands }) => {
      commands.spawn(Game.Command.spawn([Target, 1]))
      commands.spawn(Game.Command.spawn([Target, { x: 2 }]))
    })
    // Each value swaps kinds: the number becomes an object, the object a number.
    const Swap = Game.System("Numbers/Swap", { queries: { all: Targets } }, ({ queries }) => {
      for (const { count, target } of queries.all.each()) {
        for (let i = 0; i < count; i++) {
          const current = target[i]!
          target[i] = typeof current === "number" ? { x: current } : current.x
        }
      }
    })
    const SwapAndFail = Game.System("Numbers/SwapAndFail", { queries: { all: Targets } }, ({ queries }) => {
      for (const { count, target } of queries.all.each()) {
        for (let i = 0; i < count; i++) {
          const current = target[i]!
          target[i] = typeof current === "number" ? { x: current } : current.x
        }
      }
      return Result.failure("Rejected" as const)
    })
    // Writing the same number back is not a change.
    const Same = Game.System("Numbers/Same", { queries: { all: Targets } }, ({ queries }) => {
      for (const { count, target } of queries.all.each()) {
        for (let i = 0; i < count; i++) target[i] = target[i]!
      }
    })
    runtime.tick(Game.Schedule(Spawn, Game.Schedule.applyDeferred(), Watch))
    expect(Inspector.run(runtime, AllTargets)).toEqual([1, { x: 2 }])
    runtime.tick(Game.Schedule(Swap, Watch))
    expect(Inspector.run(runtime, AllTargets)).toEqual([{ x: 1 }, 2])
    expect(runtime.tick(Game.Schedule(SwapAndFail)).ok).toBe(false)
    expect(Inspector.run(runtime, AllTargets)).toEqual([{ x: 1 }, 2])
    runtime.tick(Game.Schedule(Watch))
    const transitions = Machine.transitions(
      Machine.onExit(Game, Flow, "Playing", [Swap]),
      Machine.onTransition(Game, Flow, ["Playing", "Menu"], [Game.System("Numbers/FailPhase", {}, () => Result.failure("busy"))])
    )
    const ToMenu = Game.System("Numbers/ToMenu", { nextMachines: { flow: Game.System.nextState(Flow) } }, ({ nextMachines }) => {
      nextMachines.flow.set({ _tag: "Menu" })
    })
    expect(runtime.tick(Game.Schedule(ToMenu, Game.Schedule.applyStateTransitions(transitions))).ok).toBe(false)
    expect(Inspector.run(runtime, AllTargets)).toEqual([{ x: 1 }, 2])
    runtime.tick(Game.Schedule(Watch))
    runtime.tick(Game.Schedule(Same, Watch))
    expect(changed).toEqual([2, 2, 0, 0, 0])
  })

  it("restore a number a run replaced with another value, and see no change when it writes the number back", () => {
    const runtime = makeRuntime()
    const Targets = Game.Query({ selection: { target: Game.Query.write(Target) } })
    const AllTargets = Game.Inspector("Numbers/RoundTripTargets", {
      queries: { all: Game.Query({ selection: { target: Game.Query.read(Target) } }) }
    }, ({ queries }) => Query.rows(queries.all).map((row) => row.values.target))
    const changed: Array<number> = []
    const Watch = Game.System("Numbers/WatchRoundTrip", {
      queries: { changed: Game.Query({ selection: { target: Game.Query.read(Target) }, filters: [Query.changed(Target)] }) }
    }, ({ queries }) => {
      changed.push(queries.changed.count())
    })
    const Spawn = Game.System("Numbers/SpawnRoundTrip", { commands: Command.allow(Command.spawns(Target)) }, ({ commands }) => {
      commands.spawn(Game.Command.spawn([Target, 1.5]))
    })
    const RoundTrip = Game.System("Numbers/RoundTrip", { queries: { all: Targets } }, ({ queries }) => {
      for (const { count, target } of queries.all.each()) {
        for (let i = 0; i < count; i++) {
          target[i] = { x: 0 }
          target[i] = 1.5
        }
      }
    })
    const ReplaceAndFail = Game.System("Numbers/ReplaceAndFail", { queries: { all: Targets } }, ({ queries }) => {
      for (const { count, target } of queries.all.each()) {
        for (let i = 0; i < count; i++) target[i] = { x: 0 }
      }
      return Result.failure("Rejected" as const)
    })
    runtime.tick(Game.Schedule(Spawn, Game.Schedule.applyDeferred(), Watch))
    runtime.tick(Game.Schedule(RoundTrip, Watch))
    expect(runtime.tick(Game.Schedule(ReplaceAndFail)).ok).toBe(false)
    runtime.tick(Game.Schedule(Watch))
    expect(changed).toEqual([1, 0, 0])
    expect(Inspector.run(runtime, AllTargets)).toEqual([1.5])
  })
})
