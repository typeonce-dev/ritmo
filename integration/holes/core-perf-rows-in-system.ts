// Rule (playbooks/performance.md): "queries.x.rows() allocates an object per entity each step: loop over each() and read queries.x.data." [2-APIS]
import { Descriptor, HostClock, Schema } from "@typeonce/ritmo"
import { z } from "zod"

const Pos = Descriptor.ConstructedComponent(z.object({ x: z.number(), y: z.number() }))("Game/Pos")
const Root = Schema.defineRoot("Game")
const Game = Schema.bind(Schema.fragment({ components: { Pos } }), Root)

const Move = Game.System(
  "Game/Move",
  { queries: { actors: Game.Query({ selection: { pos: Game.Query.write(Pos) } }) } },
  ({ queries }) => {
    // Breaking the rule: calling rows() inside a per-tick system instead of each() + data.
    for (const row of queries.actors.rows()) {
      void row.values.pos.x
    }
  }
)
const update = Game.Schedule(Move)

export const lintTarget = () => ({
  runtime: Game.Runtime.make({ services: Game.Runtime.services(), debug: { hostClock: HostClock.test() } }).value,
  schedules: { update }
})
