// Rule (Runtime.ts:2426): "Transition schedules cannot contain applyStateTransitions() steps (including inside a nested schedule)."
import { Schema } from "@typeonce/ritmo"

const Root = Schema.defineRoot("Game")
const Game = Schema.bind(Schema.fragment({}), Root)
const Flow = Game.StateMachine("Game/Flow", { Menu: {}, Playing: {} })
const Noop = Game.System("Game/Noop", {}, () => {})
const nested = Game.Schedule(Noop, Game.Schedule.applyStateTransitions())

// Breaking the rule: nesting a schedule containing applyStateTransitions() inside onEnter compiles and throws at runtime!
export const badEnter = Game.Schedule.onEnter(Flow, "Playing", [nested])
