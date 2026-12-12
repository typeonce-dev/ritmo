// Compare the public operations with a direct model in a production build.
// Two full blocks plus a partial tail, then holes and a fresh block of IDs.
import { Descriptor, Schema } from "@typeonce/ritmo"

const X = Descriptor.TransientComponent<number>()("Proof/X")
const V = Descriptor.TransientComponent<number>()("Proof/V")
const Point = Descriptor.TransientComponent<{ value: number }>()("Proof/Point")
const G = Schema.bind(Schema.fragment({ components: { X, V, Point } }), Schema.defineRoot("Proof"))

export function verify() {
  const world = G.Runtime.make({ services: G.Runtime.services(), checkpoints: 2 }).value
  const draft = (id: number) => G.Command.spawn([X, id / 4], [V, (id % 13 - 6) / 8], [Point, { value: id / 4 }])
  const seed = G.System("Proof/Seed", {
    commands: G.System.commands(G.System.spawns(X, V, Point))
  }, ({ commands }) => {
    for (let id = 1; id <= 613; id++) commands.spawn(draft(id))
  })
  const movers = G.Query({ selection: { x: G.Query.write(X), v: G.Query.read(V), point: G.Query.write(Point) } })
  const advance = G.System("Proof/Advance", { queries: { movers } }, ({ queries }) => {
    queries.movers.transform("x", "v", { addScaledBy: -0.125 })
    queries.movers.transform("point", "v", (p, v) => ({ value: p.value - v * 0.125 }))
  })
  const replace = G.System("Proof/Replace", {
    queries: { movers }, commands: G.System.commands(G.System.despawns(X), G.System.spawns(X, V, Point))
  }, ({ queries, commands }) => {
    for (const e of queries.movers.each()) if (e.id % 3 === 0) commands.despawn(e)
    for (let id = 614; id <= 901; id++) commands.spawn(draft(id))
  })
  const read = G.Inspector("Proof/Read", { queries: { all: G.Query({
    selection: { x: G.Query.read(X), point: G.Query.read(Point) }
  }) } }, ({ queries }) => queries.all.rows())
  const check = (tick: number) => {
    const rows = world.inspect(read)
    let i = 0
    let total = 0
    for (let id = 1; id <= (tick < 7 ? 613 : 901); id++) {
      if (tick >= 7 && id <= 613 && id % 3 === 0) continue
      const row = rows[i++]!
      const expected = id / 4 - (id % 13 - 6) * (id <= 613 ? tick : tick - 7) / 64
      if (row.id !== id || row.values.x !== expected || row.values.point.value !== expected) {
        throw new Error(`Column mismatch at step ${tick} and id ${id}`)
      }
      total += expected * id
    }
    if (i !== rows.length) throw new Error("Unexpected extra rows")
    return total
  }
  if (!world.tick(G.Schedule(seed, G.Schedule.applyDeferred())).ok) throw new Error("Spawn failed")
  const step = G.Schedule(advance)
  const totals = [check(0)]
  for (let tick = 1; tick <= 30; tick++) {
    const mark = world.checkpoint(step)
    if (!world.tick(step).ok || !world.rewind(mark).ok) throw new Error("Rewind failed")
    check(tick - 1)
    if (!world.tick(step).ok) throw new Error("Tick failed")
    if (tick === 7 && !world.tick(G.Schedule(replace, G.Schedule.applyDeferred())).ok) throw new Error("Replacement failed")
    totals.push(check(tick))
  }
  return totals
}
