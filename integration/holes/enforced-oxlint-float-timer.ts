// Rule (packages/oxlint-plugin): enforced oxlint rules baseline (float timer, Math.sin, Date.now, Math.random, kept query, state spread, prefix, runtime result).
import { Clock, Descriptor, Schema } from "@typeonce/ritmo"
import { z } from "zod"

const Timer = Descriptor.ConstructedComponent(z.object({ left: z.number() }))("Game/Timer")
const Root = Schema.defineRoot("Game")
const Game = Schema.bind(Schema.fragment({ components: { Timer } }), Root)
const step = Clock.hz(60)
const Time = Clock.resource("Game/Time", step)
void Time

export const Drift = Game.System(
  "Game/Drift",
  { queries: { timers: Game.Query({ selection: { timer: Game.Query.write(Timer) } }) } },
  ({ queries }) => {
    const dt = step.dt
    for (const e of queries.timers.each()) {
      const t = queries.timers.data.timer.get(e)
      queries.timers.data.timer.set(e, { left: t.left - dt })
    }
  }
)
