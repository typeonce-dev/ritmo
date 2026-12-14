/**
 * The world's side of the `write-past-count` lint.
 *
 * A debug runtime gives the world a column watch, and the world tells it the
 * rows past a batch's `count` that a run assigned, from the copy the
 * transaction keeps of each column it writes. Two things here cannot be seen
 * through a runtime:
 *
 * - a world with no watch (a release runtime) notes and calls nothing;
 * - the check rests on the chunk having the rows it had when the column was
 *   saved. A system cannot change the world's structure during its run, so a
 *   runtime never gets there; the world checks nothing when it happened
 *   anyway, and these drive it directly to make it happen.
 */
import { describe, expect, it } from "vitest"
import { z } from "zod"
import { Descriptor, Schema } from "@typeonce/ritmo"
import { makeWorldDebugConfig } from "@typeonce/ritmo/internal/debugWorld"
import { makeQueryEngine } from "@typeonce/ritmo/internal/queries"
import {
  advanceTick,
  allocateEntity,
  beginRun,
  beginTransaction,
  chunkOf,
  commitTransaction,
  destroyEntity,
  endRun,
  insertComponents,
  makeWorld,
  ordinalOf,
  removeComponents,
  rollbackTransaction,
  saveChunkColumn,
  spawnEntity
} from "@typeonce/ritmo/internal/world"
import type { ColumnWatch } from "@typeonce/ritmo/internal/world"

const Hp = Descriptor.TransientComponent(0)("ColumnWatch/Hp")
const Note = Descriptor.ConstructedComponent(z.object({ hits: z.number() }))("ColumnWatch/Note")
const Pos = Descriptor.TransientComponent({ x: 0, y: 0 })("ColumnWatch/Pos")
const Shield = Descriptor.TransientComponent(0)("ColumnWatch/Shield")
const Root = Schema.defineRoot("ColumnWatch")
const Game = Schema.bind(Schema.fragment({ components: { Hp, Note, Pos, Shield } }), Root)

const Units = Game.Query({ selection: { hp: Game.Query.write(Hp), note: Game.Query.write(Note), pos: Game.Query.write(Pos) } })

interface Batch {
  readonly count: number
  readonly entities: ReadonlyArray<number>
  readonly hp: Float64Array
  readonly note: Array<{ readonly hits: number }>
  readonly pos: { readonly x: Float64Array; readonly y: Float64Array }
}

interface Seen {
  readonly component: string
  readonly field: number
  readonly index: number
  readonly rows: number
  readonly written: number
}

const make = (watched: boolean, units = 5) => {
  const seen: Array<Seen> = []
  const nonNumbers: Array<unknown> = []
  const descriptors = [Hp, Note, Pos, Shield]
  const watch: ColumnWatch = {
    pastCount: (ordinal, field, index, rows, written) => {
      seen.push({ component: descriptors.find((descriptor) => ordinalOf(world, descriptor) === ordinal)?.name ?? String(ordinal), field, index, rows, written })
    },
    nonNumber: (_ordinal, _field, value) => { nonNumbers.push(value) }
  }
  const world = watched ? makeWorld(Game.schema, 1024, makeWorldDebugConfig(watch)) : makeWorld(Game.schema, 1024)
  const engine = makeQueryEngine(world)
  const bound = engine.bindQuery(Units)
  const ids: Array<number> = []
  const spawn = (n: number): number => {
    const id = allocateEntity(world)
    spawnEntity(world, id, [[Hp, n], [Note, { hits: n }], [Pos, { x: n, y: n }]])
    ids.push(id)
    return id
  }
  advanceTick(world)
  for (let n = 0; n < units; n++) spawn(n)
  /** One system run as a debug runtime makes it; `body` gets the batches of `Units`. */
  const run = (body: (batches: ReadonlyArray<Batch>) => void, end: "commit" | "rollback" = "commit"): void => {
    advanceTick(world)
    beginTransaction(world)
    world.debugCtrl?.watchTransaction()
    beginRun(world)
    body(bound.each(0, undefined) as unknown as ReadonlyArray<Batch>)
    endRun(world)
    if (end === "commit") {
      world.debugCtrl?.reportWritesPastCount()
      commitTransaction(world)
    } else rollbackTransaction(world)
  }
  return { world, run, seen, nonNumbers, ids, spawn }
}

/** Writes every row of every write column, and nothing past them. */
const writeRows = (batches: ReadonlyArray<Batch>): void => {
  for (const { count, hp, note, pos } of batches) {
    const x = pos.x
    const y = pos.y
    for (let i = 0; i < count; i++) {
      hp[i] = hp[i]! + 1
      note[i] = { hits: 7 }
      x[i] = x[i]! + 1
      y[i] = y[i]! + 1
    }
  }
}

