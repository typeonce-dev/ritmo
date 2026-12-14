// Rule (packages/devtools/src/Replay.ts:245): "The schedule's source services must not be frozen."
import { Clock, Debug, Descriptor, HostClock, Schema } from "@typeonce/ritmo"
import { Replay } from "@typeonce/ritmo-devtools"
import { InputCapture } from "@typeonce/ritmo-browser"
import { z } from "zod"

const Input = Descriptor.Service<{ readonly snapshot: () => { readonly x: number } }>()("Game/Input")
const Current = Descriptor.TransientResource<{ readonly x: number }>()("Game/Current")
const Pos = Descriptor.ConstructedComponent(z.object({ x: z.number() }))("Game/Pos")
const Root = Schema.defineRoot("Game")
const Game = Schema.bind(Schema.fragment({ components: { Pos }, resources: { Current } }), Root)
const update = Game.Schedule(InputCapture.system(Game, { name: "Game/Capture", source: Input, resource: Current }))

const frozenSource = Object.freeze({ snapshot: () => ({ x: 0 }) })
const runtime = Game.Runtime.make({
  services: Game.Runtime.services(Game.Runtime.service(Input, frozenSource)),
  resources: { Current: { x: 0 } },
  debug: Debug.enable({ hostClock: HostClock.test() })
}).value

// Breaking the rule: passing a frozen input source to Replay.recorder compiles and crashes at runtime when wrapping snapshot!
export const recorder = Replay.recorder(runtime, {
  schedule: update,
  name: "update",
  keep: 5,
  step: Clock.hz(60),
  sink: Replay.memorySink(),
  hostClock: HostClock.standard
})
