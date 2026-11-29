// Rule (internal/game.ts:44,75): "Duplicate state machine name / entity scope name throws at runtime."
import { Schema } from "@typeonce/ritmo"

const Root = Schema.defineRoot("Game")
const Game = Schema.bind(Schema.fragment({}), Root)

// Breaking the rule: defining two state machines with the same name compiles and throws at runtime.
export const FlowA = Game.StateMachine("Game/Flow", { Menu: {}, Playing: {} })
export const FlowB = Game.StateMachine("Game/Flow", { Idle: {}, Busy: {} })
