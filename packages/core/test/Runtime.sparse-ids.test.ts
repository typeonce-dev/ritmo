import type { QueryEntity } from "@typeonce/ritmo/Query"
import { expect, it } from "vitest"
import { Descriptor, HostClock, Result, Schema } from "@typeonce/ritmo"
import * as Codecs from "./codecs.ts"
import { worldOf } from "./saved.ts"

const Value = Descriptor.ConstructedComponent(Codecs.number)("Sparse/Value")
const Game = Schema.bind(Schema.fragment({ components: { Value } }), Schema.defineRoot("Sparse"))
const make = (debug = false) => worldOf(Game.Runtime.make({
  services: Game.Runtime.services(),
  ...(debug ? { debug: { hostClock: HostClock.test() } } : {})
}))
const empty = worldOf(make().snapshot())
const save = (ids: number[]) => ({
  ...empty,
  entities: ids.map((id) => ({ id, components: { [Value.name]: id } }))
})
const All = Game.Query({ selection: { value: Game.Query.read(Value) } })
const Read = Game.Inspector("Sparse/Read", { queries: { all: All } }, ({ queries }) =>
  queries.all.each().map((entity) => [entity.id, queries.all.data.value.get(entity)]))

it("round trips distinct ids with identical low words in logical order", () => {
  const runtime = make()
  const high = 2 ** 32 + 1
  expect(runtime.restore(save([high, 1])).ok).toBe(true)
  expect(runtime.inspect(Read)).toEqual([[1, 1], [high, high]])
  const saved = worldOf(runtime.snapshot())
  expect(saved.entities).toEqual(save([1, high]).entities)
  expect(saved.nextEntity).toBe(high + 1)
  for (const bad of [save([1, 1]), save([1, 2 ** 53]), { ...saved, nextEntity: 2 ** 53 }]) {
    expect(runtime.restore(bad).ok).toBe(false)
    expect(worldOf(runtime.snapshot())).toEqual(saved)
  }
})

it("publishes each high-id change to a primed sparse reader once", () => {
  const runtime = make()
  const high = 2 ** 31
  const ids = [1, 2, 3, 4, 5, 6, 7, 8, high - 1, high]
  expect(runtime.restore(save(ids)).ok).toBe(true)
  const seen: number[][] = []
  const Watch = Game.System("Sparse/Watch", {
    queries: { changed: Game.Query({ selection: { v: Game.Query.read(Value) }, filters: [Game.Query.changed(Value)] }) }
  }, ({ queries }) => { seen.push(queries.changed.each().map((e) => e.id)) })
  const watch = Game.Schedule(Watch)
  expect(runtime.tick(watch).ok).toBe(true)
  for (const target of [high - 1, high]) {
    const Write = Game.System("Sparse/Write", {
      queries: { all: Game.Query({ selection: { v: Game.Query.write(Value) } }) }
    }, ({ queries }) => {
      for (const e of queries.all.each()) if (e.id === target) queries.all.data.v.set(e, -target)
    })
    expect(runtime.tick(Game.Schedule(Write, Watch)).ok).toBe(true)
    expect(runtime.tick(watch).ok).toBe(true)
  }
  expect(seen).toEqual([ids, [high - 1], [], [high], []])
})

for (const debug of [false, true]) {
  it(`rejects foreign and replaced records and expired slots (debug=${debug})`, () => {
    const first = make(debug)
    const second = make(debug)
    for (const runtime of [first, second]) expect(runtime.restore(save([1])).ok).toBe(true)
    let old: QueryEntity<typeof Game.schema, typeof All>
    let expired: (entity: typeof old) => number
    const Capture = Game.Inspector("Sparse/Capture", { queries: { all: All } }, ({ queries }) => {
      old = queries.all.each()[0]!
      const slot = queries.all.data.value
      expired = (entity) => slot.get(entity)
      return old.id
    })
    expect(first.inspect(Capture)).toBe(1)
    const Probe = Game.Inspector("Sparse/Probe", { queries: { all: All } }, ({ queries }) => {
      const current = queries.all.each()[0]!
      expect(queries.all.data.value.get(current)).toBe(1)
      expect(() => expired(current)).toThrow(/after the run/)
      return queries.all.data.value.get(old)
    })
    expect(first.inspect(Probe)).toBe(1)
    expect(() => second.inspect(Probe)).toThrow(/runtime/)
    expect(first.restore(save([1])).ok).toBe(true)
    expect(() => first.inspect(Probe)).toThrow(/despawned/)
  })
}

