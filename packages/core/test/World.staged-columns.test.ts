/**
 * How many staged write columns the world holds.
 *
 * A staged batch is a copy of the rows a query matched, and each write column
 * of it is registered with the world, which compares it with what it last
 * wrote at every flush until the transaction ends. Two things must hold for
 * that list, and neither shows in the values a game reads: calling `each()`
 * again in a run adds nothing to it (or every flush of the run walks more
 * columns than the one before), and nothing stays in it after a run.
 *
 * A query does that by returning its first call's batches at the later calls
 * of a transaction, with no row compared. The second half checks each thing
 * that decides whether those are still the rows the call matches.
 *
 * These drive the world and the query engine as the runtime does for one
 * system run, to count the columns between the steps.
 */
import { describe, expect, it } from "vitest"
import { Descriptor, Schema, Query } from "@typeonce/ritmo"
import { makeQueryEngine } from "@typeonce/ritmo/internal/queries"
import type { Reverts } from "@typeonce/ritmo/internal/queries"
import {
  advanceTick,
  allocateEntity,
  beginRun,
  beginTransaction,
  chunkOf,
  commitTransaction,
  destroyEntity,
  endRun,
  getRow,
  makeWorld,
  ordinalOf,
  readChunkValue,
  rollbackTransaction,
  spawnEntity,
  writeChunkValueInTx
} from "@typeonce/ritmo/internal/world"

const Hp = Descriptor.TransientComponent(0)("StagedColumns/Hp")
const Pos = Descriptor.TransientComponent({ x: 0, y: 0 })("StagedColumns/Pos")
const Poison = Descriptor.TransientComponent(0)("StagedColumns/Poison")
const Elite = Descriptor.Tag("StagedColumns/Elite")
const Root = Schema.defineRoot("StagedColumns")
const Game = Schema.bind(Schema.fragment({ components: { Hp, Pos, Poison, Elite } }), Root)

/** Three write columns: `hp`, `pos.x` and `pos.y`. */
const Poisoned = Game.Query({
  selection: { hp: Game.Query.write(Hp), pos: Game.Query.write(Pos) },
  filters: [Query.changed(Poison)]
})

interface Batch {
  readonly count: number
  readonly entities: ReadonlyArray<number>
  readonly hp: Float64Array
  readonly pos: { readonly x: Float64Array; readonly y: Float64Array }
}

const UNITS = 12

/** A world of `UNITS` units in two archetypes, every third dosed in a run before the one a test makes. */
const makeDosed = () => {
  const world = makeWorld(Game.schema, 1024)
  const engine = makeQueryEngine(world)
  const poisoned = engine.bindQuery(Poisoned)
  const poison = ordinalOf(world, Poison)
  const hp = ordinalOf(world, Hp)
  const ids: Array<number> = []
  advanceTick(world)
  for (let unit = 0; unit < UNITS; unit++) {
    const id = allocateEntity(world)
    spawnEntity(world, id, unit % 2 === 0 ? [[Hp, 100], [Pos, { x: 0, y: 0 }], [Poison, 0]] : [[Hp, 100], [Pos, { x: 0, y: 0 }], [Poison, 0], [Elite, {}]])
    ids.push(id)
  }
  const dose = (units: ReadonlyArray<number>): number => {
    const at = advanceTick(world)
    beginTransaction(world)
    for (const unit of units) {
      const chunk = chunkOf(world, ids[unit]!)!
      writeChunkValueInTx(world, chunk, getRow(world, ids[unit]!), poison, at)
    }
    commitTransaction(world)
    return at
  }
  /** What the reader of `Poisoned` has seen: every change up to here. */
  const since = advanceTick(world)
  dose([0, 3, 6, 9])
  /** A reader that has seen that dose too sees only this one: units 0 and 3. */
  const sinceFirstDose = advanceTick(world)
  dose([0, 3])

  /**
   * One system run: a transaction and a run around `body`, ended the way `end` says. `each` is the system's
   * `queries.poisoned.each()`; given a tick, it matches what changed after that tick instead.
   */
  const run = (
    body: (each: (from?: number, reverts?: Reverts) => ReadonlyArray<Batch>) => void,
    end: "commit" | "rollback" | "no transaction" = "commit"
  ): void => {
    advanceTick(world)
    if (end !== "no transaction") beginTransaction(world)
    beginRun(world)
    body((from = since, reverts = undefined) => poisoned.each(from, reverts) as unknown as ReadonlyArray<Batch>)
    endRun(world)
    if (end === "commit") commitTransaction(world)
    else if (end === "rollback") rollbackTransaction(world)
  }
  const hpOf = (unit: number): unknown => readChunkValue(world, chunkOf(world, ids[unit]!)!, getRow(world, ids[unit]!), hp)
  const pos = ordinalOf(world, Pos)
  /** The `x` cell of a unit's `Pos` as its chunk holds it: field columns follow the order of the fields. */
  const xOf = (unit: number): unknown => {
    const chunk = chunkOf(world, ids[unit]!)!
    return chunk.cols[chunk.arch.compStartCol[pos]!]![getRow(world, ids[unit]!)]
  }
  /** The units a call matched, batch by batch. */
  const unitsOf = (batches: ReadonlyArray<Batch>): Array<Array<number>> =>
    batches.map((batch) => Array.from({ length: batch.count }, (_, row) => ids.indexOf(batch.entities[row]!)))
  return { world, run, hpOf, xOf, unitsOf, dose, ids, poison, sinceFirstDose }
}

