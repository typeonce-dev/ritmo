import {
  Collider,
  Collectable,
  Game,
  Player,
  Position,
  Velocity,
  Wall
} from "./schema.ts"

export const PlanVelocityQuery = Game.Query({
  selection: { velocity: Game.Query.write(Velocity) },
  with: [Position, Collider, Player]
})

export const PlayerMovementQuery = Game.Query({
  selection: {
    position: Game.Query.write(Position),
    velocity: Game.Query.read(Velocity),
    collider: Game.Query.read(Collider)
  },
  with: [Player]
})

export const PlayerVelocityQuery = Game.Query({
  selection: {
    velocity: Game.Query.read(Velocity)
  },
  with: [Player]
})

export const PlayerPositionQuery = Game.Query({
  selection: {
    position: Game.Query.read(Position)
  },
  with: [Player]
})

export const WallCollisionQuery = Game.Query({
  selection: {
    position: Game.Query.read(Position),
    collider: Game.Query.read(Collider)
  },
  with: [Wall]
})

export const CollectableQuery = Game.Query({
  selection: {
    position: Game.Query.read(Position),
    collectable: Game.Query.read(Collectable)
  },
  with: [Collider]
})
