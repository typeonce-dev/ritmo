import * as Ritmo from "@typeonce/ritmo"
import { Descriptor, Schema } from "@typeonce/ritmo"
import * as Entity from "@typeonce/ritmo/Entity"
import { describe, expect, it } from "tstyche"

const Position = Descriptor.TransientComponent<{ x: number; y: number }>()("Identity/Position")
const Label = Descriptor.TransientComponent<string>()("Identity/Position")
const Health = Descriptor.TransientComponent(0)("Identity/Health")
const Score = Descriptor.TransientResource<number>()("Identity/Position")

const Root = Schema.defineRoot("Identity")

describe("descriptor identity", () => {
  it("rejects two descriptors of one kind with the same name in a fragment", () => {
    // @ts-expect-error __schemaConflicts__: "components name \"Identity/Position\""
    Schema.fragment({ components: { Position, Label } })
  })

  it("rejects the same descriptor name across bound fragments", () => {
    // @ts-expect-error __schemaConflicts__: "components name \"Identity/Position\""
    Schema.bind(Schema.fragment({ components: { Position } }), Schema.fragment({ components: { Label } }), Root)
    // @ts-expect-error __schemaConflicts__: "components name \"Identity/Position\""
    Schema.bind(Schema.fragment({ components: { Position } }), Schema.fragment({ components: { Other: Position } }), Schema.defineRoot("Identity"))
  })

  it("rejects the same registry key across bound fragments", () => {
    // @ts-expect-error __schemaConflicts__: "components key \"Position\""
    Schema.bind(Schema.fragment({ components: { Position } }), Schema.fragment({ components: { Position: Health } }), Root)
  })

  it("allows the same name across different descriptor kinds", () => {
    const Game = Schema.bind(Schema.fragment({ components: { Position }, resources: { Score } }), Root)
    expect(Game.schema.resources.Score).type.toBe<typeof Score>()
  })

  it("rejects a look-alike descriptor whose value type differs from the registered one", () => {
    const Game = Schema.bind(Schema.fragment({ components: { Health } }), Root)
    const Narrowed = Descriptor.TransientComponent<1>()("Identity/Health")
    const Widened = Descriptor.TransientComponent<number | string>()("Identity/Health")
    // @ts-expect-error Type 'number' is not assignable to type '1'.
    Game.Query.read(Narrowed)
    // @ts-expect-error Type 'string' is not assignable to type 'number'.
    Game.Query.read(Widened)
    expect(Game.Query.read(Health).descriptor).type.toBe<typeof Health>()
  })

  it("rejects duplicate systems in one schedule and allows distinct systems with distinct names", () => {
    const Game = Schema.bind(Schema.fragment({ components: { Health } }), Root)
    const First = Game.System("Identity/First", {}, () => {})
    const Second = Game.System("Identity/Second", {}, () => {})
    expect(Game.Schedule(First, Second).kind).type.toBe<"schedule">()
    // @ts-expect-error duplicate system step: Identity/First is listed twice in this schedule
    Game.Schedule(First, First)
  })
})

describe("Game.Entity.id", () => {
  const Root = Schema.defineRoot("Identity/Handles")
  const Game = Schema.bind(Schema.fragment({ components: { Health } }), Root)
  const OtherRoot = Schema.defineRoot("Identity/Other")
  const Other = Schema.bind(Schema.fragment({ components: { Health } }), OtherRoot)

  it("returns the entity id a handle names, with or without an intent", () => {
    const Healths = Game.Query({ selection: { health: Game.Query.read(Health) } })
    Game.System("Identity/Ids", { queries: { healths: Healths } }, ({ queries }) => {
      for (const { count, entities } of queries.healths.each()) {
        for (let i = 0; i < count; i++) {
          const entity = entities[i]!
          expect(Game.Entity.id(Game.Entity.handle(entity))).type.toBe<Entity.EntityId<typeof Game.schema, typeof Root>>()
          expect(Game.Entity.id(Game.Entity.handle(entity, Health))).type.toBe<Entity.EntityId<typeof Game.schema, typeof Root>>()
          // @ts-expect-error is not assignable to parameter of type
          Other.Entity.id(Game.Entity.handle(entity))
        }
      }
    })
  })
})

describe("Entity constructors", () => {
  it("stay the runtime's own: games spawn drafts and make handles through the game", () => {
    // An id, a handle, or a draft made from a bare number would carry a proof
    // nothing checked. `Game.Command.spawn(...)`, `Game.Entity.handle(...)`,
    // and `Entity.isHandle(...)` with `Game.Entity.id(...)` are the public ways.
    expect<keyof typeof Entity & ("makeEntityId" | "makeHandle" | "draft")>().type.toBe<never>()
    expect<keyof typeof Ritmo.Entity & ("makeEntityId" | "makeHandle" | "draft")>().type.toBe<never>()
    expect<keyof typeof Entity>().type.toBe<"handle" | "isHandle">()
  })
})
