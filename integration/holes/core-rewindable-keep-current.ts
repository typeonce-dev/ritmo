// Rule (Checkpoint.ts:165): "Checkpoint.rewindable: a system must read current each run and never keep it."
import { Checkpoint, Descriptor, Schema } from "@typeonce/ritmo"

interface PhysicsWorld { step: () => void }
const Physics = Descriptor.Service<Checkpoint.Rewindable<PhysicsWorld, number, never>>()("Game/Physics")
const Root = Schema.defineRoot("Game")
const Game = Schema.bind(Schema.fragment({}), Root)

// Breaking the rule: keeping services.physics.current in a module variable across runs!
let keptWorld: PhysicsWorld | undefined
export const StepPhysics = Game.System(
  "Game/StepPhysics",
  { services: { physics: Game.System.service(Physics) } },
  ({ services }) => {
    keptWorld ??= services.physics.current
    keptWorld.step()
  }
)
