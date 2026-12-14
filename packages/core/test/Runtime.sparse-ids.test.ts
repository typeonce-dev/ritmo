import type { QueryEntity } from "@typeonce/ritmo/Query"
import { expect, it } from "vitest"
import { Checkpoint, Command, Debug, Descriptor, HostClock, Inspector, Result, Schema, Snapshot, Query } from "@typeonce/ritmo"
import * as Codecs from "./codecs.ts"
import { worldOf } from "./saved.ts"

const Value = Descriptor.ConstructedComponent(Codecs.number)("Sparse/Value")
const Game = Schema.bind(Schema.fragment({ components: { Value } }), Schema.defineRoot("Sparse"))
const make = (debug = false) => worldOf(Game.Runtime.make({
  services: Game.Runtime.services(),
  ...(debug ? { debug: Debug.enable({ hostClock: HostClock.test() }) } : {})
}))
const empty = worldOf(Snapshot.save(make()))
const save = (ids: number[]) => ({
  ...empty,
  entities: ids.map((id) => ({ id, components: { [Value.name]: id } }))
})
const All = Game.Query({ selection: { value: Game.Query.read(Value) } })
const Read = Game.Inspector("Sparse/Read", { queries: { all: All } }, ({ queries }) => {
  const out: Array<[number, number]> = []
  for (const batch of queries.all.each()) {
    const { entities, value } = batch
    for (let i = 0; i < batch.count; i++) out.push([entities[i]!, value[i]!])
  }
  return out
})

it("round trips distinct ids with identical low words in logical order", () => {
  const runtime = make()
  const high = 2 ** 32 + 1
  expect(Snapshot.restore(runtime, save([high, 1])).ok).toBe(true)
  expect(Inspector.run(runtime, Read)).toEqual([[1, 1], [high, high]])
  const saved = worldOf(Snapshot.save(runtime))
  expect(saved.entities).toEqual(save([1, high]).entities)
  expect(saved.nextEntity).toBe(high + 1)
  for (const bad of [save([1, 1]), save([1, 2 ** 53]), { ...saved, nextEntity: 2 ** 53 }]) {
    expect(Snapshot.restore(runtime, bad).ok).toBe(false)
    expect(worldOf(Snapshot.save(runtime))).toEqual(saved)
  }
})

