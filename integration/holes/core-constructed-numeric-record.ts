// Rule (Descriptor.ConstructedComponent / Descriptor.NumericRecord): one way to declare a flat record of 1-8 required plain numbers.
import { Descriptor, HostClock, Schema, Snapshot } from "@typeonce/ritmo"
import { z } from "zod"

// A flat { x: number, y: number } position declared with ConstructedComponent: reported as an info finding
// (NumericRecord would store it unboxed), never failing the check, since converting changes what the game observes.
const Position = Descriptor.ConstructedComponent(z.object({ x: z.number(), y: z.number() }))("Hole/Position")
const Root = Schema.defineRoot("Game")
const Game = Schema.bind(Schema.fragment({ components: { Position } }), Root)

const Move = Game.System("Game/Move", {
  queries: { bodies: Game.Query({ selection: { pos: Game.Query.write(Position) } }) }
}, ({ queries }) => {
  const { data } = queries.bodies
  for (const entity of queries.bodies.each()) {
    const pos = data.pos.get(entity)
    data.pos.set(entity, { x: pos.x + 1, y: pos.y })
  }
})
const Read = Game.System("Game/Read", {
  queries: { bodies: Game.Query({ selection: { pos: Game.Query.read(Position) } }) }
}, ({ queries }) => {
  for (const entity of queries.bodies.each()) void queries.bodies.data.pos.get(entity)
})
const update = Game.Schedule(Move, Read)

export const lintTarget = () => ({
  runtime: Game.Runtime.make({
    services: Game.Runtime.services(),
    saves: Snapshot.migrations("ddec786cff8e305e"),
    debug: { hostClock: HostClock.test() }
  }).value,
  schedules: { update }
})