describe("a world with a column watch", () => {
  it("finds a row past count wherever it is in the storage, alone or with others, with any number of rows before it", () => {
    // The number column is compared four rows a turn, then row by row: every start and every row of the storage.
    for (const units of [1, 2, 3, 4, 5, 6, 7, 8, 13, 15]) {
      const capacity = 16
      for (let row = units; row < capacity; row++) {
        const { run, seen } = make(true, units)
        run((batches) => {
          expect(batches[0]!.hp.length).toBe(capacity)
          batches[0]!.hp[row] = 9
        })
        expect(seen, `${units} units, row ${row}`).toEqual([{ component: Hp.name, field: -1, index: row, rows: units, written: 1 }])
        // And with every later row written too: the first is still this one, and each is counted once.
        const both = make(true, units)
        both.run((batches) => {
          for (let i = row; i < capacity; i++) batches[0]!.hp[i] = 9
        })
        expect(both.seen, `${units} units, rows from ${row}`).toEqual([{ component: Hp.name, field: -1, index: row, rows: units, written: capacity - row }])
        // And with only this row and the last one: the rows between them are not counted.
        if (row < capacity - 1) {
          const ends = make(true, units)
          ends.run((batches) => {
            batches[0]!.hp[row] = 9
            batches[0]!.hp[capacity - 1] = Number.NaN
          })
          expect(ends.seen, `${units} units, rows ${row} and ${capacity - 1}`).toEqual([{ component: Hp.name, field: -1, index: row, rows: units, written: 2 }])
        }
      }
      // A run that writes every row and none past them is silent, for every number of rows.
      const clean = make(true, units)
      clean.run(writeRows)
      clean.run((batches) => {
        // The values a row past count can hold without having been written: the same number, NaN over NaN, the same zero.
        for (const { count, hp } of batches) hp[count] = hp[count]!
      })
      expect(clean.seen, `${units} units`).toEqual([])
    }
  })

  it("counts the rows after the first one by the same rule: the other zero is written, NaN over NaN is not", () => {
    const { run, seen } = make(true)
    run((batches) => { batches[0]!.hp[15] = Number.NaN })
    run((batches) => {
      batches[0]!.hp[9] = 1
      batches[0]!.hp[12] = -0
    })
    run((batches) => {
      batches[0]!.hp[10] = 1
      batches[0]!.hp[15] = Number.NaN
    })
    expect(seen).toEqual([
      { component: Hp.name, field: -1, index: 15, rows: 5, written: 1 },
      { component: Hp.name, field: -1, index: 9, rows: 5, written: 2 },
      { component: Hp.name, field: -1, index: 10, rows: 5, written: 1 }
    ])
  })

  it("counts -0 over 0 and 0 over -0 as written, and NaN over NaN as not, in any row past count", () => {
    for (let row = 5; row < 16; row++) {
      const { run, seen } = make(true)
      run((batches) => { batches[0]!.hp[row] = -0 })
      expect(seen, `row ${row}`).toEqual([{ component: Hp.name, field: -1, index: row, rows: 5, written: 1 }])
      run((batches) => { batches[0]!.hp[row] = -0 })
      expect(seen, `row ${row}, the same zero again`).toHaveLength(1)
      run((batches) => { batches[0]!.hp[row] = 0 })
      expect(seen, `row ${row}, the other zero`).toHaveLength(2)
      run((batches) => { batches[0]!.hp[row] = Number.NaN })
      expect(seen, `row ${row}, NaN`).toHaveLength(3)
      run((batches) => { batches[0]!.hp[row] = Number.NaN })
      run((batches) => { batches[0]!.hp[row] = 0 / 0 })
      expect(seen, `row ${row}, NaN again`).toHaveLength(3)
    }
  })

  it("tells it the first row past count, the rows of the chunk and how many were written, for each column", () => {
    const { run, seen } = make(true)
    run((batches) => {
      for (const { count, hp, note, pos } of batches) {
        hp[count] = 9
        hp[count + 1] = 9
        note[count + 2] = { hits: 9 }
        pos.y[count + 3] = 9
      }
    })
    expect(seen).toEqual([
      { component: "ColumnWatch/Hp", field: -1, index: 5, rows: 5, written: 2 },
      { component: "ColumnWatch/Note", field: -1, index: 7, rows: 5, written: 1 },
      { component: "ColumnWatch/Pos", field: 1, index: 8, rows: 5, written: 1 }
    ])
  })

  it("tells it nothing for a run that writes its rows, and nothing once the run has committed", () => {
    const { world, run, seen } = make(true)
    run(writeRows)
    world.debugCtrl?.reportWritesPastCount()
    expect(seen).toEqual([])
  })

  it("tells it nothing when the run is rolled back, and the next run starts from the rows as they were", () => {
    const { run, seen } = make(true)
    run((batches) => {
      for (const { count, hp, note } of batches) {
        hp[count] = 9
        note[count] = { hits: 9 }
      }
    }, "rollback")
    run((batches) => {
      writeRows(batches)
      for (const { count, hp, note } of batches) expect([hp[count], note.length]).toEqual([0, count])
    })
    expect(seen).toEqual([])
  })

  it("does not blame a run for an array column an earlier run left longer than its rows", () => {
    const { run, seen } = make(true)
    run((batches) => { for (const { count, note } of batches) note[count + 1] = { hits: 9 } })
    expect(seen).toHaveLength(1)
    run(writeRows)
    run(writeRows)
    expect(seen).toHaveLength(1)
    // A run that grows it again is told so, with the row it wrote.
    run((batches) => { for (const { note } of batches) note[note.length] = { hits: 9 } })
    expect(seen.map((entry) => [entry.index, entry.rows, entry.written])).toEqual([[6, 5, 1], [7, 5, 1]])
  })

  it("does not check an array column a run saved without noting its length", () => {
    // `saveChunkColumn` is the save a release runtime uses. A caller that used it in a debug runtime would leave the
    // length an older transaction noted at the column's place, here the 5 rows of before the first run's stray write.
    const { world, run, seen, ids } = make(true)
    run((batches) => { for (const { count, note } of batches) note[count + 1] = { hits: 9 } })
    expect(seen.map((entry) => [entry.component, entry.index])).toEqual([["ColumnWatch/Note", 6]])
    const chunk = chunkOf(world, ids[0]!)!
    const noteColumn = chunk.arch.compStartCol[ordinalOf(world, Note)]!
    run(() => { saveChunkColumn(world, chunk, noteColumn) })
    expect(seen).toHaveLength(1)
  })

  describe("checks nothing when the structure of the world moved during the run", () => {
    const changes: ReadonlyArray<readonly [string, (made: ReturnType<typeof make>) => void]> = [
      ["a spawn into the chunk", ({ spawn }) => { spawn(50) }],
      ["spawns that grow the chunk's storage", ({ spawn }) => { for (let n = 0; n < 40; n++) spawn(60 + n) }],
      ["a despawn of the last row", ({ world, ids }) => { destroyEntity(world, ids[ids.length - 1]!) }],
      ["a despawn of a middle row", ({ world, ids }) => { destroyEntity(world, ids[1]!) }],
      ["a despawn of every row", ({ world, ids }) => { for (const id of ids) destroyEntity(world, id) }],
      ["a despawn of every row and a refill", ({ world, ids, spawn }) => {
        for (const id of [...ids]) destroyEntity(world, id)
        for (let n = 0; n < 3; n++) spawn(70 + n)
      }],
      ["an insert that moves a row to another archetype", ({ world, ids }) => { insertComponents(world, ids[1]!, [[Shield, 1]]) }],
      ["an insert and the remove that moves the row back", ({ world, ids }) => {
        insertComponents(world, ids[1]!, [[Shield, 1]])
        removeComponents(world, ids[1]!, [Shield])
      }]
    ]
    for (const [name, change] of changes) {
      it(`${name}, after the run wrote its rows`, () => {
        const made = make(true)
        made.run((batches) => {
          writeRows(batches)
          change(made)
        })
        expect(made.seen).toEqual([])
        // And the run after it, on the new structure, is checked again.
        made.run(writeRows)
        expect(made.seen).toEqual([])
        let strayed = 0
        made.run((batches) => {
          for (const { count, hp } of batches) {
            if (count === hp.length) continue
            hp[count] = 9
            strayed += 1
          }
        })
        expect(made.seen.map((entry) => entry.component)).toEqual(Array.from({ length: strayed }, () => "ColumnWatch/Hp"))
      })
      it(`${name}, before the run wrote its rows`, () => {
        const made = make(true)
        made.run(() => {
          change(made)
          // The batches are of the world before the change: the query engine is asked again for the rows now.
          beginRun(made.world)
        })
        made.run(writeRows)
        expect(made.seen).toEqual([])
      })
    }
  })
})

describe("a world with no column watch", () => {
  it("attaches no debug controller or column watcher", () => {
    const { world } = make(false)
    expect(world.debugCtrl).toBeUndefined()
    const watched = make(true).world
    expect(watched.debugCtrl).toBeDefined()
    expect(watched.debugCtrl?.columnWatch).toBeDefined()
  })

  it("notes no column length, whatever the runs write", () => {
    const { world, run } = make(false)
    for (let turn = 0; turn < 3; turn++) {
      run(writeRows)
      run((batches) => {
        for (const { count, hp, note, pos } of batches) {
          hp[count] = 9
          note[count + turn] = { hits: 9 }
          pos.x[count] = 9
        }
      })
    }
    expect(world.debugCtrl?.notedColumnLengths() ?? 0).toBe(0)
    // The same runs in a watched world note one length for each array column a run saved, and no more as runs go by.
    const watched = make(true)
    for (let turn = 0; turn < 50; turn++) watched.run(writeRows)
    expect(watched.world.debugCtrl?.notedColumnLengths() ?? 0).toBeGreaterThan(0)
    expect(watched.world.debugCtrl?.notedColumnLengths() ?? 0).toBeLessThanOrEqual(4)
  })
})
