// Rule (packages/oxlint-plugin): enforced oxlint rule ritmo/handle-runtime-result on a receiver named `runtime`.
import { Descriptor, Schema } from "@typeonce/ritmo"
import { z } from "zod"

const Pos = Descriptor.ConstructedComponent(z.object({ x: z.number() }))("Game/Pos")
const Root = Schema.defineRoot("Game")
const Game = Schema.bind(Schema.fragment({ components: { Pos } }), Root)
const runtime = Game.Runtime.make({ services: Game.Runtime.services() }).value
const persist = (data: unknown): void => { void data }

persist(runtime.snapshot())
