/* oxlint-disable ritmo/keep-simulation-headless -- render fixture, lives in host/render code */
// Rule (packages/render/README.md:36): "Declare both parameters on NodeRegistry.make({ attach }): a one-parameter attach still compiles but puts every node on the root."
import { Descriptor, Schema } from "@typeonce/ritmo"
import { NodeRegistry, RenderSync } from "@typeonce/ritmo-render"
import { z } from "zod"

interface BoxNode { children: Array<BoxNode> }
const rootNode: BoxNode = { children: [] }

// Breaking the rule: one-parameter attach ignores `parent`, yet passes into a hierarchy RenderSync!
const registry = NodeRegistry.make<BoxNode>({
  attach: (node) => { rootNode.children.push(node) },
  detach: () => {}
})
const { relation: Attached } = Descriptor.Hierarchy("Game/Attached", "Game/Attachments")
const Look = Descriptor.ConstructedComponent(z.object({ kind: z.string() }))("Game/Look")
const Pos = Descriptor.ConstructedComponent(z.object({ x: z.number(), y: z.number() }))("Game/Pos")
const Nodes = Descriptor.Service<NodeRegistry.NodeRegistry<BoxNode>>()("Game/Nodes")
const Root = Schema.defineRoot("Game")
const Game = Schema.bind(Schema.fragment({ components: { Look, Pos }, relations: { Attached } }), Root)

export const Draw = RenderSync.system(Game, {
  name: "Game/Draw",
  renderable: Look,
  transform: Pos,
  registry: Nodes,
  hierarchy: Attached,
  create: () => ({ children: [] }),
  apply: () => {}
})
export const svc = Game.Runtime.service(Nodes, registry)
