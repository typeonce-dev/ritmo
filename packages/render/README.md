# `@typeonce/ritmo-render`

Renderer-agnostic entity-to-node mirroring for ritmo: a render-node registry keyed by entity (`NodeRegistry`), a system that creates, updates, and destroys renderer nodes from ECS entities (`RenderSync.system`), and a system that draws fixed-step movement smoothly between steps (`RenderSync.interpolate`).

```sh
pnpm add @typeonce/ritmo-render @typeonce/ritmo
```

The package imports no renderer. You say what attaching and releasing a node means, and what a node looks like; it owns the bookkeeping (one node per entity, created, re-applied, and destroyed in step with the world). For example with Three.js:

<!-- example-check:
declare class Mesh {
  constructor(geometry: unknown, material: unknown)
  readonly position: { set(x: number, y: number, z: number): void }
  add(child: Mesh): void
  removeFromParent(): void
}
declare const geometry: unknown, materials: Record<string, unknown>, scene: { add(mesh: Mesh): void }
const Renderable = Descriptor.ConstructedComponent(z.object({ material: z.string() }))("Game/Renderable")
const _game = () => Schema.bind(Schema.fragment({ components: { Position, Renderable } }), Root)
declare const Game: ReturnType<typeof _game>
-->
```ts
import { Descriptor } from "@typeonce/ritmo"
import { NodeRegistry, RenderSync } from "@typeonce/ritmo-render"

const Meshes = Descriptor.Service<NodeRegistry.HierarchicalNodeRegistry<Mesh>>()("Game/Meshes")

const Render = RenderSync.system(Game, {
  name: "Game/Render",
  renderable: Renderable,
  transform: Position,
  registry: Meshes,
  create: ({ renderable }) => new Mesh(geometry, materials[renderable.material]),
  apply: (mesh, { transform }) => mesh.position.set(transform.x, 0, transform.y)
})

const made = Game.Runtime.make({
  services: Game.Runtime.services(
    Game.Runtime.service(Meshes, NodeRegistry.make<Mesh>({
      attach: (mesh) => scene.add(mesh),
      attachChild: (mesh, parent) => parent.add(mesh),
      detach: (mesh) => mesh.removeFromParent()
    }))
  )
})
if (!made.ok) throw new Error("failed to start runtime")
const runtime = made.value
```

`attach(node)` adds a node to the scene root. Pass `attachChild(node, parent)` as well to build a `HierarchicalNodeRegistry<Node>` that nests child entities under their parent's node (`RenderSync.system` requires a `HierarchicalNodeRegistry` whenever `hierarchy` is set). Both must take a node out of any parent it is already in, as Three.js's `add` and Pixi's `addChild` do.

## What goes in the renderable

A node follows its renderable. `create` builds the node from the renderable's value, and when an entity's value is no longer the one its node was made from (a system wrote another one, or after a rewind another entity holds an id already drawn), the node is destroyed and made again from the new value, then `apply` runs. Writing an equal value keeps the node: values are compared as plain data.

Making a node costs more than applying one, so split the data by how often it changes:

- The renderable holds what decides which node to make: a kind, a texture, a mesh, a material.
- What changes while the node lives (an animation frame, a tint, a facing) goes in other components, listed in `redrawOn` and set by `apply`.

<!-- example-check:
declare class AnimatedSprite {
  constructor(sheet: unknown)
  readonly position: { set(x: number, y: number): void }
  gotoAndStop(frame: number): void
}
declare const sheets: Record<"hero" | "slime", unknown>
const Sprites = Descriptor.Service<NodeRegistry.NodeRegistry<AnimatedSprite>>()("Game/Sprites")
const _game = () => Schema.bind(Schema.fragment({ components: { Position, Look, Frame } }), Root)
declare const Game: ReturnType<typeof _game>
-->
```ts
const Look = Descriptor.ConstructedComponent(z.object({ character: z.enum(["hero", "slime"]) }))("Game/Look") // which sprite sheet, saved
const Frame = Descriptor.TransientComponent<number>()("Game/Frame") // changes every few ticks, not saved

const Render = RenderSync.system(Game, {
  name: "Game/Render",
  renderable: Look,
  transform: Position,
  registry: Sprites,
  select: { frame: Game.Query.read(Frame) },
  redrawOn: [Frame],
  create: ({ renderable }) => new AnimatedSprite(sheets[renderable.character]),
  apply: (sprite, { transform, data }) => {
    sprite.position.set(transform.x, transform.y)
    sprite.gotoAndStop(data.frame.get())
  }
})
```

A `frame` field inside `Look` would make the sprite again each time it moved on.

## Hierarchies

A part that moves with its entity (a turret on a tank, a name over a head) is a child entity in a `Descriptor.Hierarchy`. Pass the hierarchy to `RenderSync.system` and each child's node is attached under its parent's node, so the renderer composes the transforms:

<!-- example-check:
declare class Mesh {
  constructor(geometry: unknown, material: unknown)
  readonly position: { set(x: number, y: number, z: number): void }
}
declare const geometry: unknown, materials: Record<string, unknown>
const Meshes = Descriptor.Service<NodeRegistry.HierarchicalNodeRegistry<Mesh>>()("Game/Meshes")
const Renderable = Descriptor.ConstructedComponent(z.object({ material: z.string() }))("Game/Renderable")
const _game = () => Schema.bind(Schema.fragment({ components: { Position, Renderable }, relations: { Attached } }), Root)
declare const Game: ReturnType<typeof _game>
-->
```ts
const { relation: Attached } = Descriptor.Hierarchy("Game/Attached", "Game/Attachments")

const Render = RenderSync.system(Game, {
  name: "Game/Render",
  renderable: Renderable,
  transform: Position, // a child's Position is relative to its parent
  registry: Meshes,
  hierarchy: Attached,
  create: ({ renderable }) => new Mesh(geometry, materials[renderable.material]),
  apply: (mesh, { transform }) => mesh.position.set(transform.x, 0, transform.y)
})
```

- `apply` receives the child's own components: its transform is local to the parent's node. Ritmo does no world-transform math.
- A child whose parent has no node in the registry sits at the root, and moves under the parent's node when the parent gets one. Only the direct parent counts.
- A child's node moves when its parent changes (`commands.relate`) or is removed (`commands.unrelate`), in the same run.
- Despawning a parent despawns its children, so their nodes are destroyed with it. A parent that only loses its renderable hands its children's nodes back to the root.
- A plain `Descriptor.Relation` does not compile as `hierarchy`.
- Each run checks every renderable entity that has a parent, so the cost grows with the number of children. A game without `hierarchy` pays nothing.

The registry keeps the tree: `ensure(entity, create, parent)` creates a node under a parent's node, `reparent(entity, parent)` moves one, and `parents` maps each nested node's entity to its parent's. Removing a parent's node first moves the nodes under it back to the root, so an entity's node is destroyed only when that entity's is removed.

For Pixi, [`@typeonce/ritmo-pixi`](https://github.com/typeonce-dev/ritmo/blob/main/packages/pixi/README.md) provides `PixiNodeRegistry.make(container)`, an implementation of the same registry contract. The host provides it with `Game.Runtime.service`; render systems keep depending on the generic service descriptor.

Released together with [`@typeonce/ritmo`](https://github.com/typeonce-dev/ritmo/blob/main/packages/core/README.md), always with the same version.

Source: https://github.com/typeonce-dev/ritmo
