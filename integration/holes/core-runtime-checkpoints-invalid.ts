// Rule (Runtime.ts:3844): "Game.Runtime.make: checkpoints must be a positive whole number."
import { Schema } from "@typeonce/ritmo"

const Root = Schema.defineRoot("Game")
const Game = Schema.bind(Schema.fragment({}), Root)

// Breaking the rule: checkpoints: 0 or -1 or 1.5 compiles and throws at runtime!
export const runtime = Game.Runtime.make({
  services: Game.Runtime.services(),
  checkpoints: 0
})
