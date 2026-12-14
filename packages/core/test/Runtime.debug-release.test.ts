import { describe, expect, it } from "vitest"
import { Command, Debug, Descriptor, HostClock, Inspector, Schema, Snapshot, Query } from "@typeonce/ritmo"
import type { StandardSchema } from "@typeonce/ritmo/Descriptor"

type V = { readonly x: number; readonly y: number; readonly vx?: number }
const Vec = Descriptor.TransientComponent<V>()("Repro/Vec")
const Root = Schema.defineRoot("Repro")
const Game = Schema.bind(Schema.fragment({ components: { Vec } }), Root)
const Write = Game.Query({ selection: { v: Game.Query.write(Vec) } })
const Read = Game.Query({ selection: { v: Game.Query.read(Vec) } })
const Changed = Game.Query({ selection: { v: Game.Query.read(Vec) }, filters: [Query.changed(Vec)] })

const run = (debug: boolean, next: (current: V) => V) => {
  const runtime = Game.Runtime.make({
    services: Game.Runtime.services(),
    ...(debug ? { debug: Debug.enable({ hostClock: HostClock.test() }) } : {})
  }).value
  let changed = -1
  const Spawn = Game.System("Repro/Spawn", { commands: Command.allow(Command.spawns(Vec)) }, ({ commands }) => {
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
    Query.rows(queries.q).map((row) => ({ ...row.values.v }))
  )
  runtime.tick(Game.Schedule(Spawn, Game.Schedule.applyDeferred()))
  runtime.tick(Game.Schedule(Watch))
  runtime.tick(Game.Schedule(Set, Watch))
  return { changed, values: Inspector.run(runtime, Values) }
}

// A schema that takes a number and decodes it to a string: its column holds the strings.
const decodeLabel: StandardSchema<number, string> = {
  "~standard": {
    version: 1,
    vendor: "ritmo-test",
    validate: (raw) => typeof raw === "number" ? { value: `#${raw}` } : { issues: [{ message: "Expected a number" }] }
  }
}
const encodeLabel: StandardSchema<string, number> = {
  "~standard": { version: 1, vendor: "ritmo-test", validate: (value) => ({ value: Number(String(value).slice(1)) }) }
}
const anyNumber: StandardSchema<number, number> = {
  "~standard": {
    version: 1,
    vendor: "ritmo-test",
    validate: (raw) => typeof raw === "number" ? { value: raw } : { issues: [{ message: "Expected a number" }] }
  }
}
const Label = Descriptor.ConstructedComponent({ "~standard": decodeLabel["~standard"], "~encode": encodeLabel })("Repro/Label")
const Zero = Descriptor.ConstructedComponent({ n: anyNumber })("Repro/Zero")
const Stored = Schema.bind(Schema.fragment({ components: { Label, Zero } }), Schema.defineRoot("ReproStored"))

/** Spawns four entities, changes two of them, and writes those two through a staged batch. */
const stored = (debug: boolean) => {
  const runtime = Stored.Runtime.make({
    services: Stored.Runtime.services(),
    ...(debug ? { debug: Debug.enable({ hostClock: HostClock.test() }) } : {})
  }).value
  const Write = Stored.Query({ selection: { label: Stored.Query.write(Label), zero: Stored.Query.write(Zero) } })
  const Changed = Stored.Query({ selection: { zero: Stored.Query.write(Zero) }, filters: [Query.changed(Zero)] })
  const Spawn = Stored.System("Repro/SpawnStored", { commands: Command.allow(Command.spawns(Label, Zero)) }, ({ commands }) => {
    for (let i = 0; i < 4; i++) commands.spawn(Stored.Command.spawn([Label, `#${i}`], [Zero, { n: 1 }]))
  })
  // Two systems, away and back: the two entities count as changed, and hold 0 when the staged batch reads them.
  const Away = Stored.System("Repro/Away", { queries: { q: Write } }, ({ queries }) => {
    for (const { label, zero } of queries.q.each()) {
      label[1] = "#12"
      zero.n[1] = 5
      zero.n[3] = 6
    }
  })
  const Back = Stored.System("Repro/Back", { queries: { q: Write } }, ({ queries }) => {
    for (const { zero } of queries.q.each()) {
      zero.n[1] = 0
      zero.n[3] = 0
    }
  })
  let staged = 0
  const Negate = Stored.System("Repro/Negate", { queries: { q: Changed } }, ({ queries }) => {
    for (const { count, zero } of queries.q.each()) {
      staged += count
      for (let i = 0; i < count; i++) zero.n[i] = -0
    }
  })
  const Values = Stored.Inspector("Repro/Stored", { queries: { q: Stored.Query({ selection: { label: Stored.Query.read(Label), zero: Stored.Query.read(Zero) } }) } }, ({ queries }) =>
    Query.rows(queries.q).map((row) => ({ label: row.values.label, n: row.values.zero.n }))
  )
  runtime.tick(Stored.Schedule(Spawn, Stored.Schedule.applyDeferred()))
  runtime.tick(Stored.Schedule(Negate))
  staged = 0
  runtime.tick(Stored.Schedule(Away, Back, Negate))
  return { staged, values: Inspector.run(runtime, Values), saved: Snapshot.save(runtime) }
}

describe("debug and release runtimes agree", () => {
  it("a write that adds an optional number field", () => {
    const widen = (c: V): V => ({ x: c.x, y: c.y, vx: 7 })
    expect(run(false, widen).values).toEqual(run(true, widen).values)
  })

  it("a string a schema decodes from a number, and -0 written over 0 through a staged batch", () => {
    const release = stored(false)
    expect(release).toEqual(stored(true))
    // The staged batch held the two changed entities, and stored -0 over their 0.
    expect(release.staged).toBe(2)
    expect(release.values.map((row) => row.label)).toEqual(["#0", "#12", "#2", "#3"])
    expect(release.values.map((row) => Object.is(row.n, -0))).toEqual([true, true, true, true])
  })
})
