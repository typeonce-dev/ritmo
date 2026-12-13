// Rule (packages/oxlint-plugin): a batch's rows end at `count - 1`; its columns are as long as the chunk (no-row-index-past-count).
import { Descriptor, Schema } from "@typeonce/ritmo"
import { z } from "zod"

const Health = Descriptor.ConstructedComponent(z.object({ hp: z.number() }))("Game/Health")
const Root = Schema.defineRoot("Game")
const Game = Schema.bind(Schema.fragment({ components: { Health } }), Root)

export const Heal = Game.System(
  "Game/Heal",
  { queries: { units: Game.Query({ selection: { health: Game.Query.write(Health) } }) } },
  ({ queries }) => {
    for (const { count, health } of queries.units.each()) {
      // Row `count` is no entity's: the write lands in the chunk's spare storage and nothing throws.
      for (let i = 0; i <= count; i++) {
        health[i] = { hp: 10 }
      }
    }
  }
)
