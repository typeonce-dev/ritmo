// Rule (internal/game.ts:75): "Duplicate entity scope name throws at runtime."
import { Schema } from "@typeonce/ritmo"

const Root = Schema.defineRoot("Game")
const Game = Schema.bind(Schema.fragment({}), Root)

export const ScopeA = Game.EntityScope("Game/Level")
export const ScopeB = Game.EntityScope("Game/Level")
