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
    const { v } = queries.q.data
    for (const entity of queries.q.each()) v.set(entity, next(v.get(entity)))
  })
  const Watch = Game.System("Repro/Watch", { queries: { q: Changed } }, ({ queries }) => {
    changed = queries.q.each().length
  })
  const Values = Game.Inspector("Repro/Values", { queries: { q: Read } }, ({ queries }) => {
    const { v } = queries.q.data
    return queries.q.each().map((entity) => ({ ...v.get(entity) }))
  })
  runtime.tick(Game.Schedule(Spawn, Game.Schedule.applyDeferred()))
  runtime.tick(Game.Schedule(Watch))
  runtime.tick(Game.Schedule(Set, Watch))
  return { changed, values: runtime.inspect(Values) }
}

describe("debug and release runtimes agree", () => {
  it("an equal value written as a new object", () => {
    const same = (c: V): V => ({ x: c.x, y: c.y })
    expect(run(false, same).changed).toBe(run(true, same).changed)
  })
  it("a write that adds an optional number field", () => {
    const widen = (c: V): V => ({ x: c.x, y: c.y, vx: 7 })
    expect(run(false, widen).values).toEqual(run(true, widen).values)
  })
})
