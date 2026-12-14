import { describe, expect, it } from "vitest"
import { Debug, Descriptor, HostClock, Result, Schema } from "@typeonce/ritmo"
import * as Codecs from "./codecs.ts"

const Position = Descriptor.ConstructedComponent({ x: Codecs.number, y: Codecs.number })("Order/Position")
const Health = Descriptor.TransientComponent(0)("Order/Health")
const Note = Descriptor.ConstructedComponent(Codecs.string)("Order/Note")
const Shield = Descriptor.TransientComponent<{ readonly charges: number }>()("Order/Shield")
const Mode = Descriptor.EntityState("Order/Mode", {
  idle: Codecs.struct({}),
  active: Codecs.struct({ power: Codecs.number })
}, { transitions: { idle: ["active"], active: ["idle"] } })
const TagA = Descriptor.Tag("Order/TagA")
const TagB = Descriptor.Tag("Order/TagB")
const TagC = Descriptor.Tag("Order/TagC")
const TagD = Descriptor.Tag("Order/TagD")
const TagE = Descriptor.Tag("Order/TagE")
const { relation: Follows } = Descriptor.Relation("Order/Follows", "Order/FollowedBy")
const Budget = Descriptor.TransientResource<number>()("Order/Budget")

const Root = Schema.defineRoot("Order")
const Game = Schema.bind(Schema.fragment({
  components: { Position, Health, Note, Shield, Mode, TagA, TagB, TagC, TagD, TagE },
  relations: { Follows },
  resources: { Budget }
}), Root)

const make = (debug = false) => {
  const made = Game.Runtime.make({
    services: Game.Runtime.services(),
    resources: { Budget: 0 },
    ...(debug ? { debug: Debug.enable({ hostClock: HostClock.test() }) } : {})
  })
  if (!made.ok) throw new Error("runtime")
  return made.value
}

