import { Descriptor, Schema } from "@typeonce/ritmo"
import { z } from "zod"

const Health = Descriptor.ConstructedComponent(z.object({ hp: z.number() }))("Game/Health")
const Root = Schema.defineRoot("Game")
const Game = Schema.bind(Schema.fragment({ components: { Health } }), Root)
const Healths = Game.Query({ selection: { health: Game.Query.read(Health) } })

// ---case queries.x.getHandle resolves a stored handle---
Game.System("Game/Resolve", { queries: { healths: Healths } }, ({ queries }) => {
  for (const entity of queries.healths.each()) {
    void queries.healths.getHandle(Game.Entity.handle(entity))
  }
})
