// node --expose-gc --import tsx bench/fragmentation.ts 262144 8192 [rewind]
// Sparse survivors and an abandoned branch are different high-water cases.
// The former can retain a whole group for one active page. The latter
// must not need numeric storage for pages that no longer exist.
import assert from "node:assert/strict"
import { Descriptor, Schema } from "@typeonce/ritmo"

const n = Number(process.argv[2] ?? 262144)
const stride = Number(process.argv[3] ?? 8192)
const rewind = process.argv[4] === "rewind"
const collect = global.gc
assert(collect && Number.isSafeInteger(n) && n > 0 && Number.isSafeInteger(stride) && stride > 0)
const X = Descriptor.TransientComponent<number>()("Fragmentation/X")
const Game = Schema.bind(Schema.fragment({ components: { X } }), Schema.defineRoot("Fragmentation"))
const runtime = Game.Runtime.make({ services: Game.Runtime.services(), checkpoints: 1 }).value
const Seed = Game.System("Fragmentation/Seed", {
  commands: Game.System.commands(Game.System.spawns(X))
}, ({ commands }) => {
  for (let i = 1; i <= n; i++) commands.spawn(Game.Command.spawn([X, i]))
})
const move = Game.Schedule(Game.System("Fragmentation/Move", {
  queries: { q: Game.Query({ selection: { x: Game.Query.write(X) } }) }
}, ({ queries: { q } }) => q.transform("x", "x", (x) => x + 1)))
let empty = false
const Cull = Game.System("Fragmentation/Cull", {
  queries: { q: Game.Query({ selection: { x: Game.Query.read(X) } }) },
  commands: Game.System.commands(Game.System.despawns(X))
}, ({ commands, queries: { q } }) => {
  for (const e of q.each()) if (empty || e.id % stride !== 0) commands.despawn(e)
})
const cull = Game.Schedule(Cull, Game.Schedule.applyDeferred())
let spacing = 1
let delta = 0
const Read = Game.Inspector("Fragmentation/Read", {
  queries: { q: Game.Query({ selection: { x: Game.Query.read(X) } }) }
}, ({ queries: { q } }) => {
  const { x } = q.data
  let count = 0
  for (const e of q.each()) {
    assert.equal(e.id, ++count * spacing)
    assert.equal(x.get(e), e.id + delta)
  }
  return count
})
const sample = (phase: string, expected: number) => {
  assert.equal(runtime.inspect(Read), expected)
  collect()
  collect()
  console.log(JSON.stringify({ phase, n, stride, rewind, expected, ...process.memoryUsage() }))
  assert.equal(runtime.inspect(Read), expected)
}
sample("empty", 0)
const mark = rewind ? runtime.checkpoint(move) : undefined
assert(runtime.tick(Game.Schedule(Seed, Game.Schedule.applyDeferred())).ok)
assert(runtime.tick(move).ok)
delta++
sample("dense", n)
if (mark) {
  assert(runtime.rewind(mark).ok)
} else {
  assert(runtime.tick(cull).ok)
  spacing = stride
  assert(runtime.tick(move).ok)
  delta++
  sample("sparse", Math.floor(n / stride))
  empty = true
  assert(runtime.tick(cull).ok)
}
assert(runtime.tick(move).ok)
sample("cleared", 0)
