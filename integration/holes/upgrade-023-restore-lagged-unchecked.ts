// Rule (playbooks/state-and-upgrades.md 0.23 & System.ts:912): "a system that mirrors entities rebuilds from queries when its read reports lagged()."
import { Descriptor, HostClock, Schema } from "@typeonce/ritmo"
import { z } from "zod"

const Pos = Descriptor.ConstructedComponent(z.object({ x: z.number() }))("Game/Pos")
const Root = Schema.defineRoot("Game")
const Game = Schema.bind(Schema.fragment({ components: { Pos } }), Root)

// Breaking the rule: reads removed/despawned stream without ever checking lagged().
const Cleanup = Game.System(
  "Game/Cleanup",
  {
    removed: { pos: Game.System.readRemoved(Pos) },
    despawned: { gone: Game.System.readDespawned() }
  },
  ({ removed, despawned }) => {
    for (const id of removed.pos.all()) void id
    for (const id of despawned.gone.all()) void id
  }
)
const update = Game.Schedule(Cleanup)

export const lintTarget = () => ({
  runtime: Game.Runtime.make({ services: Game.Runtime.services(), debug: { hostClock: HostClock.test() } }).value,
  schedules: { update }
})
