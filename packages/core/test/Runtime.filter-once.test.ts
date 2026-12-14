/**
 * An entity is in a filtered query once.
 *
 * A component's change log holds an entity once per system run that changed
 * it, in the order the runs wrote, so an id can repeat and ids need not
 * ascend. A query with a `changed`, `added` or `anyOf` filter that reads the
 * log must still give each entity one row, in ascending id order, and count it
 * once: a staged batch finds an entity's row by binary search over its ids.
 */
import { describe, expect, it } from "vitest"
import { Command, Debug, Descriptor, HostClock, Inspector, Schema } from "@typeonce/ritmo"
import type * as Entity from "@typeonce/ritmo/Entity"

const Hp = Descriptor.TransientComponent(0)("Once/Hp")
const Poison = Descriptor.TransientComponent(0)("Once/Poison")
const Venom = Descriptor.TransientComponent(0)("Once/Venom")
const Elite = Descriptor.Tag("Once/Elite")

const Root = Schema.defineRoot("Once")
const Game = Schema.bind(Schema.fragment({ components: { Hp, Poison, Venom, Elite } }), Root)

type Id = Entity.EntityId<typeof Root>

const runtimes = ["release", "debug"] as const
type RuntimeKind = typeof runtimes[number]

const makeRuntime = (kind: RuntimeKind) => kind === "debug"
  ? Game.Runtime.make({ services: Game.Runtime.services(), debug: Debug.enable({ hostClock: HostClock.test() }) }).value
  : Game.Runtime.make({ services: Game.Runtime.services() }).value

const filters = {
  changed: Game.Query.changed(Poison),
  added: Game.Query.added(Poison),
  anyOf: Game.Query.anyOf(Game.Query.changed(Poison), Game.Query.changed(Venom))
}
type Filter = keyof typeof filters
const filterNames = Object.keys(filters) as ReadonlyArray<Filter>

const Doses = Game.Query({ selection: { poison: Game.Query.write(Poison) } })
const Units = Game.Query({ selection: { hp: Game.Query.write(Hp) } })
const UnitsRead = Game.Query({ selection: { hp: Game.Query.read(Hp) } })

const UNITS = 40
/** The units the second frame changes. The first system visits them out of id order, the second visits one again. */
const touched = [4, 5, 6, 7]
const firstVisit = [5, 4, 6, 7]
const secondVisit = [6]

/**
 * A world of 40 units, in one archetype or in two (`elite` says which units are in the second), and a second frame
 * in which two systems change unit 6. For `added`, units 4 to 7 gain `Poison` in that frame.
 */
const makeWorld = (runtimeKind: RuntimeKind, filter: Filter, elite: (unit: number) => boolean) => {
  const runtime = makeRuntime(runtimeKind)
  const ids: Array<Id> = []
  const Seed = Game.System("Once/Seed", {
    commands: Command.allow(Command.spawns(Hp, Poison, Venom, Elite))
  }, ({ commands }) => {
    for (let unit = 0; unit < UNITS; unit++) {
      const late = filter === "added" && touched.includes(unit)
      const draft = late ? Game.Command.spawn([Hp, 100], [Venom, 0]) : Game.Command.spawn([Hp, 100], [Poison, 0], [Venom, 0])
      ids.push(commands.spawn(elite(unit) ? Game.Command.extend(draft, [Elite, {}]) : draft))
    }
  })
  const infect = (name: string, units: ReadonlyArray<number>) => Game.System(name, {
    commands: Command.allow(Command.inserts(Poison))
  }, ({ commands }) => {
    for (const unit of units) commands.insert(ids[unit]!, [Poison, 0])
  })
  const dose = (name: string, units: ReadonlyArray<number>) => Game.System(name, { queries: { doses: Doses } }, ({ queries }) => {
    for (const unit of units) {
      const found = queries.doses.get(ids[unit]!)
      if (found.ok) queries.doses.update(found.value, "poison", (poison) => poison + 1)
    }
  })
  const setup = Game.Schedule(Seed, Game.Schedule.applyDeferred())
  // The change log of `Poison` reads 5, 4, 6, 7, 6 after either: an id that does not ascend, then one that repeats.
  const stir = filter === "added"
    ? Game.Schedule(
      infect("Once/InfectA", [firstVisit[0]!]),
      Game.Schedule.applyDeferred(),
      infect("Once/InfectB", firstVisit.slice(1)),
      Game.Schedule.applyDeferred(),
      dose("Once/DoseB", secondVisit)
    )
    : Game.Schedule(dose("Once/DoseA", firstVisit), dose("Once/DoseB", secondVisit))
  const Read = Game.Inspector("Once/Read", { queries: { units: UnitsRead } }, ({ queries }) => {
    const rows = queries.units.rows()
    return ids.map((id) => rows.find((row) => row.id === id)!.values.hp)
  })
  return { runtime, ids, setup, stir, Read }
}

