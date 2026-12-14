/**
 * An index outside the rows of an entity state batch column.
 *
 * `mode.set(i)`, `setRaw`, `transition` and `update` take the row as a
 * number, so `i <= count` compiles. It used to grow the column, add a
 * property named `-1` to it, or throw a `TypeError` about `_tag`. It is a
 * defect that names the component, the index and the rows, in a release
 * runtime as in a debug one. `mode.get(i)` writes nothing and is not tested:
 * outside the rows it gives `undefined`, as `mode[i]` does.
 */
import { describe, expect, it } from "vitest"
import { z } from "zod"
import { Debug, Descriptor, HostClock, Schema, Snapshot } from "@typeonce/ritmo"
import type * as Query from "@typeonce/ritmo/Query"
import { worldOf } from "./saved.ts"

const Mode = Descriptor.EntityState("Rows/Mode", { Idle: {}, Charging: z.object({ charge: z.number() }) })
const Poison = Descriptor.TransientComponent(0)("Rows/Poison")
const Root = Schema.defineRoot("Rows")
const Game = Schema.bind(Schema.fragment({ components: { Mode, Poison } }), Root)

/** Every unit, a chunk at a time: the column is the chunk's own. */
const Direct = Game.Query({ selection: { mode: Game.Query.write(Mode) } })
/** The units whose `Poison` changed: the column is a copy of their rows. */
const Staged = Game.Query({ selection: { mode: Game.Query.write(Mode) }, filters: [Game.Query.changed(Poison)] })
const Doses = Game.Query({ selection: { poison: Game.Query.write(Poison) } })

const seed = (name: string, count: number) => Game.System(`Rows/Seed/${name}`, {
  commands: Game.System.commands(Game.System.spawns(Mode, Poison))
}, ({ commands }) => {
  for (let n = 0; n < count; n++) commands.spawn(Game.Command.spawn([Mode, { _tag: "Idle" }], [Poison, 0]))
})

/** Doses the first `count` units, so `Staged` matches them in the systems after it. */
const dose = (name: string, count: number) => Game.System(`Rows/Dose/${name}`, { queries: { doses: Doses } }, ({ queries }) => {
  let at = 0
  for (const batch of queries.doses.each()) {
    for (let i = 0; i < batch.count; i++) {
      if (at < count) batch.poison[i] = batch.poison[i]! + 1
      at += 1
    }
  }
})

const make = (debug: boolean, units: number) => {
  const made = Game.Runtime.make({
    services: Game.Runtime.services(),
    ...(debug ? { debug: Debug.enable({ hostClock: HostClock.test() }) } : {})
  })
  if (!made.ok) throw new Error("the runtime was not made")
  expect(made.value.tick(Game.Schedule(seed("first", units), Game.Schedule.applyDeferred())).ok).toBe(true)
  return made.value
}

/** The `mode` column of a batch of either query. */
type Column = Query.QueryBatch<typeof Direct>["mode"]

/** Each method, called at row `i`. */
const methods: ReadonlyArray<readonly [string, (mode: Column, i: number) => unknown]> = [
  ["get", (mode, i) => mode.get(i)],
  ["set", (mode, i) => { mode.set(i, { _tag: "Charging", charge: 1 }) }],
  ["setRaw", (mode, i) => mode.setRaw(i, { _tag: "Charging", charge: 1 })],
  ["setRaw with a value its schema rejects", (mode, i) => mode.setRaw(i, { _tag: "Charging", charge: "full" } as never)],
  ["transition", (mode, i) => mode.transition(i, { from: "Idle", to: "Charging", data: { charge: 1 } })],
  ["update", (mode, i) => mode.update(i, { state: "Charging", data: (charging) => ({ charge: charging.charge + 1 }) })]
]

/** What an index outside the rows is, for a batch of `count` rows. */
const outside = (count: number): ReadonlyArray<number> =>
  [count, count + 1, count + 1000, -1, 0.5, count - 0.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 32, 2 ** 32 + 1]

const UNITS = 5
/** The rows of the staged batch: the units the test doses. */
const DOSED = 3

