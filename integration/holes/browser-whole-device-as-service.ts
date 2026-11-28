// Rule (packages/browser/README.md:9): "Declare the source service as InputCapture.SourceOf<typeof device>, not the whole device with rebind and dispose."
import { Descriptor, Schema } from "@typeonce/ritmo"
import { InputCapture, Keyboard } from "@typeonce/ritmo-browser"

const bindings = { jump: [" "] } as const
// Breaking the rule: declaring the whole Keyboard.Actions<...> (with rebind/dispose) as a Service passed to InputCapture.system!
const Keys = Descriptor.Service<Keyboard.Actions<typeof bindings>>()("Game/Keys")
const Input = Descriptor.TransientResource<InputCapture.SnapshotOf<typeof Keys>>()("Game/Input")
const Root = Schema.defineRoot("Game")
const Game = Schema.bind(Schema.fragment({ resources: { Input } }), Root)

export const Capture = InputCapture.system(Game, {
  name: "Game/Capture",
  source: Keys,
  resource: Input
})
