// Run from the repository root with node --import tsx bench/churn.ts.
import { strict as assert } from "node:assert"
import { Descriptor, Schema } from "@typeonce/ritmo"

const Live = Descriptor.Tag("Churn/Live")
const Active = Descriptor.Tag("Churn/Active")
const Game = Schema.bind(Schema.fragment({ components: { Live, Active } }), Schema.defineRoot("Churn"))
const size = Number(process.argv[2] ?? 100000)
const steps = Number(process.argv[3] ?? 30)
const runtime = Game.Runtime.make({ services: Game.Runtime.services() })
if (!runtime.ok) throw new Error("runtime")
const world = runtime.value
const Spawn = Game.System("Churn/Spawn", {
  commands: Game.System.commands(Game.System.spawns(Live, Active))
}, ({ commands }) => {
  for (let i = 0; i < size; i++) commands.spawn(Game.Command.spawn([Live, {}], [Active, {}]))
})
let edits: number[] = []
const Toggle = Game.System("Churn/Toggle", {
  queries: { all: Game.Query({ selection: { live: Game.Query.read(Live), active: Game.Query.optional(Active) } }) },
  commands: Game.System.commands(Game.System.inserts(Active), Game.System.removes(Active))
}, ({ queries, commands }) => {
  const { data } = queries.all
  const all = queries.all.each()
  for (const index of edits) {
    const entity = all[index]!
    if (data.active.has(entity)) commands.remove(entity, Active)
    else commands.insert(entity, [Active, {}])
  }
})
let result: ReadonlyArray<{ readonly id: number }> = []
const Read = Game.System("Churn/Read", {
  queries: { active: Game.Query({ selection: { active: Game.Query.read(Active) } }) }
// oxlint-disable-next-line ritmo/no-kept-query-values -- Check immutable membership and IDs after timing without accessing any slot.
}, ({ queries }) => { result = queries.active.each() })
const frame = Game.Schedule(Toggle, Game.Schedule.applyDeferred(), Read)
assert(world.tick(Game.Schedule(Spawn, Game.Schedule.applyDeferred(), Read)).ok)
const rows = []
let seed = 1729
for (const count of [1, 511, 512, 513, 1000, 4096]) {
  if (count > size) continue
  for (const pattern of ["front", "spread", "tail", "random"]) {
    const chosen = new Set<number>()
    while (chosen.size < count) {
      const i = chosen.size
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      chosen.add(pattern === "front" ? i : pattern === "tail" ? size - count + i :
        pattern === "spread" ? Math.floor(i * size / count) : Math.floor(size * seed / 2 ** 32))
    }
    edits = [...chosen]
    const samples = []
    for (let step = -10; step < steps; step++) {
      const previous = result
      const start = performance.now()
      const outcome = world.tick(frame)
      const ms = performance.now() - start
      assert(outcome.ok)
      assert.equal(previous.length, step % 2 === 0 ? size : size - count)
      let at = 0
      for (let i = 0; i < size; i++) {
        if (step % 2 !== 0 || !chosen.has(i)) assert.equal(result[at++]!.id, i + 1)
      }
      assert.equal(at, result.length)
      if (step >= 0) samples.push(ms)
    }
    rows.push({ count, pattern, samples })
  }
}
console.log(JSON.stringify({ size, steps, node: process.version, rows }))
