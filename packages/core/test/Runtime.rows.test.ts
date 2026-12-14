import { describe, expect, it } from "vitest"
import { Command, Debug, Descriptor, HostClock, Inspector, Schema, Query } from "@typeonce/ritmo"

const Position = Descriptor.TransientComponent<{ readonly x: number; readonly y: number }>()("Rows/Position")
const Health = Descriptor.TransientComponent(0)("Rows/Health")
const Shield = Descriptor.TransientComponent<{ readonly charges: number }>()("Rows/Shield")
const Enemy = Descriptor.Tag("Rows/Enemy")
const Root = Schema.defineRoot("Rows")
const Game = Schema.bind(Schema.fragment({ components: { Position, Health, Shield, Enemy } }), Root)

const make = (debug = false) => {
  const made = Game.Runtime.make({ services: Game.Runtime.services(), ...(debug ? { debug: Debug.enable({ hostClock: HostClock.test() }) } : {}) })
  if (!made.ok) throw new Error("runtime")
  return made.value
}

// 300 entities spans several storage pages; every third has a shield, every other is an enemy.
const seed = Game.Schedule(
  Game.System("Rows/Seed", { commands: Command.allow(Command.spawns(Position, Health, Shield, Enemy)) }, ({ commands }) => {
    for (let i = 0; i < 300; i++) {
      const base = Game.Command.spawn([Position, { x: i, y: i * 10 }], [Health, i])
      const shielded = i % 3 === 0 ? Game.Command.extend(base, [Shield, { charges: i }]) : base
      commands.spawn(i % 2 === 0 ? Game.Command.extend(shielded, [Enemy, {}]) : shielded)
    }
  }),
  Game.Schedule.applyDeferred()
)

const Units = Game.Query({
  selection: { position: Game.Query.read(Position), health: Game.Query.read(Health), shield: Game.Query.optional(Shield) },
  with: [Enemy]
})
const UnitRows = Game.Inspector("Rows/Units", { queries: { units: Units } }, ({ queries }) => Query.rows(queries.units))

describe("queries.x.rows()", () => {
  it("reads every entity of the query into plain values, in ascending entity id order", () => {
    const runtime = make()
    runtime.tick(seed)
    const rows = Inspector.run(runtime, UnitRows)

    expect(rows).toHaveLength(150)
    expect(rows.slice(0, 4)).toEqual([
      { id: rows[0]!.id, values: { position: { x: 0, y: 0 }, health: 0, shield: { charges: 0 } } },
      { id: rows[1]!.id, values: { position: { x: 2, y: 20 }, health: 2, shield: undefined } },
      { id: rows[2]!.id, values: { position: { x: 4, y: 40 }, health: 4, shield: undefined } },
      { id: rows[3]!.id, values: { position: { x: 6, y: 60 }, health: 6, shield: { charges: 6 } } }
    ])
    expect(rows.map((row) => row.values.health)).toEqual(Array.from({ length: 150 }, (_, i) => i * 2))
    const ids = Game.Inspector("Rows/Ids", { queries: { units: Units } }, ({ queries }) => {
      const out: Array<number> = []
      for (const batch of queries.units.each()) {
        for (let i = 0; i < batch.count; i++) out.push(batch.entities[i]!)
      }
      return out.sort((a, b) => a - b)
    })
    expect(rows.map((row) => row.id)).toEqual(Inspector.run(runtime, ids))
  })

  it("keeps its values after the run, while the world moves on", () => {
    const runtime = make()
    runtime.tick(seed)
    const before = Inspector.run(runtime, UnitRows)
    const Heal = Game.System("Rows/Heal", { queries: { units: Game.Query({ selection: { health: Game.Query.write(Health) } }) } }, ({ queries }) => {
      for (const batch of queries.units.each()) {
        const { health } = batch
        for (let i = 0; i < batch.count; i++) health[i] = health[i]! + 1000
      }
    })
    runtime.tick(Game.Schedule(Heal))

    expect(before[1]!.values.health).toBe(2)
    expect(Inspector.run(runtime, UnitRows)[1]!.values.health).toBe(1002)
  })

  it("follows the query's filters", () => {
    const runtime = make()
    runtime.tick(seed)
    const seen: Array<ReadonlyArray<number>> = []
    const Moved = Game.System("Rows/Moved", {
      queries: { moved: Game.Query({ selection: { position: Game.Query.read(Position) }, filters: [Query.changed(Position)] }) }
    }, ({ queries }) => {
      seen.push(Query.rows(queries.moved).map((row) => row.values.position.x))
    })
    const MoveTen = Game.System("Rows/MoveTen", { queries: { all: Game.Query({ selection: { position: Game.Query.write(Position) } }) } }, ({ queries }) => {
      for (const batch of queries.all.each()) {
        const { position } = batch
        for (let i = 0; i < batch.count; i++) {
          const current = position[i]!
          if (current.x === 10) position[i] = { x: current.x + 0.5, y: current.y }
        }
      }
    })
    runtime.tick(Game.Schedule(Moved))
    runtime.tick(Game.Schedule(MoveTen, Moved))

    expect(seen[0]).toHaveLength(300)
    expect(seen[1]).toEqual([10.5])
  })

  it("a row's id resolves the entity in a later run", () => {
    const runtime = make(true)
    runtime.tick(seed)
    const kept = Inspector.run(runtime, UnitRows)[5]!
    const Resolve = Game.Inspector("Rows/Resolve", { queries: { units: Units } }, ({ queries }) => {
      const found = queries.units.get(kept.id)
      return found.ok ? queries.units.read(found.value, "health") : undefined
    })

    expect(Inspector.run(runtime, Resolve)).toBe(kept.values.health)
  })
})
