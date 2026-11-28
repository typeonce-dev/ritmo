// Rule (SKILL.md): "Never a module variable or a variable a system closes over: it survives restore, ignores rollback, and is shared by every runtime."
import { Descriptor, HostClock, Schema } from "@typeonce/ritmo"
import { z } from "zod"

const Score = Descriptor.ConstructedResource(z.number())("Game/Score")
const Root = Schema.defineRoot("Game")
const Game = Schema.bind(Schema.fragment({ resources: { Score } }), Root)

// Breaking the rule: mutable module variable written by a system.
let cachedCount = 0
const Count = Game.System("Game/Count", { resources: { score: Game.System.writeResource(Score) } }, ({ resources }) => {
  cachedCount += 1
  resources.score.set(cachedCount)
})
const update = Game.Schedule(Count)

export const lintTarget = () => {
  const made = Game.Runtime.make({
    services: Game.Runtime.services(),
    resources: { Score: 0 },
    debug: { hostClock: HostClock.test() }
  })
  if (!made.ok) throw new Error(JSON.stringify(made.error))
  return { runtime: made.value, schedules: { update } }
}