it("rejects commands saved across runs and a target from the replaced world", () => {
  const runtime = make()
  expect(runtime.restore(save([1])).ok).toBe(true)
  let previous: (() => void) | undefined
  let old: QueryEntity<typeof Game.schema, typeof All> | undefined
  const Remove = Game.System("Sparse/Remove", {
    queries: { all: All },
    commands: Game.System.commands(Game.System.despawns(Value))
  }, ({ queries, commands }) => {
    const current = queries.all.each()[0]!
    if (old !== undefined) {
      const replaced = old
      expect(previous).toThrow(/invocation/)
      expect(() => commands.despawn(replaced)).toThrow(/this runtime/)
    }
    old = current
    previous = () => commands.despawn(current)
  })
  const schedule = Game.Schedule(Remove, Game.Schedule.applyDeferred())
  expect(runtime.tick(schedule).ok).toBe(true)
  expect(runtime.restore(save([1])).ok).toBe(true)
  expect(runtime.tick(schedule).ok).toBe(true)
  expect(runtime.inspect(Read)).toEqual([[1, 1]])
})

it.each([100000, 125000, 150000])("restores %i records and rejects a late invalid value atomically", (count) => {
  const runtime = make()
  const data = save(Array.from({ length: count }, (_, i) => i + 1))
  expect(runtime.restore(data).ok).toBe(true)
  const before = runtime.checksum()
  expect(before.ok).toBe(true)
  data.entities[0]!.components[Value.name] = -1
  data.entities[count - 1]!.components[Value.name] = NaN
  expect(runtime.restore(data).ok).toBe(false)
  expect(runtime.checksum()).toEqual(before)
}, 30000)

it("reuses a reservation after rewind without reviving a discarded reference", () => {
  const runtime = make()
  const high = 2 ** 32 + 1
  expect(runtime.restore(save([high, 1])).ok).toBe(true)
  let value = 10
  const Spawn = Game.System("Sparse/BranchSpawn", {
    commands: Game.System.commands(Game.System.spawns(Value))
  }, ({ commands }) => { commands.spawn(Game.Command.spawn([Value, value])) })
  const frame = Game.Schedule(Spawn, Game.Schedule.applyDeferred())
  const mark = runtime.checkpoint(frame)
  let abandoned: QueryEntity<typeof Game.schema, typeof All> | undefined
  const Probe = Game.Inspector("Sparse/BranchProbe", { queries: { all: All } }, ({ queries }) => {
    const entity = queries.all.each()[2]!
    const slot = queries.all.data.value
    if (abandoned !== undefined) {
      const stale = abandoned
      expect(() => slot.get(stale)).toThrow(/despawned/)
    }
    abandoned = entity
    return [entity.id, slot.get(entity)]
  })
  for (value = 10; value <= 12; value++) {
    expect(runtime.tick(frame).ok).toBe(true)
    expect(runtime.inspect(Probe)).toEqual([high + 1, value])
    expect(runtime.rewind(mark).ok).toBe(true)
    expect(runtime.inspect(Read)).toEqual([[1, 1], [high, high]])
  }
})

it("does not wrap the allocator at the safe integer limit", () => {
  const runtime = make()
  const last = Number.MAX_SAFE_INTEGER - 1
  expect(runtime.restore(save([last])).ok).toBe(true)
  const before = worldOf(runtime.snapshot())
  const Spawn = Game.System("Sparse/Exhaust", {
    commands: Game.System.commands(Game.System.spawns(Value))
  }, ({ commands }) => { commands.spawn(Game.Command.spawn([Value, 1])) })
  expect(runtime.tick(Game.Schedule(Spawn, Game.Schedule.applyDeferred()))).toEqual({
    ok: false, error: { kind: "SystemFailure", system: "Sparse/Exhaust", error: { _tag: "EntityIdExhausted" } }
  })
  expect(worldOf(runtime.snapshot())).toEqual(before)
})

it("recycles whole blocks without losing order, stale references or rewind history", () => {
  const runtime = Game.Runtime.make({ services: Game.Runtime.services(), checkpoints: 3 }).value
  const ids = Array.from({ length: 768 }, (_, i) => i + 1)
  expect(runtime.restore(save(ids)).ok).toBe(true)
  let original: ReadonlyArray<QueryEntity<typeof Game.schema, typeof All>> = []
  runtime.inspect(Game.Inspector("Sparse/Retain", { queries: { all: All } }, ({ queries }) => {
    original = queries.all.each()
  }))
  const first = original[0]!
  const expired = original[256]!
  let offset = 0
  const replace = Game.Schedule(Game.System("Sparse/Recycle", {
    queries: { all: All },
    commands: Game.System.commands(Game.System.spawns(Value), Game.System.despawns(Value))
  }, ({ commands, queries }) => {
    const all = queries.all.each()
    const start = offset === 0 ? 256 : 512
    for (let i = start; i < start + 256; i++) commands.despawn(all[i]!)
    for (let i = 0; i < 256; i++) commands.spawn(Game.Command.spawn([Value, offset + i]))
  }), Game.Schedule.applyDeferred())
  for (offset = 0; offset < 4096; offset += 256) {
    const before = runtime.inspect(Read)
    const mark = runtime.checkpoint(replace)
    for (let branch = 0; branch < 2; branch++) {
      if (branch > 0) {
        expect(runtime.rewind(mark).ok).toBe(true)
        expect(runtime.inspect(Read)).toEqual(before)
      }
      expect(runtime.tick(replace).ok).toBe(true)
      const rows = runtime.inspect(Read)
      expect(rows.slice(512)).toEqual(Array.from({ length: 256 }, (_, i) => [769 + offset + i, offset + i]))
      expect(rows[256]).toEqual([513, 513])
      expect(worldOf(runtime.snapshot()).entities.map((e) => e.id)).toEqual(rows.map((row) => row[0]))
    }
  }
  expect(original[256]).toBe(expired)
  runtime.inspect(Game.Inspector("Sparse/After", { queries: { all: All } }, ({ queries }) => {
    const { value } = queries.all.data
    expect(value.get(first)).toBe(1)
    expect(() => value.get(expired)).toThrow(/despawned/)
  }))
})

