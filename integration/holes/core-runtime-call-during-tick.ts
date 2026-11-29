// Rule (Runtime.ts:2765-3419): "Calling runtime.send/tick/snapshot/restore/checkpoint/rewind/inspect/events while a schedule is running throws."
import { Descriptor, Schema } from "@typeonce/ritmo"
import { z } from "zod"

const Ping = Descriptor.Event<number>()("Game/Ping")
const Pos = Descriptor.ConstructedComponent(z.object({ x: z.number() }))("Game/Pos")
const Root = Schema.defineRoot("Game")
const Game = Schema.bind(Schema.fragment({ components: { Pos }, events: { Ping } }), Root)

let runDuringTick: (() => void) | undefined
const Bad = Game.System("Game/Bad", {}, () => {
  runDuringTick?.()
})
const update = Game.Schedule(Bad)
const runtime = Game.Runtime.make({ services: Game.Runtime.services() }).value

// Breaking the rule: calling runtime.send/snapshot inside a running schedule compiles and throws at runtime.
runDuringTick = () => {
  runtime.send(Ping, 1)
  const snap = runtime.snapshot()
  void snap
}
const ran = runtime.tick(update)
if (!ran.ok) throw new Error(JSON.stringify(ran.error))
