// Rule (packages/core/src/Runtime.ts:327): "bound its parameter by RuntimeServices, never RuntimeServices<any>."
import { Descriptor, Schema } from "@typeonce/ritmo"
import type { RuntimeServices } from "@typeonce/ritmo/Runtime"

const Audio = Descriptor.Service<{ readonly play: () => void }>()("Game/Audio")
const Root = Schema.defineRoot("Game")
const Game = Schema.bind(Schema.fragment({}), Root)
const Play = Game.System("Game/Play", { services: { audio: Game.System.service(Audio) } }, ({ services }) => {
  services.audio.play()
})
const update = Game.Schedule(Play)

// Breaking the rule: widening services parameter to RuntimeServices<any> disables missing-service checks!
export const makeGame = (services: RuntimeServices<any>) => {
  const runtime = Game.Runtime.make({ services }).value
  return { runtime, update }
}
export const broken = makeGame(Game.Runtime.services())
const ran = broken.runtime.tick(broken.update)
if (!ran.ok) throw new Error(JSON.stringify(ran.error))
