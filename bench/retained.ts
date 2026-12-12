// node --expose-gc --import tsx bench/retained.ts 50000 128
// Keep every public handle reachable, despite a two-checkpoint window.
// Sample after collection separately from any timing measurement.
import assert from "node:assert/strict"
import { Checkpoint, Descriptor, Schema } from "@typeonce/ritmo"

const n = Number(process.argv[2] ?? 50_000)
const steps = Number(process.argv[3] ?? 128)
assert(Number.isSafeInteger(n) && n > 0 && Number.isSafeInteger(steps) && steps >= 8)
const collect = global.gc
assert(collect)
const X = Descriptor.TransientComponent<number>()("Retained/X")
const Game = Schema.bind(Schema.fragment({ components: { X } }), Schema.defineRoot("Retained"))
const runtime = Game.Runtime.make({ services: Game.Runtime.services(), checkpoints: 2 }).value
const Seed = Game.System("Retained/Seed", {
  commands: Game.System.commands(Game.System.spawns(X))
}, ({ commands }) => {
  for (let i = 0; i < n; i++) commands.spawn(Game.Command.spawn([X, i]))
})
const Move = Game.System("Retained/Move", {
  queries: { q: Game.Query({ selection: { x: Game.Query.write(X) } }) }
}, ({ queries: { q } }) => q.transform("x", "x", (x) => x + 1))
const Inspect = Game.Inspector("Retained/Inspect", {
  queries: { q: Game.Query({ selection: { x: Game.Query.read(X) } }) }
}, ({ queries: { q } }) => {
  const { x } = q.data
  let i = 0
  for (const e of q.each()) assert.equal(x.get(e), i++ + steps - 2)
  return i
})
const schedule = Game.Schedule(Move)
assert(runtime.tick(Game.Schedule(Seed, Game.Schedule.applyDeferred())).ok)
const take = () => runtime.checkpoint(schedule)
const marks: Array<ReturnType<typeof take>> = []
for (let i = 0; i < steps; i++) {
  marks.push(take())
  assert(runtime.tick(schedule).ok)
  if (i === 7 || i === Math.floor(steps / 2) - 1 || i === steps - 1) {
    collect()
    collect()
    console.log(JSON.stringify({ n, held: marks.length, ...process.memoryUsage() }))
  }
}
assert(runtime.rewind(marks[steps - 2]!).ok)
assert.equal(runtime.inspect(Inspect), n)
for (let i = 0; i < steps; i++) {
  assert(Checkpoint.isCheckpoint(marks[i]))
  if (i === steps - 2) continue
  assert.deepEqual(runtime.rewind(marks[i]!), {
    ok: false, error: { _tag: "Released", reason: i === steps - 1 ? "rewound" : "window" }
  })
}
