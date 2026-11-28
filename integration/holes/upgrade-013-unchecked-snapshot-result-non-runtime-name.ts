// Rule (playbooks/state-and-upgrades.md 0.13): "runtime.snapshot() and checksum() return a Result; passing unchecked to unknown/any passes the Result itself."
import { Descriptor, Schema } from "@typeonce/ritmo"
import { z } from "zod"

const Pos = Descriptor.ConstructedComponent(z.object({ x: z.number() }))("Game/Pos")
const Root = Schema.defineRoot("Game")
const Game = Schema.bind(Schema.fragment({ components: { Pos } }), Root)
// Notice: receiver named `world` instead of `runtime` (bypassing default runtimePattern!)
const world = Game.Runtime.make({ services: Game.Runtime.services() }).value
const persist = (data: unknown): void => { void data }

// Breaking the rule: passing Result from snapshot()/checksum() unchecked to unknown-accepting function on a receiver named `world`.
persist(world.snapshot())
persist(world.checksum())
