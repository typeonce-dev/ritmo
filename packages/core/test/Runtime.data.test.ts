import { describe, expect, it } from "vitest"
import type { QueryBatch, QueryEntity, QueryMatch } from "@typeonce/ritmo/Query"
import { Checkpoint, Command, Descriptor, Inspector, Machine, Result, Schema, Query } from "@typeonce/ritmo"

const Health = Descriptor.TransientComponent(0)("Data/Health")
const Position = Descriptor.TransientComponent<{ readonly x: number; readonly y: number }>()("Data/Position")
const Mixed = Descriptor.TransientComponent<number | { readonly n: number }>()("Data/Mixed")
const Root = Schema.defineRoot("Data")
const Game = Schema.bind(Schema.fragment({ components: { Health, Position, Mixed } }), Root)

const make = () => {
  const made = Game.Runtime.make({ services: Game.Runtime.services() })
  if (!made.ok) throw new Error("runtime")
  return made.value
}
const Healths = Game.Query({ selection: { health: Game.Query.write(Health) } })
const Positions = Game.Query({ selection: { position: Game.Query.write(Position) } })
const Mixes = Game.Query({ selection: { mixed: Game.Query.write(Mixed) } })
// 600 entities spans several storage chunks.
const seed = Game.Schedule(
  Game.System("Data/Seed", { commands: Command.allow(Command.spawns(Health, Position, Mixed)) }, ({ commands }) => {
    for (let i = 0; i < 600; i++) commands.spawn(Game.Command.spawn([Health, i], [Position, { x: i, y: 0 }], [Mixed, i]))
  }),
  Game.Schedule.applyDeferred()
)
const Everyone = Game.Inspector("Data/Everyone", {
  queries: { all: Game.Query({ selection: { health: Game.Query.read(Health) } }) }
}, ({ queries }) => Query.rows(queries.all).map((row) => row.values.health))
const seeded = Array.from({ length: 600 }, (_, i) => i)

const nthEntity = <Q extends typeof Healths | typeof Positions | typeof Mixes>(
  batches: ReadonlyArray<QueryBatch<Q>>,
  index: number
): QueryEntity<Q> => {
  let offset = index
  for (const batch of batches) {
    if (offset < batch.count) return batch.entities[offset]!
    offset -= batch.count
  }
  throw new Error(`Missing entity at index ${index}`)
}

