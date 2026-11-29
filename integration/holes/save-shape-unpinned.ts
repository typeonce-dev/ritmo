// Gap 2 (saved-shape): a game with saved state and no Snapshot.migrations fails ritmo-devtools lint (save-schema-unpinned).
import { Descriptor, HostClock, Schema } from "@typeonce/ritmo"
import { z } from "zod"

const Hero = Descriptor.ConstructedComponent(z.object({ hp: z.number() }))("Game/Hero")
const Root = Schema.defineRoot("Game")
const Game = Schema.bind(Schema.fragment({ components: { Hero } }), Root)
const Tick = Game.System("Game/Tick", { queries: { heroes: Game.Query({ selection: { hero: Game.Query.read(Hero) } }) } }, ({ queries }) => {
  void queries.heroes.each()
})
const update = Game.Schedule(Tick)

export const lintTarget = () => ({
  runtime: Game.Runtime.make({
    services: Game.Runtime.services(),
    debug: { hostClock: HostClock.test() }
  }).value,
  schedules: { update }
})
