// Rule (packages/oxlint-plugin): the length of `each()` is the number of batches, not of entities (no-batch-count-as-entity-count).
import { Descriptor, Schema } from "@typeonce/ritmo"
import { z } from "zod"

const Enemy = Descriptor.ConstructedComponent(z.object({ hp: z.number() }))("Game/Enemy")
const Root = Schema.defineRoot("Game")
const Game = Schema.bind(Schema.fragment({ components: { Enemy } }), Root)

const reinforce = (alive: number): number => 3 - alive

export const Wave = Game.System(
  "Game/Wave",
  { queries: { enemies: Game.Query({ selection: { enemy: Game.Query.read(Enemy) } }) } },
  ({ queries }) => {
    // Three enemies in one chunk are one batch: `alive` is 1, and the wave never stops reinforcing.
    const alive = queries.enemies.each().length
    if (alive < 3) reinforce(alive)
  }
)
