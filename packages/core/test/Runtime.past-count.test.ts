/**
 * Rows at or past a batch's `count`.
 *
 * A batch column is the storage itself: a `Float64Array` as long as the
 * chunk's capacity for a component stored as numbers, an array for any other.
 * `column[i] = value` with `i >= count` compiles and throws nothing. A debug
 * runtime reports it with the `write-past-count` lint when the run commits;
 * a release runtime does what it did before.
 */
import { describe, expect, it } from "vitest"
import { z } from "zod"
import { Checkpoint, Debug, Descriptor, HostClock, Result, Schema, Snapshot } from "@typeonce/ritmo"
import type * as Entity from "@typeonce/ritmo/Entity"
import { worldOf } from "./saved.ts"

/** A saved number: a `Float64Array` column. */
const Hp = Descriptor.ConstructedComponent(z.number())("Past/Hp")
/** A transient number: a `Float64Array` column. */
const Speed = Descriptor.TransientComponent(0)("Past/Speed")
/** An object: an array column. */
const Note = Descriptor.ConstructedComponent(z.object({ hits: z.number() }))("Past/Note")
/** A struct of numbers: one `Float64Array` column per field. */
const Pos = Descriptor.ConstructedComponent({ x: z.number(), y: z.number() })("Past/Pos")
/** A struct with a string: an array column for `name`, a `Float64Array` for `level`. */
const Label = Descriptor.ConstructedComponent({ name: z.string(), level: z.number() })("Past/Label")
/** Held by some units: a second archetype. */
const Shield = Descriptor.TransientComponent(0)("Past/Shield")
/** What the filtered queries watch. */
const Poison = Descriptor.TransientComponent(0)("Past/Poison")
const Mode = Descriptor.EntityState("Past/Mode", { Idle: {}, Charging: z.object({ charge: z.number() }) })
const { relation: Owner } = Descriptor.Relation("Past/Owner", "Past/Owned")

const Root = Schema.defineRoot("Past")
const Game = Schema.bind(Schema.fragment({
  components: { Hp, Speed, Note, Pos, Label, Shield, Poison, Mode },
  relations: { Owner }
}), Root)
const Flow = Game.StateMachine("Past/Flow", { Playing: {}, Menu: {} })

type Id = Entity.EntityId<typeof Root>

const written = {
  hp: Game.Query.write(Hp),
  speed: Game.Query.write(Speed),
  note: Game.Query.write(Note),
  pos: Game.Query.write(Pos),
  label: Game.Query.write(Label)
}
/** Every unit, a chunk at a time: direct batches. */
const Units = Game.Query({ selection: written })
/** The units whose `Poison` changed: a staged batch (copies) unless that is a whole chunk. */
const Poisoned = Game.Query({ selection: written, filters: [Game.Query.changed(Poison)] })
/** The units with an owner, with the owner: always a staged batch. */
const Owned = Game.Query({ selection: { ...written, owner: Game.Query.readRelation(Owner) } })
const Doses = Game.Query({ selection: { poison: Game.Query.write(Poison) } })
const Modes = Game.Query({ selection: { mode: Game.Query.write(Mode) } })
const Shielded = Game.Query({ selection: { shield: Game.Query.write(Shield), hp: Game.Query.read(Hp) } })

const draft = (n: number) => Game.Command.spawn(
  [Hp, n],
  [Speed, n],
  [Note, { hits: n }],
  [Pos, { x: n, y: 0 - n }],
  [Label, { name: `unit ${n}`, level: n }],
  [Poison, 0],
  [Mode, { _tag: "Idle" }]
)

const spawns = Game.System.spawns(Hp, Speed, Note, Pos, Label, Shield, Poison, Mode)

/** Spawns `count` units, numbered from `from`; the first `owned` get an owner. */
const seed = (name: string, count: number, from = 0, owned = 0) => Game.System(`Past/Seed/${name}`, {
  commands: Game.System.commands(spawns, Game.System.relates(Owner))
}, ({ commands }) => {
  const owner = owned > 0 ? commands.spawn(Game.Command.spawn([Shield, 1], [Hp, -1])) : undefined
  for (let n = from; n < from + count; n++) {
    commands.spawn(owner !== undefined && n - from < owned ? Game.Command.relate(draft(n), Owner, owner) : draft(n))
  }
})

const make = (debug: boolean, units = 3, owned = 0) => {
  const made = Game.Runtime.make({
    services: Game.Runtime.services(),
    machines: Game.Runtime.machines(Game.Runtime.machine(Flow, { _tag: "Playing" })),
    ...(debug ? { debug: Debug.enable({ hostClock: HostClock.test() }) } : {})
  })
  if (!made.ok) throw new Error("the runtime was not made")
  const runtime = made.value
  if (units > 0) expect(runtime.tick(Game.Schedule(seed("first", units, 0, owned), Game.Schedule.applyDeferred())).ok).toBe(true)
  return runtime
}
const makeDebug = (units = 3, owned = 0) => {
  const runtime = make(true, units, owned)
  if (!("debug" in runtime) || runtime.debug === undefined) throw new Error("a debug runtime has a handle")
  return runtime
}
type DebugRuntime = ReturnType<typeof makeDebug>

const pastLints = (runtime: DebugRuntime) =>
  runtime.debug.describe().lints.filter((lint) => lint.code === "write-past-count")