it.each([true, false])("rolls back a partly reserved batch when capacity runs out (debug=%s)", (debug) => {
  const runtime = make(debug)
  const last = Number.MAX_SAFE_INTEGER - 2
  expect(runtime.restore(save([last])).ok).toBe(true)
  const before = worldOf(runtime.snapshot())
  const Spawn = Game.System("Sparse/LastBatch", {
    queries: { all: Game.Query({ selection: { x: Game.Query.write(Value) } }) },
    commands: Game.System.commands(Game.System.spawns(Value))
  }, ({ queries, commands }) => {
    queries.all.data.x.set(queries.all.each()[0]!, 7)
    commands.spawn(Game.Command.spawn([Value, 1]))
    commands.spawn(Game.Command.spawn([Value, 2]))
  })
  const schedule = Game.Schedule(Spawn, Game.Schedule.applyDeferred())
  for (const run of [() => runtime.tick(schedule), () => runtime.tryTick(schedule)]) {
    expect(run()).toEqual({
      ok: false, error: { kind: "SystemFailure", system: "Sparse/LastBatch", error: { _tag: "EntityIdExhausted" } }
    })
    expect(worldOf(runtime.snapshot())).toEqual(before)
  }
})

it.each([false, true])("rejects a partial batch even if game code catches the reservation signal (debug=%s)", (debug) => {
  const runtime = make(debug)
  expect(runtime.restore(save([Number.MAX_SAFE_INTEGER - 2])).ok).toBe(true)
  const before = worldOf(runtime.snapshot())
  let caught: unknown
  const Spawn = Game.System("Sparse/Caught", {
    commands: Game.System.commands(Game.System.spawns(Value))
  }, ({ commands }) => {
    commands.spawn(Game.Command.spawn([Value, 1]))
    try {
      commands.spawn(Game.Command.spawn([Value, 2]))
    } catch (error) {
      caught = error
    }
  })
  const result = runtime.tick(Game.Schedule(Spawn, Game.Schedule.applyDeferred()))
  expect(result).toEqual({
    ok: false, error: { kind: "SystemFailure", system: "Sparse/Caught", error: { _tag: "EntityIdExhausted" } }
  })
  expect(worldOf(runtime.snapshot())).toEqual(before)
  // A retained signal from an older run is an ordinary defect.
  const Rethrow = Game.System("Sparse/Rethrow", {}, () => { throw caught })
  expect(() => runtime.tick(Game.Schedule(Rethrow))).toThrow(caught)
})

it.each([false, true])("returns uncommitted ids on failure and defects without losing prior reservations (debug=%s)", (debug) => {
  const runtime = make(debug)
  const first = Number.MAX_SAFE_INTEGER - 3
  expect(runtime.restore({ ...empty, nextEntity: first }).ok).toBe(true)
  const spec = { commands: Game.System.commands(Game.System.spawns(Value)) }
  const Prior = Game.System("Sparse/Prior", spec, ({ commands }) => {
    commands.spawn(Game.Command.spawn([Value, 1]))
  })
  let defect = false
  const Abort = Game.System("Sparse/Abort", spec, ({ commands }) => {
    commands.spawn(Game.Command.spawn([Value, 2]))
    if (defect) throw new Error("abort spawn")
    return Result.failure("retry")
  })
  const Retry = Game.System("Sparse/Retry", spec, ({ commands }) => {
    commands.spawn(Game.Command.spawn([Value, 3]))
    commands.spawn(Game.Command.spawn([Value, 4]))
  })
  expect(runtime.tick(Game.Schedule(Prior, Abort)).ok).toBe(false)
  defect = true
  expect(() => runtime.tick(Game.Schedule(Abort))).toThrow("abort spawn")
  expect(runtime.tick(Game.Schedule(Retry, Game.Schedule.applyDeferred())).ok).toBe(true)
  expect(runtime.inspect(Read)).toEqual([[first, 1], [first + 1, 3], [first + 2, 4]])
  expect(worldOf(runtime.snapshot()).nextEntity).toBe(Number.MAX_SAFE_INTEGER)
})
