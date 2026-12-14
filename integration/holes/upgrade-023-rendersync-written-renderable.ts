/* oxlint-disable ritmo/keep-simulation-headless -- render fixture, lives in host/render code */
// Rule (playbooks/state-and-upgrades.md 0.23 & packages/render/README.md): "RenderSync makes a node again whenever a system writes its renderable with a new value."
import { Debug, Descriptor, HostClock, Schema } from "@typeonce/ritmo"
import { NodeRegistry, RenderSync } from "@typeonce/ritmo-render"
import { z } from "zod"

const Look = Descriptor.ConstructedComponent(z.object({ frame: z.number() }))("Game/Look")
const Pos = Descriptor.ConstructedComponent(z.object({ x: z.number(), y: z.number() }))("Game/Pos")
const Nodes = Descriptor.Service<NodeRegistry.NodeRegistry<{ x: number; y: number }>>()("Game/Nodes")
const Root = Schema.defineRoot("Game")
const Game = Schema.bind(Schema.fragment({ components: { Look, Pos } }), Root)

const Animate = Game.System(
  "Game/Animate",
  { queries: { actors: Game.Query({ selection: { look: Game.Query.write(Look) } }) } },
  ({ queries }) => {
    for (const { count, look } of queries.actors.each()) {
      for (let i = 0; i < count; i++) {
        look[i] = { frame: look[i]!.frame + 1 }
      }
    }
  }
)
// Breaking the rule: Look is written by Animate every tick, yet passed as RenderSync's renderable!
const Draw = RenderSync.system(Game, {
  name: "Game/Draw",
  renderable: Look,
  transform: Pos,
  registry: Nodes,
  create: () => ({ x: 0, y: 0 }),
  apply: (node, { transform }) => { node.x = transform.x; node.y = transform.y }
})
const update = Game.Schedule(Animate)
const render = Game.Schedule(Draw)

export const lintTarget = () => ({
  runtime: Game.Runtime.make({
    services: Game.Runtime.services(Game.Runtime.service(Nodes, NodeRegistry.make({ attach: () => {}, detach: () => {} }))),
    debug: Debug.enable({ hostClock: HostClock.test() })
  }).value,
  schedules: { update },
  describe: { render }
})
