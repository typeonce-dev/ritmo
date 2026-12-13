import plugin from "@typeonce/oxlint-plugin-ritmo"
import { tester } from "./tester.ts"

tester.run("no-mutate-after-write", plugin.rules["no-mutate-after-write"]!, {
  valid: [
    // Mutating a fresh object BEFORE handing it to the world.
    `Game.System("Game/Move", { queries: { moved: Moved } }, ({ queries }) => { for (const { count, pos } of queries.moved.each()) { for (let i = 0; i < count; i++) { const next = { x: 1, y: 2 }; next.x = 3; pos[i] = next } } })`,
    // Reassigning the variable to a brand new object after writing, then mutating the new object.
    `Game.System("Game/Move", { queries: { moved: Moved } }, ({ queries }) => { for (const { count, pos } of queries.moved.each()) { for (let i = 0; i < count; i++) { let next = { x: 1, y: 2 }; pos[i] = next; next = { x: 4, y: 5 }; next.x = 6 } } })`,
    // Local Map.set() is NOT a world write, so mutating an entry stored only in a local Map is valid.
    `Game.System("Game/Scratch", {}, () => { const seen = new Map<number, { count: number }>(); const entry = { count: 0 }; seen.set(1, entry); entry.count += 1 })`
  ],
  invalid: [
    {
      code: `Game.System("Game/Move", { queries: { moved: Moved } }, ({ queries }) => { for (const { count, pos } of queries.moved.each()) { for (let i = 0; i < count; i++) { const next = { x: 1, y: 2 }; pos[i] = next; next.x = 99 } } })`,
      errors: [{ messageId: "mutatedAfterWrite", data: { name: "next" } }]
    },
    {
      code: `Game.System("Game/MoveOne", { queries: { moved: Moved } }, ({ queries }) => { const m = queries.moved.single(); if (m.ok) { const next = { x: 1, y: 2 }; queries.moved.write(m.value, "pos", next); next.x = 99 } })`,
      errors: [{ messageId: "mutatedAfterWrite", data: { name: "next" } }]
    },
    {
      code: `Game.System("Game/Emit", { events: { hit: Game.System.writeEvent(Hit) } }, ({ events }) => { const payload = { ids: [1] }; events.hit.emit(payload); payload.ids.push(2) })`,
      errors: [{ messageId: "mutatedAfterWrite", data: { name: "payload" } }]
    },
    {
      code: `Game.System("Game/Spawn", { commands: Game.System.commands(Game.System.spawns(Pos)) }, ({ commands }) => { const start = { x: 0, y: 0 }; commands.spawn(Game.Command.spawn([Pos, start])); start.x = 5 })`,
      errors: [{ messageId: "mutatedAfterWrite", data: { name: "start" } }]
    },
  ]
})
