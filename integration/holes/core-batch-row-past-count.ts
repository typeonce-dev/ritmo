// Rule (Query.each JSDoc): "a batch's rows are 0 to count - 1; its columns are as long as the chunk's storage." The oxlint rule no-row-index-past-count reads a loop over a batch's own count; a helper that is handed the column and a row count is out of its sight.
import { Debug, Descriptor, HostClock, Schema } from "@typeonce/ritmo"
import { z } from "zod"

const Health = Descriptor.ConstructedComponent(z.number())("Game/Health")
const Root = Schema.defineRoot("Game")
const Game = Schema.bind(Schema.fragment({ components: { Health } }), Root)
const Units = Game.Query({ selection: { health: Game.Query.write(Health) } })

const Spawn = Game.System(
  "Game/Spawn",
  { commands: Game.System.commands(Game.System.spawns(Health)) },
  ({ commands }) => {
    for (let unit = 0; unit < 3; unit++) commands.spawn(Game.Command.spawn([Health, 10]))
  }
)

/** Sets rows `0` to `last` of a column, `last` included. */
const fill = (column: { [row: number]: number }, last: number, value: number): void => {
  for (let row = 0; row <= last; row++) column[row] = value
}

const Heal = Game.System("Game/Heal", { queries: { units: Units } }, ({ queries }) => {
  for (const { count, health } of queries.units.each()) {
    // Breaking the rule: the helper takes the last row, and is given how many there are. Row `count` is no entity's; the write lands in the chunk's spare storage and nothing throws.
    fill(health, count, 100)
  }
})
const setup = Game.Schedule(Spawn, Game.Schedule.applyDeferred())
const update = Game.Schedule(Heal)

export const lintTarget = () => {
  const runtime = Game.Runtime.make({ services: Game.Runtime.services(), debug: Debug.enable({ hostClock: HostClock.test() }) }).value
  // The lint is about what ran: the row is found as the run that assigned it commits.
  for (const schedule of [setup, update]) {
    const ticked = runtime.tick(schedule)
    if (!ticked.ok) throw new Error(JSON.stringify(ticked.error))
  }
  return { runtime, schedules: { setup, update } }
}
