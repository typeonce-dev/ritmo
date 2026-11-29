import { describe, expect, it } from "vitest"
import { Descriptor, HostClock, Schema } from "@typeonce/ritmo"

/**
 * A `NumericRecord` declared with options must keep the planar storage of
 * one declared without: options derive a new descriptor (by spreading it), and
 * the layout once did not survive the copy, so the component compared by
 * reference and `use-numeric-record` asked for the NumericRecord it was.
 * Every option a component takes, alone and combined.
 */
const fields = ["x", "y"] as const
const meta = { x: { unit: "m", range: [-10, 10] }, y: { hint: "Height above the floor." } } as const

const Plain = Descriptor.NumericRecord("Opt/Plain", fields)
const Empty = Descriptor.NumericRecord("Opt/Empty", fields, {})
const WithMeta = Descriptor.NumericRecord("Opt/WithMeta", fields, { meta })
const Immutable = Descriptor.NumericRecord("Opt/Immutable", fields, { immutable: true })
const ImmutableMeta = Descriptor.NumericRecord("Opt/ImmutableMeta", fields, { immutable: true, meta })
const Generic = Descriptor.NumericRecord("Opt/Generic", ["a", "b", "c"], { immutable: true, meta: { a: { unit: "px" } } })

const all = { Plain, Empty, WithMeta, Immutable, ImmutableMeta, Generic }

const Root = Schema.defineRoot("Opt")
const Game = Schema.bind(Schema.fragment({ components: all }), Root)

/** How many of three entities `changed` reports after each mutable component is written again with equal values. */
const changedAfterEqualWrite = (debug: boolean) => {
  const runtime = Game.Runtime.make({ services: Game.Runtime.services(), ...(debug ? { debug: { hostClock: HostClock.test() } } : {}) }).value
  const seen = { plain: -1, empty: -1, meta: -1 }
  const Spawn = Game.System("Opt/Spawn", { commands: Game.System.commands(Game.System.spawns(Plain, Empty, WithMeta)) }, ({ commands }) => {
    for (let i = 0; i < 3; i++) commands.spawn(Game.Command.spawn([Plain, { x: i, y: i }], [Empty, { x: i, y: i }], [WithMeta, { x: i, y: i }]))
  })
  const Rewrite = Game.System("Opt/Rewrite", {
    queries: { q: Game.Query({ selection: { p: Game.Query.write(Plain), e: Game.Query.write(Empty), m: Game.Query.write(WithMeta) } }) }
  }, ({ queries }) => {
    const { data } = queries.q
    for (const entity of queries.q.each()) {
      data.p.update(entity, (v) => ({ x: v.x, y: v.y }))
      data.e.update(entity, (v) => ({ x: v.x, y: v.y }))
      data.m.update(entity, (v) => ({ x: v.x, y: v.y }))
    }
  })
  const Watch = Game.System("Opt/Watch", {
    queries: {
      p: Game.Query({ selection: { p: Game.Query.read(Plain) }, filters: [Game.Query.changed(Plain)] }),
      e: Game.Query({ selection: { e: Game.Query.read(Empty) }, filters: [Game.Query.changed(Empty)] }),
      m: Game.Query({ selection: { m: Game.Query.read(WithMeta) }, filters: [Game.Query.changed(WithMeta)] })
    }
  }, ({ queries }) => {
    seen.plain = queries.p.each().length
    seen.empty = queries.e.each().length
    seen.meta = queries.m.each().length
  })
  expect(runtime.tick(Game.Schedule(Spawn, Game.Schedule.applyDeferred())).ok).toBe(true)
  expect(runtime.tick(Game.Schedule(Watch)).ok).toBe(true)
  expect(runtime.tick(Game.Schedule(Rewrite, Watch)).ok).toBe(true)
  return seen
}

