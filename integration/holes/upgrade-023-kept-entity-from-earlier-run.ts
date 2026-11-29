// Rule (playbooks/state-and-upgrades.md "These still compile" 0.23):
// "a debug runtime throws for an entity kept from an earlier run that no longer
// matches the system's queries."
import { Descriptor, Schema } from "@typeonce/ritmo"
import { z } from "zod"

const Position = Descriptor.ConstructedComponent(z.object({ x: z.number(), y: z.number() }))("Game/Position")
const Root = Schema.defineRoot("Game")
const Game = Schema.bind(Schema.fragment({ components: { Position } }), Root)

export const KeepEntitySystem = Game.System(
  "Game/KeepEntity",
  {
    local: () => ({ saved: undefined as unknown }),
    queries: { bodies: Game.Query({ selection: { pos: Game.Query.read(Position) } }) }
  },
  ({ local, queries }) => {
    for (const entity of queries.bodies.each()) {
      local.saved = entity
    }
  }
)
