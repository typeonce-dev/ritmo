// Rule (packages/devtools): enforced devtools lint (event-never-read).
import { Descriptor, HostClock, Schema } from "@typeonce/ritmo"

const Hit = Descriptor.Event<{ readonly amount: number }>()("Game/Hit")
const Root = Schema.defineRoot("Game")
const Game = Schema.bind(Schema.fragment({ events: { Hit } }), Root)
const Emit = Game.System("Game/Emit", { events: { hit: Game.System.writeEvent(Hit) } }, ({ events }) => {
  events.hit.emit({ amount: 1 })
})
const update = Game.Schedule(Emit)

export const lintTarget = () => ({
  runtime: Game.Runtime.make({ services: Game.Runtime.services(), debug: { hostClock: HostClock.test() } }).value,
  schedules: { update }
})
