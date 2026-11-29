// Rule (playbooks/state-and-upgrades.md step 3): "When the saved shape changes, add a step to Snapshot.migrations(...)." [2-PLACES]
import { Descriptor, HostClock, Schema, Snapshot } from "@typeonce/ritmo"
import { z } from "zod"

// Schema v2 added `mana` without adding a Snapshot.migration step (saves stay at gameVersion 0).
const Hero = Descriptor.ConstructedComponent(z.object({ hp: z.number(), mana: z.number() }))("Game/Hero")
const Root = Schema.defineRoot("Game")
const Game = Schema.bind(Schema.fragment({ components: { Hero } }), Root)
const Tick = Game.System("Game/Tick", { queries: { heroes: Game.Query({ selection: { hero: Game.Query.read(Hero) } }) } }, ({ queries }) => {
  void queries.heroes.each()
})
const update = Game.Schedule(Tick)

export const lintTarget = () => ({
  runtime: Game.Runtime.make({
    services: Game.Runtime.services(),
    saves: Snapshot.migrations("0000000000000000", Snapshot.migration(1, "1111111111111111", (s) => s)),
    debug: { hostClock: HostClock.test() }
  }).value,
  schedules: { update }
})
