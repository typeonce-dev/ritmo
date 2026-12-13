import { Descriptor, Schema } from "@typeonce/ritmo"
import type * as Query from "@typeonce/ritmo/Query"

const Position = Descriptor.TransientComponent({ x: 0, y: 0 })("Break/Position")
const Velocity = Descriptor.TransientComponent({ x: 0, y: 0 })("Break/Velocity")
const Player = Descriptor.Tag("Break/Player")
const Game = Schema.bind(Schema.fragment({ components: { Position, Velocity, Player } }), Schema.defineRoot("Break"))
const Movers = Game.Query({
  selection: {
    position: Game.Query.write(Position),
    velocity: Game.Query.read(Velocity)
  }
})
const Positions = Game.Query({ selection: { position: Game.Query.write(Position) } })
const damp = (column: Query.WritableColumn<number>, count: number): void => {
  for (let i = 0; i < count; i++) column[i] = column[i]! * 0.5
}

// ---case a column has no length---
Game.System("Break/ColumnLength", { queries: { movers: Movers } }, ({ queries }) => {
  for (const { position } of queries.movers.each()) {
    for (let i = 0; i < position.x.length; i++) position.x[i]! += 1
  }
})

// ---case entities has no length---
Game.System("Break/EntitiesLength", { queries: { movers: Movers } }, ({ queries }) => {
  for (const { entities } of queries.movers.each()) void entities.length
})

// ---case Array.from(entities) no longer copies a column---
Game.System("Break/ArrayFrom", { queries: { movers: Movers } }, ({ queries }) => {
  for (const { entities } of queries.movers.each()) void Array.from(entities)
})

// ---case a read-only column does not fit a helper that writes---
Game.System("Break/ReadToWrite", { queries: { movers: Movers } }, ({ queries }) => {
  for (const { count, velocity } of queries.movers.each()) damp(velocity.x, count)
})

// ---case a read-only column is not assignable to WritableColumn---
Game.System("Break/ReadAlias", { queries: { movers: Movers } }, ({ queries }) => {
  for (const { velocity } of queries.movers.each()) {
    const alias: Query.WritableColumn<number> = velocity.x
    alias[0] = 9
  }
})

// ---case an inspector cannot return a column---
void Game.Inspector(
  "Break/InspectColumn",
  { queries: { all: Game.Query({ selection: { position: Game.Query.read(Position) } }) } },
  ({ queries }) => queries.all.each().map((batch) => ({ xs: batch.position.x }))
)

// ---case a match of a wider query is not accepted by a narrower one---
Game.System("Break/WiderMatch", { queries: { movers: Movers, positions: Positions } }, ({ queries }) => {
  const mover = queries.movers.single()
  if (mover.ok) queries.positions.write(mover.value, "position", { x: 0, y: 0 })
})

// ---case a struct number default cannot also be undefined---
void Descriptor.TransientComponent({ target: 0 as number | undefined })("Break/Aim")

// ---case a struct number default cannot also be null---
void Descriptor.TransientComponent({ target: 0 as number | null })("Break/AimNull")

// ---case Game.Query.write rejects a tag---
void Game.Query({ selection: { player: Game.Query.write(Player) } })
