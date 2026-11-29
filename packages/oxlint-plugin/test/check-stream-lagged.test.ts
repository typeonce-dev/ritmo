import plugin from "@typeonce/oxlint-plugin-ritmo"
import { tester } from "./tester.ts"

tester.run("check-stream-lagged", plugin.rules["check-stream-lagged"]!, {
  valid: [
    `Game.System("Game/Clean", { removed: { pos: Game.System.readRemoved(Pos) } }, ({ removed }) => { if (removed.pos.lagged()) rebuild(); for (const id of removed.pos.all()) void id })`,
    `Game.System("Game/Clean", { despawned: { gone: Game.System.readDespawned() } }, ({ despawned }) => { if (despawned.gone.lagged()) rebuild(); for (const id of despawned.gone.all()) void id })`,
    // Destructured stream slot with lagged() checked.
    `Game.System("Game/Clean", { removed: { pos: Game.System.readRemoved(Pos) } }, ({ removed: { pos } }) => { const missed = pos.lagged(); if (missed) rebuild(); for (const id of pos.all()) void id })`,
    // Regular event stream `.all()` does not require lagged() under this rule (handled separately when needed).
    `Game.System("Game/Audio", { events: { hit: Game.System.readEvent(Hit) } }, ({ events }) => { for (const e of events.hit.all()) playHit(e) })`
  ],
  invalid: [
    {
      code: `Game.System("Game/Clean", { removed: { pos: Game.System.readRemoved(Pos) } }, ({ removed }) => { for (const id of removed.pos.all()) void id })`,
      errors: [{ messageId: "unchecked", data: { stream: "removed.pos" } }]
    },
    {
      code: `Game.System("Game/Clean", { despawned: { gone: Game.System.readDespawned() } }, ({ despawned }) => { for (const id of despawned.gone.all()) void id })`,
      errors: [{ messageId: "unchecked", data: { stream: "despawned.gone" } }]
    },
    {
      // Checking lagged() on ONE stream does not excuse omitting it on another.
      code: `Game.System("Game/Clean", { removed: { a: Game.System.readRemoved(A), b: Game.System.readRemoved(B) } }, ({ removed }) => { if (removed.a.lagged()) rebuildA(); for (const id of removed.a.all()) void id; for (const id of removed.b.all()) void id })`,
      errors: [{ messageId: "unchecked", data: { stream: "removed.b" } }]
    }
  ]
})