/** Each `write-past-count` lint as `system: what it says up to the colon`. */
const past = (runtime: DebugRuntime): Array<string> =>
  pastLints(runtime).map((lint) => lint.message.slice(0, lint.message.indexOf("): ") + 1))

/** The storage length of a column: what the type hides, read here to tell where a test's write lands. */
const lengthOf = (column: unknown): number => (column as { readonly length: number }).length

/** Runs `stir` so the `changed(Poison)` queries match the units at `rows` (by spawn order) in the next system. */
const dose = (name: string, rows: ReadonlyArray<number>) => Game.System(`Past/Dose/${name}`, { queries: { doses: Doses } }, ({ queries }) => {
  let at = 0
  for (const { count, poison } of queries.doses.each()) {
    for (let i = 0; i < count; i++) {
      if (rows.includes(at)) poison[i] = poison[i]! + 1
      at += 1
    }
  }
})

describe("a row past count in a direct batch column", () => {
  it("reports an off-by-one loop over a number column, with the system, the component, the row and the batch's rows", () => {
    const runtime = makeDebug()
    const Heal = Game.System("Past/Heal", { queries: { units: Units } }, ({ queries }) => {
      for (const { count, hp } of queries.units.each()) {
        for (let i = 0; i <= count; i++) hp[i] = hp[i]! + 10
      }
    })
    expect(runtime.tick(Game.Schedule(Heal)).ok).toBe(true)
    const lints = pastLints(runtime)
    expect(lints).toHaveLength(1)
    expect(lints[0]).toMatchObject({ severity: "warning", code: "write-past-count", subject: "Past/Heal" })
    expect(lints[0]!.message).toBe(
      "Past/Heal assigned row 3 of a Past/Hp column in a batch of 3 rows (first in frame 2, in one run): a batch's rows are 0 to count - 1, so the value is no entity's and nothing reads it"
    )
    expect(lints[0]!.fix).toContain("for (let i = 0; i < count; i++)")
    // The row holds another value after each run, so each run is seen.
    expect(runtime.tick(Game.Schedule(Heal)).ok).toBe(true)
    expect(past(runtime)).toEqual(["Past/Heal assigned row 3 of a Past/Hp column in a batch of 3 rows (first in frame 2, in 2 runs)"])
  })

  it("reports a loop over the storage's length once for the run, with the first row past count", () => {
    const runtime = makeDebug()
    const Decay = Game.System("Past/Decay", { queries: { units: Units } }, ({ queries }) => {
      for (const { speed } of queries.units.each()) {
        for (let i = 0; i < lengthOf(speed); i++) speed[i] = speed[i]! - 1
      }
    })
    expect(runtime.tick(Game.Schedule(Decay)).ok).toBe(true)
    expect(past(runtime)).toEqual(["Past/Decay assigned row 3 of a Past/Speed column in a batch of 3 rows (first in frame 2, in one run)"])
  })

  it("reports a row past the end of an array column, and the row it wrote when it skipped some", () => {
    const runtime = makeDebug()
    const Hit = Game.System("Past/Hit", { queries: { units: Units } }, ({ queries }) => {
      for (const { count, note } of queries.units.each()) note[count] = { hits: 1 }
    })
    const Skip = Game.System("Past/Skip", { queries: { units: Units } }, ({ queries }) => {
      for (const { count, note } of queries.units.each()) note[count + 4] = { hits: 1 }
    })
    expect(runtime.tick(Game.Schedule(Hit)).ok).toBe(true)
    expect(past(runtime)).toEqual(["Past/Hit assigned row 3 of a Past/Note column in a batch of 3 rows (first in frame 2, in one run)"])
    expect(runtime.tick(Game.Schedule(Skip)).ok).toBe(true)
    expect(past(runtime)).toEqual([
      "Past/Hit assigned row 3 of a Past/Note column in a batch of 3 rows (first in frame 2, in one run)",
      "Past/Skip assigned row 7 of a Past/Note column in a batch of 3 rows (first in frame 3, in one run)"
    ])
  })

  it("names the field of a struct component, for a number field and for any other", () => {
    const runtime = makeDebug()
    const Move = Game.System("Past/Move", { queries: { units: Units } }, ({ queries }) => {
      for (const { count, pos } of queries.units.each()) {
        const y = pos.y
        for (let i = 0; i <= count; i++) y[i] = 5
      }
    })
    const Rename = Game.System("Past/Rename", { queries: { units: Units } }, ({ queries }) => {
      for (const { count, label } of queries.units.each()) label.name[count] = "nobody"
    })
    expect(runtime.tick(Game.Schedule(Move, Rename)).ok).toBe(true)
    expect(past(runtime)).toEqual([
      "Past/Move assigned row 3 of a Past/Pos.y column in a batch of 3 rows (first in frame 2, in one run)",
      "Past/Rename assigned row 3 of a Past/Label.name column in a batch of 3 rows (first in frame 2, in one run)"
    ])
  })

  it("counts a run once for a component, whatever number of its columns and batches it overran", () => {
    // Two archetypes (with and without a shield), and both fields of the struct.
    const runtime = makeDebug()
    const Arm = Game.System("Past/Arm", { queries: { units: Units }, commands: Game.System.commands(Game.System.inserts(Shield)) }, ({ queries, commands }) => {
      for (const { entities } of queries.units.each()) commands.insert(entities[0]!, [Shield, 1])
    })
    expect(runtime.tick(Game.Schedule(Arm, Game.Schedule.applyDeferred())).ok).toBe(true)
    let batches = 0
    const Move = Game.System("Past/MoveAll", { queries: { units: Units } }, ({ queries }) => {
      for (const { count, pos } of queries.units.each()) {
        batches += 1
        pos.x[count] = 5
        pos.y[count] = 5
      }
    })
    expect(runtime.tick(Game.Schedule(Move)).ok).toBe(true)
    expect(batches).toBe(2)
    expect(pastLints(runtime)).toHaveLength(1)
    expect(pastLints(runtime)[0]!.message).toContain("in one run")
  })

  it("reports a row past count in a run that also wrote the component one entity at a time, or moved an entity state through its methods", () => {
    const runtime = makeDebug()
    const Mixed = Game.System("Past/Mixed", { queries: { units: Units, modes: Modes } }, ({ queries }) => {
      const batches = queries.units.each()
      const match = queries.units.get(batches[0]!.entities[0]!)
      if (match.ok) queries.units.write(match.value, "note", { hits: 5 })
      for (const batch of batches) {
        batch.note[batch.count] = { hits: 1 }
        batch.hp[batch.count] = batch.hp[batch.count]! + 1
      }
      for (const { count, mode } of queries.modes.each()) {
        mode.set(0, { _tag: "Charging", charge: 1 })
        // The type refuses an assignment by index to an entity state column: only a cast writes one.
        ;(mode as unknown as Array<unknown>)[count] = { _tag: "Idle" }
      }
    })
    expect(runtime.tick(Game.Schedule(Mixed)).ok).toBe(true)
    // In the order the run first saved each column.
    expect(past(runtime).sort()).toEqual([
      "Past/Mixed assigned row 3 of a Past/Hp column in a batch of 3 rows (first in frame 2, in one run)",
      "Past/Mixed assigned row 3 of a Past/Mode column in a batch of 3 rows (first in frame 2, in one run)",
      "Past/Mixed assigned row 3 of a Past/Note column in a batch of 3 rows (first in frame 2, in one run)"
    ])
  })

  it("names the system that did it among several that write the column", () => {
    const runtime = makeDebug()
    const Before = Game.System("Past/Before", { queries: { units: Units } }, ({ queries }) => {
      for (const { count, hp, note } of queries.units.each()) {
        for (let i = 0; i < count; i++) {
          hp[i] = hp[i]! + 1
          note[i] = { hits: 2 }
        }
      }
    })
    const Stray = Game.System("Past/Stray", { queries: { units: Units } }, ({ queries }) => {
      for (const { count, hp, note } of queries.units.each()) {
        hp[count] = 99
        note[count] = { hits: 99 }
      }
    })
    const After = Game.System("Past/After", { queries: { units: Units } }, ({ queries }) => {
      for (const { count, hp, note } of queries.units.each()) {
        for (let i = 0; i < count; i++) {
          hp[i] = hp[i]! * 2
          note[i] = { hits: 3 }
        }
      }
    })
    const all = Game.Schedule(Before, Stray, After)
    expect(runtime.tick(all).ok).toBe(true)
    expect(pastLints(runtime).map((lint) => lint.subject)).toEqual(["Past/Stray", "Past/Stray"])
    expect(past(runtime)).toEqual([
      "Past/Stray assigned row 3 of a Past/Hp column in a batch of 3 rows (first in frame 2, in one run)",
      "Past/Stray assigned row 3 of a Past/Note column in a batch of 3 rows (first in frame 2, in one run)"
    ])
    // The array column stays one row longer than the chunk: the systems that write it after that did not make it so.
    expect(runtime.tick(Game.Schedule(Before, After)).ok).toBe(true)
    expect(runtime.tick(Game.Schedule(Before, After)).ok).toBe(true)
    expect(pastLints(runtime).map((lint) => lint.subject)).toEqual(["Past/Stray", "Past/Stray"])
  })

  it("does not blame the next writer for a row a column kept from an earlier run wrote", () => {
    const runtime = makeDebug()
    let kept: { [row: number]: { readonly hits: number } } | undefined
    let rows = 0
    const Keep = Game.System("Past/Keep", { queries: { units: Units } }, ({ queries }) => {
      if (kept !== undefined) {
        // Not through the batch: nothing saved the column in this run, so the write is not this lint's to find.
        kept[rows] = { hits: 99 }
        return
      }
      for (const { count, note } of queries.units.each()) {
        kept = note
        rows = count
      }
    })
    const Writer = Game.System("Past/Writer", { queries: { units: Units } }, ({ queries }) => {
      for (const { count, note } of queries.units.each()) {
        for (let i = 0; i < count; i++) note[i] = { hits: 4 }
      }
    })
    expect(runtime.tick(Game.Schedule(Keep)).ok).toBe(true)
    expect(runtime.tick(Game.Schedule(Keep, Writer)).ok).toBe(true)
    expect(runtime.tick(Game.Schedule(Writer)).ok).toBe(true)
    expect(past(runtime)).toEqual([])
  })

  it("reports nothing for a run that failed or threw, and reports the run that then commits", () => {
    const runtime = makeDebug()
    let outcome: "fail" | "throw" | "ok" = "fail"
    const Stray = Game.System("Past/Sometimes", { queries: { units: Units } }, ({ queries }) => {
      for (const { count, hp, note } of queries.units.each()) {
        hp[count] = hp[count]! + 7
        note[count] = { hits: 7 }
      }
      if (outcome === "throw") throw new Error("boom")
      return outcome === "fail" ? Result.failure("no") : undefined
    })
    const stray = Game.Schedule(Stray)
    expect(runtime.tick(stray).ok).toBe(false)
    expect(past(runtime)).toEqual([])
    outcome = "throw"
    expect(() => runtime.tick(stray)).toThrow("boom")
    expect(past(runtime)).toEqual([])
    outcome = "ok"
    expect(runtime.tick(stray).ok).toBe(true)
    expect(past(runtime)).toEqual([
      "Past/Sometimes assigned row 3 of a Past/Hp column in a batch of 3 rows (first in frame 4, in one run)",
      "Past/Sometimes assigned row 3 of a Past/Note column in a batch of 3 rows (first in frame 4, in one run)"
    ])
  })

  it("a transition phase that rolls back takes the runs it had committed, and one that commits keeps them", () => {
    const runtime = makeDebug()
    const stray = (name: string) => Game.System(name, { queries: { units: Units } }, ({ queries }) => {
      for (const { count, hp } of queries.units.each()) hp[count] = hp[count]! + 1
    })
    const Before = stray("Past/BeforePhase")
    const Leaving = stray("Past/Leaving")
    let busy = true
    const Busy = Game.System("Past/Busy", {}, () => busy ? Result.failure("busy") : undefined)
    const ToMenu = Game.System("Past/ToMenu", { nextMachines: { flow: Game.System.nextState(Flow) } }, ({ nextMachines }) => {
      nextMachines.flow.set({ _tag: "Menu" })
    })
    const transitions = Game.Schedule.transitions(
      Game.Schedule.onExit(Flow, "Playing", [Leaving]),
      Game.Schedule.onTransition(Flow, ["Playing", "Menu"], [Busy])
    )
    const leave = Game.Schedule(Before, ToMenu, Game.Schedule.applyStateTransitions(transitions))
    expect(runtime.tick(leave).ok).toBe(false)
    // Past/Leaving committed, then the phase undid it.
    expect(pastLints(runtime).map((lint) => lint.subject)).toEqual(["Past/BeforePhase"])
    busy = false
    expect(runtime.tick(leave).ok).toBe(true)
    expect(past(runtime)).toEqual([
      "Past/BeforePhase assigned row 3 of a Past/Hp column in a batch of 3 rows (first in frame 2, in 2 runs)",
      "Past/Leaving assigned row 3 of a Past/Hp column in a batch of 3 rows (first in frame 3, in one run)"
    ])
    // Back to Playing, and a second leave that is undone: it takes its own run, and leaves the committed one counted.
    const ToPlaying = Game.System("Past/ToPlaying", { nextMachines: { flow: Game.System.nextState(Flow) } }, ({ nextMachines }) => {
      nextMachines.flow.set({ _tag: "Playing" })
    })
    expect(runtime.tick(Game.Schedule(ToPlaying, Game.Schedule.applyStateTransitions(transitions))).ok).toBe(true)
    busy = true
    expect(runtime.tick(Game.Schedule(ToMenu, Game.Schedule.applyStateTransitions(transitions))).ok).toBe(false)
    expect(past(runtime)).toEqual([
      "Past/BeforePhase assigned row 3 of a Past/Hp column in a batch of 3 rows (first in frame 2, in 2 runs)",
      "Past/Leaving assigned row 3 of a Past/Hp column in a batch of 3 rows (first in frame 3, in one run)"
    ])
  })

  it("keeps what it counted across a restore and a rewind", () => {
    const runtime = makeDebug()
    const Stray = Game.System("Past/StrayOnce", { queries: { units: Units } }, ({ queries }) => {
      for (const { count, hp } of queries.units.each()) hp[count] = hp[count]! + 1
    })
    const stray = Game.Schedule(Stray)
    const saved = worldOf(Snapshot.save(runtime))
    const checkpoints = Checkpoint.make(runtime, { window: 4 })
    const mark = checkpoints.take(stray)
    expect(runtime.tick(stray).ok).toBe(true)
    expect(checkpoints.rewind(mark).ok).toBe(true)
    expect(Snapshot.restore(runtime, saved).ok).toBe(true)
    expect(past(runtime)).toEqual(["Past/StrayOnce assigned row 3 of a Past/Hp column in a batch of 3 rows (first in frame 2, in one run)"])
  })
})

