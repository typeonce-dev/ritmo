// Rule (Descriptor.ConstructedComponent JSDoc): "a schema that takes numbers only is stored as numbers." A schema typed `number | null` that refuses the null is one, so a typed write of null compiles and stores 0.
import { Debug, Descriptor, HostClock, Schema } from "@typeonce/ritmo"
import { z } from "zod"

const Cooldown = Descriptor.ConstructedComponent(z.number().nullable().refine((value) => value !== null && value >= 0))("Game/Cooldown")
const Root = Schema.defineRoot("Game")
const Game = Schema.bind(Schema.fragment({ components: { Cooldown } }), Root)
const Units = Game.Query({ selection: { cooldown: Game.Query.write(Cooldown) } })

const Spawn = Game.System(
  "Game/Spawn",
  { commands: Game.System.commands(Game.System.spawns(Cooldown)) },
  ({ commands }) => { commands.spawn(Game.Command.spawn([Cooldown, 30])) }
)
const ClearCooldown = Game.System("Game/ClearCooldown", { queries: { units: Units } }, ({ queries }) => {
  const unit = queries.units.single()
  if (!unit.ok) return
  // Breaking the rule: "no cooldown" written as the null the type allows. The column stores 0, which reads as a cooldown that just ended.
  queries.units.write(unit.value, "cooldown", null)
})
const setup = Game.Schedule(Spawn, Game.Schedule.applyDeferred())
const update = Game.Schedule(ClearCooldown)

export const lintTarget = () => {
  const runtime = Game.Runtime.make({ services: Game.Runtime.services(), debug: Debug.enable({ hostClock: HostClock.test() }) }).value
  // The lint is about what ran: the write is counted as its run commits.
  for (const schedule of [setup, update]) {
    const ticked = runtime.tick(schedule)
    if (!ticked.ok) throw new Error(JSON.stringify(ticked.error))
  }
  return { runtime, schedules: { setup, update } }
}
