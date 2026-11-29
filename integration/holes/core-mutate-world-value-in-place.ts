// Rule (Query.ts:585, Command.ts:490): "Once queued/written, the world owns each value: never mutate one afterwards."
import { Descriptor, Schema } from "@typeonce/ritmo"
import { z } from "zod"

const Pos = Descriptor.ConstructedComponent(z.object({ x: z.number(), y: z.number() }))("Game/Pos")
const Root = Schema.defineRoot("Game")
const Game = Schema.bind(Schema.fragment({ components: { Pos } }), Root)

export const MutateAfterWrite = Game.System(
  "Game/MutateAfterWrite",
  { queries: { moved: Game.Query({ selection: { pos: Game.Query.write(Pos) } }) } },
  ({ queries }) => {
    for (const e of queries.moved.each()) {
      const next = { x: 1, y: 2 }
      queries.moved.data.pos.set(e, next)
      // Breaking the rule: mutating `next` after handing it to the world!
      next.x = 99
    }
  }
)
