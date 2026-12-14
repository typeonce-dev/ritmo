// Rule (playbooks/ui-and-render.md step 4 & SKILL.md): "Cosmetic randomness draws from its own Random.make stream, never the world's random resource; renderers never change saved world state."
import { Debug, Descriptor, HostClock, Random, Schema } from "@typeonce/ritmo"
import { z } from "zod"

const Rng = Descriptor.ConstructedResource(Random.codec)("Game/Rng")
const Score = Descriptor.ConstructedResource(z.number())("Game/Score")
const Root = Schema.defineRoot("Game")
const Game = Schema.bind(Schema.fragment({ resources: { Rng, Score } }), Root)

const Sim = Game.System("Game/Sim", { resources: { rng: Game.System.writeResource(Rng), score: Game.System.readResource(Score) } }, ({ resources }) => {
  void Random.draw(resources.rng).next()
  void resources.score.get()
})
// Breaking the rule: render system (passed to describe) writes the world's saved Rng and Score resources!
const Draw = Game.System("Game/Draw", { resources: { rng: Game.System.writeResource(Rng), score: Game.System.writeResource(Score) } }, ({ resources }) => {
  void Random.draw(resources.rng).next()
  resources.score.set(999)
})
const update = Game.Schedule(Sim)
const render = Game.Schedule(Draw)

export const lintTarget = () => {
  const made = Game.Runtime.make({
    services: Game.Runtime.services(),
    resources: { Rng: Random.seed(1), Score: 0 },
    debug: Debug.enable({ hostClock: HostClock.test() })
  })
  if (!made.ok) throw new Error(JSON.stringify(made.error))
  return { runtime: made.value, schedules: { update }, describe: { render } }
}
