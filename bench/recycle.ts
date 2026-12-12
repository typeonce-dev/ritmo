// node --expose-gc --import tsx bench/recycle.ts [frames]
import assert from "node:assert/strict"
import { Descriptor, Schema } from "@typeonce/ritmo"

const X = Descriptor.TransientComponent<number>()("Recycle/X")
const Game = Schema.bind(Schema.fragment({ components: { X } }), Schema.defineRoot("Recycle"))
const runtime = Game.Runtime.make({ services: Game.Runtime.services(), checkpoints: 4 }).value
const frames = Number(process.argv[2] ?? 10000)
const width = 256
const all = Game.Query({ selection: { x: Game.Query.read(X) } })
const cycle = Game.Schedule(Game.System("Recycle/Cycle", {
  queries: { all },
  commands: Game.System.commands(Game.System.spawns(X), Game.System.despawns(X))
}, ({ commands, queries }) => {
  const rows = queries.all.each()
  const first = rows[0]?.id ?? 1
  for (const e of rows) commands.despawn(e)
  for (let i = 0; i < width; i++) commands.spawn(Game.Command.spawn([X, first + rows.length + i]))
}), Game.Schedule.applyDeferred())
const verify = Game.Inspector("Recycle/Check", { queries: { all } }, ({ queries }) => {
  const rows = queries.all.each()
  const { x } = queries.all.data
  assert.equal(rows.length, width)
  for (let i = 0; i < width; i++) {
    const e = rows[i]!
    assert.equal(e.id, rows[0]!.id + i)
    assert.equal(x.get(e), e.id)
  }
  return rows[0]!.id
})
const memory = []
const samples = []
for (let i = 1; i <= frames; i++) {
  const start = performance.now()
  const mark = runtime.checkpoint(cycle)
  assert(runtime.tick(cycle).ok)
  samples.push(performance.now() - start)
  assert.equal(runtime.inspect(verify), (i - 1) * width + 1)
  if (i % 100 === 0) {
    for (let branch = 0; branch < 2; branch++) {
      assert(runtime.rewind(mark).ok)
      assert.equal(runtime.inspect(verify), (i - 2) * width + 1)
      assert(runtime.tick(cycle).ok)
      assert.equal(runtime.inspect(verify), (i - 1) * width + 1)
    }
    global.gc?.()
    memory.push({ frame: i, ...process.memoryUsage() })
  }
}
console.log(JSON.stringify({ width, frames, checkpoints: 4, memory, samples }))