describe("column batch updates", () => {
  const Read = Game.Inspector("Data/Columns", {
    queries: { all: Game.Query({ selection: {
      h: Game.Query.read(Health), p: Game.Query.read(Position), m: Game.Query.read(Mixed)
    } }) }
  }, ({ queries }) => Query.rows(queries.all).map((row) => row.values))

  it("keeps scaled updates visible to borrowed match cells and repeatable through rewind", () => {
    const runtime = Game.Runtime.make({ services: Game.Runtime.services() }).value
    const checkpoints = Checkpoint.make(runtime, { window: 2 })
    runtime.tick(seed)
    let borrow = false
    const Move = Game.System("Data/Integrate", { queries: { h: Healths } }, ({ queries: { h } }) => {
      const firstId = nthEntity(h.each(), 1)
      const borrowed = borrow ? h.get(firstId) : undefined
      if (borrowed?.ok) expect(h.read(borrowed.value, "health")).toBe(1)
      for (const { count, health } of h.each()) {
        for (let i = 0; i < count; i++) health[i] = health[i]! + health[i]! * -0.25
      }
      const looked = borrowed?.ok ? borrowed : h.get(firstId)
      expect(looked.ok && h.read(looked.value, "health")).toBe(0.75)
      for (const { count, health } of h.each()) {
        for (let i = 0; i < count; i++) health[i] = health[i]! + health[i]!
      }
      const afterSecond = h.get(firstId)
      expect(afterSecond.ok && h.read(afterSecond.value, "health")).toBe(1.5)
    })
    const schedule = Game.Schedule(Move)
    for (borrow of [false, true]) {
      const mark = checkpoints.take(schedule)
      expect(runtime.tick(schedule).ok).toBe(true)
      expect(Inspector.run(runtime, Everyone)).toEqual(seeded.map((i) => 1.5 * i))
      expect(checkpoints.rewind(mark).ok).toBe(true)
      expect(Inspector.run(runtime, Everyone)).toEqual(seeded)
    }
  })

  it("rejects a batch captured by another system, including with an active transaction", () => {
    const runtime = make()
    runtime.tick(seed)
    let kept: QueryBatch<typeof Healths> | undefined
    const Capture = Game.System("Data/Capture", { queries: { h: Healths } }, ({ queries }) => {
      kept = queries.h.each()[0]!
    })
    const Attempt = Game.System("Data/Attempt", { queries: { p: Positions } }, () => {
      expect(() => { kept!.health[0] = 99 }).toThrow(/was used after the run that handed it out/)
    })
    expect(runtime.tick(Game.Schedule(Capture, Attempt)).ok).toBe(true)
    expect(Inspector.run(runtime, Everyone)).toEqual(seeded)
  })

  it("preserves order, prior writes, aliased reads, object identity and checkpoint history", () => {
    const runtime = Game.Runtime.make({ services: Game.Runtime.services() }).value
    const checkpoints = Checkpoint.make(runtime, { window: 2 })
    runtime.tick(seed)
    const initial = Inspector.run(runtime, Read)
    const order: number[] = []
    const Move = Game.System("Data/Transform", { queries: { h: Healths, p: Positions } }, ({ queries: { h, p } }) => {
      const firstId = nthEntity(h.each(), 0)
      const firstMatch = h.get(firstId)
      if (!firstMatch.ok) throw new Error("missing first")
      h.write(firstMatch.value, "health", 1000)
      for (const { count, health } of h.each()) {
        for (let i = 0; i < count; i++) {
          const a = health[i]!
          order.push(a)
          health[i] = a + a
        }
      }
      const midMatch = h.get(nthEntity(h.each(), 300))
      expect(midMatch.ok && h.read(midMatch.value, "health")).toBe(600)
      for (const { count, position } of p.each()) {
        for (let i = 0; i < count; i++) {
          const a = position[i]!
          position[i] = { x: a.x + 1, y: a.x }
        }
      }
      for (const { count, health } of h.each()) {
        for (let i = 0; i < count; i++) health[i] = health[i]! - 1
      }
    })
    const schedule = Game.Schedule(Move)
    const mark = checkpoints.take(schedule)
    expect(runtime.tick(schedule).ok).toBe(true)
    expect(order).toEqual([1000, ...seeded.slice(1)])
    expect(Inspector.run(runtime, Read)).toEqual(seeded.map((i) => ({
      h: i === 0 ? 1999 : i * 2 - 1, p: { x: i + 1, y: i }, m: i
    })))
    expect(checkpoints.rewind(mark).ok).toBe(true)
    expect(Inspector.run(runtime, Read)).toEqual(initial)
  })

  it("handles a mixed-column type change mid-iteration, including a nested write to a future entity", () => {
    const runtime = make()
    runtime.tick(seed)
    const units = Game.Query({ selection: { h: Game.Query.write(Health), m: Game.Query.write(Mixed) } })
    const Move = Game.System("Data/MixedTransform", { queries: { units } }, ({ queries: { units: q } }) => {
      let calls = 0
      const target15 = nthEntity(q.each(), 15)
      for (const { count, h, m } of q.each()) {
        for (let i = 0; i < count; i++) {
          if (calls++ === 10) {
            const found = q.get(target15)
            if (found.ok) q.write(found.value, "m", { n: 99 })
          }
          const curM = m[i]!
          h[i] = h[i]! + (typeof curM === "number" ? curM : curM.n)
        }
      }
      expect(calls).toBe(600)
      for (const { count, h, m } of q.each()) {
        for (let i = 0; i < count; i++) {
          const curM = m[i]!
          const curH = h[i]!
          m[i] = typeof curM === "number" && curH < 600 ? { n: curH } : curH
        }
      }
    })
    expect(runtime.tick(Game.Schedule(Move)).ok).toBe(true)
    expect(Inspector.run(runtime, Read).map(({ h, m }) => [h, m])).toEqual(seeded.map((i) =>
      i === 15 ? [114, 114] : [2 * i, i < 300 ? { n: 2 * i } : 2 * i]))
  })

  it("restores all touched chunks on failure or a defect in the middle of an update", () => {
    const runtime = make()
    runtime.tick(seed)
    const initial = Inspector.run(runtime, Read)
    let defect = false
    const Fail = Game.System("Data/FailColumn", { queries: { h: Healths, p: Positions, m: Mixes } }, ({ queries }) => {
      for (const { count, health } of queries.h.each()) {
        for (let i = 0; i < count; i++) health[i] = health[i]! * 1.25
      }
      for (const { count, health } of queries.h.each()) {
        for (let i = 0; i < count; i++) health[i] = NaN
      }
      for (const { count, mixed } of queries.m.each()) {
        for (let i = 0; i < count; i++) mixed[i] = { n: 1 }
      }
      for (const { count, position } of queries.p.each()) {
        for (let i = 0; i < count; i++) {
          if (defect && position[i]!.x === 300) throw new Error("bad row")
          position[i] = { x: -1, y: 2 }
        }
      }
      return Result.failure("stop")
    })
    const schedule = Game.Schedule(Fail)
    expect(runtime.tick(schedule).ok).toBe(false)
    expect(Inspector.run(runtime, Read)).toEqual(initial)
    defect = true
    expect(() => runtime.tick(schedule)).toThrow("bad row")
    expect(Inspector.run(runtime, Read)).toEqual(initial)
  })

  it("uses each reader's filtered matches and only publishes net changes", () => {
    const runtime = make()
    runtime.tick(seed)
    const changed = Game.Query({ selection: { h: Game.Query.write(Health) }, filters: [Query.changed(Health)] })
    const counts: number[] = []
    const Watch = Game.System("Data/Watch", { queries: { changed } }, ({ queries }) => {
      let count = 0
      for (const { count: n, h } of queries.changed.each()) {
        for (let i = 0; i < n; i++) {
          count++
          h[i] = h[i]!
        }
      }
      counts.push(count)
    })
    const Move = Game.System("Data/NetChange", { queries: { h: Healths } }, ({ queries: { h } }) => {
      for (const { count, health } of h.each()) {
        for (let i = 0; i < count; i++) health[i] = health[i]! + 1
      }
      for (const { count, health } of h.each()) {
        for (let i = 0; i < count; i++) {
          const v = health[i]!
          health[i] = v % 3 === 0 ? v : v - 1
        }
      }
    })
    runtime.tick(Game.Schedule(Watch))
    runtime.tick(Game.Schedule(Move, Watch))
    runtime.tick(Game.Schedule(Watch))
    expect(counts).toEqual([600, 200, 0])
  })
})