describe("a row past count in a staged batch column", () => {
  /** Six units, four with an owner. A system's first run sees every unit as changed, so each test runs its system once before arming it. */
  const six = () => makeDebug(6, 4)

  it("reports a row past the end of the copy of an array column", () => {
    let armed = false
    const seen: Array<number> = []
    const Hit = Game.System("Past/StagedHit", { queries: { poisoned: Poisoned } }, ({ queries }) => {
      for (const { count, note, label } of queries.poisoned.each()) {
        if (!armed) continue
        seen.push(count)
        note[count] = { hits: 1 }
        label.name[count + 1] = "nobody"
      }
    })
    const runtime = six()
    expect(runtime.tick(Game.Schedule(Hit)).ok).toBe(true)
    armed = true
    expect(runtime.tick(Game.Schedule(dose("two", [1, 3]), Hit)).ok).toBe(true)
    expect(seen).toEqual([2])
    expect(past(runtime)).toEqual([
      "Past/StagedHit assigned row 2 of a Past/Note column in a batch of 2 rows (first in frame 3, in one run)",
      "Past/StagedHit assigned row 3 of a Past/Label.name column in a batch of 2 rows (first in frame 3, in one run)"
    ])
  })

  it("reports it once for a batch the system took again and flushed several times in the run", () => {
    let armed = false
    const Hit = Game.System("Past/StagedTwice", { queries: { poisoned: Poisoned, units: Units } }, ({ queries }) => {
      if (!armed) {
        queries.poisoned.each()
        return
      }
      for (let pass = 0; pass < 3; pass++) {
        for (const { count, note } of queries.poisoned.each()) {
          for (let i = 0; i <= count; i++) note[i] = { hits: pass }
        }
        // Reading the same component through another query writes the copies back first.
        for (const { count, note } of queries.units.each()) {
          for (let i = 0; i < count; i++) expect(note[i]).toBeDefined()
        }
      }
    })
    const runtime = six()
    expect(runtime.tick(Game.Schedule(Hit)).ok).toBe(true)
    armed = true
    expect(runtime.tick(Game.Schedule(dose("some", [0, 2, 5]), Hit)).ok).toBe(true)
    expect(past(runtime)).toEqual(["Past/StagedTwice assigned row 3 of a Past/Note column in a batch of 3 rows (first in frame 3, in one run)"])
  })

  it("reports it in the copies of a query with a relation slot", () => {
    const runtime = makeDebug(6, 4)
    const Hit = Game.System("Past/OwnedHit", { queries: { owned: Owned } }, ({ queries }) => {
      for (const { count, note } of queries.owned.each()) note[count] = { hits: 1 }
    })
    expect(runtime.tick(Game.Schedule(Hit)).ok).toBe(true)
    expect(past(runtime)).toEqual(["Past/OwnedHit assigned row 4 of a Past/Note column in a batch of 4 rows (first in frame 2, in one run)"])
  })

  it("does not see a row past the end of the copy of a number column: the copy has count rows and drops the write", () => {
    let armed = false
    const dropped: Array<number | undefined> = []
    const Heal = Game.System("Past/StagedHeal", { queries: { poisoned: Poisoned } }, ({ queries }) => {
      for (const { count, hp, pos } of queries.poisoned.each()) {
        if (!armed) continue
        expect(lengthOf(hp)).toBe(count)
        hp[count] = 99
        pos.x[count + 3] = 99
        dropped.push(hp[count], pos.x[count + 3])
      }
    })
    const runtime = six()
    expect(runtime.tick(Game.Schedule(Heal)).ok).toBe(true)
    armed = true
    expect(runtime.tick(Game.Schedule(dose("two", [1, 3]), Heal)).ok).toBe(true)
    expect(dropped).toEqual([undefined, undefined])
    expect(past(runtime)).toEqual([])
  })

  it("reports a filtered query's batch that is a whole chunk as it does a direct one", () => {
    // Every unit is new to the system's first run, so the batch is the chunk's own columns.
    const runtime = makeDebug()
    const Heal = Game.System("Past/AllPoisoned", { queries: { poisoned: Poisoned } }, ({ queries }) => {
      for (const { count, hp } of queries.poisoned.each()) hp[count] = 99
    })
    expect(runtime.tick(Game.Schedule(Heal)).ok).toBe(true)
    expect(past(runtime)).toEqual(["Past/AllPoisoned assigned row 3 of a Past/Hp column in a batch of 3 rows (first in frame 2, in one run)"])
  })
})