describe("the staged write columns a world holds", () => {
  it("are as many after a system's hundredth each() as after its first", () => {
    const { world, run, hpOf } = makeDosed()
    run((each) => {
      const first = each()
      // Units 0, 6 (one archetype) and 3, 9 (the other): two staged batches.
      expect(first.map((batch) => batch.count)).toEqual([2, 2])
      for (const batch of first) {
        batch.hp[0] = batch.hp[0]! + 1
        batch.pos.x[0] = 1
        batch.pos.y[0] = 2
      }
      // Two batches of three write columns.
      expect(world.stagedWrites.length).toBe(6)
      for (let call = 1; call < 100; call++) {
        for (const batch of each()) {
          batch.hp[0] = batch.hp[0]! + 1
          batch.pos.x[0] = batch.pos.x[0]! + 1
          batch.pos.y[0] = batch.pos.y[0]! + 1
        }
        expect(world.stagedWrites.length, `after call ${call + 1}`).toBe(6)
      }
    })
    // Every one of the hundred assignments landed.
    expect([0, 3, 6, 9].map(hpOf)).toEqual([200, 200, 100, 100])
  })

  it("are none after the run commits", () => {
    const { world, run, hpOf } = makeDosed()
    run((each) => {
      for (const batch of each()) batch.hp[0] = 5
      expect(world.stagedWrites.length).toBe(2)
    })
    expect(world.stagedWrites.length).toBe(0)
    expect(world.stagedWrites.length > 0).toBe(false)
    expect([0, 3].map(hpOf)).toEqual([5, 5])
  })

  it("are none after the run rolls back, and nothing they held is written", () => {
    const { world, run, hpOf } = makeDosed()
    run((each) => {
      for (const batch of each()) batch.hp[0] = 5
      expect(world.stagedWrites.length).toBe(2)
    }, "rollback")
    expect(world.stagedWrites.length).toBe(0)
    expect(world.stagedWrites.length > 0).toBe(false)
    expect([0, 3].map(hpOf)).toEqual([100, 100])
  })

  it("are registered again for the batches of a run after one that dropped them", () => {
    const { world, run, hpOf } = makeDosed()
    for (const end of ["rollback", "commit", "commit"] as const) {
      run((each) => {
        for (let call = 0; call < 3; call++) for (const batch of each()) batch.hp[0] = batch.hp[0]! + 1
        expect(world.stagedWrites.length).toBe(2)
      }, end)
      expect(world.stagedWrites.length).toBe(0)
    }
    // Three assignments in each of the two runs that committed.
    expect([0, 3].map(hpOf)).toEqual([106, 106])
  })
})

// A column is copied from its cells when it is taken from a batch, after the staged columns that hold those cells
// wrote what they were assigned. Those are the columns of the same field in the same archetype. Writing every
// staged column of the component there instead gives the same values and compares, for a struct of F fields or a
// query over F archetypes, F columns at each of F takes; so this checks the cells, which is where that shows.
describe("taking a column from a staged batch", () => {
  it("writes what the staged columns of its own cells hold, and leaves the other columns of the component for later", () => {
    const { run, hpOf, xOf, unitsOf } = makeDosed()
    run((each) => {
      const batches = each()
      const units = unitsOf(batches)
      const plain = batches[units.findIndex((held) => held[0] === 0)]!
      const elite = batches[units.findIndex((held) => held[0] === 3)]!
      expect([plain.count, elite.count]).toEqual([2, 2])
      const x = plain.pos.x
      const hp = plain.hp
      x[0] = 7
      hp[0] = 50
      // Another field of the same struct, then the same component and the same field in the other archetype.
      plain.pos.y[0] = 1
      elite.hp[0] = 60
      elite.pos.x[0] = 8
      expect(xOf(0)).toBe(0)
      expect(hpOf(0)).toBe(100)
      // The call flushes the components of the query's slots, as before.
      each()
      expect([xOf(0), hpOf(0), xOf(3), hpOf(3)]).toEqual([7, 50, 8, 60])
    })
    expect([xOf(0), hpOf(0), xOf(3), hpOf(3)]).toEqual([7, 50, 8, 60])
  })
})

