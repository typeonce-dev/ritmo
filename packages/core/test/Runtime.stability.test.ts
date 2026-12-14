import { describe, expect, it } from "vitest"

import { Command, Descriptor, Inspector, Machine, Result, Schema } from "@typeonce/ritmo"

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
    const Mode = Machine.make(Game, "Stability/Mode", { Ready: {}, Broken: {} })
    const Positions = Game.Query({
      selection: {
        position: Game.Query.write(Position)
      }
    })

    const spawn = Game.System("Stability/Spawn", {
      commands: Command.allow(Command.spawns(Position))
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
        commands: Command.allow(Command.spawns(Position))
      },
      ({ queries, resources, events, nextMachines, commands }) => {
        const position = queries.positions.single()
        if (position.ok) {
          queries.positions.write(position.value, "position", { x: 99 })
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
        observedPosition = position.ok ? queries.positions.read(position.value, "position").x : -1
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

  it("evaluates reusable read-only inspectors without advancing the world", () => {
    const Position = Descriptor.TransientComponent<{ x: number }>()("Inspector/Position")
    const Score = Descriptor.TransientResource<number>()("Inspector/Score")
    const Game = Schema.bind(Schema.fragment({
      components: { Position },
      resources: { Score }
    }), Root)

    const spawn = Game.System("Inspector/Spawn", {
      commands: Command.allow(Command.spawns(Position))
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
      ({ queries, resources }) => {
        const positions: Array<number> = []
        for (const batch of queries.positions.each()) {
          for (let i = 0; i < batch.count; i++) positions.push(batch.position[i]!.x)
        }
        return {
          positions,
          score: resources.score.get()
        }
      }
    )

    const runtime = Game.Runtime.make({
      services: Game.Runtime.services(),
      resources: { Score: 7 }
    }).value
    runtime.tick(Game.Schedule(spawn, Game.Schedule.applyDeferred()))

    expect(Inspector.run(runtime, snapshot)).toEqual({ positions: [4], score: 7 })
    expect(Inspector.run(runtime, snapshot)).toEqual({ positions: [4], score: 7 })
  })
})