describe("Descriptor.NumericRecord with options", () => {
  it.each(Object.entries(all))("%s keeps its marker and fields", (_, descriptor) => {
    expect(descriptor.numericRecord).toBe(true)
    expect(descriptor.fields).toEqual(descriptor === Generic ? ["a", "b", "c"] : ["x", "y"])
  })

  it("marks an insert of an equal value changed exactly as one without options does, in release and debug", () => {
    for (const debug of [false, true]) {
      const runtime = Game.Runtime.make({ services: Game.Runtime.services(), ...(debug ? { debug: { hostClock: HostClock.test() } } : {}) }).value
      const pairs = [Plain, Empty, WithMeta, Immutable, ImmutableMeta] as const
      const Spawn = Game.System("Opt/SpawnAll", { commands: Game.System.commands(Game.System.spawns(...pairs, Generic)) }, ({ commands }) => {
        commands.spawn(Game.Command.spawn(...pairs.map((d) => [d, { x: 1, y: 2 }] as const), [Generic, { a: 1, b: 2, c: 3 }]))
      })
      const all = Game.Query({ selection: { p: Game.Query.read(Plain) } })
      const Insert = Game.System("Opt/InsertEqual", { queries: { all }, commands: Game.System.commands(Game.System.inserts(...pairs, Generic)) }, ({ queries, commands }) => {
        for (const entity of queries.all.each()) {
          for (const descriptor of pairs) commands.insert(entity, [descriptor, { x: 1, y: 2 }])
          commands.insert(entity, [Generic, { a: 1, b: 2, c: 3 }])
        }
      })
      const counts: Record<string, number> = {}
      const changed = Object.fromEntries([...pairs, Generic].map((d) => [d.name, Game.Query({ selection: { v: Game.Query.read(d) }, filters: [Game.Query.changed(d)] })]))
      const Watch = Game.System("Opt/WatchAll", { queries: changed }, ({ queries }) => {
        for (const [name, query] of Object.entries(queries)) counts[name] = query.each().length
      })
      expect(runtime.tick(Game.Schedule(Spawn, Game.Schedule.applyDeferred(), Watch)).ok).toBe(true)
      expect(runtime.tick(Game.Schedule(Insert, Game.Schedule.applyDeferred(), Watch)).ok).toBe(true)
      const plain = counts["Opt/Plain"]
      for (const descriptor of [...pairs, Generic]) expect(counts[descriptor.name], `${descriptor.name} (debug: ${debug})`).toBe(plain)
    }
  })

  it("keeps each option it was given", () => {
    expect(Descriptor.isImmutable(Immutable)).toBe(true)
    expect(Descriptor.isImmutable(ImmutableMeta)).toBe(true)
    expect(Descriptor.isImmutable(WithMeta)).toBe(false)
    const described = Game.Runtime.make({ services: Game.Runtime.services(), debug: { hostClock: HostClock.test() } }).value.debug.describe()
    const metaOf = (name: string) => described.components.find((component) => component.name === name)!.meta
    expect(metaOf("Opt/WithMeta")).toEqual(meta)
    expect(metaOf("Opt/ImmutableMeta")).toEqual(meta)
    expect(metaOf("Opt/Plain")).toEqual({})
  })

  it("compares by value like one without options, in release and debug", () => {
    expect(changedAfterEqualWrite(false)).toEqual({ plain: 0, empty: 0, meta: 0 })
    expect(changedAfterEqualWrite(true)).toEqual({ plain: 0, empty: 0, meta: 0 })
  })

  it.each([["Opt/WithMeta", WithMeta], ["Opt/ImmutableMeta", ImmutableMeta]] as const)("%s restores finite numbers only, like one without options", (name, descriptor) => {
    const Saved = Schema.bind(Schema.fragment({ components: { descriptor } }), Root)
    const runtime = Saved.Runtime.make({ services: Saved.Runtime.services() }).value
    const Spawn = Saved.System("Opt/SpawnSaved", { commands: Saved.System.commands(Saved.System.spawns(descriptor)) }, ({ commands }) => {
      commands.spawn(Saved.Command.spawn([descriptor, { x: 1, y: 2 }]))
    })
    expect(runtime.tick(Saved.Schedule(Spawn, Saved.Schedule.applyDeferred())).ok).toBe(true)
    const saved = runtime.snapshot()
    if (!saved.ok) throw new Error(JSON.stringify(saved.error))
    const text = JSON.stringify(saved.value)
    expect(text).toContain(`"${name}":{"x":1,"y":2}`)
    const restored = runtime.restore(JSON.parse(text.replace(`"${name}":{"x":1`, `"${name}":{"x":"NaN"`)))
    expect(restored.ok).toBe(false)
    expect(JSON.stringify(restored)).toContain(`Expected finite number for field \\"x\\"`)
  })

  // The lint reads the planar layout itself, so this checks each descriptor's storage.
  it.each(Object.entries(all))("%s has the planar storage: it is not told to become a NumericRecord", (_, descriptor) => {
    const One = Schema.bind(Schema.fragment({ components: { descriptor } }), Root)
    const runtime = One.Runtime.make({ services: One.Runtime.services(), debug: { hostClock: HostClock.test() } }).value
    expect(runtime.debug.describe().lints.filter((lint) => lint.code === "use-numeric-record")).toEqual([])
  })
})
