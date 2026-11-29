// Rule (Runtime.ts:2426): "Transition schedules cannot contain applyStateTransitions() steps."
import { Schema } from "@typeonce/ritmo"

const Root = Schema.defineRoot("Game")
const Game = Schema.bind(Schema.fragment({}), Root)
const Flow = Game.StateMachine("Game/Flow", { Menu: {}, Playing: {} })
const Noop = Game.System("Game/Noop", {}, () => {})

// Breaking the rule: placing applyStateTransitions() inside onEnter compiles and throws at runtime!
export const badEnter = Game.Schedule.onEnter(Flow, "Playing", [
  Noop,
  Game.Schedule.applyStateTransitions()
])
