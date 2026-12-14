import { describe, expect, it } from "vitest"
import { z } from "zod"
import { Checkpoint, Command, Debug, Descriptor, HostClock, Inspector, Machine, Result, Schema, Snapshot, Query } from "@typeonce/ritmo"
import { worldOf } from "./saved.ts"

describe("columnar batch API and struct SoA components", () => {
  it("preserves outer inspector batch/slot ownership across nested runtime.tick(), checkpoint, and rewind, then rejects stale access after outer run ends", () => {
    const X = Descriptor.TransientComponent(0)("BatchNested/X")
    const Y = Descriptor.TransientComponent(0)("BatchNested/Y")
    const Root = Schema.defineRoot("BatchNested")
    const Game = Schema.bind(Schema.fragment({ components: { X, Y } }), Root)

    const Seed = Game.System("BatchNested/Seed", {
      commands: Command.allow(Command.spawns(X, Y))
    }, ({ commands }) => {
      for (let i = 0; i < 64; i++) {
        commands.spawn(Game.Command.spawn([X, i * 2], [Y, i + 1]))
      }
    })
    const Advance = Game.System("BatchNested/Advance", {
      queries: { all: Game.Query({ selection: { x: Game.Query.write(X), y: Game.Query.write(Y) } }) }
    }, ({ queries }) => {
      for (const batch of queries.all.each()) {
        const { x, y } = batch
        for (let i = 0; i < batch.count; i++) {
          x[i] = x[i]! + y[i]!
          y[i] = y[i]! + 10
        }
      }
    })
    const schedule = Game.Schedule(Advance)

    const runtime = Game.Runtime.make({ services: Game.Runtime.services() }).value
    const checkpoints = Checkpoint.make(runtime, { window: 4 })
    expect(runtime.tick(Game.Schedule(Seed, Game.Schedule.applyDeferred())).ok).toBe(true)

    let keptBatch: { readonly count: number; readonly x: { readonly [i: number]: number }; readonly y: { readonly [i: number]: number } } | undefined
    let keptMatchRead: (() => number) | undefined

    const Outer = Game.Inspector("BatchNested/Outer", {
      queries: { all: Game.Query({ selection: { x: Game.Query.read(X), y: Game.Query.read(Y) } }) }
    }, ({ queries }) => {
      const batch = queries.all.each()[0]!
      keptBatch = batch
      const firstId = batch.entities[0]!
      const match = queries.all.get(firstId)
      if (!match.ok) throw new Error("missing first entity")
      keptMatchRead = () => queries.all.read(match.value, "x")

      const initialX0 = batch.x[0]!
      const initialY0 = batch.y[0]!
      const initialX5 = batch.x[5]!

      const mark = checkpoints.take(schedule)
      expect(runtime.tick(schedule).ok).toBe(true)

      // Outer inspector batch and match cell remain live and observe updated values after nested tick.
      const afterTick1X0 = batch.x[0]!
      const afterTick1Y0 = batch.y[0]!
      const afterTick1Match = queries.all.read(match.value, "x")
      const afterTick1X5 = batch.x[5]!

      expect(runtime.tick(schedule).ok).toBe(true)
      const afterTick2X0 = batch.x[0]!

      // Rewind back to mark inside the same outer inspector.
      expect(checkpoints.rewind(mark).ok).toBe(true)
      const afterRewindX0 = batch.x[0]!
      const afterRewindY0 = batch.y[0]!
      const afterRewindMatch = queries.all.read(match.value, "x")
      const afterRewindX5 = batch.x[5]!

      return {
        initial: [initialX0, initialY0, initialX5],
        tick1: [afterTick1X0, afterTick1Y0, afterTick1Match, afterTick1X5],
        tick2: [afterTick2X0],
        rewound: [afterRewindX0, afterRewindY0, afterRewindMatch, afterRewindX5]
      }
    })

    const observed = Inspector.run(runtime, Outer)
    expect(observed).toEqual({
      initial: [0, 1, 10],
      tick1: [1, 11, 1, 16],
      tick2: [12],
      rewound: [0, 1, 0, 10]
    })

    // Once the outer inspector run ends, kept batch and match cell MUST throw on access.
    expect(() => keptBatch!.x[0]).toThrow(/was used after the run/)
    expect(() => keptBatch!.y[0]).toThrow(/was used after the run/)
    expect(() => keptMatchRead!()).toThrow(/was used after the run/)
  })

  it("produces identical values, canonical checksums, and deterministic batch order regardless of component registration order", () => {
    const X = Descriptor.ConstructedComponent(z.number())("OrderInv/X")
    const Y = Descriptor.ConstructedComponent(z.number())("OrderInv/Y")
    const U = Descriptor.ConstructedComponent(z.number())("OrderInv/U")
    const W = Descriptor.ConstructedComponent(z.number())("OrderInv/W")
    const Spare = Descriptor.ConstructedComponent(z.number())("OrderInv/Spare")
    const P = Descriptor.ConstructedComponent({ x: z.number(), y: z.number() })("OrderInv/P")
    const V = Descriptor.ConstructedComponent({ x: z.number(), y: z.number() })("OrderInv/V")

    const runWith = (order: "A" | "B") => {
      const Root = Schema.defineRoot(order === "A" ? "OrderInvA" : "OrderInvB")
      const Game = order === "A"
        ? Schema.bind(Schema.fragment({ components: { X, Y, U, W, Spare, P, V } }), Root)
        : Schema.bind(Schema.fragment({ components: { X, U, W, Spare, Y, P, V } }), Root)

      const Seed = Game.System("OrderInv/Seed", {
        commands: Command.allow(Command.spawns(X, Y, U, W, Spare, P, V))
      }, ({ commands }) => {
        // Spawn entities across multiple archetypes so archetype ordering is exercised.
        for (let i = 0; i < 12; i++) {
          if (i % 4 === 0) {
            commands.spawn(Game.Command.spawn([X, i], [P, { x: i, y: i * 2 }], [V, { x: 1, y: -1 }]))
          } else if (i % 4 === 1) {
            commands.spawn(Game.Command.spawn([X, i], [Y, i + 10], [P, { x: i, y: i * 2 }], [V, { x: 2, y: -2 }]))
          } else if (i % 4 === 2) {
            commands.spawn(Game.Command.spawn([X, i], [U, i + 20], [W, i + 30], [P, { x: i, y: i * 2 }], [V, { x: 3, y: -3 }]))
          } else {
            commands.spawn(Game.Command.spawn([X, i], [Y, i + 10], [Spare, i + 40], [P, { x: i, y: i * 2 }], [V, { x: 4, y: -4 }]))
          }
        }
      })

      const Step = Game.System("OrderInv/Step", {
        queries: {
          movers: Game.Query({
            selection: { x: Game.Query.write(X), p: Game.Query.write(P), v: Game.Query.read(V), y: Game.Query.optional(Y) }
          })
        }
      }, ({ queries }) => {
        for (const batch of queries.movers.each()) {
          const { x, p, v, y } = batch
          for (let i = 0; i < batch.count; i++) {
            p.x[i] = p.x[i]! + v.x[i]!
            p.y[i] = p.y[i]! + v.y[i]!
            x[i] = x[i]! + (y !== undefined ? y[i]! : 0)
          }
        }
      })

      const ReadBatches = Game.Inspector("OrderInv/ReadBatches", {
        queries: {
          movers: Game.Query({
            selection: { x: Game.Query.read(X), p: Game.Query.read(P), y: Game.Query.optional(Y) }
          })
        }
      }, ({ queries }) => {
        const batches: Array<Array<readonly [number, number, number, number, number | undefined]>> = []
        for (const batch of queries.movers.each()) {
          const group: Array<readonly [number, number, number, number, number | undefined]> = []
          const { entities, x, p, y } = batch
          for (let i = 0; i < batch.count; i++) {
            group.push([entities[i]!, x[i]!, p.x[i]!, p.y[i]!, y?.[i]])
          }
          batches.push(group)
        }
        return { batches, rows: Query.rows(queries.movers) }
      })

      const runtime = Game.Runtime.make({ services: Game.Runtime.services() }).value
      const stepSchedule = Game.Schedule(Step)
      expect(runtime.tick(Game.Schedule(Seed, Game.Schedule.applyDeferred())).ok).toBe(true)
      expect(runtime.tick(stepSchedule).ok).toBe(true)
      expect(runtime.tick(stepSchedule).ok).toBe(true)
      const checksum = Snapshot.checksum(runtime)
      if (!checksum.ok) throw new Error("checksum failed")
      return {
        ...Inspector.run(runtime, ReadBatches),
        checksum: checksum.value
      }
    }

    const a = runWith("A")
    const b = runWith("B")
    expect(a.batches).toEqual(b.batches)
    expect(a.rows).toEqual(b.rows)
    expect(a.checksum).toBe(b.checksum)
    expect(a.batches.length).toBe(4)
  })

  it("supports SoA struct components across batch reads/writes, setRaw, single, get, rows, snapshot/restore, checksum, rollback, exit phases, and checkpoint/rewind", () => {
    const Pos = Descriptor.ConstructedComponent({ x: z.number().finite(), y: z.number().finite() })("StructSoA/Pos")
    const Vel = Descriptor.TransientComponent({ x: 0, y: 0 })("StructSoA/Vel")
    const Tag = Descriptor.ConstructedComponent({ label: z.string(), tier: z.number().int() })("StructSoA/Tag")
    const Root = Schema.defineRoot("StructSoA")
    const Game = Schema.bind(Schema.fragment({ components: { Pos, Vel, Tag } }), Root)
    const Flow = Machine.make(Game, "StructSoA/Flow", { Idle: {}, Running: {} })

    const make = (debug = false) => Game.Runtime.make({
      services: Game.Runtime.services(),
      machines: Game.Runtime.machines(Game.Runtime.machine(Flow, { _tag: "Idle" })),
      ...(debug ? { debug: Debug.enable({ hostClock: HostClock.test() }) } : {})
    }).value

    const Seed = Game.System("StructSoA/Seed", {
      commands: Command.allow(Command.spawns(Pos, Vel, Tag))
    }, ({ commands }) => {
      commands.spawn(Game.Command.spawn([Pos, { x: 1, y: 2 }], [Vel, { x: 3, y: -1 }], [Tag, { label: "a", tier: 1 }]))
      commands.spawn(Game.Command.spawn([Pos, { x: 10, y: 20 }], [Vel, { x: -2, y: 5 }], [Tag, { label: "b", tier: 2 }]))
    })

    const Move = Game.System("StructSoA/Move", {
      queries: {
        movers: Game.Query({ selection: { pos: Game.Query.write(Pos), vel: Game.Query.write(Vel) } })
      }
    }, ({ queries }) => {
      for (const batch of queries.movers.each()) {
        const { pos, vel } = batch
        for (let i = 0; i < batch.count; i++) {
          pos.x[i] = pos.x[i]! + vel.x[i]!
          pos.y[i] = pos.y[i]! + vel.y[i]!
          vel.x[i] = vel.x[i]! * 2
        }
      }
    })

    const ReadAll = Game.Inspector("StructSoA/ReadAll", {
      queries: {
        all: Game.Query({ selection: { pos: Game.Query.read(Pos), vel: Game.Query.optional(Vel), tag: Game.Query.read(Tag) } })
      }
    }, ({ queries }) => Query.rows(queries.all))

    for (const debug of [false, true]) {
      const runtime = make(debug)
      const checkpoints = Checkpoint.make(runtime, { window: 4 })
      expect(runtime.tick(Game.Schedule(Seed, Game.Schedule.applyDeferred())).ok).toBe(true)

      // 1. Batch writes + rows() + get() + single()
      const moveSchedule = Game.Schedule(Move)
      const cp = checkpoints.take(moveSchedule)
      expect(runtime.tick(moveSchedule).ok).toBe(true)
      expect(Inspector.run(runtime, ReadAll)).toEqual([
        { id: 1, values: { pos: { x: 4, y: 1 }, vel: { x: 6, y: -1 }, tag: { label: "a", tier: 1 } } },
        { id: 2, values: { pos: { x: 8, y: 25 }, vel: { x: -4, y: 5 }, tag: { label: "b", tier: 2 } } }
      ])

      // 2. setRaw (valid & invalid) + single() + get()
      let rawOk = false
      let rawBadTag = ""
      let singlePos: { readonly x: number; readonly y: number } | undefined
      const RawEdit = Game.System("StructSoA/RawEdit", {
        queries: {
          all: Game.Query({ selection: { pos: Game.Query.write(Pos), tag: Game.Query.write(Tag) } })
        }
      }, ({ queries }) => {
        const first = queries.all.each()[0]!.entities[0]!
        const okRes = queries.all.setRaw(first, "pos", { x: 100, y: 200 })
        rawOk = okRes.ok
        const badRes = queries.all.setRaw(first, "pos", { x: Number.NaN, y: 0 })
        rawBadTag = badRes.ok ? "" : badRes.error._tag
        const match = queries.all.get(first)
        if (match.ok) {
          singlePos = queries.all.read(match.value, "pos")
          const tagBad = queries.all.setRaw(match.value, "tag", { label: "ok", tier: 1.5 })
          expect(tagBad.ok).toBe(false)
          const tagOk = queries.all.setRaw(match.value, "tag", { label: "updated", tier: 9 })
          expect(tagOk.ok).toBe(true)
        }
      })
      expect(runtime.tick(Game.Schedule(RawEdit)).ok).toBe(true)
      expect(rawOk).toBe(true)
      expect(rawBadTag).toBe("SchemaIssues")
      expect(singlePos).toEqual({ x: 100, y: 200 })
      expect(Inspector.run(runtime, ReadAll)[0]!.values).toEqual({
        pos: { x: 100, y: 200 },
        vel: { x: 6, y: -1 },
        tag: { label: "updated", tier: 9 }
      })

      // single() on a multi-entity query reports MultipleEntities
      const OneQuery = Game.Inspector("StructSoA/One", {
        queries: { all: Game.Query({ selection: { pos: Game.Query.read(Pos) } }) }
      }, ({ queries }) => {
        const res = queries.all.single()
        return res.ok ? { ok: true as const, id: res.value } : res
      })
      expect(Inspector.run(runtime, OneQuery)).toEqual({ ok: false, error: { _tag: "MultipleEntities", count: 2 } })

      // 3. Failed system rollback preserves SoA struct values
      const beforeFail = Inspector.run(runtime, ReadAll)
      const FailWrite = Game.System("StructSoA/FailWrite", {
        queries: { all: Game.Query({ selection: { pos: Game.Query.write(Pos), vel: Game.Query.write(Vel) } }) }
      }, ({ queries }) => {
        for (const batch of queries.all.each()) {
          for (let i = 0; i < batch.count; i++) {
            batch.pos.x[i] = -999
            batch.vel.y[i] = -999
          }
        }
        return Result.failure("Abort" as const)
      })
      expect(runtime.tick(Game.Schedule(FailWrite)).ok).toBe(false)
      expect(Inspector.run(runtime, ReadAll)).toEqual(beforeFail)

      // 4. Exit phase rollback preserves SoA struct values
      const PhaseWrite = Game.System("StructSoA/PhaseWrite", {
        queries: { all: Game.Query({ selection: { pos: Game.Query.write(Pos) } }) }
      }, ({ queries }) => {
        for (const batch of queries.all.each()) {
          for (let i = 0; i < batch.count; i++) batch.pos.x[i] = 777
        }
      })
      const PhaseFail = Game.System("StructSoA/PhaseFail", {}, () => Result.failure("PhaseAbort" as const))
      const StartRun = Game.System("StructSoA/StartRun", {
        nextMachines: { flow: Game.System.nextState(Flow) }
      }, ({ nextMachines }) => nextMachines.flow.set({ _tag: "Running" }))
      const tr = Machine.transitions(Machine.onExit(Game, Flow, "Idle", [PhaseWrite, PhaseFail]))
      expect(runtime.tick(Game.Schedule(StartRun, Game.Schedule.applyStateTransitions(tr))).ok).toBe(false)
      expect(Inspector.run(runtime, ReadAll)).toEqual(beforeFail)

      // 5. snapshot(), restore(), and checksum() round-trip constructed SoA structs (skipping transient Vel)
      const saved = JSON.parse(JSON.stringify(worldOf(Snapshot.save(runtime))))
      const restored = make(debug)
      expect(Snapshot.restore(restored, saved).ok).toBe(true)
      expect(Inspector.run(restored, ReadAll)).toEqual([
        { id: 1, values: { pos: { x: 100, y: 200 }, vel: undefined, tag: { label: "updated", tier: 9 } } },
        { id: 2, values: { pos: { x: 8, y: 25 }, vel: undefined, tag: { label: "b", tier: 2 } } }
      ])
      const c1 = Snapshot.checksum(runtime)
      const c2 = Snapshot.checksum(restored)
      expect(c1.ok).toBe(true)
      expect(c2.ok).toBe(true)
      if (c1.ok && c2.ok) expect(c1.value).toBe(c2.value)

      // 6. Checkpoint rewind restores both constructed Pos and transient Vel
      expect(checkpoints.rewind(cp).ok).toBe(true)
      expect(Inspector.run(runtime, ReadAll)).toEqual([
        { id: 1, values: { pos: { x: 1, y: 2 }, vel: { x: 3, y: -1 }, tag: { label: "a", tier: 1 } } },
        { id: 2, values: { pos: { x: 10, y: 20 }, vel: { x: -2, y: 5 }, tag: { label: "b", tier: 2 } } }
      ])
    }
  })

  it("supports EntityState batch slot operations ([i], get, set, transition, update, setRaw) and rollback", () => {
    const Guarded = Descriptor.EntityState("BatchES/Guarded", {
      Idle: {},
      Charging: z.object({ charge: z.number().min(0) }),
      Firing: z.object({ shots: z.number().int().min(1) })
    }, {
      transitions: {
        Idle: ["Charging"],
        Charging: ["Firing", "Idle"],
        Firing: ["Idle"]
      }
    })
    const Free = Descriptor.EntityState("BatchES/Free", {
      Off: {},
      On: z.object({ power: z.number() })
    })
    const Root = Schema.defineRoot("BatchES")
    const Game = Schema.bind(Schema.fragment({ components: { Guarded, Free } }), Root)

    const Seed = Game.System("BatchES/Seed", {
      commands: Command.allow(Command.spawns(Guarded, Free))
    }, ({ commands }) => {
      commands.spawn(Game.Command.spawn([Guarded, { _tag: "Idle" }], [Free, { _tag: "Off" }]))
      commands.spawn(Game.Command.spawn([Guarded, { _tag: "Charging", charge: 5 }], [Free, { _tag: "On", power: 10 }]))
    })

    const Step = Game.System("BatchES/Step", {
      queries: {
        all: Game.Query({ selection: { guarded: Game.Query.write(Guarded), free: Game.Query.write(Free) } })
      }
    }, ({ queries }) => {
      for (const batch of queries.all.each()) {
        const { guarded, free } = batch
        expect(batch.count).toBe(2)
        // Direct indexing [i] and get(i)
        expect(guarded[0]).toEqual({ _tag: "Idle" })
        expect(guarded.get(1)).toEqual({ _tag: "Charging", charge: 5 })

        // Valid transition and mismatch on Guarded
        expect(guarded.transition(0, { from: "Idle", to: "Charging", data: { charge: 1 } }).ok).toBe(true)
        const mismatch = guarded.transition(0, { from: "Idle", to: "Charging", data: { charge: 2 } })
        expect(mismatch).toEqual({
          ok: false,
          error: { _tag: "EntityStateMismatch", component: "BatchES/Guarded", expected: "Idle", actual: "Charging" }
        })

        // update(i, ...) on current state + mismatch when state differs
        expect(guarded.update(1, { state: "Charging", data: (s) => ({ charge: s.charge + 3 }) }).ok).toBe(true)
        expect(guarded.update(1, { state: "Firing", data: (s) => ({ shots: s.shots + 1 }) })).toEqual({
          ok: false,
          error: { _tag: "EntityStateMismatch", component: "BatchES/Guarded", expected: "Firing", actual: "Charging" }
        })

        // setRaw(i, raw) valid & invalid
        expect(guarded.setRaw(1, { _tag: "Firing", shots: 0 }).ok).toBe(false)
        expect(guarded.setRaw(1, { _tag: "Firing", shots: 4 }).ok).toBe(true)

        // Unchecked set(i, value) on entity state without transitions
        free.set(0, { _tag: "On", power: 42 })
        free.set(1, { _tag: "Off" })
      }
    })

    const Read = Game.Inspector("BatchES/Read", {
      queries: { all: Game.Query({ selection: { guarded: Game.Query.read(Guarded), free: Game.Query.read(Free) } }) }
    }, ({ queries }) => Query.rows(queries.all).map((row) => row.values))

    const runtime = Game.Runtime.make({ services: Game.Runtime.services() }).value
    expect(runtime.tick(Game.Schedule(Seed, Game.Schedule.applyDeferred(), Step)).ok).toBe(true)
    expect(Inspector.run(runtime, Read)).toEqual([
      { guarded: { _tag: "Charging", charge: 1 }, free: { _tag: "On", power: 42 } },
      { guarded: { _tag: "Firing", shots: 4 }, free: { _tag: "Off" } }
    ])

    // Failed system rolls back EntityState batch writes cleanly.
    const FailStep = Game.System("BatchES/FailStep", {
      queries: { all: Game.Query({ selection: { guarded: Game.Query.write(Guarded), free: Game.Query.write(Free) } }) }
    }, ({ queries }) => {
      for (const batch of queries.all.each()) {
        batch.guarded.transition(0, { from: "Charging", to: "Idle" })
        batch.free.set(0, { _tag: "Off" })
      }
      return Result.failure("Rollback" as const)
    })
    expect(runtime.tick(Game.Schedule(FailStep)).ok).toBe(false)
    expect(Inspector.run(runtime, Read)).toEqual([
      { guarded: { _tag: "Charging", charge: 1 }, free: { _tag: "On", power: 42 } },
      { guarded: { _tag: "Firing", shots: 4 }, free: { _tag: "Off" } }
    ])
  })

  it("does not mark changed when sparse writes round-trip A -> B -> A in one system run", () => {
    const Val = Descriptor.TransientComponent(0)("RoundTrip/Val")
    const Root = Schema.defineRoot("RoundTrip")
    const Game = Schema.bind(Schema.fragment({ components: { Val } }), Root)

    const Seed = Game.System("RoundTrip/Seed", {
      commands: Command.allow(Command.spawns(Val))
    }, ({ commands }) => {
      commands.spawn(Game.Command.spawn([Val, 10]))
    })

    const FlipBack = Game.System("RoundTrip/FlipBack", {
      queries: { all: Game.Query({ selection: { val: Game.Query.write(Val) } }) }
    }, ({ queries }) => {
      const m = queries.all.single()
      if (m.ok) {
        queries.all.write(m.value, "val", 99)
        queries.all.write(m.value, "val", 10)
      }
    })

    const seenChanged: Array<number> = []
    const Observe = Game.System("RoundTrip/Observe", {
      queries: {
        changed: Game.Query({
          selection: { val: Game.Query.read(Val) },
          filters: [Query.changed(Val)]
        })
      }
    }, ({ queries }) => {
      for (const batch of queries.changed.each()) {
        for (let i = 0; i < batch.count; i++) seenChanged.push(batch.val[i]!)
      }
    })

    const runtime = Game.Runtime.make({ services: Game.Runtime.services() }).value
    expect(runtime.tick(Game.Schedule(Seed, Game.Schedule.applyDeferred(), Observe)).ok).toBe(true)
    seenChanged.length = 0
    expect(runtime.tick(Game.Schedule(FlipBack, Observe)).ok).toBe(true)
    expect(seenChanged).toEqual([])
  })

  it("rejects a QueryBatch retained across restore() even if invoked during a later active run", () => {
    const Val = Descriptor.ConstructedComponent(z.number().finite())("StaleBatch/Val")
    const Root = Schema.defineRoot("StaleBatch")
    const Game = Schema.bind(Schema.fragment({ components: { Val } }), Root)

    const Seed = Game.System("StaleBatch/Seed", {
      commands: Command.allow(Command.spawns(Val))
    }, ({ commands }) => {
      commands.spawn(Game.Command.spawn([Val, 7]))
    })

    let leaked: { readonly count: number; readonly val: { readonly [i: number]: number } } | undefined
    const Capture = Game.System("StaleBatch/Capture", {
      queries: { all: Game.Query({ selection: { val: Game.Query.read(Val) } }) }
    }, ({ queries }) => {
      for (const batch of queries.all.each()) leaked = batch
    })

    const ReadLeaked = Game.Inspector("StaleBatch/ReadLeaked", {
      queries: { all: Game.Query({ selection: { val: Game.Query.read(Val) } }) }
    }, ({ queries }) => {
      // Activate the query's run while reading a batch captured before restore().
      void queries.all.each()
      return leaked!.val[0]
    })

    const runtime = Game.Runtime.make({ services: Game.Runtime.services() }).value
    expect(runtime.tick(Game.Schedule(Seed, Game.Schedule.applyDeferred(), Capture)).ok).toBe(true)
    const snap = Snapshot.save(runtime)
    expect(snap.ok).toBe(true)
    if (!snap.ok) return
    expect(Snapshot.restore(runtime, snap.value).ok).toBe(true)
    expect(() => Inspector.run(runtime, ReadLeaked)).toThrow(/previous run|stale|after the system/i)
  })

  it("throws when a match is used with a query that did not hand it out, and reads it once that query resolves it", () => {
    const Position = Descriptor.TransientComponent({ x: 0, y: 0 })("ForeignMatch/Position")
    const Velocity = Descriptor.TransientComponent({ x: 0, y: 0 })("ForeignMatch/Velocity")
    const Game = Schema.bind(Schema.fragment({ components: { Position, Velocity } }), Schema.defineRoot("ForeignMatch"))
    const Wide = Game.Query({ selection: { position: Game.Query.write(Position), velocity: Game.Query.read(Velocity) } })
    const Narrow = Game.Query({ selection: { position: Game.Query.write(Position) } })

    const Seed = Game.System("ForeignMatch/Seed", {
      commands: Command.allow(Command.spawns(Position, Velocity))
    }, ({ commands }) => {
      commands.spawn(Game.Command.spawn([Position, { x: 1, y: 2 }], [Velocity, { x: 0, y: 0 }]))
    })
    const stale = "The data of ForeignMatch/Position was used after the run that handed it out, or with a match of another query: "
      + "resolve the entity with this query's get(id) in each run, or keep plain values from Query.rows(queries.x)"
    const outcomes: Array<unknown> = []
    const Use = Game.System("ForeignMatch/Use", { queries: { wide: Wide, narrow: Narrow } }, ({ queries }) => {
      const wide = queries.wide.single()
      if (!wide.ok) return
      // The compiler rejects the wide query's match here; `as never` erases its type to make the same call.
      expect(() => queries.narrow.read(wide.value as never, "position")).toThrow(stale)
      expect(() => queries.narrow.write(wide.value as never, "position", { x: 9, y: 9 })).toThrow(stale)
      // The fix both messages name: resolve the entity through the narrow query.
      const narrow = queries.narrow.get(wide.value)
      if (!narrow.ok) return
      queries.narrow.write(narrow.value, "position", { x: 3, y: 4 })
      outcomes.push(queries.narrow.read(narrow.value, "position"), queries.wide.read(wide.value, "position"))
    })

    for (const debug of [true, false]) {
      outcomes.length = 0
      const runtime = Game.Runtime.make({ services: Game.Runtime.services(), ...(debug ? { debug: Debug.enable({ hostClock: HostClock.test() }) } : {}) }).value
      expect(runtime.tick(Game.Schedule(Seed, Game.Schedule.applyDeferred(), Use)).ok).toBe(true)
      expect(outcomes).toEqual([{ x: 3, y: 4 }, { x: 3, y: 4 }])
    }
  })

  it("rejects a write slot on a tag built through an erased type, so no write reaches the column all tags share", () => {
    const Marker = Descriptor.Tag("TagWrite/Marker")
    const Game = Schema.bind(Schema.fragment({ components: { Marker } }), Schema.defineRoot("TagWrite"))
    const write = Game.Query.write as (descriptor: unknown) => unknown
    expect(() => write(Marker)).toThrow(
      "TagWrite/Marker is a tag, with no data to write: select it with Game.Query.read(TagWrite/Marker), or list it in `with` to only require it"
    )

    const Seed = Game.System("TagWrite/Seed", { commands: Command.allow(Command.spawns(Marker)) }, ({ commands }) => {
      commands.spawn(Game.Command.spawn([Marker, {}]))
    })
    const Read = Game.Inspector("TagWrite/Read", {
      queries: { marked: Game.Query({ selection: { marker: Game.Query.read(Marker) } }) }
    }, ({ queries }) => {
      const values: Array<{}> = []
      for (const { count, marker } of queries.marked.each()) for (let i = 0; i < count; i++) values.push(marker[i]!)
      return values
    })
    const runtime = Game.Runtime.make({ services: Game.Runtime.services() }).value
    expect(runtime.tick(Game.Schedule(Seed, Game.Schedule.applyDeferred())).ok).toBe(true)
    expect(Inspector.run(runtime, Read)).toEqual([{}])
  })
})
