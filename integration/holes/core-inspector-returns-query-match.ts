// Rule (Runtime.ts:808): "Return plain data from Inspector: query matches are valid during the read only, so a match in the result throws when used."
import { Descriptor, Schema } from "@typeonce/ritmo"
import { z } from "zod"

const Pos = Descriptor.ConstructedComponent(z.object({ x: z.number() }))("Game/Pos")
const Root = Schema.defineRoot("Game")
const Game = Schema.bind(Schema.fragment({ components: { Pos } }), Root)

// Breaking the rule: Inspector returns live query entities / data out of the read!
export const LeakEntities = Game.Inspector(
  "Game/LeakEntities",
  { queries: { all: Game.Query({ selection: { pos: Game.Query.read(Pos) } }) } },
  ({ queries }) => ({ entities: queries.all.each(), data: queries.all.data })
)
