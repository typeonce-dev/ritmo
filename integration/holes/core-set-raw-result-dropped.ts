// Rule (Query.setRaw JSDoc): "setRaw validates outside data against the schema and returns a Result; a rejected value writes nothing." A call written as a statement compiles and loses the write.
import { Debug, Descriptor, HostClock, Schema } from "@typeonce/ritmo"
import { z } from "zod"

const Health = Descriptor.ConstructedComponent(z.object({ hp: z.number().min(0) }))("Game/Health")
const Root = Schema.defineRoot("Game")
const Game = Schema.bind(Schema.fragment({ components: { Health } }), Root)
const Units = Game.Query({ selection: { health: Game.Query.write(Health) } })

const Spawn = Game.System(
  "Game/Spawn",
  { commands: Game.System.commands(Game.System.spawns(Health)) },
  ({ commands }) => { commands.spawn(Game.Command.spawn([Health, { hp: 10 }])) }
)
const LoadHealth = Game.System("Game/LoadHealth", { queries: { units: Units } }, ({ queries }) => {
  const unit = queries.units.single()
  if (!unit.ok) return
  // Breaking the rule: the loaded value is below the schema's minimum, and nothing reads the failed Result.
  queries.units.setRaw(unit.value, "health", { hp: -3 })
})
const setup = Game.Schedule(Spawn, Game.Schedule.applyDeferred())
const update = Game.Schedule(LoadHealth)

export const lintTarget = () => {
  const made = Game.Runtime.make({ services: Game.Runtime.services(), debug: Debug.enable({ hostClock: HostClock.test() }) })
  if (!made.ok) throw new Error(JSON.stringify(made.error))
  const runtime = made.value
  // The lint is about what ran: an unread failed Result is listed once its system has run again, or a later tick has ended.
  for (const schedule of [setup, update, update]) {
    const ticked = runtime.tick(schedule)
    if (!ticked.ok) throw new Error(JSON.stringify(ticked.error))
  }
  return { runtime, schedules: { setup, update } }
}
