import { PLAYER_SPEED } from "../constants.ts"
import { resolveHorizontalMovement, resolveVerticalMovement } from "../math.ts"
import { PlanVelocityQuery, PlayerMovementQuery, WallCollisionQuery } from "../queries.ts"
import { DeltaTime, Game, InputState } from "../schema.ts"

export const PlanPlayerVelocitySystem = Game.System(
  "TopDown/PlanPlayerVelocity",
  {
    queries: {
      player: PlanVelocityQuery
    },
    resources: {
      input: Game.System.readResource(InputState)
    }
  },
  ({ queries, resources }) =>
    {
      const player = queries.player.singleOptional()
      if (!player.ok || !player.value) {
        return
      }

      // Length at most 1: keys and the d-pad give a unit direction, the stick keeps its tilt.
      const direction = resources.input.get().vectors.move
      const written = queries.player.setRaw(player.value, "velocity", {
        x: direction.x * PLAYER_SPEED,
        y: direction.y * PLAYER_SPEED
      })
      // A velocity the schema rejects fails the system with the schema's issues.
      if (!written.ok) return written
    }
)

export const MovePlayerSystem = Game.System(
  "TopDown/MovePlayer",
  {
    queries: {
      player: PlayerMovementQuery,
      walls: WallCollisionQuery
    },
    resources: {
      deltaTime: Game.System.readResource(DeltaTime)
    }
  },
  ({ queries, resources }) =>
    {
      const player = queries.player.singleOptional()
      if (!player.ok || !player.value) {
        return
      }

      const dt = resources.deltaTime.get()
      const velocity = queries.player.read(player.value, "velocity")
      if (velocity.x === 0 && velocity.y === 0) {
        return
      }

      const walls = queries.walls.each()
      const position = queries.player.read(player.value, "position")
      const collider = queries.player.read(player.value, "collider")
      const nextX = resolveHorizontalMovement(position, velocity.x * dt, collider, walls)
      const nextY = resolveVerticalMovement({ x: nextX, y: position.y }, velocity.y * dt, collider, walls)

      const written = queries.player.setRaw(player.value, "position", {
        x: nextX,
        y: nextY
      })
      // A position the schema rejects fails the system with the schema's issues.
      if (!written.ok) return written
    }
)
