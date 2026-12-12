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
      queries.player.data.velocity.setRaw(player.value, {
        x: direction.x * PLAYER_SPEED,
        y: direction.y * PLAYER_SPEED
      })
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
      const velocity = queries.player.data.velocity.get(player.value)
      if (velocity.x === 0 && velocity.y === 0) {
        return
      }

      const walls = queries.walls.each()
      const wallData = queries.walls.data
      const position = queries.player.data.position.get(player.value)
      const collider = queries.player.data.collider.get(player.value)
      const nextX = resolveHorizontalMovement(position, velocity.x * dt, collider, walls, wallData)
      const nextY = resolveVerticalMovement({ x: nextX, y: position.y }, velocity.y * dt, collider, walls, wallData)

      queries.player.data.position.setRaw(player.value, {
        x: nextX,
        y: nextY
      })
    }
)