describe("a query's batches and matches", () => {
  it("reads and writes numbers and objects across chunks", () => {
    const runtime = make()
    runtime.tick(seed)
    const positions: Array<number> = []
    expect(runtime.tick(Game.Schedule(Game.System("Data/Write", { queries: { h: Healths, p: Positions } }, ({ queries }) => {
      for (const { count, health } of queries.h.each()) {
        for (let i = 0; i < count; i++) health[i] = health[i]! + 1
      }
      for (const { count, position } of queries.p.each()) {
        for (let i = 0; i < count; i++) {
          const p = position[i]!
          position[i] = { x: p.x + 1, y: p.y }
        }
      }
      const match = queries.p.get(nthEntity(queries.p.each(), 300))
      if (match.ok) positions.push(queries.p.read(match.value, "position").x)
    }))).ok).toBe(true)
    expect(Inspector.run(runtime, Everyone)).toEqual(seeded.map((i) => i + 1))
    expect(positions).toEqual([301])
  })

  it("rolls back a failing system's writes: numbers, objects, and a slot that changed kind", () => {
    const runtime = make()
    runtime.tick(seed)
    const Failing = Game.System("Data/Fail", { queries: { h: Healths, p: Positions, m: Mixes } }, ({ queries }) => {
      for (const { count, health } of queries.h.each()) {
        for (let i = 0; i < count; i++) health[i] = -1
      }
      for (const { count, position } of queries.p.each()) {
        for (let i = 0; i < count; i++) position[i] = { x: -1, y: -1 }
      }
      for (const { count, mixed } of queries.m.each()) {
        for (let i = 0; i < count; i++) mixed[i] = { n: 1 }
      }
      return Result.failure("Nope" as const)
    })
    expect(runtime.tick(Game.Schedule(Failing)).ok).toBe(false)
    expect(Inspector.run(runtime, Everyone)).toEqual(seeded)
    const Check = Game.Inspector("Data/Check", {
      queries: { p: Game.Query({ selection: { position: Game.Query.read(Position), mixed: Game.Query.read(Mixed) } }) }
    }, ({ queries }) => {
      const row = Query.rows(queries.p)[7]!
      return [row.values.position, row.values.mixed]
    })
    expect(Inspector.run(runtime, Check)).toEqual([{ x: 7, y: 0 }, 7])
  })

  it("counts a real write as a change once; an equal write, and A to B to A, are not changes", () => {
    const runtime = make()
    runtime.tick(seed)
    const counts: Array<number> = []
    const Reader = Game.System("Data/Changed", {
      queries: { changed: Game.Query({ selection: { health: Game.Query.read(Health) }, filters: [Query.changed(Health)] }) }
    }, ({ queries }) => { counts.push(queries.changed.count()) })
    runtime.tick(Game.Schedule(Reader))
    counts.length = 0
    const Same = Game.System("Data/Same", { queries: { h: Healths } }, ({ queries }) => {
      for (const { count, health } of queries.h.each()) {
        for (let i = 0; i < count; i++) health[i] = health[i]!
      }
    })
    const AndBack = Game.System("Data/AndBack", { queries: { h: Healths } }, ({ queries }) => {
      for (const { count, health } of queries.h.each()) {
        for (let i = 0; i < count; i++) {
          const value = health[i]!
          health[i] = value + 1
          health[i] = value
        }
      }
    })
    const Two = Game.System("Data/Two", { queries: { h: Healths } }, ({ queries }) => {
      const batches = queries.h.each()
      const first = queries.h.get(nthEntity(batches, 0))
      const mid = queries.h.get(nthEntity(batches, 300))
      if (first.ok) queries.h.write(first.value, "health", 1000)
      if (mid.ok) queries.h.write(mid.value, "health", 1000)
    })
    runtime.tick(Game.Schedule(Same, Reader))
    runtime.tick(Game.Schedule(AndBack, Reader))
    runtime.tick(Game.Schedule(Two, Reader))
    runtime.tick(Game.Schedule(Reader))
    expect(counts).toEqual([0, 0, 2, 0])
  })

  it("never reads another entity through a kept id or match: get returns MissingEntity once despawned, kept match throws staleRun", () => {
    const runtime = make()
    runtime.tick(seed)
    let keptId: QueryEntity<typeof Healths> | undefined
    let keptMatch: QueryMatch<typeof Healths> | undefined
    runtime.tick(Game.Schedule(Game.System("Data/Keep", { queries: { h: Healths } }, ({ queries }) => {
      keptId = nthEntity(queries.h.each(), 5)
      const found = queries.h.get(keptId)
      if (found.ok) keptMatch = found.value
    })))
    const first: Array<unknown> = []
    runtime.tick(Game.Schedule(Game.System("Data/ReadKept", { queries: { h: Healths } }, ({ queries }) => {
      expect(() => queries.h.read(keptMatch!, "health")).toThrow(/was used after the run that handed it out/)
      const resolved = queries.h.get(keptId!)
      first.push(resolved.ok ? queries.h.read(resolved.value, "health") : resolved.error)
    })))
    expect(first).toEqual([5])
    expect(runtime.tick(Game.Schedule(
      Game.System("Data/Despawn", {
        queries: { h: Healths },
        commands: Command.allow(Command.despawns(Health))
      }, ({ queries, commands }) => {
        const target = queries.h.get(keptId!)
        if (target.ok) commands.despawn(target.value)
      }),
      Game.Schedule.applyDeferred(),
      Game.System("Data/Respawn", { commands: Command.allow(Command.spawns(Health)) }, ({ commands }) => {
        commands.spawn(Game.Command.spawn([Health, 99]))
      }),
      Game.Schedule.applyDeferred()
    )).ok).toBe(true)
    expect(Inspector.run(runtime, Everyone)).not.toContain(5)
    const second: Array<unknown> = []
    runtime.tick(Game.Schedule(Game.System("Data/ReadDespawned", { queries: { h: Healths } }, ({ queries }) => {
      second.push(queries.h.get(keptId!))
    })))
    expect(second).toEqual([Result.failure({ _tag: "MissingEntity", entityId: keptId })])
  })

  it("sends entities to commands, and structural changes apply at applyDeferred", () => {
    const runtime = make()
    runtime.tick(seed)
    const counts: Array<number> = []
    const Reads = Game.Query({ selection: { health: Game.Query.read(Health) } })
    runtime.tick(Game.Schedule(
      Game.System("Data/Remove", {
        queries: { h: Reads },
        commands: Command.allow(Command.despawns(Health))
      }, ({ queries, commands }) => {
        counts.push(queries.h.count())
        let despawned = 0
        for (const { count, entities } of queries.h.each()) {
          for (let i = 0; i < count && despawned < 100; i++, despawned++) {
            commands.despawn(entities[i]!)
          }
        }
        counts.push(queries.h.count())
      }),
      Game.Schedule.applyDeferred(),
      Game.System("Data/Count", { queries: { h: Reads } }, ({ queries }) => { counts.push(queries.h.count()) })
    ))
    expect(counts).toEqual([600, 600, 500])
  })

  it("rewinds writes with a checkpoint, and slots read the restored values", () => {
    const made = Game.Runtime.make({ services: Game.Runtime.services() })
    if (!made.ok) throw new Error("runtime")
    const runtime = made.value
    const checkpoints = Checkpoint.make(runtime, { window: 4 })
    runtime.tick(seed)
    const simulate = Game.Schedule(Game.System("Data/Write", { queries: { h: Healths, p: Positions } }, ({ queries }) => {
      for (const { count, health } of queries.h.each()) {
        for (let i = 0; i < count; i++) health[i] = 0
      }
      for (const { count, position } of queries.p.each()) {
        for (let i = 0; i < count; i++) position[i] = { x: -1, y: -1 }
      }
    }))
    const taken = checkpoints.take(simulate)
    expect(runtime.tick(simulate).ok).toBe(true)
    expect(Inspector.run(runtime, Everyone)[100]).toBe(0)
    expect(checkpoints.rewind(taken).ok).toBe(true)
    const Restored = Game.Inspector("Data/Restored", {
      queries: { h: Game.Query({ selection: { health: Game.Query.read(Health), position: Game.Query.read(Position) } }) }
    }, ({ queries }) => {
      const rows = Query.rows(queries.h)
      return [rows.length, rows[100]!.values.health, rows[599]!.values.position]
    })
    expect(Inspector.run(runtime, Restored)).toEqual([600, 100, { x: 599, y: 0 }])
  })

  it("writes the entity it is given after reading one on another chunk, in every accessor class", () => {
    const runtime = make()
    runtime.tick(seed)
    expect(runtime.tick(Game.Schedule(Game.System("Data/Chase", { queries: { h: Healths, p: Positions } }, ({ queries }) => {
      const hBatches = queries.h.each()
      const pBatches = queries.p.each()
      // Entities 0 to 9 take from entities 300 to 309: another chunk, read between writes.
      for (let i = 0; i < 10; i++) {
        const dst = queries.h.get(nthEntity(hBatches, i))
        const src = queries.h.get(nthEntity(hBatches, i + 300))
        if (dst.ok && src.ok) queries.h.write(dst.value, "health", queries.h.read(src.value, "health") + 10_000)
      }
      for (let i = 0; i < 10; i++) {
        const dst = queries.p.get(nthEntity(pBatches, i))
        const src = queries.p.get(nthEntity(pBatches, i + 300))
        if (dst.ok && src.ok) queries.p.write(dst.value, "position", { x: queries.p.read(src.value, "position").x + 10_000, y: 0 })
      }
    }))).ok).toBe(true)
    const expected = seeded.map((i) => i < 10 ? i + 10_300 : i)
    expect(Inspector.run(runtime, Everyone)).toEqual(expected)
    const Places = Game.Inspector("Data/Places", {
      queries: { p: Game.Query({ selection: { position: Game.Query.read(Position) } }) }
    }, ({ queries }) => Query.rows(queries.p).map((row) => row.values.position.x))
    expect(Inspector.run(runtime, Places)).toEqual(expected)
  })

  it("rolls back and reports as changed only the entity written after reading across chunks", () => {
    const runtime = make()
    runtime.tick(seed)
    const Failing = Game.System("Data/ChaseFail", { queries: { h: Healths } }, ({ queries }) => {
      const batches = queries.h.each()
      for (let i = 0; i < 10; i++) {
        const dst = queries.h.get(nthEntity(batches, i))
        const src = queries.h.get(nthEntity(batches, i + 300))
        if (dst.ok && src.ok) queries.h.write(dst.value, "health", queries.h.read(src.value, "health") + 1)
      }
      return Result.failure("Nope" as const)
    })
    expect(runtime.tick(Game.Schedule(Failing)).ok).toBe(false)
    expect(Inspector.run(runtime, Everyone)).toEqual(seeded)
    const counts: Array<ReadonlyArray<number>> = []
    const Reader = Game.System("Data/ChaseChanged", {
      queries: { changed: Game.Query({ selection: { health: Game.Query.read(Health) }, filters: [Query.changed(Health)] }) }
    }, ({ queries }) => { counts.push(Query.rows(queries.changed).map((row) => row.values.health)) })
    runtime.tick(Game.Schedule(Reader))
    counts.length = 0
    const Chase = Game.System("Data/ChaseOk", { queries: { h: Healths } }, ({ queries }) => {
      const batches = queries.h.each()
      const dst = queries.h.get(nthEntity(batches, 0))
      const src = queries.h.get(nthEntity(batches, 300))
      if (dst.ok && src.ok) queries.h.write(dst.value, "health", queries.h.read(src.value, "health") + 10_000)
    })
    runtime.tick(Game.Schedule(Chase, Reader))
    expect(counts).toEqual([[10_300]])
  })

  it("keeps a batch and match from an earlier run under the stale-run check", () => {
    const runtime = make()
    runtime.tick(seed)
    let keptBatch: QueryBatch<typeof Positions> | undefined
    let keptMatch: QueryMatch<typeof Positions> | undefined
    const Keep = Game.System("Data/KeepBatch", { queries: { p: Positions } }, ({ queries }) => {
      const [first] = queries.p.each()
      keptBatch ??= first
      if (keptMatch === undefined && first !== undefined) {
        const found = queries.p.get(first.entities[0]!)
        if (found.ok) keptMatch = found.value
      }
    })
    runtime.tick(Game.Schedule(Keep))
    // Reacquiring the same query in another system must never revive the kept batch or match.
    expect(runtime.tick(Game.Schedule(Keep, Game.System("Data/UseKept", { queries: { p: Positions } }, ({ queries }) => {
      expect(() => { keptBatch!.position[0] = { x: -1, y: -1 } }).toThrow(/was used after the run that handed it out/)
      expect(() => queries.p.write(keptMatch!, "position", { x: -1, y: -1 })).toThrow(/was used after the run that handed it out/)
      expect(queries.p.each()[0]!.position[0]).toEqual({ x: 0, y: 0 })
    }))).ok).toBe(true)
    // Not handed out in this run: it must fail, not write through the chunk it remembers.
    expect(() => runtime.tick(Game.Schedule(Game.System("Data/Late", { queries: { h: Healths } }, () => {
      keptBatch!.position[0] = { x: -1, y: -1 }
    })))).toThrow(/was used after the run that handed it out/)
  })

  it("restores a chunk with no numbers before a phase that failed", () => {
    const Flow = Machine.make(Game, "Data/Flow", { Playing: {}, Menu: {} })
    const made = Game.Runtime.make({ services: Game.Runtime.services(), machines: Game.Runtime.machines(Game.Runtime.machine(Flow, { _tag: "Playing" })) })
    if (!made.ok) throw new Error("runtime")
    const runtime = made.value
    // The first entity holds a number; later chunks hold only objects.
    runtime.tick(Game.Schedule(
      Game.System("Data/SpawnMixed", { commands: Command.allow(Command.spawns(Mixed)) }, ({ commands }) => {
        commands.spawn(Game.Command.spawn([Mixed, 5]))
        for (let i = 0; i < 300; i++) commands.spawn(Game.Command.spawn([Mixed, { n: i }]))
      }),
      Game.Schedule.applyDeferred()
    ))
    const Reads = Game.Query({ selection: { mixed: Game.Query.read(Mixed) } })
    const Optional = Game.Query({ selection: { mixed: Game.Query.optional(Mixed) } })
    const Read = Game.Inspector("Data/ReadLast", { queries: { r: Reads, o: Optional } }, ({ queries }) => [
      Query.rows(queries.r).at(-1)!.values.mixed,
      Query.rows(queries.o).at(-1)!.values.mixed
    ])
    const WriteObject = Game.System("Data/PhaseA", { queries: { m: Mixes } }, ({ queries }) => {
      const last = queries.m.each().at(-1)!
      last.mixed[last.count - 1] = { n: -1 }
    })
    const WriteNumber = Game.System("Data/PhaseB", { queries: { m: Mixes } }, ({ queries }) => {
      const last = queries.m.each().at(-1)!
      last.mixed[last.count - 1] = 99
    })
    const Fail = Game.System("Data/PhaseC", {}, () => Result.failure("Nope" as const))
    const transitions = Machine.transitions(Machine.onExit(Game, Flow, "Playing", [WriteObject, WriteNumber, Fail]))
    const ToMenu = Game.System("Data/ToMenu", { nextMachines: { flow: Game.System.nextState(Flow) } }, ({ nextMachines }) => {
      nextMachines.flow.set({ _tag: "Menu" })
    })
    expect(runtime.tick(Game.Schedule(ToMenu, Game.Schedule.applyStateTransitions(transitions))).ok).toBe(false)
    expect(Inspector.run(runtime, Read)).toEqual([{ n: 299 }, { n: 299 }])
  })

  it("reads and writes numbers once a query that was empty at its first use has entities", () => {
    const runtime = make()
    const values: Array<number> = []
    const Bump = Game.System("Data/Bump", { queries: { h: Healths } }, ({ queries }) => {
      for (const { count, health } of queries.h.each()) {
        for (let i = 0; i < count; i++) {
          health[i] = health[i]! + 1
          values.push(health[i]!)
        }
      }
    })
    runtime.tick(Game.Schedule(Bump))
    runtime.tick(seed)
    runtime.tick(Game.Schedule(Bump))
    expect(values.slice(0, 2)).toEqual([1, 2])
    expect(values).toHaveLength(600)
  })

  it("fails safely for an entity from another runtime whose chunk this one does not have", () => {
    const other = make()
    other.tick(seed)
    let foreignId: QueryEntity<typeof Healths> | undefined
    let foreignMatch: QueryMatch<typeof Healths> | undefined
    other.tick(Game.Schedule(Game.System("Data/Foreign", { queries: { h: Healths } }, ({ queries }) => {
      foreignId = nthEntity(queries.h.each(), 599)
      const found = queries.h.get(foreignId)
      if (found.ok) foreignMatch = found.value
    })))
    const runtime = make()
    runtime.tick(Game.Schedule(
      Game.System("Data/One", { commands: Command.allow(Command.spawns(Health)) }, ({ commands }) => {
        commands.spawn(Game.Command.spawn([Health, 1]))
      }),
      Game.Schedule.applyDeferred()
    ))
    let lookupResult: unknown
    runtime.tick(Game.Schedule(Game.System("Data/UseForeign", { queries: { h: Healths } }, ({ queries }) => {
      lookupResult = queries.h.get(foreignId!)
      expect(() => queries.h.read(foreignMatch!, "health")).toThrow(/was used after the run that handed it out/)
    })))
    expect(lookupResult).toEqual(Result.failure({ _tag: "MissingEntity", entityId: foreignId }))
  })
})
