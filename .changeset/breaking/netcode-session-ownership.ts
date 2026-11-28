import { Clock, Descriptor, HostClock, Schema } from "@typeonce/ritmo"
import { Netcode, WebSocketNetworkLink } from "@typeonce/ritmo-netcode"
import { z } from "zod"

const step = Clock.hz(60)
const Time = Clock.resource("Game/Time", step)
const Hit = Descriptor.Event<{ readonly amount: number }>()("Game/Hit")
const Input = z.object({ dx: z.int() })
const Seats = Descriptor.Service<Netcode.Source<z.infer<typeof Input>>>()("Game/Seats")
const Root = Schema.defineRoot("Game")
const Game = Schema.bind(Schema.fragment({ resources: { Time }, events: { Hit } }), Root)
const Advance = Clock.system(Game, { name: "Game/Advance", resource: Time })
const simulate = Game.Schedule(Advance)
const ReadHit = Game.System("Game/ReadHit", { events: { hit: Game.System.readEvent(Hit) } }, () => {})
const renderWithEvents = Game.Schedule(ReadHit)
declare const seats: Netcode.Seats<z.infer<typeof Input>>
declare const ws: WebSocket
declare const session: Netcode.Session<z.infer<typeof Input>, typeof Game.schema, any, any, any>

// ---case seats.source removed---
export const oldSource = seats.source

// ---case Netcode.rollback with pre-built runtime instead of factory---
const made = Game.Runtime.make({ services: Game.Runtime.services(), resources: { Time: Clock.start(step) }, checkpoints: 16 })
if (made.ok) {
  Netcode.rollback(made.value, { simulate, seats, seat: 0, links: [], hostClock: HostClock.test(), step, hidden: "none" })
}

// ---case Netcode.rollback missing required hidden option---
Netcode.rollback(
  (source) => {
    const r = Game.Runtime.make({ services: Game.Runtime.services(Game.Runtime.service(Seats, source)), resources: { Time: Clock.start(step) }, checkpoints: 16 })
    if (!r.ok) throw new Error("fail")
    return r.value
  },
  { simulate, seats, seat: 0, links: [], hostClock: HostClock.test(), step }
)

// ---case HiddenOptions.then renamed to policy---
Netcode.rollback(
  (source) => {
    const r = Game.Runtime.make({ services: Game.Runtime.services(Game.Runtime.service(Seats, source)), resources: { Time: Clock.start(step) }, checkpoints: 16 })
    if (!r.ok) throw new Error("fail")
    return r.value
  },
  {
    simulate,
    seats,
    seat: 0,
    links: [],
    hostClock: HostClock.test(),
    step,
    hidden: { visibility: { hidden: () => false, subscribe: () => () => {} }, afterMS: 1000, then: "stall" }
  }
)

// ---case session.render rejects event-reading schedule---
session.render(renderWithEvents)

// ---case session.drop rejects negative literal---
session.drop(-1)

// ---case WebSocketNetworkLink.shared rejects reserved prefix literal---
WebSocketNetworkLink.shared(ws).channel.send("\u0001hello")