describe("what the lint does not see", () => {
  it("an index at or past the capacity of a number column, which the typed array drops", () => {
    // Sixteen units fill the first storage of a chunk: row 16 does not exist.
    const runtime = makeDebug(16)
    const read: Array<number | undefined> = []
    const Heal = Game.System("Past/Full", { queries: { units: Units } }, ({ queries }) => {
      for (const { count, hp } of queries.units.each()) {
        expect(lengthOf(hp)).toBe(count)
        for (let i = 0; i <= count; i++) hp[i] = 7
        hp[count + 100] = 7
        read.push(hp[count], hp[count + 100])
      }
    })
    expect(runtime.tick(Game.Schedule(Heal)).ok).toBe(true)
    expect(read).toEqual([undefined, undefined])
    expect(past(runtime)).toEqual([])
  })

  it("a row past count assigned the value it held", () => {
    const runtime = makeDebug()
    const Same = Game.System("Past/Same", { queries: { units: Units } }, ({ queries }) => {
      for (const { count, hp, speed } of queries.units.each()) {
        hp[count] = hp[count]!
        for (let i = 0; i < lengthOf(speed); i++) speed[i] = speed[i]! * 1
      }
    })
    expect(runtime.tick(Game.Schedule(Same)).ok).toBe(true)
    expect(past(runtime)).toEqual([])
  })

  it("a row of an array column that an earlier stray write left the array long enough to hold", () => {
    const runtime = makeDebug()
    let offset = 4
    const Stray = Game.System("Past/Inside", { queries: { units: Units } }, ({ queries }) => {
      for (const { count, note } of queries.units.each()) note[count + offset] = { hits: 1 }
    })
    const stray = Game.Schedule(Stray)
    expect(runtime.tick(stray).ok).toBe(true)
    // Row 3 and row 7 are inside the eight the array now has; row 8 is past them.
    offset = 0
    expect(runtime.tick(stray).ok).toBe(true)
    offset = 4
    expect(runtime.tick(stray).ok).toBe(true)
    expect(past(runtime)).toEqual(["Past/Inside assigned row 7 of a Past/Note column in a batch of 3 rows (first in frame 2, in one run)"])
    offset = 5
    expect(runtime.tick(stray).ok).toBe(true)
    expect(past(runtime)).toEqual(["Past/Inside assigned row 7 of a Past/Note column in a batch of 3 rows (first in frame 2, in 2 runs)"])
  })

  it("a negative or fractional index", () => {
    const runtime = makeDebug()
    const Odd = Game.System("Past/Odd", { queries: { units: Units } }, ({ queries }) => {
      for (const { hp, note } of queries.units.each()) {
        hp[-1] = 9
        hp[0.5] = 9
        note[-1] = { hits: 9 }
        note[0.5] = { hits: 9 }
      }
    })
    expect(runtime.tick(Game.Schedule(Odd)).ok).toBe(true)
    expect(past(runtime)).toEqual([])
  })

  it("sees -0 written over 0 past count: it is another value", () => {
    const runtime = makeDebug()
    const Negate = Game.System("Past/Negate", { queries: { units: Units } }, ({ queries }) => {
      for (const { count, hp } of queries.units.each()) hp[count] = -0
    })
    expect(runtime.tick(Game.Schedule(Negate)).ok).toBe(true)
    expect(past(runtime)).toHaveLength(1)
    // And NaN over NaN is the value it held.
    const runtimeOfNaN = makeDebug()
    const ToNaN = Game.System("Past/ToNaN", { queries: { units: Units } }, ({ queries }) => {
      for (const { count, hp } of queries.units.each()) hp[count] = Number.NaN
    })
    expect(runtimeOfNaN.tick(Game.Schedule(ToNaN)).ok).toBe(true)
    expect(runtimeOfNaN.tick(Game.Schedule(ToNaN)).ok).toBe(true)
    expect(past(runtimeOfNaN)).toEqual(["Past/ToNaN assigned row 3 of a Past/Hp column in a batch of 3 rows (first in frame 2, in one run)"])
  })
})

