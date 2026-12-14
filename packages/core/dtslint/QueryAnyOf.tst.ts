import { Condition, Descriptor, Schema } from "@typeonce/ritmo"
import * as Query from "@typeonce/ritmo/Query"
import { describe, expect, it } from "tstyche"

const Position = Descriptor.TransientComponent<{ readonly x: number; readonly y: number }>()("AnyOfTypes/Position")
const Sprite = Descriptor.TransientComponent<string>()("AnyOfTypes/Sprite")
const Foreign = Descriptor.TransientComponent(0)("AnyOfTypes/Foreign")

const Root = Schema.defineRoot("AnyOfTypes")
const Game = Schema.bind(Schema.fragment({ components: { Position, Sprite } }), Root)

describe("Game.Query.anyOf", () => {
  it("combines added and changed filters", () => {
    expect(Query.anyOf(Query.changed(Position), Query.added(Sprite)))
      .type.toBe<Query.AnyOfFilter<typeof Position | typeof Sprite>>()
    const Redraw = Game.Query({
      selection: { position: Game.Query.read(Position) },
      filters: [Query.anyOf(Query.changed(Position), Query.changed(Sprite))]
    })
    Game.System("AnyOfTypes/Redraw", { queries: { redraw: Redraw } }, ({ queries }) => {
      for (const { count, position } of queries.redraw.each()) {
        for (let i = 0; i < count; i++) {
          expect(position[i]!).type.toBe<{ readonly x: number; readonly y: number }>()
        }
      }
    })
  })

  it("needs at least two filters", () => {
    // @ts-expect-error Expected at least 2 arguments, but got 1
    Query.anyOf(Query.changed(Position))
  })

  it("does not nest", () => {
    const inner = Query.anyOf(Query.changed(Position), Query.changed(Sprite))
    // @ts-expect-error Property 'descriptor' is missing in type 'AnyOfFilter<
    Query.anyOf(inner, Query.changed(Sprite))
  })

  it("rejects a component of another game", () => {
    Game.Query({
      selection: { position: Game.Query.read(Position) },
      // @ts-expect-error Type 'AnyOfFilter<
      filters: [Query.anyOf(Query.changed(Position), Query.changed(Foreign))]
    })
  })

  it("is rejected by Condition.check like other change filters", () => {
    Condition.check(Game, "anyOf", {
      queries: {
        // @ts-expect-error Type 'QuerySpec<
        moved: Game.Query({
          selection: { position: Game.Query.read(Position) },
          filters: [Query.anyOf(Query.changed(Position), Query.changed(Sprite))]
        })
      }
    }, () => true)
  })
})
