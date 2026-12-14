// Compare the public columnar batch operations with a direct model in a production build.
// Multiple chunks plus a partial tail, then holes and a fresh block of IDs.
import { Checkpoint, Command, Descriptor, Inspector, Schema, Query } from "@typeonce/ritmo"

const X = Descriptor.TransientComponent(0)("Proof/X")
const V = Descriptor.TransientComponent(0)("Proof/V")
const Pair = Descriptor.TransientComponent({ x: 0, y: 0 })("Proof/Pair")
const Point = Descriptor.TransientComponent<{ value: number }>()("Proof/Point")
const G = Schema.bind(Schema.fragment({ components: { X, V, Pair, Point } }), Schema.defineRoot("Proof"))

export function verify() {
  const world = G.Runtime.make({ services: G.Runtime.services() }).value
  const checkpoints = Checkpoint.make(world, { window: 2 })
  const draft = (id: number) =>
    G.Command.spawn([X, id / 4], [V, (id % 13 - 6) / 8], [Pair, { x: id / 4, y: -id / 4 }], [Point, { value: id / 4 }])
  const seed = G.System("Proof/Seed", {
    commands: Command.allow(Command.spawns(X, V, Pair, Point))
  }, ({ commands }) => {
    for (let id = 1; id <= 613; id++) commands.spawn(draft(id))
  })
  const movers = G.Query({
    selection: { x: G.Query.write(X), v: G.Query.read(V), pair: G.Query.write(Pair), point: G.Query.write(Point) }
  })
  const advance = G.System("Proof/Advance", { queries: { movers } }, ({ queries }) => {
    for (const { count, x, v, pair, point } of queries.movers.each()) {
      const px = pair.x
      const py = pair.y
      for (let i = 0; i < count; i++) {
        const dv = v[i]! * 0.125
        x[i] = x[i]! - dv
        px[i] = px[i]! - dv
        py[i] = py[i]! + dv
        point[i] = { value: point[i]!.value - dv }
      }
    }
  })
  const replace = G.System("Proof/Replace", {
    queries: { movers }, commands: Command.allow(Command.despawns(X), Command.spawns(X, V, Pair, Point))
  }, ({ queries, commands }) => {
    for (const { count, entities } of queries.movers.each()) {
      for (let i = 0; i < count; i++) {
        const id = entities[i]!
        if (id % 3 === 0) commands.despawn(id)
      }
    }
    for (let id = 614; id <= 901; id++) commands.spawn(draft(id))
  })
  const read = G.Inspector("Proof/Read", {
    queries: {
      all: G.Query({
        selection: { x: G.Query.read(X), pair: G.Query.read(Pair), point: G.Query.read(Point) }
      })
    }
  }, ({ queries }) => Query.rows(queries.all))
  const check = (tick: number) => {
    const rows = Inspector.run(world, read)
    let i = 0
    let total = 0
    for (let id = 1; id <= (tick < 7 ? 613 : 901); id++) {
      if (tick >= 7 && id <= 613 && id % 3 === 0) continue
      const row = rows[i++]!
      const expected = id / 4 - (id % 13 - 6) * (id <= 613 ? tick : tick - 7) / 64
      if (
        row.id !== id
        || row.values.x !== expected
        || row.values.pair.x !== expected
        || row.values.pair.y !== -expected
        || row.values.point.value !== expected
      ) {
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
    const mark = checkpoints.take(step)
    if (!world.tick(step).ok || !checkpoints.rewind(mark).ok) throw new Error("Rewind failed")
    check(tick - 1)
    if (!world.tick(step).ok) throw new Error("Tick failed")
    if (tick === 7 && !world.tick(G.Schedule(replace, G.Schedule.applyDeferred())).ok) throw new Error("Replacement failed")
    totals.push(check(tick))
  }
  return totals
}
