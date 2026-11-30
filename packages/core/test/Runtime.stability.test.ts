import { describe, expect, it } from "vitest"

import { Descriptor, Result, Schema } from "@typeonce/ritmo"

const Root = Schema.defineRoot("Stability")

describe("Runtime stabilization APIs", () => {
  it("rolls back ECS writes and commands from an expected system failure", () => {
    const Position = Descriptor.TransientComponent<{ x: number }>()("Stability/Position")
    const Count = Descriptor.TransientResource<number>()("Stability/Count")
    const Signal = Descriptor.Event<number>()("Stability/Signal")
    const Game = Schema.bind(Schema.fragment({
      components: { Position },
      resources: { Count },
      events: { Signal }
    }), Root)
    const Mode = Game.StateMachine("Stability/Mode", { Ready: {}, Broken: {} })
    const Positions = Game.Query({
      selection: {
        position: Game.Query.write(Position)
      }
    })

    const spawn = Game.System("Stability/Spawn", {
      commands: Game.System.commands(Game.System.spawns(Position))
    }, ({ commands }) =>
      {
        commands.spawn(Game.Command.spawn([Position, { x: 1 }]))
      }
    )
    const fail = Game.System(
      "Stability/Fail",
      {
        queries: { positions: Positions },
        resources: { count: Game.System.writeResource(Count) },
        events: { signal: Game.System.writeEvent(Signal) },
        nextMachines: { mode: Game.System.nextState(Mode) },
        commands: Game.System.commands(Game.System.spawns(Position))
      },
      ({ queries, resources, events, nextMachines, commands }) => {
        const position = queries.positions.single()
        if (position.ok) {
          queries.positions.data.position.set(position.value, { x: 99 })
        }
        resources.count.set(99)
        events.signal.emit(99)
        nextMachines.mode.set({ _tag: "Broken" })
        commands.spawn(Game.Command.spawn([Position, { x: 99 }]))
        return Result.failure("Rejected" as const)
      }
    )

    let observedPosition = -1
    let observedCount = -1
    let observedSignals: ReadonlyArray<number> = []
    let observedMode: "Ready" | "Broken" = "Broken"
    const observe = Game.System(
      "Stability/Observe",
      {
        queries: {
          positions: Game.Query({
            selection: { position: Game.Query.read(Position) }
          })
        },
        resources: { count: Game.System.readResource(Count) },
        events: { signal: Game.System.readEvent(Signal) },
        machines: { mode: Game.System.machine(Mode) }
      },
      ({ queries, resources, events, machines }) => {
        const position = queries.positions.single()
        observedPosition = position.ok ? queries.positions.data.position.get(position.value).x : -1
        observedCount = resources.count.get()
        observedSignals = events.signal.all()
        observedMode = machines.mode.get()._tag
      }
    )

    const runtime = Game.Runtime.make({
      services: Game.Runtime.services(),
      resources: { Count: 1 },
      machines: Game.Runtime.machines(Game.Runtime.machine(Mode, { _tag: "Ready" }))
    }).value

    expect(runtime.tick(Game.Schedule(spawn, Game.Schedule.applyDeferred()))).toEqual({ ok: true, value: undefined })
    expect(runtime.tick(Game.Schedule(fail))).toEqual({
      ok: false,
      error: {
        kind: "SystemFailure",
        system: "Stability/Fail",
        error: "Rejected"
      }
    })
    expect(runtime.tick(Game.Schedule(observe))).toEqual({ ok: true, value: undefined })
    expect(observedPosition).toBe(1)
    expect(observedCount).toBe(1)
    expect(observedSignals).toEqual([])
    expect(observedMode).toBe("Ready")
  })

  it("despawns one entity scope without affecting persistent entities", () => {
    const Actor = Descriptor.TransientComponent<{ name: string }>()("Scopes/Actor")
    const Game = Schema.bind(Schema.fragment({ components: { Actor } }), Root)
    const Level = Game.EntityScope("Scopes/Level")
    const Actors = Game.Query({
      selection: { actor: Game.Query.read(Actor) }
    })

    const spawn = Game.System("Scopes/Spawn", {
      commands: Game.System.commands(Game.System.spawns(Actor))
    }, ({ commands }) => {
      commands.spawnIn(Level, Game.Command.spawn([Actor, { name: "level" }]))
      commands.spawn(Game.Command.spawn([Actor, { name: "persistent" }]))
    })
    const clear = Game.System("Scopes/Clear", {
      commands: Game.System.commands(Game.System.despawnsScope(Level))
    }, ({ commands }) => {
      commands.despawnScope(Level)
    })
    let names: ReadonlyArray<string> = []
    const observe = Game.System(
      "Scopes/Observe",
      { queries: { actors: Actors } },
      ({ queries }) => {
        names = queries.actors.each().map((entity) => queries.actors.data.actor.get(entity).name)
      }
    )

    const runtime = Game.Runtime.make({ services: Game.Runtime.services() }).value
    runtime.tick(Game.Schedule(spawn, Game.Schedule.applyDeferred(), clear, Game.Schedule.applyDeferred()))
    runtime.tick(Game.Schedule(observe))

    expect(names).toEqual(["persistent"])
  })

  it("evaluates reusable read-only inspectors without advancing the world", () => {
    const Position = Descriptor.TransientComponent<{ x: number }>()("Inspector/Position")
    const Score = Descriptor.TransientResource<number>()("Inspector/Score")
    const Game = Schema.bind(Schema.fragment({
      components: { Position },
      resources: { Score }
    }), Root)

    const spawn = Game.System("Inspector/Spawn", {
      commands: Game.System.commands(Game.System.spawns(Position))
    }, ({ commands }) => {
      commands.spawn(Game.Command.spawn([Position, { x: 4 }]))
    })
    const snapshot = Game.Inspector(
      "Inspector/Snapshot",
      {
        queries: {
          positions: Game.Query({
            selection: { position: Game.Query.read(Position) }
          })
        },
        resources: { score: Game.System.readResource(Score) }
      },
      ({ queries, resources }) => ({
        positions: queries.positions.each().map((entity) => queries.positions.data.position.get(entity).x),
        score: resources.score.get()
      })
    )

    const runtime = Game.Runtime.make({
      services: Game.Runtime.services(),
      resources: { Score: 7 }
    }).value
    runtime.tick(Game.Schedule(spawn, Game.Schedule.applyDeferred()))

    expect(runtime.inspect(snapshot)).toEqual({ positions: [4], score: 7 })
    expect(runtime.inspect(snapshot)).toEqual({ positions: [4], score: 7 })
  })

  it("propagates an expected failure from a state-transition schedule", () => {
    const Game = Schema.bind(Schema.fragment({}), Root)
    const Mode = Game.StateMachine("TransitionFailure/Mode", { Menu: {}, Playing: {} })
    const start = Game.System(
      "TransitionFailure/Start",
      { nextMachines: { mode: Game.System.nextState(Mode) } },
      ({ nextMachines }) => { nextMachines.mode.set({ _tag: "Playing" }) }
    )
    const load = Game.System(
      "TransitionFailure/Load",
      {},
      () => Result.failure("LoadFailed" as const)
    )
    const transitions = Game.Schedule.transitions(
      Game.Schedule.onEnter(Mode, "Playing", [load])
    )
    const schedule = Game.Schedule(
      start,
      Game.Schedule.applyStateTransitions(transitions)
    )

    const runtime = Game.Runtime.make({
      services: Game.Runtime.services(),
      machines: Game.Runtime.machines(Game.Runtime.machine(Mode, { _tag: "Menu" }))
    }).value

    expect(runtime.tick(schedule)).toEqual({
      ok: false,
      error: {
        kind: "SystemFailure",
        system: "TransitionFailure/Load",
        error: "LoadFailed"
      }
    })
  })
})
