/**
 * Runtime benchmark cases for render sync systems.
 *
 * The systems run every frame, after the simulation. Nodes are plain objects
 * in a registry over an array layer, so the cases measure the sync
 * bookkeeping (change detection, registry lookups, callbacks) and not any
 * renderer.
 */
import { Descriptor, Schema } from "@typeonce/ritmo"
import { NodeRegistry, RenderSync } from "@typeonce/ritmo-render"
import type { BenchCase } from "../../core/bench/harness.ts"

const N = 10_000

class Node {
  x = 0
  y = 0
  frame = 0
  attached = true
}

const layer = () => {
  let attached = 0
  return NodeRegistry.make<Node>({
    attach: () => {
      attached++
    },
    attachChild: () => {
      attached++
    },
    detach: (node) => {
      attached--
      node.attached = false
    }
  })
}

const Position = Descriptor.TransientComponent<{ x: number; y: number }>()("RenderBench/Position")
const Previous = Descriptor.TransientComponent<{ x: number; y: number }>()("RenderBench/Previous")
const Frame = Descriptor.TransientComponent(0)("RenderBench/Frame")
const Sprite = Descriptor.TransientComponent<{ texture: string }>()("RenderBench/Sprite")
const Nodes = Descriptor.Service<NodeRegistry.HierarchicalNodeRegistry<Node>>()("RenderBench/Nodes")
const Clock = Descriptor.Service<{ alpha: number }>()("RenderBench/Clock")

const { relation: Attached } = Descriptor.Hierarchy("RenderBench/Attached", "RenderBench/Attachments")

const Root = Schema.defineRoot("RenderBench")
const Game = Schema.bind(Schema.fragment({ components: { Position, Previous, Frame, Sprite }, relations: { Attached } }), Root)

const Sync = RenderSync.system(Game, {
  name: "RenderBench/Sync",
  renderable: Sprite,
  transform: Position,
  registry: Nodes,
  redrawOn: [Frame],
  create: () => new Node(),
  apply: (node, { transform }) => {
    node.x = transform.x
    node.y = transform.y
  }
})

const Nested = Descriptor.Service<NodeRegistry.HierarchicalNodeRegistry<Node>>()("RenderBench/Nested")

const SyncTree = RenderSync.system(Game, {
  name: "RenderBench/SyncTree",
  renderable: Sprite,
  transform: Position,
  registry: Nested,
  hierarchy: Attached,
  create: () => new Node(),
  apply: (node, { transform }) => {
    node.x = transform.x
    node.y = transform.y
  }
})

const Interpolate = RenderSync.interpolate(Game, {
  name: "RenderBench/Interpolate",
  registry: Nodes,
  previous: Previous,
  current: Position,
  clock: Clock,
  place: (node, { x, y }) => {
    node.x = x
    node.y = y
  }
})

const makeRuntime = () => Game.Runtime.make({
  services: Game.Runtime.services(
    Game.Runtime.service(Nodes, layer()),
    Game.Runtime.service(Nested, layer()),
    Game.Runtime.service(Clock, { alpha: 0.5 })
  )
}).value

const SpawnSprites = (count: number) => Game.System("RenderBench/SpawnSprites", { commands: Game.System.commands(Game.System.spawns(Position, Previous, Frame, Sprite)) }, ({ commands }) => {
  for (let index = 0; index < count; index++) {
    commands.spawn(Game.Command.spawn(
      [Position, { x: index, y: index }],
      [Previous, { x: index, y: index }],
      [Frame, 0],
      [Sprite, { texture: "hero" }]
    ))
  }
})

