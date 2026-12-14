import plugin from "@typeonce/oxlint-plugin-ritmo"
import { tester } from "./tester.ts"

tester.run("no-mutate-after-write", plugin.rules["no-mutate-after-write"]!, {
  valid: [
    // Mutating a fresh object BEFORE handing it to the world.
    `Game.System("Game/Move", { queries: { moved: Moved } }, ({ queries }) => { for (const { count, pos } of queries.moved.each()) { for (let i = 0; i < count; i++) { const next = { x: 1, y: 2 }; next.x = 3; pos[i] = next } } })`,
    // Reassigning the variable to a brand new object after writing, then mutating the new object.
    `Game.System("Game/Move", { queries: { moved: Moved } }, ({ queries }) => { for (const { count, pos } of queries.moved.each()) { for (let i = 0; i < count; i++) { let next = { x: 1, y: 2 }; pos[i] = next; next = { x: 4, y: 5 }; next.x = 6 } } })`,
    // Local Map.set() is NOT a world write, so mutating an entry stored only in a local Map is valid.
    `Game.System("Game/Scratch", {}, () => { const seen = new Map<number, { count: number }>(); const entry = { count: 0 }; seen.set(1, entry); entry.count += 1 })`,
    // A local array is not a column, and neither is a row of the game's own grid.
    `Game.System("Game/Scratch", { queries: { moved: Moved } }, ({ queries }) => { for (const b of queries.moved.each()) for (let i = 0; i < b.count; i++) { const out = []; const kept = { x: 1 }; out[i] = kept; kept.x = 2 } })`,
    `Game.System("Game/Grid", {}, () => { for (const row of grid.each()) { const cell = { x: 1 }; row.cells[0] = cell; cell.x = 2 } })`,
    // A copy, a number, or a field's number was written, not the object.
    `Game.System("Game/Move", { queries: { moved: Moved } }, ({ queries }) => { for (const b of queries.moved.each()) for (let i = 0; i < b.count; i++) { const copy = { x: 0 }; b.pos[i] = { ...copy }; copy.x = 3; const stats = { hp: 1 }; b.hp[i] = stats.hp; stats.hp = 0 } })`,
    // The write and the mutation are in the two branches of one `if`, `?:`, or `switch`.
    `Game.System("Game/Move", { queries: { moved: Moved } }, ({ queries }) => { for (const { count, pos } of queries.moved.each()) for (let i = 0; i < count; i++) { const next = { x: 1 }; if (flip) pos[i] = next; else { next.x = 2; pos[i] = next } } })`,
    `Game.System("Game/Move", { queries: { moved: Moved } }, ({ queries }) => { for (const { count, pos } of queries.moved.each()) for (let i = 0; i < count; i++) { const next = { x: 1 }; flip ? (pos[i] = next) : (next.x = 2) } })`,
    `Game.System("Game/Move", { queries: { moved: Moved } }, ({ queries }) => { for (const { count, pos } of queries.moved.each()) for (let i = 0; i < count; i++) { const next = { x: 1 }; switch (i) { case 0: pos[i] = next; break; default: next.x = 2; pos[i] = next } } })`,
    `Game.System("Game/Set", { resources: { a: Game.System.writeResource(A) } }, ({ resources }) => { const next = { x: 1 }; if (flip) resources.a.set(next); else { next.x = 2; resources.a.set(next) } })`,
    // The block that writes leaves the pass, or the run.
    `Game.System("Game/Move", { queries: { moved: Moved } }, ({ queries }) => { for (const { count, pos } of queries.moved.each()) for (let i = 0; i < count; i++) { const next = { x: 1 }; if (flip) { pos[i] = next; continue } next.x = 2; pos[i] = next } })`,
    `Game.System("Game/Set", { resources: { a: Game.System.writeResource(A) } }, ({ resources }) => { const next = { x: 1 }; if (flip) { resources.a.set(next); return } next.x = 2; resources.a.set(next) })`,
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
    // Batches held in a variable first, picked by index, taken in a callback, and columns destructured further.
    {
      code: `Game.System("Game/Move", { queries: { moved: Moved } }, ({ queries }) => { const batches = queries.moved.each(); for (const b of batches) for (let i = 0; i < b.count; i++) { const next = { x: 1 }; b.pos[i] = next; next.x = 2 } })`,
      errors: [{ messageId: "mutatedAfterWrite", data: { name: "next" } }]
    },
    {
      code: `Game.System("Game/Move", { queries: { moved: Moved } }, ({ queries }) => { const batches = queries.moved.each(); for (const { count, pos } of batches) for (let i = 0; i < count; i++) { const next = [1]; pos[i] = next; next.push(2) } })`,
      errors: [{ messageId: "mutatedAfterWrite", data: { name: "next" } }]
    },
    {
      code: `Game.System("Game/Move", { queries: { moved: Moved } }, ({ queries }) => { const batches = queries.moved.each(); for (let k = 0; k < batches.length; k++) { const b = batches[k]!; const next = { x: 1 }; b.pos[0] = next; next.x = 2 } })`,
      errors: [{ messageId: "mutatedAfterWrite", data: { name: "next" } }]
    },
    {
      code: `Game.System("Game/Move", { queries: { moved: Moved } }, ({ queries }) => { const first = queries.moved.each()[0]!; const next = { x: 1 }; first.pos[0] = next; next.x = 2 })`,
      errors: [{ messageId: "mutatedAfterWrite", data: { name: "next" } }]
    },
    {
      code: `Game.System("Game/Move", { queries: { moved: Moved } }, ({ queries }) => { queries.moved.each().forEach((b) => { const next = { x: 1 }; b.pos[0] = next; next.x++ }) })`,
      errors: [{ messageId: "mutatedAfterWrite", data: { name: "next" } }]
    },
    {
      code: `Game.System("Game/Move", { queries: { moved: Moved } }, ({ queries }) => { for (const { count, pos: { target } } of queries.moved.each()) for (let i = 0; i < count; i++) { const next = { x: 1 }; target[i] = next; next.x = 2 } })`,
      errors: [{ messageId: "mutatedAfterWrite", data: { name: "next" } }]
    },
    {
      // One object shared by every row.
      code: `Game.System("Game/Move", { queries: { moved: Moved } }, ({ queries }) => { for (const b of queries.moved.each()) { const { pos } = b; const shared = { n: 0 }; for (let i = 0; i < b.count; i++) { pos[i] = shared; shared.n += 1 } } })`,
      errors: [{ messageId: "mutatedAfterWrite", data: { name: "shared" } }]
    },
    // Branches that do not keep the mutation from coming after the write.
    {
      // Declared outside the loop: the object written on one pass is changed on the next.
      code: `Game.System("Game/Move", { queries: { moved: Moved } }, ({ queries }) => { const outside = { x: 1 }; for (const b of queries.moved.each()) for (let i = 0; i < b.count; i++) { if (i === 0) b.pos[i] = outside; else { outside.x = 2 } } })`,
      errors: [{ messageId: "mutatedAfterWrite", data: { name: "outside" } }]
    },
    {
      // `continue` leaves the pass, not the loop: after the loop the written object is changed.
      code: `Game.System("Game/Move", { queries: { moved: Moved } }, ({ queries }) => { const carried = { x: 1 }; for (const b of queries.moved.each()) for (let i = 0; i < b.count; i++) { if (flip) { b.pos[i] = carried; continue } } carried.x = 2 })`,
      errors: [{ messageId: "mutatedAfterWrite", data: { name: "carried" } }]
    },
    {
      // Declared outside the system: the object written in one run is changed in the next.
      code: `const shared = { x: 1 }\nGame.System("Game/Set", { resources: { a: Game.System.writeResource(A) } }, ({ resources }) => { if (flip) { resources.a.set(shared); return } shared.x = 2 })`,
      errors: [{ messageId: "mutatedAfterWrite", data: { name: "shared" } }]
    },
    {
      // `break` leaves the loop for the code after it.
      code: `Game.System("Game/Move", { queries: { moved: Moved } }, ({ queries }) => { for (const b of queries.moved.each()) { const next = { x: 1 }; for (let i = 0; i < b.count; i++) { if (flip) { b.pos[i] = next; break } } next.x = 2 } })`,
      errors: [{ messageId: "mutatedAfterWrite", data: { name: "next" } }]
    },
    {
      // A case that runs on into the next.
      code: `Game.System("Game/Move", { queries: { moved: Moved } }, ({ queries }) => { for (const { count, pos } of queries.moved.each()) for (let i = 0; i < count; i++) { const next = { x: 1 }; switch (i) { case 0: pos[i] = next; default: next.x = 2 } } })`,
      errors: [{ messageId: "mutatedAfterWrite", data: { name: "next" } }]
    },
    {
      // Mutating a value after writing to a column inside `eachById`.
      code: `Game.System("Game/Move", { queries: { moved: Moved } }, ({ queries }) => { queries.moved.eachById((batch, i) => { const next = { x: 1 }; batch.pos[i] = next; next.x = 2 }) })`,
      errors: [{ messageId: "mutatedAfterWrite", data: { name: "next" } }]
    }
  ]
})