// The later `each()` calls of a system's run are given the same `since` and `reverts` in the same transaction, so a
// system reaches none of the cases below. The engine still has to be right in them: handing a batch out again is
// only correct for the same rows, and only while its columns are registered.
describe("a batch a query staged earlier in the run", () => {
  it("is not handed out to a call that matches other rows, which gets its own columns", () => {
    const { world, run, hpOf, sinceFirstDose } = makeDosed()
    run((each) => {
      const first = each()
      expect(first.map((batch) => batch.count)).toEqual([2, 2])
      for (const batch of first) batch.hp[1] = 1
      // Fewer rows of the same two archetypes: units 0 and 3.
      const fewer = each(sinceFirstDose)
      expect(fewer.map((batch) => batch.count)).toEqual([1, 1])
      for (const batch of fewer) {
        expect(batch.hp[0]).toBe(100)
        batch.hp[0] = 2
      }
      expect(world.stagedWrites.length).toBe(4)
      // The first rows again: the batches of the call just before hold others, so these are new ones too.
      const again = each()
      expect(again.map((batch) => batch.count)).toEqual([2, 2])
      for (const batch of again) expect([batch.hp[0], batch.hp[1]]).toEqual([2, 1])
      expect(world.stagedWrites.length).toBe(6)
      // And from here on the same call adds nothing.
      for (let call = 0; call < 20; call++) for (const batch of each()) batch.hp[1] = batch.hp[1]! + 1
      expect(world.stagedWrites.length).toBe(6)
    })
    expect([0, 3, 6, 9].map(hpOf)).toEqual([2, 2, 21, 21])
    expect(world.stagedWrites.length).toBe(0)
  })

  it("is not handed out to a call given other reverts, which match another row", () => {
    const { world, run, hpOf, unitsOf, ids, poison } = makeDosed()
    // What a reader that did not rewind is told: unit 1 changed, though no tick says so.
    const reverts: Reverts = { added: new Map(), changed: new Map([[poison, new Set([ids[1]!])]]), seen: new Map() }
    run((each) => {
      // The archetype of the odd units comes first.
      const first = each()
      expect(unitsOf(first)).toEqual([[3, 9], [0, 6]])
      for (const batch of first) batch.hp[0] = 1
      const more = each(undefined, reverts)
      expect(unitsOf(more)).toEqual([[1, 3, 9], [0, 6]])
      expect(more.map((batch) => Array.from(batch.hp))).toEqual([[100, 1, 100], [1, 100]])
      for (const batch of more) batch.hp[0] = 2
      // And the first call's rows again, with what both wrote.
      const again = each()
      expect(unitsOf(again)).toEqual([[3, 9], [0, 6]])
      expect(again.map((batch) => Array.from(batch.hp))).toEqual([[1, 100], [2, 100]])
      expect(world.stagedWrites.length).toBe(6)
    })
    expect([0, 1, 3, 6, 9].map(hpOf)).toEqual([2, 2, 1, 100, 100])
  })

  // An inspector's run has no transaction, and it can tick a schedule between two calls: the tick despawns, and
  // doses in transactions of its own. The count of a batch can stay the same while its rows change.
  it("is not handed out in a run with no transaction, where an edit or another run's commit can come between two calls", () => {
    const { world, run, unitsOf, dose, ids } = makeDosed()
    run((each) => {
      const first = each()
      expect(unitsOf(first)).toEqual([[3, 9], [0, 6]])
      const same = each()
      expect(same[0]).not.toBe(first[0])
      // An edit outside any transaction, as `applyDeferred` makes: the transaction counter does not move.
      destroyEntity(world, ids[6]!)
      const afterEdit = each()
      expect(unitsOf(afterEdit)).toEqual([[3, 9], [0]])
      // A run of another system: unit 2 joins the second batch, which holds two rows again.
      dose([2])
      const afterDose = each()
      expect(unitsOf(afterDose)).toEqual([[3, 9], [0, 2]])
      expect(afterDose.map((batch) => Array.from(batch.hp))).toEqual([[100, 100], [100, 100]])
    }, "no transaction")
  })

  it("is not handed out after a transaction ended inside the run: its columns are no longer compared", () => {
    const { world, run, hpOf } = makeDosed()
    run((each) => {
      for (const batch of each()) batch.hp[0] = 5
      commitTransaction(world)
      beginTransaction(world)
      expect(world.stagedWrites.length).toBe(0)
      for (const batch of each()) {
        expect(batch.hp[0]).toBe(5)
        batch.hp[0] = 9
      }
      expect(world.stagedWrites.length).toBe(2)
    })
    expect([0, 3].map(hpOf)).toEqual([9, 9])
  })
})