it("publishes each high-id change to a primed sparse reader once", () => {
  const runtime = make()
  const high = 2 ** 31
  const ids = [1, 2, 3, 4, 5, 6, 7, 8, high - 1, high]
  expect(Snapshot.restore(runtime, save(ids)).ok).toBe(true)
  const seen: number[][] = []
  const Watch = Game.System("Sparse/Watch", {
    queries: { changed: Game.Query({ selection: { v: Game.Query.read(Value) }, filters: [Query.changed(Value)] }) }
  }, ({ queries }) => {
    const out: Array<number> = []
    for (const batch of queries.changed.each()) {
      for (let i = 0; i < batch.count; i++) out.push(batch.entities[i]!)
    }
    seen.push(out)
  })
  const watch = Game.Schedule(Watch)
  expect(runtime.tick(watch).ok).toBe(true)
  for (const target of [high - 1, high]) {
    const Write = Game.System("Sparse/Write", {
      queries: { all: Game.Query({ selection: { v: Game.Query.write(Value) } }) }
    }, ({ queries }) => {
      for (const batch of queries.all.each()) {
        const { entities, v } = batch
        for (let i = 0; i < batch.count; i++) if (entities[i] === target) v[i] = -target
      }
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
    for (const runtime of [first, second]) expect(Snapshot.restore(runtime, save([1])).ok).toBe(true)
    let expiredBatch: (() => number) | undefined
    let expiredCell: (() => number) | undefined
    const Capture = Game.Inspector("Sparse/Capture", { queries: { all: All } }, ({ queries }) => {
      const batch = queries.all.each()[0]!
      const match = queries.all.single()
      if (!match.ok) throw new Error("missing")
      expiredBatch = () => batch.value[0]!
      expiredCell = () => queries.all.read(match.value, "value")
      return match.value
    })
    expect(Inspector.run(first, Capture)).toBe(1)
    expect(() => expiredBatch!()).toThrow(/after the run/)
    expect(() => expiredCell!()).toThrow(/after the run/)
    const Probe = Game.Inspector("Sparse/Probe", { queries: { all: All } }, ({ queries }) => {
      expect(() => expiredBatch!()).toThrow(/after the run/)
      expect(() => expiredCell!()).toThrow(/after the run/)
      const batch = queries.all.each()[0]!
      expect(batch.value[0]).toBe(1)
      expect(() => expiredCell!()).toThrow(/after the run/)
      return batch.value[0]!
    })
    expect(Inspector.run(first, Probe)).toBe(1)
    expect(Inspector.run(second, Probe)).toBe(1)
    expect(Snapshot.restore(first, save([1])).ok).toBe(true)
    expect(Inspector.run(first, Probe)).toBe(1)
  })
}

it("rejects commands saved across runs", () => {
  const runtime = make()
  expect(Snapshot.restore(runtime, save([1])).ok).toBe(true)
  let previous: (() => void) | undefined
  let ran = 0
  const Remove = Game.System("Sparse/Remove", {
    queries: { all: All },
    commands: Command.allow(Command.despawns(Value))
  }, ({ queries, commands }) => {
    const current = queries.all.each()[0]!.entities[0]!
    if (ran++ > 0) {
      expect(previous).toThrow(/invocation/)
    }
    previous = () => commands.despawn(current)
  })
  const schedule = Game.Schedule(Remove, Game.Schedule.applyDeferred())
  expect(runtime.tick(schedule).ok).toBe(true)
  expect(Snapshot.restore(runtime, save([1])).ok).toBe(true)
  expect(runtime.tick(schedule).ok).toBe(true)
  expect(Inspector.run(runtime, Read)).toEqual([[1, 1]])
})

it.each([100000, 125000, 150000])("restores %i records and rejects a late invalid value atomically", (count) => {
  const runtime = make()
  const data = save(Array.from({ length: count }, (_, i) => i + 1))
  expect(Snapshot.restore(runtime, data).ok).toBe(true)
  const before = Snapshot.checksum(runtime)
  expect(before.ok).toBe(true)
  data.entities[0]!.components[Value.name] = -1
  data.entities[count - 1]!.components[Value.name] = NaN
  expect(Snapshot.restore(runtime, data).ok).toBe(false)
  expect(Snapshot.checksum(runtime)).toEqual(before)
}, 30000)

it("reuses a reservation after rewind without reviving a discarded reference", () => {
  const runtime = make()
  const high = 2 ** 32 + 1
  expect(Snapshot.restore(runtime, save([high, 1])).ok).toBe(true)
  let value = 10
  const Spawn = Game.System("Sparse/BranchSpawn", {
    commands: Command.allow(Command.spawns(Value))
  }, ({ commands }) => { commands.spawn(Game.Command.spawn([Value, value])) })
  const frame = Game.Schedule(Spawn, Game.Schedule.applyDeferred())
  const checkpoints = Checkpoint.make(runtime)
  const mark = checkpoints.take(frame)
  let abandoned: (() => number) | undefined
  const Probe = Game.Inspector("Sparse/BranchProbe", { queries: { all: All } }, ({ queries }) => {
    if (abandoned !== undefined) {
      expect(abandoned).toThrow(/after the run/)
    }
    const rows = Query.rows(queries.all)
    const targetId = rows[2]!.id
    const match = queries.all.get(targetId)
    if (!match.ok) throw new Error("missing")
    abandoned = () => queries.all.read(match.value, "value")
    const observed = [match.value, queries.all.read(match.value, "value")] as const
    expect(checkpoints.rewind(mark).ok).toBe(true)
    expect(() => queries.all.read(match.value, "value")).toThrow(/despawned/)
    return observed
  })
  for (value = 10; value <= 12; value++) {
    expect(runtime.tick(frame).ok).toBe(true)
    expect(Inspector.run(runtime, Probe)).toEqual([high + 1, value])
    expect(Inspector.run(runtime, Read)).toEqual([[1, 1], [high, high]])
  }
})

it("does not wrap the allocator at the safe integer limit", () => {
  const runtime = make()
  const last = Number.MAX_SAFE_INTEGER - 1
  expect(Snapshot.restore(runtime, save([last])).ok).toBe(true)
  const before = worldOf(Snapshot.save(runtime))
  const Spawn = Game.System("Sparse/Exhaust", {
    commands: Command.allow(Command.spawns(Value))
  }, ({ commands }) => { commands.spawn(Game.Command.spawn([Value, 1])) })
  expect(runtime.tick(Game.Schedule(Spawn, Game.Schedule.applyDeferred()))).toEqual({
    ok: false, error: { kind: "SystemFailure", system: "Sparse/Exhaust", error: { _tag: "EntityIdExhausted" } }
  })
  expect(worldOf(Snapshot.save(runtime))).toEqual(before)
})

it("recycles whole blocks without losing order, stale references or rewind history", () => {
  const runtime = Game.Runtime.make({ services: Game.Runtime.services() }).value
  const checkpoints = Checkpoint.make(runtime, { window: 3 })
  const ids = Array.from({ length: 768 }, (_, i) => i + 1)
  expect(Snapshot.restore(runtime, save(ids)).ok).toBe(true)
  let original: Array<QueryEntity<typeof All>> = []
  Inspector.run(runtime, Game.Inspector("Sparse/Retain", { queries: { all: All } }, ({ queries }) => {
    original = []
    for (const batch of queries.all.each()) {
      for (let i = 0; i < batch.count; i++) original.push(batch.entities[i]!)
    }
  }))
  const first = original[0]!
  const expired = original[256]!
  let offset = 0
  const replace = Game.Schedule(Game.System("Sparse/Recycle", {
    queries: { all: All },
    commands: Command.allow(Command.spawns(Value), Command.despawns(Value))
  }, ({ commands, queries }) => {
    const all: Array<QueryEntity<typeof All>> = []
    for (const batch of queries.all.each()) {
      for (let i = 0; i < batch.count; i++) all.push(batch.entities[i]!)
    }
    const start = offset === 0 ? 256 : 512
    for (let i = start; i < start + 256; i++) commands.despawn(all[i]!)
    for (let i = 0; i < 256; i++) commands.spawn(Game.Command.spawn([Value, offset + i]))
  }), Game.Schedule.applyDeferred())
  for (offset = 0; offset < 4096; offset += 256) {
    const before = Inspector.run(runtime, Read)
    const mark = checkpoints.take(replace)
    for (let branch = 0; branch < 2; branch++) {
      if (branch > 0) {
        expect(checkpoints.rewind(mark).ok).toBe(true)
        expect(Inspector.run(runtime, Read)).toEqual(before)
      }
      expect(runtime.tick(replace).ok).toBe(true)
      const rows = Inspector.run(runtime, Read)
      expect(rows.slice(512)).toEqual(Array.from({ length: 256 }, (_, i) => [769 + offset + i, offset + i]))
      expect(rows[256]).toEqual([513, 513])
      expect(worldOf(Snapshot.save(runtime)).entities.map((e) => e.id)).toEqual(rows.map((row) => row[0]))
    }
  }
  expect(original[256]).toBe(expired)
  Inspector.run(runtime, Game.Inspector("Sparse/After", { queries: { all: All } }, ({ queries }) => {
    const live = queries.all.get(first)
    expect(live.ok).toBe(true)
    if (live.ok) expect(queries.all.read(live.value, "value")).toBe(1)
    expect(queries.all.get(expired)).toEqual({ ok: false, error: { _tag: "MissingEntity", entityId: 257 } })
  }))
})

it.each([true, false])("rolls back a partly reserved batch when capacity runs out (debug=%s)", (debug) => {
  const runtime = make(debug)
  const last = Number.MAX_SAFE_INTEGER - 2
  expect(Snapshot.restore(runtime, save([last])).ok).toBe(true)
  const before = worldOf(Snapshot.save(runtime))
  const Spawn = Game.System("Sparse/LastBatch", {
    queries: { all: Game.Query({ selection: { x: Game.Query.write(Value) } }) },
    commands: Command.allow(Command.spawns(Value))
  }, ({ queries, commands }) => {
    queries.all.each()[0]!.x[0] = 7
    commands.spawn(Game.Command.spawn([Value, 1]))
    commands.spawn(Game.Command.spawn([Value, 2]))
  })
  const schedule = Game.Schedule(Spawn, Game.Schedule.applyDeferred())
  for (const run of [() => runtime.tick(schedule), () => runtime.tryTick(schedule)]) {
    expect(run()).toEqual({
      ok: false, error: { kind: "SystemFailure", system: "Sparse/LastBatch", error: { _tag: "EntityIdExhausted" } }
    })
    expect(worldOf(Snapshot.save(runtime))).toEqual(before)
  }
})

it.each([false, true])("rejects a partial batch even if game code catches the reservation signal (debug=%s)", (debug) => {
  const runtime = make(debug)
  expect(Snapshot.restore(runtime, save([Number.MAX_SAFE_INTEGER - 2])).ok).toBe(true)
  const before = worldOf(Snapshot.save(runtime))
  let caught: unknown
  const Spawn = Game.System("Sparse/Caught", {
    commands: Command.allow(Command.spawns(Value))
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
  expect(worldOf(Snapshot.save(runtime))).toEqual(before)
  // A retained signal from an older run is an ordinary defect.
  const Rethrow = Game.System("Sparse/Rethrow", {}, () => { throw caught })
  expect(() => runtime.tick(Game.Schedule(Rethrow))).toThrow(caught)
})

it.each([false, true])("returns uncommitted ids on failure and defects without losing prior reservations (debug=%s)", (debug) => {
  const runtime = make(debug)
  const first = Number.MAX_SAFE_INTEGER - 3
  expect(Snapshot.restore(runtime, { ...empty, nextEntity: first }).ok).toBe(true)
  const spec = { commands: Command.allow(Command.spawns(Value)) }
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
  expect(Inspector.run(runtime, Read)).toEqual([[first, 1], [first + 1, 3], [first + 2, 4]])
  expect(worldOf(Snapshot.save(runtime)).nextEntity).toBe(Number.MAX_SAFE_INTEGER)
})
