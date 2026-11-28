// Rule (internal/game.ts:97, Schema.ts:1102): "onExit and onTransition schedules cannot contain applyDeferred()."
import { Schema } from "@typeonce/ritmo"

const Root = Schema.defineRoot("Game")
const Game = Schema.bind(Schema.fragment({}), Root)
const Flow = Game.StateMachine("Game/Flow", { Menu: {}, Playing: {} })
const Noop = Game.System("Game/Noop", {}, () => {})

export const badExit = Game.Schedule.onExit(Flow, "Playing", [
  Noop,
  Game.Schedule.applyDeferred()
])
