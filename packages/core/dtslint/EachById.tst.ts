import { Descriptor, Result, Schema } from "@typeonce/ritmo"
import * as Codecs from "../test/codecs.ts"
import type { EntityId } from "@typeonce/ritmo/Entity"
import type { QueryBatch, QueryEntity, ReadonlyColumn } from "@typeonce/ritmo/Query"
import { describe, expect, it } from "tstyche"

const Position = Descriptor.ConstructedComponent({ x: Codecs.number, y: Codecs.number })("EachById/Position")
const Health = Descriptor.TransientComponent(0)("EachById/Health")
const Label = Descriptor.ConstructedComponent(Codecs.string)("EachById/Label")
const Shield = Descriptor.TransientComponent<{ charges: number }>()("EachById/Shield")
const Phase = Descriptor.EntityState("EachById/Phase", {
  idle: Codecs.struct({}),
  busy: Codecs.struct({ ticks: Codecs.number })
}, { transitions: { idle: ["busy"], busy: ["idle"] } })
const { relation: Follows } = Descriptor.Relation("EachById/Follows", "EachById/FollowedBy")

const Root = Schema.defineRoot("EachById")
const Game = Schema.bind(Schema.fragment({
  components: { Position, Health, Label, Shield, Phase },
  relations: { Follows }
}), Root)

const Units = Game.Query({
  selection: {
    position: Game.Query.write(Position),
    health: Game.Query.read(Health),
    label: Game.Query.write(Label),
    shield: Game.Query.optional(Shield),
    phase: Game.Query.write(Phase)
  }
})

describe("queries.x.eachById()", () => {
  it("passes the query's QueryBatch, numeric row index, and stop callback", () => {
    Game.System("EachById/Types", {
      queries: { units: Units },
      commands: Game.System.commands(Game.System.despawns(Health))
    }, ({ queries, commands }) => {
      const result = queries.units.eachById((batch, i, stop) => {
        expect(batch).type.toBe<QueryBatch<typeof Game.schema, typeof Units>>()
        expect(i).type.toBe<number>()
        expect(stop).type.toBe<() => void>()
        expect(batch.entities[i]!).type.toBe<QueryEntity<typeof Game.schema, typeof Units>>()
        expect(batch.position.x[i]!).type.toBe<number>()
        expect(batch.health[i]!).type.toBe<number>()
        expect(batch.shield).type.toBe<ReadonlyColumn<{ readonly charges: number }> | undefined>()

        batch.position.x[i] = 1
        expect(queries.units.setRaw(batch.entities[i]!, "label", "ok")).type.toBe<Result.Result<void, Descriptor.SchemaIssues>>()
        expect(batch.phase.transition(i, { from: "idle", to: "busy", data: { ticks: 1 } })).type.toBe<
          Result.Result<void, { readonly _tag: "EntityStateMismatch"; readonly component: string; readonly expected: "idle" | "busy"; readonly actual: "idle" | "busy" }>
        >()
        commands.despawn(batch.entities[i]!)
        stop()
      })
      expect(result).type.toBe<void>()
    })
  })

  it("enforces read-only, optional narrowing, and EntityState transition constraints", () => {
    Game.System("EachById/Constraints", { queries: { units: Units } }, ({ queries }) => {
      queries.units.eachById((batch, i) => {
        // @ts-expect-error Index signature in type 'ReadonlyColumn<number>' only permits reading.
        batch.health[i] = 10
        // @ts-expect-error 'batch.shield' is possibly 'undefined'
        void batch.shield[i]
        if (batch.shield !== undefined) {
          expect(batch.shield[i]!).type.toBe<{ readonly charges: number }>()
        }
        // @ts-expect-error not callable
        batch.phase.set(i, { _tag: "busy", ticks: 1 })
        // @ts-expect-error Type 'string' is not assignable to type 'number'
        batch.position.x[i] = "nope"
      })
      expect(queries.units.eachById).type.not.toBeCallableWith()
      expect(queries.units.eachById).type.not.toBeCallableWith(123)
    })
  })

  it("works on filtered, relation, and inspector queries", () => {
    const Filtered = Game.Query({
      selection: {
        health: Game.Query.write(Health),
        target: Game.Query.optionalRelation(Follows)
      },
      filters: [Game.Query.changed(Health)]
    })
    Game.System("EachById/Filtered", { queries: { filtered: Filtered } }, ({ queries }) => {
      queries.filtered.eachById((batch, i) => {
        expect(batch.target[i]).type.toBe<EntityId<typeof Game.schema, typeof Root> | undefined>()
        batch.health[i] = batch.health[i]! + 1
      })
    })

    const ReadOnly = Game.Query({ selection: { health: Game.Query.read(Health) } })
    Game.Inspector("EachById/Inspect", { queries: { units: ReadOnly } }, ({ queries }) => {
      let sum = 0
      queries.units.eachById((batch, i) => {
        sum += batch.health[i]!
      })
      return sum
    })
  })
})