for (const debug of [false, true]) {
  describe(`an index outside the rows of an entity state column, in a ${debug ? "debug" : "release"} runtime`, () => {
    for (const staged of [false, true]) {
      const rows = staged ? DOSED : UNITS
      /** A runtime where `system` (given a body that runs once armed) sees a batch of `rows` rows. */
      const arm = (body: (mode: Column, count: number) => void) => {
        const runtime = make(debug, UNITS)
        let armed = false
        const counts: Array<number> = []
        const System = Game.System(`Rows/${staged ? "Staged" : "Direct"}`, { queries: { direct: Direct, staged: Staged } }, ({ queries }) => {
          // The first run of a system sees every unit as changed, which is a whole chunk and so a direct batch.
          const batches = staged ? queries.staged.each() : queries.direct.each()
          if (!armed) return
          for (const { count, mode } of batches) {
            counts.push(count)
            body(mode, count)
          }
        })
        expect(runtime.tick(Game.Schedule(System)).ok).toBe(true)
        armed = true
        const schedule = Game.Schedule(dose("some", DOSED), System)
        return { runtime, schedule, counts }
      }

      it(`get on a ${staged ? "staged" : "direct"} batch gives undefined outside the rows, and changes nothing`, () => {
        const read: Array<unknown> = []
        const { runtime, schedule, counts } = arm((mode, count) => {
          for (const index of outside(count)) read.push(mode.get(index))
        })
        const before = worldOf(Snapshot.save(runtime))
        expect(runtime.tick(schedule).ok).toBe(true)
        expect(counts).toEqual([rows])
        expect(read).toEqual(outside(rows).map(() => undefined))
        expect(worldOf(Snapshot.save(runtime)).entities.map((entity) => entity.components["Rows/Mode"])).toEqual(before.entities.map((entity) => entity.components["Rows/Mode"]))
      })

      for (const [name, call] of methods) {
        if (name !== "get") it(`${name} on a ${staged ? "staged" : "direct"} batch throws a defect that names the component, the index and the rows`, () => {
          for (const index of outside(rows)) {
            const { runtime, schedule, counts } = arm((mode) => { call(mode, index) })
            const before = worldOf(Snapshot.save(runtime))
            expect(() => runtime.tick(schedule), `index ${index}`).toThrow(
              `Index ${index} is not a row of the Rows/Mode column of this batch, which has ${rows} rows (0 to ${rows - 1}): `
              + "loop `for (let i = 0; i < count; i++)` with the `count` of the batch that holds the column, and pass that i"
            )
            expect(counts).toEqual([rows])
            // The run that threw is rolled back, and the runtime goes on.
            expect(worldOf(Snapshot.save(runtime)).entities).toEqual(before.entities)
            expect(runtime.tick(Game.Schedule(seed("after", 1), Game.Schedule.applyDeferred())).ok).toBe(true)
          }
        })

        it(`${name} on a ${staged ? "staged" : "direct"} batch takes every row of the batch`, () => {
          const results: Array<unknown> = []
          const { runtime, schedule, counts } = arm((mode, count) => {
            for (let i = 0; i < count; i++) results.push(call(mode, i))
            // The largest index that is a row, as a number that is not the loop's.
            call(mode, count - 1)
          })
          expect(runtime.tick(schedule).ok).toBe(true)
          expect(counts).toEqual([rows])
          expect(results).toHaveLength(rows)
          if ("debug" in runtime && runtime.debug !== undefined) runtime.debug.checkIgnoredFailures()
        })
      }
    }

    it("counts the rows of the batch the column came with: one row, then the rows a spawn and a despawn leave", () => {
      const runtime = make(debug, 1)
      let index = 1
      const seen: Array<number> = []
      const Charge = Game.System("Rows/Follow", {
        queries: { direct: Direct },
        commands: Game.System.commands(Game.System.despawns(Mode))
      }, ({ queries, commands }) => {
        for (const { count, mode, entities } of queries.direct.each()) {
          seen.push(count)
          if (index === -2) commands.despawn(entities[count - 1]!)
          else mode.transition(index, { from: "Idle", to: "Charging", data: { charge: 1 } })
        }
      })
      const charge = Game.Schedule(Charge, Game.Schedule.applyDeferred())
      expect(() => runtime.tick(charge)).toThrow("Index 1 is not a row of the Rows/Mode column of this batch, which has 1 row (0 to 0): ")
      expect(runtime.tick(Game.Schedule(seed("two more", 2), Game.Schedule.applyDeferred())).ok).toBe(true)
      // Row 1 and row 2 are rows now.
      expect(runtime.tick(charge).ok).toBe(true)
      index = 2
      expect(runtime.tick(charge).ok).toBe(true)
      index = 3
      expect(() => runtime.tick(charge)).toThrow("Index 3 is not a row of the Rows/Mode column of this batch, which has 3 rows (0 to 2): ")
      // The last row goes, and its index with it.
      index = -2
      expect(runtime.tick(charge).ok).toBe(true)
      index = 2
      expect(() => runtime.tick(charge)).toThrow("Index 2 is not a row of the Rows/Mode column of this batch, which has 2 rows (0 to 1): ")
      expect(seen).toEqual([1, 3, 3, 3, 3, 2])
    })

    it("counts each chunk's own rows when the query spans several, a full one included", () => {
      // 5,000 units: a full chunk of 4,096 rows and one of 904.
      const runtime = make(debug, 5000)
      const thrown: Array<string> = []
      const counts: Array<number> = []
      const Probe = Game.System("Rows/Chunks", { queries: { direct: Direct } }, ({ queries }) => {
        for (const { count, mode } of queries.direct.each()) {
          counts.push(count)
          for (let i = 0; i < count; i++) mode.get(i)
          try {
            mode.set(count, { _tag: "Idle" })
          } catch (error) {
            thrown.push(String((error as Error).message).split(": ")[0]!)
          }
        }
      })
      expect(runtime.tick(Game.Schedule(Probe)).ok).toBe(true)
      expect(counts).toEqual([4096, 904])
      expect(thrown).toEqual([
        "Index 4096 is not a row of the Rows/Mode column of this batch, which has 4096 rows (0 to 4095)",
        "Index 904 is not a row of the Rows/Mode column of this batch, which has 904 rows (0 to 903)"
      ])
    })

    it("says a column kept from an earlier run is stale before it looks at the index", () => {
      const runtime = make(debug, UNITS)
      let kept: Column | undefined
      const Keep = Game.System("Rows/Keep", { queries: { direct: Direct } }, ({ queries }) => {
        if (kept !== undefined) {
          kept.get(99)
          return
        }
        for (const { mode } of queries.direct.each()) kept = mode
      })
      expect(runtime.tick(Game.Schedule(Keep)).ok).toBe(true)
      expect(() => runtime.tick(Game.Schedule(Keep))).toThrow(/kept|earlier|run/)
      expect(() => runtime.tick(Game.Schedule(Keep))).not.toThrow("is not a row of")
    })
  })
}
