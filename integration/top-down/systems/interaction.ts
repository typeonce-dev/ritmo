
import { CollectableQuery, PlayerPositionQuery } from "../queries.ts"
import {
  CollectedCount,
  Collectable,
  FocusedCollectable,
  Game,
  InputState
} from "../schema.ts"
import { makeEmptyFocusedCollectable } from "../runtime.ts"
import { Command } from "@typeonce/ritmo"

export const UpdateFocusedCollectableSystem = Game.System(
  "TopDown/UpdateFocusedCollectable",
  {
    queries: {
      player: PlayerPositionQuery,
      collectables: CollectableQuery
    },
    resources: {
      focused: Game.System.writeResource(FocusedCollectable)
    }
  },
  ({ queries, resources }) =>
    {
      const player = queries.player.singleOptional()
      if (!player.ok || !player.value) {
        return
      }

      const playerPosition = queries.player.read(player.value, "position")
      let current: import("../schema.ts").FocusedCollectableValue["current"] = null
      let label: string | null = null
      let bestDistanceSquared = Number.POSITIVE_INFINITY

      for (const { count, entities, position, collectable } of queries.collectables.each()) {
        for (let i = 0; i < count; i++) {
          const at = position[i]!
          const details = collectable[i]!
          const dx = at.x - playerPosition.x
          const dy = at.y - playerPosition.y
          const distanceSquared = dx * dx + dy * dy

          if (distanceSquared > details.radius * details.radius || distanceSquared >= bestDistanceSquared) {
            continue
          }

          bestDistanceSquared = distanceSquared
          current = Game.Entity.handle(entities[i]!, Collectable)
          label = details.label
        }
      }

      resources.focused.set({
        current,
        label,
        distance: current === null ? null : Math.sqrt(bestDistanceSquared)
      })
    }
)

export const CollectFocusedCollectableSystem = Game.System(
  "TopDown/CollectFocusedCollectable",
  {
    queries: {
      collectables: CollectableQuery
    },
    resources: {
      input: Game.System.readResource(InputState),
      focused: Game.System.writeResource(FocusedCollectable),
      collectedCount: Game.System.writeResource(CollectedCount)
    },
    commands: Command.allow(Command.despawns(Collectable))
  },
  (context) =>
    {
      const { queries, resources } = context
      if (!resources.input.get().actions.interact.pressed) {
        return
      }

      const focused = resources.focused.get()
      if (!focused.current) {
        return
      }

      const result = queries.collectables.get(focused.current)
      if (!result.ok) {
        resources.focused.set(makeEmptyFocusedCollectable())
        return
      }

      context.commands.despawn(result.value)
      resources.collectedCount.update((value) => value + 1)
      resources.focused.set(makeEmptyFocusedCollectable())
    }
)
