// Rule (Runtime.ts:3844): "Game.Runtime.make: checkpoints must be a positive whole number."
import { Schema } from "@typeonce/ritmo"

const Root = Schema.defineRoot("Game")
const Game = Schema.bind(Schema.fragment({}), Root)

// Breaking the rule: a literal checkpoints of 0, -1, or 1.5 does not compile. A computed number compiles, and throws here if it is wrong.
export const runtime = Game.Runtime.make({
  services: Game.Runtime.services(),
  checkpoints: 0
})
