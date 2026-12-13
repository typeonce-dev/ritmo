import { describe, expect, it } from "vitest"
import { Descriptor, Schema } from "@typeonce/ritmo"

const Position = Descriptor.TransientComponent<{ readonly x: number }>()("Stale/Position")
const Marker = Descriptor.TransientComponent<{}>()("Stale/Marker")
const Root = Schema.defineRoot("Stale")
const Game = Schema.bind(Schema.fragment({ components: { Position, Marker } }), Root)

const Positions = Game.Query({ selection: { position: Game.Query.write(Position) } })
const ReadPositions = Game.Query({ selection: { position: Game.Query.read(Position) } })

const spawn = Game.System("Stale/Spawn", { commands: Game.System.commands(Game.System.spawns(Position, Marker)) }, ({ commands }) => {
  commands.spawn(Game.Command.spawn([Position, { x: 1 }], [Marker, {}]))
})

describe("an entity kept past its run", () => {
  it("throws a named error when its entity was despawned, instead of reading the internal marker", () => {
    const runtime = Game.Runtime.make({ services: Game.Runtime.services() }).value
    runtime.tick(Game.Schedule(spawn, Game.Schedule.applyDeferred()))
    const Despawn = Game.System("Stale/Despawn", {
      queries: { positions: Positions },
      commands: Game.System.commands(Game.System.despawns(Position))
    }, ({ queries, commands }) => {
      for (const batch of queries.positions.each()) {
        for (let i = 0; i < batch.count; i++) commands.despawn(batch.entities[i]!)
      }
    })
    const outcomes: Array<string> = []
    const Inspect = Game.Inspector("Stale/InspectDespawned", {
      queries: { positions: ReadPositions }
    }, ({ queries }) => {
      const match = queries.positions.single()
      if (!match.ok) return
      runtime.tick(Game.Schedule(Despawn, Game.Schedule.applyDeferred()))
      try {
        queries.positions.read(match.value, "position")
        outcomes.push("read")
      } catch (error) {
        outcomes.push((error as Error).message)
      }
    })
    runtime.inspect(Inspect)
    expect(outcomes).toEqual([
      "Stale/Position was used for an entity that was despawned: to follow an entity across runs, keep its id and resolve it again with queries.x.get(id), which is fallible"
    ])
  })

  it("throws instead of writing a removed component back without the insert path", () => {
    const runtime = Game.Runtime.make({ services: Game.Runtime.services() }).value
    runtime.tick(Game.Schedule(spawn, Game.Schedule.applyDeferred()))
    const outcomes: Array<string> = []
    const Keep = Game.System("Stale/KeepRemoved", {
      queries: { positions: Positions },
      commands: Game.System.commands(Game.System.removes(Position)),
      local: () => ({ held: undefined as undefined | (() => void) })
    }, ({ queries, commands, local }) => {
      if (local.held !== undefined) {
        try {
          local.held()
          outcomes.push("wrote")
        } catch (error) {
          outcomes.push((error as Error).message.split(":")[0]!)
        }
        return
      }
      const match = queries.positions.single()
      if (!match.ok) return
      local.held = () => queries.positions.write(match.value, "position", { x: 5 })
      commands.remove(match.value, Position)
    })
    runtime.tick(Game.Schedule(Keep, Game.Schedule.applyDeferred()))
    runtime.tick(Game.Schedule(Keep, Game.Schedule.applyDeferred()))
    expect(outcomes).toEqual(["The data of Stale/Position was used after the run that handed it out, or with a match of another query"])

    // Also verify live inspector match detects component removal during a nested tick.
    runtime.tick(Game.Schedule(spawn, Game.Schedule.applyDeferred()))
    const Remove = Game.System("Stale/Remove", {
      queries: { positions: Positions },
      commands: Game.System.commands(Game.System.removes(Position))
    }, ({ queries, commands }) => {
      for (const batch of queries.positions.each()) {
        for (let i = 0; i < batch.count; i++) commands.remove(batch.entities[i]!, Position)
      }
    })
    const removedOutcomes: Array<string> = []
    const InspectRemoved = Game.Inspector("Stale/InspectRemoved", {
      queries: { positions: ReadPositions }
    }, ({ queries }) => {
      const match = queries.positions.single()
      if (!match.ok) return
      runtime.tick(Game.Schedule(Remove, Game.Schedule.applyDeferred()))
      try {
        queries.positions.read(match.value, "position")
        removedOutcomes.push("read")
      } catch (error) {
        removedOutcomes.push((error as Error).message.split(":")[0]!)
      }
    })
    runtime.inspect(InspectRemoved)
    expect(removedOutcomes).toEqual(["Stale/Position was used for an entity that lost it"])

    const Count = Game.Inspector("Stale/Count", { queries: { positions: ReadPositions } }, ({ queries }) => queries.positions.count())
    expect(runtime.inspect(Count)).toBe(0)
  })
})
