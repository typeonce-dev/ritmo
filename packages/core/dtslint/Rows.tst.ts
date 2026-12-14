import { Command, Descriptor, Schema, Query } from "@typeonce/ritmo"
import type { EntityId } from "@typeonce/ritmo/Entity"
import type { QueryRow, QueryValues } from "@typeonce/ritmo/Query"
import { describe, expect, it } from "tstyche"

const Position = Descriptor.TransientComponent<{ x: number; y: number }>()("Rows/Position")
const Health = Descriptor.TransientComponent(0)("Rows/Health")
const Shield = Descriptor.TransientComponent<{ charges: number }>()("Rows/Shield")
const Phase = Descriptor.EntityState("Rows/Phase", { idle: {}, busy: {} })
const Root = Schema.defineRoot("Rows")
const Game = Schema.bind(Schema.fragment({ components: { Position, Health, Shield, Phase } }), Root)

const Units = Game.Query({
  selection: {
    position: Game.Query.write(Position),
    health: Game.Query.read(Health),
    shield: Game.Query.optional(Shield),
    phase: Game.Query.read(Phase)
  }
})

describe("queries.x.rows()", () => {
  it("holds each entity's id and the values its slots read", () => {
    Game.System("Rows/Values", { queries: { units: Units } }, ({ queries }) => {
      const rows = Query.rows(queries.units)
      expect(rows).type.toBe<ReadonlyArray<QueryRow<typeof Units>>>()
      const row = rows[0]!
      expect(row.id).type.toBe<EntityId<typeof Root>>()
      expect(row.values).type.toBe<QueryValues<typeof Units>>()
      expect(row.values.position).type.toBe<{ readonly x: number; readonly y: number }>()
      expect(row.values.health).type.toBe<number>()
      expect(row.values.shield).type.toBe<{ readonly charges: number } | undefined>()
      expect(row.values.phase).type.toBe<{ readonly _tag: "idle" } | { readonly _tag: "busy" }>()
    })
  })

  it("a value is what the batch columns hold", () => {
    Game.System("Rows/SameAsBatch", { queries: { units: Units } }, ({ queries }) => {
      for (const { count, position, health, shield, phase } of queries.units.each()) {
        for (let i = 0; i < count; i++) {
          const values: QueryValues<typeof Units> = {
            position: position[i]!,
            health: health[i]!,
            shield: shield?.[i],
            phase: phase[i]!
          }
          void values
        }
      }
    })
  })

  it("values are read-only and only the selection's slots exist", () => {
    Game.System("Rows/ReadOnly", { queries: { units: Units } }, ({ queries }) => {
      const row = Query.rows(queries.units)[0]!
      // @ts-expect-error Cannot assign to 'health' because it is a read-only property
      row.values.health = 1
      // @ts-expect-error Cannot assign to 'x' because it is a read-only property
      row.values.position.x = 1
      // @ts-expect-error Property 'velocity' does not exist
      void row.values.velocity
    })
  })

  it("a row carries a plain EntityId, not a proven EntityRef", () => {
    Game.System("Rows/NotAnEntity", {
      queries: { units: Units },
      commands: Command.allow(Command.despawns(Health))
    }, ({ queries, commands }) => {
      const row = Query.rows(queries.units)[0]!
      // @ts-expect-error not a raw id: pass entities[i] from each() or the match from get(id) / single()
      commands.despawn(row.id)
      expect(queries.units.get).type.toBeCallableWith(row.id)
    })
  })

  it("a query with filters has rows too", () => {
    const Moved = Game.Query({ selection: { position: Game.Query.read(Position) }, filters: [Query.changed(Position)] })
    Game.System("Rows/Filtered", { queries: { moved: Moved } }, ({ queries }) => {
      expect(Query.rows(queries.moved)[0]!.values.position).type.toBe<{ readonly x: number; readonly y: number }>()
    })
  })

  it("rejects non-query values and removed .rows() method on query handles", () => {
    // @ts-expect-error Argument of type '{}' is not assignable to parameter of type 'QueryIteration<
    Query.rows({})
    Game.System("Rows/NoMethod", { queries: { units: Units } }, ({ queries }) => {
      // @ts-expect-error Property 'rows' does not exist on type 'QueryHandle<
      queries.units.rows()
    })
  })
})
