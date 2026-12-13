import { Descriptor, Schema } from "@typeonce/ritmo"
import { z } from "zod"

const Position = Descriptor.ConstructedComponent(z.object({ x: z.number(), y: z.number() }))("Break/Position")
const Velocity = Descriptor.ConstructedComponent(z.object({ x: z.number(), y: z.number() }))("Break/Velocity")
const Game = Schema.bind(Schema.fragment({ components: { Position, Velocity } }), Schema.defineRoot("Break"))
const Movers = Game.Query({
  selection: {
    position: Game.Query.write(Position),
    velocity: Game.Query.read(Velocity)
  }
})

// ---case queries.x.data is removed---
Game.System("Break/OldData", { queries: { movers: Movers } }, ({ queries }) => {
  void queries.movers.data
})

// ---case queries.x.each() yields batches, not entity records with .id---
Game.System("Break/OldEachEntity", { queries: { movers: Movers } }, ({ queries }) => {
  for (const entity of queries.movers.each()) {
    void entity.id
  }
})

// ---case queries.x.transform is removed---
Game.System("Break/OldTransform", { queries: { movers: Movers } }, ({ queries }) => {
  queries.movers.transform("position", "velocity", (p: { x: number; y: number }, v: { x: number; y: number }) => ({
    x: p.x + v.x,
    y: p.y + v.y
  }))
})

// ---case Descriptor.TransientComponent<number>() requires passing 0---
void Descriptor.TransientComponent<number>()("Break/OldNumeric")

// ---case QueryMatch no longer has .data or .id properties---
Game.System("Break/OldMatchData", { queries: { movers: Movers } }, ({ queries }) => {
  const single = queries.movers.single()
  if (single.ok) {
    void single.value.data.position.get()
  }
})

// ---case entities[i] from each() cannot be passed to queries.x.read()---
Game.System("Break/ReadInEach", { queries: { movers: Movers } }, ({ queries }) => {
  for (const { count, entities } of queries.movers.each()) {
    for (let i = 0; i < count; i++) {
      void queries.movers.read(entities[i]!, "position")
    }
  }
})
