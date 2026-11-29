// Gap 3 (saved-shape): a schema library without Standard JSON Schema v1 fails loudly instead of falling back to { vendor }.
import { Descriptor, HostClock, Schema } from "@typeonce/ritmo"
import type { StandardSchema } from "@typeonce/ritmo/Descriptor"

const opaqueCodec: StandardSchema<{ hp: number }, { hp: number }> = {
  "~standard": {
    version: 1,
    vendor: "custom-no-json-schema",
    validate: (raw) => ({ value: raw as { hp: number } })
  }
}

const Hero = Descriptor.ConstructedComponent(opaqueCodec)("Game/Hero")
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
