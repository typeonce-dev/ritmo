// Rule (packages/netcode/src/Netcode.ts): "A runtime handed to Netcode.lockstep must be saveable."
import { Clock, Descriptor, HostClock, Schema } from "@typeonce/ritmo"
import { InputCapture } from "@typeonce/ritmo-browser"
import { MemoryNetworkLink, Netcode } from "@typeonce/ritmo-netcode"
import { z } from "zod"

const Input = z.object({ dx: z.number() })
const Unvalidated = Descriptor.Component<{ readonly x: number }>()("Game/Unvalidated")
const Seats = Descriptor.Service<Netcode.Source<z.infer<typeof Input>>>()("Game/Seats")
const Inputs = Descriptor.TransientResource<InputCapture.SnapshotOf<typeof Seats>>()("Game/Inputs")
const Root = Schema.defineRoot("Game")
const Game = Schema.bind(Schema.fragment({ components: { Unvalidated }, resources: { Inputs } }), Root)
const Capture = InputCapture.system(Game, { name: "Game/Capture", source: Seats, resource: Inputs })
const simulate = Game.Schedule(Capture)

const seats = Netcode.seats(Input, { count: 2, idle: { dx: 0 } })
if (!seats.ok) throw new Error(seats.error.reason)
const links = MemoryNetworkLink.make({ peers: 2, seed: 1, latencyMS: 0, hostClock: HostClock.test() })
if (!links.ok) throw new Error(links.error.field)

export const session = Netcode.lockstep(
  (source) => Game.Runtime.make({
    services: Game.Runtime.services(Game.Runtime.service(Seats, source)),
    resources: { Inputs: [] }
  }).value,
  { simulate, seats: seats.value, seat: 0, links: [links.value[0]!], hostClock: HostClock.test(), step: Clock.hz(60), hidden: "none" }
)