describe("programs that stay inside their rows are not reported", () => {
  /** Writes every write column of every row of `batches`, and nothing else. */
  const writeAll = (batches: ReadonlyArray<{
    readonly count: number
    readonly hp: { [row: number]: number }
    readonly speed: { [row: number]: number }
    readonly note: { [row: number]: { readonly hits: number } }
    readonly pos: { readonly x: { [row: number]: number }; readonly y: { [row: number]: number } }
    readonly label: { readonly name: { [row: number]: string }; readonly level: { [row: number]: number } }
  }>, salt: number): number => {
    let rows = 0
    for (const { count, hp, speed, note, pos, label } of batches) {
      const x = pos.x
      const y = pos.y
      const name = label.name
      const level = label.level
      for (let i = 0; i < count; i++) {
        hp[i] = hp[i]! + salt
        speed[i] = salt
        note[i] = { hits: salt }
        x[i] = x[i]! + 1
        y[i] = salt
        name[i] = `renamed ${salt}`
        level[i] = level[i]! + 1
      }
      rows += count
    }
    return rows
  }
  let salt = 0
  /** Five systems that write every column through each kind of batch. A schedule holds a system once, so each use names its own. */
  const writersOf = (tag: string) => [
    Game.System(`Past/WriteUnits/${tag}`, { queries: { units: Units } }, ({ queries }) => { writeAll(queries.units.each(), salt += 1) }),
    Game.System(`Past/DoseSome/${tag}`, { queries: { doses: Doses } }, ({ queries }) => {
      for (const { count, poison } of queries.doses.each()) {
        for (let i = 0; i < count; i += 2) poison[i] = poison[i]! + 1
      }
    }),
    Game.System(`Past/WritePoisoned/${tag}`, { queries: { poisoned: Poisoned } }, ({ queries }) => { writeAll(queries.poisoned.each(), salt += 1) }),
    Game.System(`Past/WriteOwned/${tag}`, { queries: { owned: Owned } }, ({ queries }) => { writeAll(queries.owned.each(), salt += 1) }),
    Game.System(`Past/WriteAgain/${tag}`, { queries: { units: Units } }, ({ queries }) => { writeAll(queries.units.each(), salt += 1) })
  ] as const
  const writers = writersOf("a")

  /** One structural change, queued by a system and applied by the marker after it. */
  const change = (name: string, queue: (unit: (at: number) => Id | undefined, commands: {
    readonly spawn: (n: number) => void
    readonly despawn: (id: Id) => void
    readonly insert: (id: Id) => void
    readonly remove: (id: Id) => void
  }) => void) => Game.System(`Past/Change/${name}`, {
    queries: { units: Units, shielded: Shielded },
    commands: Game.System.commands(spawns, Game.System.despawns(Hp), Game.System.inserts(Shield), Game.System.removes(Shield))
  }, ({ queries, commands }) => {
    const ids: Array<Id> = []
    for (const { count, entities } of queries.units.each()) {
      for (let i = 0; i < count; i++) ids.push(entities[i]!)
    }
    queue((at) => ids[at < 0 ? ids.length + at : at], {
      spawn: (n) => { commands.spawn(draft(n)) },
      despawn: (id) => {
        for (const { count, entities } of queries.units.each()) {
          for (let i = 0; i < count; i++) if (entities[i] === id) commands.despawn(entities[i]!)
        }
      },
      insert: (id) => {
        for (const { count, entities } of queries.units.each()) {
          for (let i = 0; i < count; i++) if (entities[i] === id) commands.insert(entities[i]!, [Shield, 1])
        }
      },
      remove: (id) => {
        for (const { count, entities } of queries.shielded.each()) {
          for (let i = 0; i < count; i++) if (entities[i] === id) commands.remove(entities[i]!, Shield)
        }
      }
    })
  })

  const changesOf = (tag: string) => ({
    "a spawn": change(`spawn/${tag}`, (_unit, commands) => commands.spawn(100)),
    "a chunk that fills and grows": change(`grow/${tag}`, (_unit, commands) => { for (let n = 0; n < 40; n++) commands.spawn(200 + n) }),
    "a despawn of the last row": change(`last/${tag}`, (unit, commands) => { const id = unit(-1); if (id !== undefined) commands.despawn(id) }),
    "a despawn of a middle row": change(`middle/${tag}`, (unit, commands) => { const id = unit(1); if (id !== undefined) commands.despawn(id) }),
    "an insert that moves a row to another archetype": change(`insert/${tag}`, (unit, commands) => { const id = unit(1); if (id !== undefined) commands.insert(id) }),
    "a remove that moves it back": change(`remove/${tag}`, (unit, commands) => { const id = unit(0); if (id !== undefined) commands.remove(id) }),
    "an archetype emptied and refilled": change(`empty/${tag}`, (unit, commands) => {
      for (let at = 0; at < 64; at++) { const id = unit(at); if (id !== undefined) commands.despawn(id) }
      for (let n = 0; n < 5; n++) commands.spawn(300 + n)
    })
  })

  for (const name of Object.keys(changesOf("names")) as Array<keyof ReturnType<typeof changesOf>>) {
    it(`with ${name} in the same schedule, between systems that write every column`, () => {
      const runtime = makeDebug(6, 4)
      // Shields on two units first, so the insert and the remove have something to move.
      const Arm = change("arm", (unit, commands) => { commands.insert(unit(0)!); commands.insert(unit(3)!) })
      expect(runtime.tick(Game.Schedule(Arm, Game.Schedule.applyDeferred(), ...writers)).ok).toBe(true)
      const schedule = Game.Schedule(
        ...writersOf("b"), changesOf("first")[name], Game.Schedule.applyDeferred(),
        ...writersOf("c"), changesOf("second")[name], Game.Schedule.applyDeferred(),
        ...writersOf("d")
      )
      for (let tick = 0; tick < 4; tick++) expect(runtime.tick(schedule).ok).toBe(true)
      expect(past(runtime)).toEqual([])
    })
  }

  it("with every change at once, a failing system, a rewind and a restore", () => {
    const runtime = makeDebug(6, 4)
    let fail = false
    const Fails = Game.System("Past/FailsAfterWriting", { queries: { units: Units, poisoned: Poisoned } }, ({ queries }) => {
      writeAll(queries.units.each(), salt += 1)
      writeAll(queries.poisoned.each(), salt += 1)
      return fail ? Result.failure("no") : undefined
    })
    const all = changesOf("all")
    const schedule = Game.Schedule(
      ...writersOf("0"), all["a spawn"], Game.Schedule.applyDeferred(),
      ...writersOf("1"), all["a chunk that fills and grows"], Game.Schedule.applyDeferred(),
      ...writersOf("2"), all["a despawn of the last row"], Game.Schedule.applyDeferred(),
      ...writersOf("3"), all["a despawn of a middle row"], Game.Schedule.applyDeferred(),
      ...writersOf("4"), all["an insert that moves a row to another archetype"], Game.Schedule.applyDeferred(),
      ...writersOf("5"), all["a remove that moves it back"], Game.Schedule.applyDeferred(),
      ...writersOf("6"), all["an archetype emptied and refilled"], Game.Schedule.applyDeferred(),
      ...writers, Fails
    )
    const saved: Array<ReturnType<typeof worldOf<unknown>>> = []
    const checkpoints = Checkpoint.make(runtime, { window: 4 })
    for (let tick = 0; tick < 6; tick++) {
      fail = tick % 2 === 1
      const mark = checkpoints.take(schedule)
      expect(runtime.tick(schedule).ok).toBe(!fail)
      if (tick === 2) {
        expect(checkpoints.rewind(mark).ok).toBe(true)
        expect(runtime.tick(schedule).ok).toBe(!fail)
      }
      if (tick === 3) expect(runtime.tick(Game.Schedule(...writers)).ok).toBe(true)
      if (tick >= 3) saved.push(worldOf(Snapshot.save(runtime) as Result.Result<unknown, unknown>))
      if (tick === 4) {
        expect(Snapshot.restore(runtime, saved[0] as never).ok).toBe(true)
        expect(runtime.tick(Game.Schedule(...writers)).ok).toBe(true)
      }
    }
    expect(past(runtime)).toEqual([])
  })

  it("with a transition phase that rolls back after its systems wrote", () => {
    const runtime = makeDebug(6, 4)
    const Leaving = Game.System("Past/LeavingWrites", { queries: { units: Units, poisoned: Poisoned } }, ({ queries }) => {
      writeAll(queries.units.each(), salt += 1)
      writeAll(queries.poisoned.each(), salt += 1)
    })
    const Busy = Game.System("Past/BusyAfterWrites", {}, () => Result.failure("busy"))
    const ToMenu = Game.System("Past/ToMenuAfterWrites", { nextMachines: { flow: Game.System.nextState(Flow) } }, ({ nextMachines }) => {
      nextMachines.flow.set({ _tag: "Menu" })
    })
    const transitions = Game.Schedule.transitions(
      Game.Schedule.onExit(Flow, "Playing", [Leaving, ...writersOf("leaving")]),
      Game.Schedule.onTransition(Flow, ["Playing", "Menu"], [Busy])
    )
    const leave = Game.Schedule(...writers, ToMenu, Game.Schedule.applyStateTransitions(transitions), ...writersOf("after"))
    for (let tick = 0; tick < 3; tick++) {
      expect(runtime.tick(leave).ok).toBe(false)
      expect(runtime.tick(Game.Schedule(...writers)).ok).toBe(true)
    }
    expect(past(runtime)).toEqual([])
  })

  it("over many archetypes and chunks, a full chunk included", () => {
    // 9,000 units: two full chunks of 4,096 rows and a third, then a second archetype for every third unit.
    const runtime = makeDebug(0)
    expect(runtime.tick(Game.Schedule(seed("many", 9000), Game.Schedule.applyDeferred())).ok).toBe(true)
    let rows = 0
    let batches = 0
    const Count = Game.System("Past/CountRows", { queries: { units: Units } }, ({ queries }) => {
      const all = queries.units.each()
      batches = all.length
      rows = writeAll(all, salt += 1)
    })
    const ArmThirds = Game.System("Past/ArmThirds", { queries: { units: Units }, commands: Game.System.commands(Game.System.inserts(Shield)) }, ({ queries, commands }) => {
      for (const { count, entities } of queries.units.each()) {
        for (let i = 0; i < count; i += 3) commands.insert(entities[i]!, [Shield, 1])
      }
    })
    expect(runtime.tick(Game.Schedule(Count, ...writers)).ok).toBe(true)
    expect([rows, batches]).toEqual([9000, 3])
    expect(runtime.tick(Game.Schedule(ArmThirds, Game.Schedule.applyDeferred(), Count, ...writers)).ok).toBe(true)
    expect(rows).toBe(9000)
    expect(batches).toBeGreaterThan(3)
    expect(runtime.tick(Game.Schedule(Count, ...writers)).ok).toBe(true)
    expect(past(runtime)).toEqual([])
  })

  it("with an entity state moved through its methods beside column writes", () => {
    const runtime = makeDebug(6, 4)
    const Charge = Game.System("Past/Charge", { queries: { modes: Modes, units: Units } }, ({ queries }) => {
      for (const { count, mode } of queries.modes.each()) {
        for (let i = 0; i < count; i++) {
          const moved = mode.transition(i, { from: "Idle", to: "Charging", data: { charge: 1 } })
          if (!moved.ok) mode.transition(i, { from: "Charging", to: "Idle" })
        }
      }
      writeAll(queries.units.each(), salt += 1)
    })
    for (let tick = 0; tick < 3; tick++) expect(runtime.tick(Game.Schedule(Charge, ...writers)).ok).toBe(true)
    expect(past(runtime)).toEqual([])
  })
})

