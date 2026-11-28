// Rule (playbooks/netcode.md): "Remote input never goes through runtime.send." [2-APIS]
import { Clock, Descriptor, HostClock, Schema } from "@typeonce/ritmo"
import { InputCapture } from "@typeonce/ritmo-browser"
import { MemoryNetworkLink, Netcode } from "@typeonce/ritmo-netcode"
import { z } from "zod"

const Input = z.object({ dx: z.number() })
const Seats = Descriptor.Service<Netcode.Source<z.infer<typeof Input>>>()("Game/Seats")
const Inputs = Descriptor.TransientResource<InputCapture.SnapshotOf<typeof Seats>>()("Game/Inputs")
const RemoteClick = Descriptor.Event<{ readonly seat: number }>()("Game/RemoteClick")
const Root = Schema.defineRoot("Game")
const Game = Schema.bind(Schema.fragment({ resources: { Inputs }, events: { RemoteClick } }), Root)
const Capture = InputCapture.system(Game, { name: "Game/Capture", source: Seats, resource: Inputs })
const Handle = Game.System("Game/Handle", { events: { clicks: Game.System.readEvent(RemoteClick) } }, ({ events }) => {
  void events.clicks.all()
})
const simulate = Game.Schedule(Capture, Handle)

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

// Breaking the rule: sending events via runtime.send on a runtime owned by a netcode session.
runtime.send(RemoteClick, { seat: 1 })
