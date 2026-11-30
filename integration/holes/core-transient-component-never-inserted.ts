// Rule (packages/core/src/Descriptor.ts, TransientComponent): "a transient component set only at spawn is gone for good after a load."
import { Descriptor, HostClock, Schema } from "@typeonce/ritmo"
import { z } from "zod"

const Health = Descriptor.ConstructedComponent(z.object({ hp: z.number() }))("Game/Health")
const Position = Descriptor.TransientComponent<{ readonly x: number; readonly y: number }>()("Game/Position")
const Root = Schema.defineRoot("Game")
const Game = Schema.bind(Schema.fragment({ components: { Health, Position } }), Root)

const Spawn = Game.System("Game/Spawn", { commands: Game.System.commands(Game.System.spawns(Health, Position)) }, ({ commands }) => {
  commands.spawn(Game.Command.spawn([Health, { hp: 3 }], [Position, { x: 0, y: 0 }]))
})
// Breaking the rule: Health is saved, Position is not, and no system inserts Position again,
// so after runtime.restore(...) Move matches no entity.
const Move = Game.System("Game/Move", {
  queries: { movers: Game.Query({ selection: { position: Game.Query.write(Position), health: Game.Query.read(Health) } }) }
}, ({ queries }) => {
  const { data } = queries.movers
  for (const entity of queries.movers.each()) data.position.update(entity, (position) => ({ x: position.x + 1, y: position.y }))
})

export const lintTarget = () => ({
  runtime: Game.Runtime.make({
    services: Game.Runtime.services(),
    debug: { hostClock: HostClock.test() }
  }).value,
  schedules: { setup: Game.Schedule(Spawn, Game.Schedule.applyDeferred()), update: Game.Schedule(Move) }
})
