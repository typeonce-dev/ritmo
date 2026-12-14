// Rule (packages/devtools/src/Replay.ts:185): "Sinks name files from hostClock (wall time), so use HostClock.standard, not a page-relative clock like BrowserHostClock."
import { Clock, Debug, Descriptor, Schema } from "@typeonce/ritmo"
import { BrowserHostClock } from "@typeonce/ritmo-browser"
import { Replay } from "@typeonce/ritmo-devtools"
import { z } from "zod"

const Pos = Descriptor.ConstructedComponent(z.object({ x: z.number() }))("Game/Pos")
const Root = Schema.defineRoot("Game")
const Game = Schema.bind(Schema.fragment({ components: { Pos } }), Root)
const update = Game.Schedule(Game.System("Game/Tick", {}, () => {}))

declare const win: BrowserHostClock.Host
const hostClock = BrowserHostClock.make(win)
const runtime = Game.Runtime.make({ services: Game.Runtime.services(), debug: Debug.enable({ hostClock }) }).value

// Breaking the rule: passing page-relative BrowserHostClock as Replay.recorder's wall-time hostClock!
export const recorder = Replay.recorder(runtime, {
  schedule: update,
  name: "update",
  keep: 10,
  step: Clock.hz(60),
  sink: Replay.memorySink(),
  hostClock
})
