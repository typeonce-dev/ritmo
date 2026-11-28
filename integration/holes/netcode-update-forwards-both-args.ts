// Rule (playbooks/netcode.md): "A game's own update that wraps session.update passes the loop's two arguments through."
import { Clock, Descriptor, FixedLoop, HostClock, Schema } from "@typeonce/ritmo"
import { InputCapture } from "@typeonce/ritmo-browser"
import { MemoryNetworkLink, Netcode } from "@typeonce/ritmo-netcode"
import { z } from "zod"

const Input = z.object({ dx: z.number() })
const Seats = Descriptor.Service<Netcode.Source<z.infer<typeof Input>>>()("Game/Seats")
const Inputs = Descriptor.TransientResource<InputCapture.SnapshotOf<typeof Seats>>()("Game/Inputs")
const Root = Schema.defineRoot("Game")
const Game = Schema.bind(Schema.fragment({ resources: { Inputs } }), Root)
const simulate = Game.Schedule(InputCapture.system(Game, { name: "Game/Capture", source: Seats, resource: Inputs }))

const seats = Netcode.seats(Input, { count: 2, idle: { dx: 0 } })
if (!seats.ok) throw new Error(seats.error.reason)
const links = MemoryNetworkLink.make({ peers: 2, seed: 1, latencyMS: 0, hostClock: HostClock.test() })
if (!links.ok) throw new Error(links.error.field)
const runtime = Game.Runtime.make({
  services: Game.Runtime.services(Game.Runtime.service(Seats, seats.value.source)),
  resources: { Inputs: [] }
}).value
const session = Netcode.rollback(runtime, {
  simulate, seats: seats.value, seat: 0, links: [links.value[0]!], hostClock: HostClock.test(), step: Clock.hz(60)
})
if (!session.ok) throw new Error(session.error.reason)

const tick = session.value.update({ input: () => ({ dx: 0 }), onHalted: () => {} })
declare const source: FixedLoop.TickSource
// Breaking the rule: calling tick(seconds) without the second `at` argument.
FixedLoop.start({
  source,
  step: Clock.hz(60),
  maxFrameSeconds: 0.25,
  maxStepsPerFrame: 5,
  update: (seconds) => tick(seconds),
  render: () => {},
  onFailure: () => {}
})
