// Regression fixture: a game whose saved state uses Ritmo-owned descriptors (Clock.resource, Random.codec, Tag, EntityState) plus one library schema passes ritmo-devtools lint cleanly and prints its fingerprint.
import { Clock, Debug, Descriptor, HostClock, Random, Schema, Snapshot } from "@typeonce/ritmo"
import { z } from "zod"

const step = Clock.hz(60)
const Time = Clock.resource("OwnedHole/Time", step)
const Rng = Descriptor.ConstructedResource(Random.codec)("OwnedHole/Rng")
const Hero = Descriptor.Tag("OwnedHole/Hero")
const Mode = Descriptor.EntityState("OwnedHole/Mode", {
  Idle: {},
  Moving: z.object({ speed: z.number().min(0) })
})
const Label = Descriptor.ConstructedComponent(z.object({ text: z.string() }))("OwnedHole/Label")
const Root = Schema.defineRoot("OwnedHole")
const Game = Schema.bind(
  Schema.fragment({
    components: { Hero, Mode, Label },
    resources: { Time, Rng }
  }),
  Root
)
const Advance = Clock.system(Game, { name: "OwnedHole/Advance", resource: Time })
const Step = Game.System("OwnedHole/Step", {
  queries: {
    heroes: Game.Query({
      selection: { mode: Game.Query.read(Mode), label: Game.Query.read(Label) },
      with: [Hero]
    })
  },
  resources: { rng: Game.System.writeResource(Rng) }
}, ({ queries, resources }) => {
  void Random.draw(resources.rng).next()
  for (const { count, mode, label } of queries.heroes.each()) {
    for (let i = 0; i < count; i++) {
      void mode[i]
      void label[i]
    }
  }
})
const update = Game.Schedule(Advance, Step)

export const lintTarget = () => {
  const made = Game.Runtime.make({
    services: Game.Runtime.services(),
    resources: { Time: Clock.start(step), Rng: Random.seed(1) },
    saves: Snapshot.migrations("fa4ead425df67790"),
    debug: Debug.enable({ hostClock: HostClock.test() })
  })
  if (!made.ok) throw new Error(JSON.stringify(made.error))
  return { runtime: made.value, schedules: { update } }
}
