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
 * These drive the world and the query engine as the runtime does for one
 * system run, to count the columns between the steps.
 */
import { describe, expect, it } from "vitest"
import { Descriptor, Schema } from "@typeonce/ritmo"
import { makeQueryEngine } from "@typeonce/ritmo/internal/queries"
import { makeWorld } from "@typeonce/ritmo/internal/world"

const Hp = Descriptor.TransientComponent(0)("StagedColumns/Hp")
const Pos = Descriptor.TransientComponent({ x: 0, y: 0 })("StagedColumns/Pos")
const Poison = Descriptor.TransientComponent(0)("StagedColumns/Poison")
const Elite = Descriptor.Tag("StagedColumns/Elite")
const Root = Schema.defineRoot("StagedColumns")
const Game = Schema.bind(Schema.fragment({ components: { Hp, Pos, Poison, Elite } }), Root)

/** Three write columns: `hp`, `pos.x` and `pos.y`. */
const Poisoned = Game.Query({
  selection: { hp: Game.Query.write(Hp), pos: Game.Query.write(Pos) },
  filters: [Game.Query.changed(Poison)]
})

interface Batch {
  readonly count: number
  readonly hp: Float64Array
  readonly pos: { readonly x: Float64Array; readonly y: Float64Array }
}

const UNITS = 12

/** A world of `UNITS` units in two archetypes, every third dosed in a run before the one a test makes. */
const makeDosed = () => {
  const world = makeWorld(Game.schema, 1024)
  const engine = makeQueryEngine(world)
  const poisoned = engine.bindQuery(Poisoned)
  const poison = world.ordinalOf(Poison)
  const hp = world.ordinalOf(Hp)
  const ids: Array<number> = []
  world.advanceTick()
  for (let unit = 0; unit < UNITS; unit++) {
    const id = world.allocateEntity()
    world.spawnEntity(id, unit % 2 === 0 ? [[Hp, 100], [Pos, { x: 0, y: 0 }], [Poison, 0]] : [[Hp, 100], [Pos, { x: 0, y: 0 }], [Poison, 0], [Elite, {}]])
    ids.push(id)
  }
  const dose = (units: ReadonlyArray<number>): number => {
    const at = world.advanceTick()
    world.beginTransaction()
    for (const unit of units) {
      const chunk = world.chunkOf(ids[unit]!)!
      world.writeChunkValueInTx(chunk, world.rowOf(ids[unit]!), poison, at)
    }
    world.commitTransaction()
    return at
  }
  /** What the reader of `Poisoned` has seen: every change up to here. */
  const since = world.advanceTick()
  dose([0, 3, 6, 9])
  /** A reader that has seen that dose too sees only this one: units 0 and 3. */
  const sinceFirstDose = world.advanceTick()
  dose([0, 3])

  /**
   * One system run: a transaction and a run around `body`, ended the way `end` says. `each` is the system's
   * `queries.poisoned.each()`; given a tick, it matches what changed after that tick instead.
   */
  const run = (body: (each: (from?: number) => ReadonlyArray<Batch>) => void, end: "commit" | "rollback" = "commit"): void => {
    world.advanceTick()
    world.beginTransaction()
    world.beginRun()
    body((from = since) => poisoned.each(from, undefined) as unknown as ReadonlyArray<Batch>)
    world.endRun()
    if (end === "commit") world.commitTransaction()
    else world.rollbackTransaction()
  }
  const hpOf = (unit: number): unknown => world.readChunkValue(world.chunkOf(ids[unit]!)!, world.rowOf(ids[unit]!), hp)
  return { world, run, hpOf, sinceFirstDose }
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
      expect(world.stagedWriteCount()).toBe(6)
      for (let call = 1; call < 100; call++) {
        for (const batch of each()) {
          batch.hp[0] = batch.hp[0]! + 1
          batch.pos.x[0] = batch.pos.x[0]! + 1
          batch.pos.y[0] = batch.pos.y[0]! + 1
        }
        expect(world.stagedWriteCount(), `after call ${call + 1}`).toBe(6)
      }
    })
    // Every one of the hundred assignments landed.
    expect([0, 3, 6, 9].map(hpOf)).toEqual([200, 200, 100, 100])
  })

  it("are none after the run commits", () => {
    const { world, run, hpOf } = makeDosed()
    run((each) => {
      for (const batch of each()) batch.hp[0] = 5
      expect(world.stagedWriteCount()).toBe(2)
    })
    expect(world.stagedWriteCount()).toBe(0)
    expect(world.hasStagedWrites()).toBe(false)
    expect([0, 3].map(hpOf)).toEqual([5, 5])
  })

  it("are none after the run rolls back, and nothing they held is written", () => {
    const { world, run, hpOf } = makeDosed()
    run((each) => {
      for (const batch of each()) batch.hp[0] = 5
      expect(world.stagedWriteCount()).toBe(2)
    }, "rollback")
    expect(world.stagedWriteCount()).toBe(0)
    expect(world.hasStagedWrites()).toBe(false)
    expect([0, 3].map(hpOf)).toEqual([100, 100])
  })

  it("are registered again for the batches of a run after one that dropped them", () => {
    const { world, run, hpOf } = makeDosed()
    for (const end of ["rollback", "commit", "commit"] as const) {
      run((each) => {
        for (let call = 0; call < 3; call++) for (const batch of each()) batch.hp[0] = batch.hp[0]! + 1
        expect(world.stagedWriteCount()).toBe(2)
      }, end)
      expect(world.stagedWriteCount()).toBe(0)
    }
    // Three assignments in each of the two runs that committed.
    expect([0, 3].map(hpOf)).toEqual([106, 106])
  })
})

// A run's `each()` calls match the same rows today, so a system never reaches the two cases below. The engine
// still has to be right in them: handing a batch out again is only correct for the same rows, and only while
// its columns are registered.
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
      expect(world.stagedWriteCount()).toBe(4)
      // The first rows again: the batches of the call just before hold others, so these are new ones too.
      const again = each()
      expect(again.map((batch) => batch.count)).toEqual([2, 2])
      for (const batch of again) expect([batch.hp[0], batch.hp[1]]).toEqual([2, 1])
      expect(world.stagedWriteCount()).toBe(6)
      // And from here on the same call adds nothing.
      for (let call = 0; call < 20; call++) for (const batch of each()) batch.hp[1] = batch.hp[1]! + 1
      expect(world.stagedWriteCount()).toBe(6)
    })
    expect([0, 3, 6, 9].map(hpOf)).toEqual([2, 2, 21, 21])
    expect(world.stagedWriteCount()).toBe(0)
  })

  it("is not handed out after a transaction ended inside the run: its columns are no longer compared", () => {
    const { world, run, hpOf } = makeDosed()
    run((each) => {
      for (const batch of each()) batch.hp[0] = 5
      world.commitTransaction()
      world.beginTransaction()
      expect(world.stagedWriteCount()).toBe(0)
      for (const batch of each()) {
        expect(batch.hp[0]).toBe(5)
        batch.hp[0] = 9
      }
      expect(world.stagedWriteCount()).toBe(2)
    })
    expect([0, 3].map(hpOf)).toEqual([9, 9])
  })
})