const layouts = [
  { layout: "one archetype", elite: (_unit: number) => false },
  { layout: "two archetypes", elite: (unit: number) => unit % 2 === 1 }
]

describe.each(runtimes)("an entity changed twice in one frame (%s runtime)", (runtimeKind) => {
  describe.each(layouts)("$layout", ({ elite }) => {
    it.each(filterNames)("is one row of each(), one row of rows() and one of count() under %s", (filter) => {
      const { runtime, ids, setup, stir } = makeWorld(runtimeKind, filter, elite)
      const Matched = Game.Query({ selection: { hp: Game.Query.read(Hp) }, filters: [filters[filter]] })
      const frames: Array<{ readonly batches: Array<Array<number>>; readonly rows: Array<number>; readonly count: number }> = []
      const Watch = Game.System("Once/Watch", { queries: { matched: Matched } }, ({ queries }) => {
        frames.push({
          count: queries.matched.count(),
          batches: queries.matched.each().map((batch) => Array.from({ length: batch.count }, (_, row) => ids.indexOf(batch.entities[row]!))),
          rows: queries.matched.rows().map((row) => ids.indexOf(row.id))
        })
      })
      expect(runtime.tick(Game.Schedule(setup, Watch)).ok).toBe(true)
      expect(runtime.tick(Game.Schedule(stir, Watch)).ok).toBe(true)

      const { batches, rows, count } = frames[1]!
      // Each unit once, and the ids of a batch strictly ascend (units are spawned in id order).
      for (const batch of batches) {
        for (let row = 1; row < batch.length; row++) expect(batch[row]!).toBeGreaterThan(batch[row - 1]!)
      }
      expect(batches.flat().sort((a, b) => a - b)).toEqual(touched)
      expect(rows).toEqual(touched)
      expect(count).toBe(touched.length)
    })

    it.each(filterNames)("keeps one copy of its row, so a write through another query is not overwritten (%s)", (filter) => {
      const { runtime, ids, setup, stir, Read } = makeWorld(runtimeKind, filter, elite)
      const Matched = Game.Query({ selection: { hp: Game.Query.write(Hp) }, filters: [filters[filter]] })
      const matched: Array<Array<number>> = []
      // Each matched unit loses 10 hp through the batch, then gains 1000 through another query.
      const Apply = Game.System("Once/Apply", { queries: { matched: Matched, units: Units } }, ({ queries }) => {
        const seen: Array<number> = []
        matched.push(seen)
        for (const batch of queries.matched.each()) {
          for (let row = 0; row < batch.count; row++) {
            seen.push(ids.indexOf(batch.entities[row]!))
            batch.hp[row] = batch.hp[row]! - 10
            const found = queries.units.get(batch.entities[row]!)
            if (found.ok) queries.units.update(found.value, "hp", (hp) => hp + 1000)
          }
        }
      })
      expect(runtime.tick(Game.Schedule(setup, Apply)).ok).toBe(true)
      expect(runtime.tick(Game.Schedule(stir, Apply)).ok).toBe(true)
      expect(matched[1]!.slice().sort((a, b) => a - b)).toEqual(touched)
      const runs = ids.map((_, unit) => matched.filter((seen) => seen.includes(unit)).length)
      expect(Inspector.run(runtime, Read)).toEqual(ids.map((_, unit) => 100 + 990 * runs[unit]!))
    })
  })
})
