// Rule (playbooks/netcode.md): "Effects come from session.events(...), never from host systems reading the world's events." [2-APIS]
import { Clock, Descriptor, HostClock, Schema } from "@typeonce/ritmo"
import { InputCapture } from "@typeonce/ritmo-browser"
import { MemoryNetworkLink, Netcode } from "@typeonce/ritmo-netcode"
import { z } from "zod"

const Input = z.object({ dx: z.number() })
const Seats = Descriptor.Service<Netcode.Source<z.infer<typeof Input>>>()("Game/Seats")
const Inputs = Descriptor.TransientResource<InputCapture.SnapshotOf<typeof Seats>>()("Game/Inputs")
const Hit = Descriptor.Event<{ readonly damage: number }>()("Game/Hit")
const Root = Schema.defineRoot("Game")
const Game = Schema.bind(Schema.fragment({ resources: { Inputs }, events: { Hit } }), Root)
const Capture = InputCapture.system(Game, { name: "Game/Capture", source: Seats, resource: Inputs })
const simulate = Game.Schedule(Capture)
const HostHitSystem = Game.System("Game/HostHit", { events: { hit: Game.System.readEvent(Hit) } }, ({ events }) => {
  void events.hit.all()
})
const render = Game.Schedule(HostHitSystem)

const seats = Netcode.seats(Input, { count: 2, idle: { dx: 0 } })
if (!seats.ok) throw new Error(seats.error.reason)
const links = MemoryNetworkLink.make({ peers: 2, seed: 1, latencyMS: 0, hostClock: HostClock.test() })
if (!links.ok) throw new Error(links.error.field)
const session = Netcode.rollback(
  (source) => Game.Runtime.make({
    services: Game.Runtime.services(Game.Runtime.service(Seats, source)),
    resources: { Inputs: [] }
  }).value,
  { simulate, seats: seats.value, seat: 0, links: [links.value[0]!], hostClock: HostClock.test(), step: Clock.hz(60), hidden: "none" }
)
if (!session.ok) throw new Error(session.error.reason)

// Host schedule reading world events under a netcode session does not compile!
session.value.render(render)
