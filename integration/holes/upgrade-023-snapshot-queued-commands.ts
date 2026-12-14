// Rule (playbooks/state-and-upgrades.md 0.23): "runtime.snapshot() and checksum() fail with QueuedCommands while a command waits for a marker: end the schedule with applyDeferred()."
import { Debug, Descriptor, HostClock, Schema } from "@typeonce/ritmo"
import { z } from "zod"

const Pos = Descriptor.ConstructedComponent(z.object({ x: z.number() }))("Game/Pos")
const Root = Schema.defineRoot("Game")
const Game = Schema.bind(Schema.fragment({ components: { Pos } }), Root)
const Spawner = Game.System(
  "Game/Spawner",
  { commands: Game.System.commands(Game.System.spawns(Pos)) },
  ({ commands }) => { commands.spawn(Game.Command.spawn([Pos, { x: 0 }])) }
)
// Breaking the rule: schedule has a system with commands and no trailing Game.Schedule.applyDeferred().
const update = Game.Schedule(Spawner)

export const lintTarget = () => ({
  runtime: Game.Runtime.make({ services: Game.Runtime.services(), debug: Debug.enable({ hostClock: HostClock.test() }) }).value,
  schedules: { update }
})
