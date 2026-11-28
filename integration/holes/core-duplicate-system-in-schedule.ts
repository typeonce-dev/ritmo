// Rule (Schedule.ts:914): "Duplicate system step in schedule throws at runtime."
import { Schema } from "@typeonce/ritmo"

const Root = Schema.defineRoot("Game")
const Game = Schema.bind(Schema.fragment({}), Root)
const Step = Game.System("Game/Step", {}, () => {})

// Breaking the rule: listing the same system twice in a schedule.
export const bad = Game.Schedule(Step, Step)
