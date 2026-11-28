/* oxlint-disable ritmo/keep-simulation-headless -- render fixture, lives in host/render code */
// Rule (packages/render/README.md:90): "A plain Descriptor.Relation does not compile as hierarchy."
import { Descriptor, Schema } from "@typeonce/ritmo"
import { NodeRegistry, RenderSync } from "@typeonce/ritmo-render"
import { z } from "zod"

const Target = Descriptor.Relation("Game/Target", "Game/TargetedBy")
const Look = Descriptor.ConstructedComponent(z.object({ kind: z.string() }))("Game/Look")
const Pos = Descriptor.ConstructedComponent(z.object({ x: z.number(), y: z.number() }))("Game/Pos")
const Nodes = Descriptor.Service<NodeRegistry.NodeRegistry<{ x: number; y: number }>>()("Game/Nodes")
const Root = Schema.defineRoot("Game")
const Game = Schema.bind(Schema.fragment({ components: { Look, Pos }, relations: { Target: Target.relation } }), Root)

export const Draw = RenderSync.system(Game, {
  name: "Game/Draw",
  renderable: Look,
  transform: Pos,
  registry: Nodes,
  hierarchy: Target.relation,
  create: () => ({ x: 0, y: 0 }),
  apply: () => {}
})
