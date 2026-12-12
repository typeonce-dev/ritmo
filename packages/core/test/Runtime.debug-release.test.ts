import { describe, expect, it } from "vitest"
import { Descriptor, HostClock, Schema } from "@typeonce/ritmo"

type V = { readonly x: number; readonly y: number; readonly vx?: number }
const Vec = Descriptor.TransientComponent<V>()("Repro/Vec")
const Root = Schema.defineRoot("Repro")
const Game = Schema.bind(Schema.fragment({ components: { Vec } }), Root)
const Write = Game.Query({ selection: { v: Game.Query.write(Vec) } })
const Read = Game.Query({ selection: { v: Game.Query.read(Vec) } })
const Changed = Game.Query({ selection: { v: Game.Query.read(Vec) }, filters: [Game.Query.changed(Vec)] })

const run = (debug: boolean, next: (current: V) => V) => {
  const runtime = Game.Runtime.make({
    services: Game.Runtime.services(),
    ...(debug ? { debug: { hostClock: HostClock.test() } } : {})
  }).value
  let changed = -1
  const Spawn = Game.System("Repro/Spawn", { commands: Game.System.commands(Game.System.spawns(Vec)) }, ({ commands }) => {
    for (let i = 0; i < 4; i++) commands.spawn(Game.Command.spawn([Vec, { x: i, y: i }]))
  })
  const Set = Game.System("Repro/Set", { queries: { q: Write } }, ({ queries }) => {
    for (const { count, v } of queries.q.each()) {
      for (let i = 0; i < count; i++) v[i] = next(v[i]!)
    }
  })
  const Watch = Game.System("Repro/Watch", { queries: { q: Changed } }, ({ queries }) => {
    changed = queries.q.count()
  })
  const Values = Game.Inspector("Repro/Values", { queries: { q: Read } }, ({ queries }) =>
    queries.q.rows().map((row) => ({ ...row.values.v }))
  )
  runtime.tick(Game.Schedule(Spawn, Game.Schedule.applyDeferred()))
  runtime.tick(Game.Schedule(Watch))
  runtime.tick(Game.Schedule(Set, Watch))
  return { changed, values: runtime.inspect(Values) }
}

describe("debug and release runtimes agree", () => {
  it("a write that adds an optional number field", () => {
    const widen = (c: V): V => ({ x: c.x, y: c.y, vx: 7 })
    expect(run(false, widen).values).toEqual(run(true, widen).values)
  })
})