describe("a release runtime", () => {
  /** What the world holds after the same stray writes, with the rows past count a later system reads back. */
  const run = (debug: boolean) => {
    const runtime = make(debug, 6, 4)
    const tails: Array<unknown> = []
    let armed = false
    const Stray = Game.System("Past/ReleaseStray", { queries: { units: Units, poisoned: Poisoned } }, ({ queries }) => {
      for (const { count, hp, note, pos, label } of queries.units.each()) {
        hp[count] = 99
        note[count + 1] = { hits: 99 }
        pos.x[count] = 77
        label.name[count] = "nobody"
      }
      for (const { count, hp, note } of queries.poisoned.each()) {
        if (!armed) continue
        hp[count] = 55
        note[count] = { hits: 55 }
      }
    })
    const Look = Game.System("Past/ReleaseLook", { queries: { units: Units } }, ({ queries }) => {
      for (const { count, hp, note, pos, label } of queries.units.each()) {
        tails.push([count, hp[count], lengthOf(note), note[count + 1], pos.x[count], lengthOf(label.name), label.name[count]])
      }
    })
    const before = worldOf(Snapshot.save(runtime))
    const sum = Snapshot.checksum(runtime)
    expect(runtime.tick(Game.Schedule(Stray, Look)).ok).toBe(true)
    armed = true
    expect(runtime.tick(Game.Schedule(dose("release", [0, 1]), Stray, Look)).ok).toBe(true)
    // The stray rows are in no save and no checksum.
    expect(worldOf(Snapshot.save(runtime))).toEqual(before)
    expect(Snapshot.checksum(runtime)).toEqual(sum)
    expect(runtime.tick(Game.Schedule(seed("more", 2, 50), Game.Schedule.applyDeferred(), Look)).ok).toBe(true)
    return { tails, world: worldOf(Snapshot.save(runtime)), runtime }
  }

  it("stores a row past count as it did, throws nothing, and has no lint", () => {
    const release = run(false)
    // Two units with an owner's shield archetype aside: the six units are one chunk of six rows.
    expect(release.tails[0]).toEqual([6, 99, 8, { hits: 99 }, 77, 7, "nobody"])
    expect("debug" in release.runtime && release.runtime.debug !== undefined).toBe(false)
  })

  it("holds the same world and the same rows past count as a debug runtime", () => {
    const release = run(false)
    const debug = run(true)
    expect(debug.tails).toEqual(release.tails)
    expect(debug.world).toEqual(release.world)
  })
})
