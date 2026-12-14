import { Condition, Descriptor, Schema } from "@typeonce/ritmo"
import type * as Query from "@typeonce/ritmo/Query"
import { describe, expect, it } from "tstyche"

const Position = Descriptor.TransientComponent<{ readonly x: number; readonly y: number }>()("AnyOfTypes/Position")
const Sprite = Descriptor.TransientComponent<string>()("AnyOfTypes/Sprite")
const Foreign = Descriptor.TransientComponent(0)("AnyOfTypes/Foreign")

const Root = Schema.defineRoot("AnyOfTypes")
const Game = Schema.bind(Schema.fragment({ components: { Position, Sprite } }), Root)

describe("Game.Query.anyOf", () => {
  it("combines added and changed filters", () => {
    expect(Game.Query.anyOf(Game.Query.changed(Position), Game.Query.added(Sprite)))
      .type.toBe<Query.AnyOfFilter<typeof Position | typeof Sprite>>()
    const Redraw = Game.Query({
      selection: { position: Game.Query.read(Position) },
      filters: [Game.Query.anyOf(Game.Query.changed(Position), Game.Query.changed(Sprite))]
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
    Game.Query.anyOf(Game.Query.changed(Position))
  })

  it("does not nest", () => {
    const inner = Game.Query.anyOf(Game.Query.changed(Position), Game.Query.changed(Sprite))
    // @ts-expect-error Property 'descriptor' is missing in type 'AnyOfFilter<
    Game.Query.anyOf(inner, Game.Query.changed(Sprite))
  })

  it("rejects a component of another game", () => {
    // @ts-expect-error Argument of type 'TransientDescriptor<"component", "AnyOfTypes/Foreign", number>' is not assignable to parameter
    Game.Query.anyOf(Game.Query.changed(Position), Game.Query.changed(Foreign))
  })

  it("is rejected by Condition.check like other change filters", () => {
    Condition.check(Game, "anyOf", {
      queries: {
        // @ts-expect-error Type 'QuerySpec<
        moved: Game.Query({
          selection: { position: Game.Query.read(Position) },
          filters: [Game.Query.anyOf(Game.Query.changed(Position), Game.Query.changed(Sprite))]
        })
      }
    }, () => true)
  })
})