describe("queries.x.eachById()", () => {
  it("handles empty queries, 1 batch, 2 batches (interleaved and disjoint), and 3+ batches in ascending id order", () => {
    const runtime = make()
    const All = Game.Query({
      selection: {
        health: Game.Query.read(Health),
        a: Game.Query.optional(TagA),
        b: Game.Query.optional(TagB)
      }
    })
    const seen: Array<Array<{ id: number; hp: number; a: boolean; b: boolean }>> = []
    const Inspect = Game.System("Order/Inspect", { queries: { all: All } }, ({ queries }) => {
      const rows: Array<{ id: number; hp: number; a: boolean; b: boolean }> = []
      queries.all.eachById((batch, i) => {
        rows.push({
          id: batch.entities[i]!,
          hp: batch.health[i]!,
          a: batch.a !== undefined,
          b: batch.b !== undefined
        })
      })
      seen.push(rows)
    })

    // 0 batches (empty)
    runtime.tick(Game.Schedule(Inspect))
    expect(seen[0]).toEqual([])

    // 1 batch (single archetype)
    const SpawnOneArch = Game.System("Order/SpawnOne", {
      commands: Game.System.commands(Game.System.spawns(Health))
    }, ({ commands }) => {
      for (let i = 0; i < 4; i++) commands.spawn(Game.Command.spawn([Health, i]))
    })
    runtime.tick(Game.Schedule(SpawnOneArch, Game.Schedule.applyDeferred(), Inspect))
    expect(seen[1]!.map((r) => r.hp)).toEqual([0, 1, 2, 3])
    for (let i = 1; i < seen[1]!.length; i++) expect(seen[1]![i]!.id).toBeGreaterThan(seen[1]![i - 1]!.id)

    // 2 disjoint batches (batch 1 has ids > batch 0, canonical key of [Health, TagA] vs [Health])
    const SpawnSecondDisjoint = Game.System("Order/SpawnSecond", {
      commands: Game.System.commands(Game.System.spawns(Health, TagA))
    }, ({ commands }) => {
      for (let i = 4; i < 8; i++) commands.spawn(Game.Command.spawn([Health, i], [TagA, {}]))
    })
    runtime.tick(Game.Schedule(SpawnSecondDisjoint, Game.Schedule.applyDeferred(), Inspect))
    expect(seen[2]!.map((r) => r.hp)).toEqual([0, 1, 2, 3, 4, 5, 6, 7])
    expect(seen[2]!.map((r) => r.a)).toEqual([false, false, false, false, true, true, true, true])

    // 2 interleaved batches: spawn more plain [Health] so ranges overlap with [Health, TagA]
    const SpawnMorePlain = Game.System("Order/SpawnMorePlain", {
      commands: Game.System.commands(Game.System.spawns(Health, TagA))
    }, ({ commands }) => {
      commands.spawn(Game.Command.spawn([Health, 8]))
      commands.spawn(Game.Command.spawn([Health, 9], [TagA, {}]))
      commands.spawn(Game.Command.spawn([Health, 10]))
    })
    runtime.tick(Game.Schedule(SpawnMorePlain, Game.Schedule.applyDeferred(), Inspect))
    expect(seen[3]!.map((r) => r.hp)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
    expect(seen[3]!.map((r) => r.a)).toEqual([false, false, false, false, true, true, true, true, false, true, false])

    // 4 interleaved archetypes (k-way min-heap merge)
    const SpawnFourArch = Game.System("Order/SpawnFour", {
      commands: Game.System.commands(Game.System.spawns(Health, TagA, TagB))
    }, ({ commands }) => {
      for (let i = 11; i < 31; i++) {
        let cmd = Game.Command.spawn([Health, i])
        if (i % 2 === 0) cmd = Game.Command.extend(cmd, [TagA, {}])
        if (i % 3 === 0) cmd = Game.Command.extend(cmd, [TagB, {}])
        commands.spawn(cmd)
      }
    })
    runtime.tick(Game.Schedule(SpawnFourArch, Game.Schedule.applyDeferred(), Inspect))
    expect(seen[4]!.map((r) => r.hp)).toEqual(Array.from({ length: 31 }, (_, i) => i))
    for (let i = 1; i < seen[4]!.length; i++) expect(seen[4]![i]!.id).toBeGreaterThan(seen[4]![i - 1]!.id)
  })

  it("grows merge buffers cleanly beyond initial capacity (32 archetypes) and handles multi-chunk single archetype (> 4096 entities)", () => {
    const runtime = make()
    // 2^5 = 32 distinct archetypes interleaved by id (exceeds initial mergeCap = 16).
    const Spawn32 = Game.System("Order/Spawn32", {
      commands: Game.System.commands(Game.System.spawns(Health, TagA, TagB, TagC, TagD, TagE))
    }, ({ commands }) => {
      for (let i = 0; i < 128; i++) {
        let cmd = Game.Command.spawn([Health, i])
        if ((i & 1) !== 0) cmd = Game.Command.extend(cmd, [TagA, {}])
        if ((i & 2) !== 0) cmd = Game.Command.extend(cmd, [TagB, {}])
        if ((i & 4) !== 0) cmd = Game.Command.extend(cmd, [TagC, {}])
        if ((i & 8) !== 0) cmd = Game.Command.extend(cmd, [TagD, {}])
        if ((i & 16) !== 0) cmd = Game.Command.extend(cmd, [TagE, {}])
        commands.spawn(cmd)
      }
    })
    const Check32 = Game.Inspector("Order/Check32", {
      queries: { all: Game.Query({ selection: { health: Game.Query.read(Health) } }) }
    }, ({ queries }) => {
      const hps: Array<number> = []
      const ids: Array<number> = []
      queries.all.eachById((batch, i) => {
        ids.push(batch.entities[i]!)
        hps.push(batch.health[i]!)
      })
      return { ids, hps, batches: queries.all.each().length }
    })

    runtime.tick(Game.Schedule(Spawn32, Game.Schedule.applyDeferred()))
    const res32 = runtime.inspect(Check32)
    expect(res32.batches).toBe(32)
    expect(res32.hps).toEqual(Array.from({ length: 128 }, (_, i) => i))
    for (let i = 1; i < res32.ids.length; i++) expect(res32.ids[i]!).toBeGreaterThan(res32.ids[i - 1]!)

    // Multi-chunk single archetype (5000 entities -> 2 chunks of one archetype, already in ascending order).
    const runtimeBig = make()
    const SpawnBig = Game.System("Order/SpawnBig", {
      commands: Game.System.commands(Game.System.spawns(Health))
    }, ({ commands }) => {
      for (let i = 0; i < 5000; i++) commands.spawn(Game.Command.spawn([Health, i]))
    })
    runtimeBig.tick(Game.Schedule(SpawnBig, Game.Schedule.applyDeferred()))
    const resBig = runtimeBig.inspect(Check32)
    expect(resBig.batches).toBe(2)
    expect(resBig.hps).toHaveLength(5000)
    expect(resBig.hps[0]).toBe(0)
    expect(resBig.hps[4095]).toBe(4095)
    expect(resBig.hps[4096]).toBe(4096)
    expect(resBig.hps[4999]).toBe(4999)
  })

  it("writes scalar, struct, constructed, optional-mixed, and EntityState columns with rollback and change tracking", () => {
    const runtime = make(true)
    const Seed = Game.System("Order/SeedWrites", {
      commands: Game.System.commands(Game.System.spawns(Position, Health, Note, Shield, Mode, TagA))
    }, ({ commands }) => {
      for (let i = 0; i < 6; i++) {
        let cmd = Game.Command.spawn(
          [Position, { x: i, y: 0 }],
          [Health, 10],
          [Note, `e${i}`],
          [Mode, { _tag: "idle" }]
        )
        if (i % 2 === 1) cmd = Game.Command.extend(cmd, [Shield, { charges: i }])
        if (i % 3 === 0) cmd = Game.Command.extend(cmd, [TagA, {}])
        commands.spawn(cmd)
      }
    })
    runtime.tick(Game.Schedule(Seed, Game.Schedule.applyDeferred()))

    const Units = Game.Query({
      selection: {
        pos: Game.Query.write(Position),
        hp: Game.Query.write(Health),
        note: Game.Query.write(Note),
        mode: Game.Query.write(Mode),
        shield: Game.Query.optional(Shield)
      }
    })

    // Spend a shared budget in ascending entity id order, writing all column kinds.
    let shouldFail = false
    const Spend = Game.System("Order/Spend", {
      queries: { units: Units },
      resources: { budget: Game.System.writeResource(Budget) }
    }, ({ queries, resources }) => {
      let step = 0
      queries.units.eachById((batch, i) => {
        const bonus = batch.shield?.[i]!.charges ?? 0
        const avail = resources.budget.get()
        if (avail >= 10) {
          resources.budget.set(avail - 10)
          batch.pos.x[i] = batch.pos.x[i]! + 100
          batch.pos.y[i] = step
          batch.hp[i] = batch.hp[i]! + bonus
          const raw = queries.units.setRaw(batch.entities[i]!, "note", `paid:${step}`)
          if (!raw.ok) throw new Error("raw failed")
          const moved = batch.mode.transition(i, { from: "idle", to: "active", data: { power: step + 1 } })
          if (!moved.ok) throw new Error("transition failed")
        }
        step += 1
      })
      if (shouldFail) return Result.failure("Broke" as const)
    })

    // Set budget = 30 (only entities 0, 1, 2 get paid in ascending id order, NOT grouped by archetype!).
    const SetBudget = Game.System("Order/SetBudget", {
      resources: { budget: Game.System.writeResource(Budget) }
    }, ({ resources }) => {
      resources.budget.set(30)
    })

    // First test rollback on failure: nothing should persist.
    shouldFail = true
    const failed = runtime.tick(Game.Schedule(SetBudget, Spend))
    expect(failed.ok).toBe(false)

    const ReadUnits = Game.Inspector("Order/ReadUnits", {
      queries: {
        units: Game.Query({
          selection: {
            pos: Game.Query.read(Position),
            hp: Game.Query.read(Health),
            note: Game.Query.read(Note),
            mode: Game.Query.read(Mode),
            shield: Game.Query.optional(Shield)
          }
        })
      }
    }, ({ queries }) => queries.units.rows())

    const afterRollback = runtime.inspect(ReadUnits)
    expect(afterRollback.map((r) => r.values.pos.x)).toEqual([0, 1, 2, 3, 4, 5])
    expect(afterRollback.map((r) => r.values.note)).toEqual(["e0", "e1", "e2", "e3", "e4", "e5"])
    expect(afterRollback.map((r) => r.values.mode._tag)).toEqual(["idle", "idle", "idle", "idle", "idle", "idle"])

    // Now succeed and verify only entities 0, 1, 2 (spanning 3 different archetypes!) were paid in order.
    shouldFail = false
    const ok = runtime.tick(Game.Schedule(SetBudget, Spend))
    expect(ok.ok).toBe(true)

    const afterCommit = runtime.inspect(ReadUnits)
    expect(afterCommit.map((r) => r.values.pos)).toEqual([
      { x: 100, y: 0 },
      { x: 101, y: 1 },
      { x: 102, y: 2 },
      { x: 3, y: 0 },
      { x: 4, y: 0 },
      { x: 5, y: 0 }
    ])
    expect(afterCommit.map((r) => r.values.hp)).toEqual([10, 11, 10, 10, 10, 10])
    expect(afterCommit.map((r) => r.values.note)).toEqual(["paid:0", "paid:1", "paid:2", "e3", "e4", "e5"])
    expect(afterCommit.map((r) => r.values.mode)).toEqual([
      { _tag: "active", power: 1 },
      { _tag: "active", power: 2 },
      { _tag: "active", power: 3 },
      { _tag: "idle" },
      { _tag: "idle" },
      { _tag: "idle" }
    ])

    // Verify change detection saw the writes made via `eachById`.
    const changedNotes: Array<string> = []
    const WatchChanged = Game.System("Order/WatchChanged", {
      queries: {
        changed: Game.Query({
          selection: { note: Game.Query.read(Note) },
          filters: [Game.Query.changed(Health)]
        })
      }
    }, ({ queries }) => {
      queries.changed.eachById((batch, i) => {
        changedNotes.push(batch.note[i]!)
      })
    })
    runtime.tick(Game.Schedule(WatchChanged))
    // First run sees every entity's initial Health; change only entity 1 and 4 next.
    changedNotes.length = 0
    const Poke = Game.System("Order/Poke", {
      queries: { all: Game.Query({ selection: { hp: Game.Query.write(Health), pos: Game.Query.read(Position) } }) }
    }, ({ queries }) => {
      queries.all.eachById((batch, i) => {
        const x = batch.pos.x[i]!
        if (x === 101 || x === 4) batch.hp[i] = 99
      })
    })
    runtime.tick(Game.Schedule(Poke, WatchChanged))
    expect(changedNotes).toEqual(["paid:1", "e4"])
  })

  it("works on staged filtered and relation queries with writes, flushing, and rollback", () => {
    const runtime = make(true)
    const Seed = Game.System("Order/SeedRel", {
      commands: Game.System.commands(
        Game.System.spawns(Health, Position, TagA, TagB),
        Game.System.relates(Follows)
      )
    }, ({ commands }) => {
      const leader = commands.spawn(Game.Command.spawn([Health, 100], [Position, { x: 0, y: 0 }]))
      for (let i = 1; i <= 6; i++) {
        let cmd = Game.Command.spawn([Health, i * 10], [Position, { x: i, y: 0 }])
        if (i % 2 === 0) cmd = Game.Command.extend(cmd, [TagA, {}])
        if (i % 3 === 0) cmd = Game.Command.extend(cmd, [TagB, {}])
        const id = commands.spawn(cmd)
        if (i !== 4) commands.relate(id, Follows, leader)
      }
    })
    runtime.tick(Game.Schedule(Seed, Game.Schedule.applyDeferred()))

    // Relation query (always staged) with write column + optional tag.
    const Followers = Game.Query({
      selection: {
        hp: Game.Query.write(Health),
        pos: Game.Query.write(Position),
        leader: Game.Query.readRelation(Follows),
        a: Game.Query.optional(TagA)
      }
    })
    const visitedIds: Array<number> = []
    const leaderIds: Array<number> = []
    const StepFollowers = Game.System("Order/StepFollowers", {
      queries: {
        followers: Followers,
        all: Game.Query({ selection: { hp: Game.Query.read(Health) } })
      }
    }, ({ queries }) => {
      let rank = 1
      queries.followers.eachById((batch, i) => {
        const id = batch.entities[i]!
        visitedIds.push(id)
        leaderIds.push(batch.leader[i]!)
        batch.hp[i] = rank * 100
        batch.pos.y[i] = rank
        // Reading through another query inside the same run must see staged write!
        const found = queries.all.get(id)
        if (found.ok) expect(queries.all.read(found.value, "hp")).toBe(rank * 100)
        rank += 1
      })
    })
    runtime.tick(Game.Schedule(StepFollowers))
    expect(visitedIds).toHaveLength(5)
    for (let i = 1; i < visitedIds.length; i++) expect(visitedIds[i]!).toBeGreaterThan(visitedIds[i - 1]!)
    expect(new Set(leaderIds).size).toBe(1)

    // Filtered query (`changed(Health)`) writing back through staged batch in ascending id order.
    const Changed = Game.Query({
      selection: {
        hp: Game.Query.write(Health),
        pos: Game.Query.read(Position),
        a: Game.Query.optional(TagA)
      },
      filters: [Game.Query.changed(Health)]
    })

    // Mutate out of id order (reverse via a separate query), then verify `eachById` on the filtered query sees ascending id order and writes back!
    const MutateReverse = Game.System("Order/MutateReverse", {
      queries: { all: Game.Query({ selection: { hp: Game.Query.write(Health), pos: Game.Query.read(Position) } }) }
    }, ({ queries }) => {
      const batches = queries.all.each()
      for (let b = batches.length - 1; b >= 0; b--) {
        const batch = batches[b]!
        for (let i = batch.count - 1; i >= 0; i--) {
          if (batch.pos.x[i]! === 5 || batch.pos.x[i]! === 2 || batch.pos.x[i]! === 3) {
            batch.hp[i] = batch.hp[i]! + 1
          }
        }
      }
    })
    const seenFilteredX: Array<number> = []
    let failFiltered = false
    let primeOnly = true
    const UpdateChanged = Game.System("Order/UpdateChanged", {
      queries: { changed: Changed }
    }, ({ queries }) => {
      seenFilteredX.length = 0
      queries.changed.eachById((batch, i) => {
        seenFilteredX.push(batch.pos.x[i]!)
        if (!primeOnly) batch.hp[i] = 777
      })
      if (failFiltered) return Result.failure("Nope" as const)
    })

    // Prime UpdateChanged's own per-system change reader on all 7 initial entities.
    runtime.tick(Game.Schedule(UpdateChanged))
    expect(seenFilteredX).toEqual([0, 1, 2, 3, 4, 5, 6])
    primeOnly = false

    // First fail and roll back staged writes
    failFiltered = true
    runtime.tick(Game.Schedule(MutateReverse))
    const failed = runtime.tick(Game.Schedule(UpdateChanged))
    expect(failed.ok).toBe(false)
    expect(seenFilteredX).toEqual([2, 3, 5])

    const ReadHps = Game.Inspector("Order/ReadHps", {
      queries: { all: Game.Query({ selection: { hp: Game.Query.read(Health), pos: Game.Query.read(Position) } }) }
    }, ({ queries }) => queries.all.rows().map((r) => [r.values.pos.x, r.values.hp]))
    // None of them became 777 because the system rolled back!
    expect(runtime.inspect(ReadHps).some(([, hp]) => hp === 777)).toBe(false)

    // Now succeed: `changed` still sees the same 3 entities after rollback (since failed run did not advance reader)!
    failFiltered = false
    const ok = runtime.tick(Game.Schedule(UpdateChanged))
    expect(ok.ok).toBe(true)
    expect(seenFilteredX).toEqual([2, 3, 5])
    const after = new Map(runtime.inspect(ReadHps).map(([x, hp]) => [x!, hp!] as const))
    expect(after.get(2)).toBe(777)
    expect(after.get(3)).toBe(777)
    expect(after.get(5)).toBe(777)
    expect(after.get(1)).not.toBe(777)
  })

  it("stays ordered as entities spawn, despawn, and migrate archetypes between runs, and enables commands", () => {
    const runtime = make(true)
    const All = Game.Query({
      selection: {
        hp: Game.Query.read(Health),
        a: Game.Query.optional(TagA),
        b: Game.Query.optional(TagB)
      }
    })
    const Seed = Game.System("Order/SeedChurn", {
      commands: Game.System.commands(Game.System.spawns(Health, TagA))
    }, ({ commands }) => {
      for (let i = 0; i < 10; i++) {
        commands.spawn(i % 2 === 0 ? Game.Command.spawn([Health, i], [TagA, {}]) : Game.Command.spawn([Health, i]))
      }
    })
    // Migrate, despawn, and spawn via commands issued inside `eachById` (proves `queried.accessed = true`).
    const Churn = Game.System("Order/Churn", {
      queries: { all: All },
      commands: Game.System.commands(
        Game.System.spawns(Health, TagB),
        Game.System.despawns(Health),
        Game.System.inserts(TagB),
        Game.System.removes(TagA)
      )
    }, ({ queries, commands }) => {
      queries.all.eachById((batch, i) => {
        const id = batch.entities[i]!
        const hp = batch.hp[i]!
        if (hp === 2 || hp === 7) commands.despawn(id)
        else if (hp === 1 || hp === 4) commands.insert(id, [TagB, {}])
        else if (hp === 6 && batch.a !== undefined) commands.remove(id, TagA)
      })
      commands.spawn(Game.Command.spawn([Health, 10]))
      commands.spawn(Game.Command.spawn([Health, 11], [TagB, {}]))
    })
    const Read = Game.Inspector("Order/ReadChurn", { queries: { all: All } }, ({ queries }) => {
      const out: Array<{ id: number; hp: number; a: boolean; b: boolean }> = []
      queries.all.eachById((batch, i) => {
        out.push({ id: batch.entities[i]!, hp: batch.hp[i]!, a: batch.a !== undefined, b: batch.b !== undefined })
      })
      return out
    })

    runtime.tick(Game.Schedule(Seed, Game.Schedule.applyDeferred()))
    expect(runtime.inspect(Read).map((r) => r.hp)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9])

    runtime.tick(Game.Schedule(Churn, Game.Schedule.applyDeferred()))
    const after = runtime.inspect(Read)
    expect(after.map((r) => r.hp)).toEqual([0, 1, 3, 4, 5, 6, 8, 9, 10, 11])
    for (let i = 1; i < after.length; i++) expect(after[i]!.id).toBeGreaterThan(after[i - 1]!.id)
    expect(after.find((r) => r.hp === 1)?.b).toBe(true)
    expect(after.find((r) => r.hp === 4)?.b).toBe(true)
    expect(after.find((r) => r.hp === 6)?.a).toBe(false)
  })

  it("supports early stop(), nested eachById(), and cleans up when a callback throws", () => {
    const runtime = make()
    const All = Game.Query({ selection: { hp: Game.Query.read(Health), a: Game.Query.optional(TagA), b: Game.Query.optional(TagB) } })
    const Seed = Game.System("Order/SeedStop", {
      commands: Game.System.commands(Game.System.spawns(Health, TagA, TagB))
    }, ({ commands }) => {
      for (let i = 0; i < 9; i++) {
        let cmd = Game.Command.spawn([Health, i])
        if (i % 3 === 1) cmd = Game.Command.extend(cmd, [TagA, {}])
        if (i % 3 === 2) cmd = Game.Command.extend(cmd, [TagB, {}])
        commands.spawn(cmd)
      }
    })
    runtime.tick(Game.Schedule(Seed, Game.Schedule.applyDeferred()))

    // Early stop on 3 interleaved archetypes
    const StopAt3 = Game.Inspector("Order/StopAt3", { queries: { all: All } }, ({ queries }) => {
      const seen: Array<number> = []
      queries.all.eachById((batch, i, stop) => {
        const hp = batch.hp[i]!
        seen.push(hp)
        if (hp === 3) stop()
      })
      return seen
    })
    expect(runtime.inspect(StopAt3)).toEqual([0, 1, 2, 3])

    // Nested eachById: inner stop must not stop outer; outer stop stops outer
    const Nested = Game.Inspector("Order/Nested", { queries: { all: All } }, ({ queries }) => {
      const pairs: Array<string> = []
      queries.all.eachById((ob, oi, stopOuter) => {
        const ohp = ob.hp[oi]!
        queries.all.eachById((ib, ii, stopInner) => {
          const ihp = ib.hp[ii]!
          pairs.push(`${ohp}:${ihp}`)
          if (ihp === 1) stopInner()
        })
        if (ohp === 2) stopOuter()
      })
      return pairs
    })
    expect(runtime.inspect(Nested)).toEqual(["0:0", "0:1", "1:0", "1:1", "2:0", "2:1"])

    // Exception inside callback resets mergeDepth cleanly so next call works
    const Boom = Game.Inspector("Order/Boom", { queries: { all: All } }, ({ queries }) => {
      queries.all.eachById((batch, i) => {
        if (batch.hp[i] === 2) throw new Error("boom")
      })
    })
    expect(() => runtime.inspect(Boom)).toThrow("boom")
    expect(runtime.inspect(StopAt3)).toEqual([0, 1, 2, 3])
  })

  it("rejects stale batches kept past the run", () => {
    const runtime = make(true)
    const Seed = Game.System("Order/SeedStale", {
      commands: Game.System.commands(Game.System.spawns(Health))
    }, ({ commands }) => {
      commands.spawn(Game.Command.spawn([Health, 42]))
    })
    runtime.tick(Game.Schedule(Seed, Game.Schedule.applyDeferred()))

    let leaked: { readonly health: { readonly [i: number]: number } } | undefined
    const Leak = Game.System("Order/Leak", {
      queries: { all: Game.Query({ selection: { health: Game.Query.read(Health) } }) }
    }, ({ queries }) => {
      queries.all.eachById((batch) => {
        leaked = batch
      })
    })
    runtime.tick(Game.Schedule(Leak))
    expect(() => leaked!.health).toThrow(/used after the run/)
  })
})