// Half of the entities are parents, each with one child.
const SpawnTree = (count: number) => Game.System("RenderBench/SpawnTree", { commands: Game.System.commands(Game.System.spawns(Position, Sprite), Game.System.relates(Attached)) }, ({ commands }) => {
  for (let index = 0; index < count; index += 2) {
    const parent = commands.spawn(Game.Command.spawn([Position, { x: index, y: index }], [Sprite, { texture: "tank" }]))
    commands.spawn(Game.Command.relate(Game.Command.spawn([Position, { x: 1, y: 0 }], [Sprite, { texture: "turret" }]), Attached, parent))
  }
})

const Movers = Game.Query({
  selection: { position: Game.Query.write(Position) }
})

const changed: BenchCase = {
  name: "render/sync-1k-changed-of-10k",
  description: "Sync 10k rendered entities after 1k of them moved",
  critical: true,
  setup: () => {
    const runtime = makeRuntime()
    runtime.tick(Game.Schedule(SpawnSprites(N), Game.Schedule.applyDeferred(), Sync))
    let frame = 0
    const Move = Game.System("RenderBench/Move", { queries: { movers: Movers } }, ({ queries }) => {
      frame++
      const target = frame % 10
      let index = 0
      for (const { count, position } of queries.movers.each()) {
        for (let i = 0; i < count; i++) {
          if (index++ % 10 === target) {
            const p = position[i]!
            position[i] = { x: p.x + 1, y: p.y }
          }
        }
      }
    })
    const schedule = Game.Schedule(Move, Sync)
    return { run: () => runtime.tick(schedule) }
  }
}

const tree: BenchCase = {
  name: "render/sync-hierarchy-1k-changed-of-10k",
  description: "Sync 10k rendered entities, 5k of them children attached under their parents' nodes, after 1k of them moved",
  setup: () => {
    const runtime = makeRuntime()
    runtime.tick(Game.Schedule(SpawnTree(N), Game.Schedule.applyDeferred(), SyncTree))
    let frame = 0
    const Move = Game.System("RenderBench/MoveTree", { queries: { movers: Movers } }, ({ queries }) => {
      frame++
      const target = frame % 10
      let index = 0
      for (const { count, position } of queries.movers.each()) {
        for (let i = 0; i < count; i++) {
          if (index++ % 10 === target) {
            const p = position[i]!
            position[i] = { x: p.x + 1, y: p.y }
          }
        }
      }
    })
    const schedule = Game.Schedule(Move, SyncTree)
    return { run: () => runtime.tick(schedule) }
  }
}

const churn: BenchCase = {
  name: "render/sync-spawn-despawn-500",
  description: "Sync nodes for 500 spawns and 500 despawns in a world of 5k rendered entities",
  setup: () => {
    const runtime = makeRuntime()
    runtime.tick(Game.Schedule(SpawnSprites(5_000), Game.Schedule.applyDeferred(), Sync))
    const Rendered = Game.Query({ selection: { sprite: Game.Query.read(Sprite) } })
    const Despawn = Game.System("RenderBench/Despawn", { queries: { rendered: Rendered }, commands: Game.System.commands(Game.System.despawns(Sprite)) }, ({ queries, commands }) => {
      let left = 500
      for (const { count, entities } of queries.rendered.each()) {
        const take = count < left ? count : left
        for (let i = 0; i < take; i++) commands.despawn(entities[i]!)
        left -= take
        if (left === 0) break
      }
    })
    const schedule = Game.Schedule(Despawn, SpawnSprites(500), Game.Schedule.applyDeferred(), Sync)
    return { run: () => runtime.tick(schedule) }
  }
}

const interpolate: BenchCase = {
  name: "render/interpolate-10k",
  description: "Place 10k nodes between their previous and current positions",
  critical: true,
  setup: () => {
    const runtime = makeRuntime()
    runtime.tick(Game.Schedule(SpawnSprites(N), Game.Schedule.applyDeferred(), Sync))
    const schedule = Game.Schedule(Interpolate)
    return { run: () => runtime.tick(schedule) }
  }
}

export const cases: ReadonlyArray<BenchCase> = [
  changed,
  tree,
  churn,
  interpolate
]
