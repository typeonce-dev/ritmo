/**
 * Writes to the columns of a staged batch.
 *
 * A query hands out a staged batch (copies of the rows it matched) when a
 * lifecycle filter or a relation filter matches only part of a chunk, and
 * always when it has a relation slot. A system may take a write column out of
 * the batch once and assign into it for the rest of its run, with any other
 * query call in between. Every one of those assignments must land.
 */
import { describe, expect, it } from "vitest"
import { z } from "zod"
import { Descriptor, HostClock, Result, Schema } from "@typeonce/ritmo"
import type * as Entity from "@typeonce/ritmo/Entity"
import * as Codecs from "./codecs.ts"
import { worldOf } from "./saved.ts"

const Hp = Descriptor.TransientComponent(0)("Staged/Hp")
const Armor = Descriptor.ConstructedComponent(Codecs.number)("Staged/Armor")
const Note = Descriptor.TransientComponent<{ readonly hits: number }>()("Staged/Note")
const Pos = Descriptor.TransientComponent({ x: 0, y: 0 })("Staged/Pos")
const Poison = Descriptor.TransientComponent(0)("Staged/Poison")
const Venom = Descriptor.TransientComponent(0)("Staged/Venom")
const Mark = Descriptor.TransientComponent(0)("Staged/Mark")
const Elite = Descriptor.Tag("Staged/Elite")
const Config = Descriptor.TransientComponent(0)("Staged/Config")
const Mode = Descriptor.EntityState("Staged/Mode", {
  Idle: {},
  Charging: z.object({ charge: z.number() })
})
const { relation: Owner } = Descriptor.Relation("Staged/Owner", "Staged/Owned")

const Root = Schema.defineRoot("Staged")
const Game = Schema.bind(Schema.fragment({
  components: { Hp, Armor, Note, Pos, Poison, Venom, Mark, Elite, Config, Mode },
  relations: { Owner }
}), Root)

type Id = Entity.EntityId<typeof Game.schema, typeof Root>

const runtimes = ["release", "debug"] as const
type RuntimeKind = typeof runtimes[number]

const makeRuntime = (kind: RuntimeKind) => kind === "debug"
  ? Game.Runtime.make({ services: Game.Runtime.services(), debug: { hostClock: HostClock.test() } }).value
  : Game.Runtime.make({ services: Game.Runtime.services() }).value

// --- The kinds of column a system can hold ---

const kinds = ["numeric transient", "constructed number", "object", "struct fields"] as const
type Kind = typeof kinds[number]

interface UnitValues {
  readonly hp: number
  readonly armor: number
  readonly note: { readonly hits: number }
  readonly pos: { readonly x: number; readonly y: number }
}

/** The numbers a unit holds in the column of `kind`. */
const numbersOf = (kind: Kind, values: UnitValues): ReadonlyArray<number> => {
  switch (kind) {
    case "numeric transient": return [values.hp]
    case "constructed number": return [values.armor]
    case "object": return [values.note.hits]
    case "struct fields": return [values.pos.x, values.pos.y]
  }
}

const initial: UnitValues = { hp: 100, armor: 50, note: { hits: 0 }, pos: { x: 0, y: 0 } }

/** What `numbersOf` gives after the column was raised by `by` in total. */
const raised = (kind: Kind, by: number): ReadonlyArray<number> =>
  kind === "struct fields" ? [by, 0 - by] : [numbersOf(kind, initial)[0]! + by]

// --- Queries ---

const written = {
  hp: Game.Query.write(Hp),
  armor: Game.Query.write(Armor),
  note: Game.Query.write(Note),
  pos: Game.Query.write(Pos)
}

/** Each hands out a staged batch for the rows named in `stagedUnits`. */
const sources = {
  changed: Game.Query({ selection: written, filters: [Game.Query.changed(Poison)] }),
  added: Game.Query({ selection: written, filters: [Game.Query.added(Poison)] }),
  anyOf: Game.Query({ selection: written, filters: [Game.Query.anyOf(Game.Query.changed(Poison), Game.Query.changed(Venom))] }),
  "relation slot": Game.Query({ selection: { ...written, owner: Game.Query.readRelation(Owner) } }),
  withRelations: Game.Query({ selection: written, withRelations: [Owner] })
}
type Source = keyof typeof sources
const sourceNames = Object.keys(sources) as ReadonlyArray<Source>

/** The units (by spawn order) each source matches on the second tick. The relation sources match the same on the first. */
const stagedUnits: Record<Source, ReadonlyArray<number>> = {
  changed: [0, 2, 4],
  added: [6, 7, 8],
  anyOf: [0, 1, 2, 4],
  "relation slot": [0, 1, 2, 3],
  withRelations: [0, 1, 2, 3]
}

const Units = Game.Query({
  selection: { hp: Game.Query.read(Hp), armor: Game.Query.read(Armor), note: Game.Query.read(Note), pos: Game.Query.read(Pos) }
})
const Marks = Game.Query({ selection: { mark: Game.Query.write(Mark) } })
const Configs = Game.Query({ selection: { config: Game.Query.read(Config) } })
const Doses = Game.Query({ selection: { poison: Game.Query.write(Poison), venom: Game.Query.write(Venom) } })

const MarksRead = Game.Query({ selection: { mark: Game.Query.read(Mark) } })

/** The row of `entity` in `batch`, or `-1`. */
const rowOf = (batch: { readonly count: number; readonly entities: { readonly [row: number]: Id } }, entity: Id): number => {
  for (let row = 0; row < batch.count; row++) if (batch.entities[row] === entity) return row
  return -1
}

// --- The calls a system can make between two assignments ---

const calls = [
  "get",
  "read",
  "write",
  "update",
  "single",
  "singleOptional",
  "count",
  "rows",
  "each on the same query",
  "each on another query"
] as const
type Call = typeof calls[number]

const draft = () => Game.Command.spawn(
  [Hp, initial.hp],
  [Armor, initial.armor],
  [Note, initial.note],
  [Pos, initial.pos],
  [Poison, 0],
  [Venom, 0],
  [Mark, 0]
)

/** A world of six units (the first four owned), one more entity holding `Config`, and the systems of one case. */
const makeCase = (runtimeKind: RuntimeKind, source: Source, kind: Kind, call: Call) => {
  const runtime = makeRuntime(runtimeKind)
  const ids: Array<Id> = []
  /** Units `Apply` matched, per tick. */
  const matched: Array<Array<number>> = []
  /** What a call read back that was not the value just assigned. */
  const stale: Array<string> = []

  const Seed = Game.System("Staged/Seed", {
    commands: Game.System.commands(Game.System.spawns(Hp, Armor, Note, Pos, Poison, Venom, Mark, Config), Game.System.relates(Owner))
  }, ({ commands }) => {
    const owner = commands.spawn(Game.Command.spawn([Config, 1]))
    for (let unit = 0; unit < 6; unit++) {
      ids.push(commands.spawn(unit < 4 ? Game.Command.relate(draft(), Owner, owner) : draft()))
    }
  })

  /** Makes the second tick's rows: a dose for the change filters, three more units for `added`. */
  const Stir = Game.System("Staged/Stir", {
    queries: { doses: Doses },
    commands: Game.System.commands(Game.System.spawns(Hp, Armor, Note, Pos, Poison, Venom, Mark))
  }, ({ queries, commands }) => {
    if (source === "added") {
      for (let unit = 0; unit < 3; unit++) ids.push(commands.spawn(draft()))
      return
    }
    for (const unit of [0, 2, 4]) {
      const found = queries.doses.get(ids[unit]!)
      if (found.ok) queries.doses.update(found.value, "poison", (poison) => poison + 7)
    }
    const found = queries.doses.get(ids[1]!)
    if (found.ok) queries.doses.update(found.value, "venom", (venom) => venom + 3)
  })

  const Apply = Game.System("Staged/Apply", {
    queries: { staged: sources[source], units: Units, marks: Marks, configs: Configs }
  }, ({ queries }) => {
    const seen: Array<number> = []
    matched.push(seen)

    /** Makes `call` for `entity`, and returns the numbers it read for `kind` if it reads any. */
    const lookup = (entity: Id): ReadonlyArray<number> | undefined => {
      switch (call) {
        case "get":
          queries.units.get(entity)
          return undefined
        case "read": {
          const found = queries.units.get(entity)
          if (!found.ok) return []
          switch (kind) {
            case "numeric transient": return [queries.units.read(found.value, "hp")]
            case "constructed number": return [queries.units.read(found.value, "armor")]
            case "object": return [queries.units.read(found.value, "note").hits]
            case "struct fields": {
              const pos = queries.units.read(found.value, "pos")
              return [pos.x, pos.y]
            }
          }
        }
        case "write": {
          const found = queries.marks.get(entity)
          if (found.ok) queries.marks.write(found.value, "mark", 7)
          return undefined
        }
        case "update": {
          const found = queries.marks.get(entity)
          if (found.ok) queries.marks.update(found.value, "mark", (mark) => mark + 1)
          return undefined
        }
        case "single":
          queries.configs.single()
          return undefined
        case "singleOptional":
          queries.configs.singleOptional()
          return undefined
        case "count":
          queries.units.count()
          return undefined
        case "rows": {
          const row = queries.units.rows().find((candidate) => candidate.id === entity)
          return row === undefined ? [] : numbersOf(kind, row.values)
        }
        case "each on the same query":
          for (const batch of queries.staged.each()) {
            const at = rowOf(batch, entity)
            if (at < 0) continue
            return numbersOf(kind, {
              hp: batch.hp[at]!,
              armor: batch.armor[at]!,
              note: batch.note[at]!,
              pos: { x: batch.pos.x[at]!, y: batch.pos.y[at]! }
            })
          }
          return []
        case "each on another query":
          for (const batch of queries.units.each()) {
            const at = rowOf(batch, entity)
            if (at < 0) continue
            return numbersOf(kind, {
              hp: batch.hp[at]!,
              armor: batch.armor[at]!,
              note: batch.note[at]!,
              pos: { x: batch.pos.x[at]!, y: batch.pos.y[at]! }
            })
          }
          return []
      }
    }

    for (const batch of queries.staged.each()) {
      // Every column is taken out once, before any other call: nothing below goes through the batch again.
      const { count, entities, hp, armor, note } = batch
      const { x, y } = batch.pos
      const raise = (row: number, by: number): void => {
        switch (kind) {
          case "numeric transient":
            hp[row] = hp[row]! + by
            break
          case "constructed number":
            armor[row] = armor[row]! + by
            break
          case "object":
            note[row] = { hits: note[row]!.hits + by }
            break
          case "struct fields":
            x[row] = x[row]! + by
            y[row] = y[row]! - by
            break
        }
      }
      const held = (row: number): ReadonlyArray<number> =>
        numbersOf(kind, { hp: hp[row]!, armor: armor[row]!, note: note[row]!, pos: { x: x[row]!, y: y[row]! } })
      const check = (row: number, read: ReadonlyArray<number> | undefined): void => {
        if (read !== undefined && read.join() !== held(row).join()) {
          stale.push(`unit ${ids.indexOf(entities[row]!)}: read ${read.join()} after assigning ${held(row).join()}`)
        }
      }
      for (let row = 0; row < count; row++) {
        const entity = entities[row]!
        seen.push(ids.indexOf(entity))
        // An assignment before the first call, one between two calls, and one after the last.
        raise(row, 1)
        check(row, lookup(entity))
        raise(row, 10)
        check(row, lookup(entity))
        raise(row, 100)
      }
    }
  })

  const Read = Game.Inspector("Staged/Read", { queries: { units: Units, marks: MarksRead } }, ({ queries }) => ({
    units: queries.units.rows(),
    marks: queries.marks.rows()
  }))

  return { runtime, ids, matched, stale, Seed, Stir, Apply, Read }
}


describe("writes to a column held from a staged batch", () => {
  describe.each(runtimes)("%s runtime", (runtimeKind) => {
    describe.each(sourceNames)("batch staged by %s", (source) => {
      describe.each(kinds)("%s column", (kind) => {
        it.each(calls)("keeps the assignments made before, between and after two calls to %s", (call) => {
          const { runtime, ids, matched, stale, Seed, Stir, Apply, Read } = makeCase(runtimeKind, source, kind, call)

          expect(runtime.tick(Game.Schedule(Seed, Game.Schedule.applyDeferred(), Apply)).ok).toBe(true)
          expect(runtime.tick(Game.Schedule(Stir, Game.Schedule.applyDeferred(), Apply)).ok).toBe(true)

          // The second tick matched part of a chunk (or has a relation slot), which is what stages the batch.
          expect(matched[1]).toEqual(stagedUnits[source])
          const runs = ids.map((_, unit) => (matched[0]!.includes(unit) ? 1 : 0) + (matched[1]!.includes(unit) ? 1 : 0))

          // Every call that reads the component read the value assigned just before it.
          expect(stale).toEqual([])

          const { units, marks } = runtime.inspect(Read)
          for (let unit = 0; unit < ids.length; unit++) {
            const row = units.find((candidate) => candidate.id === ids[unit])!
            // All three assignments of every run landed, on the column held and on nothing else.
            for (const other of kinds) {
              expect(numbersOf(other, row.values), `unit ${unit}, ${other}`).toEqual(raised(other, other === kind ? 111 * runs[unit]! : 0))
            }
            const mark = marks.find((candidate) => candidate.id === ids[unit])!.values.mark
            expect(mark, `unit ${unit}, mark`).toBe(call === "write" && runs[unit]! > 0 ? 7 : call === "update" ? 2 * runs[unit]! : 0)
          }
        })
      })
    })
  })
})

// --- One world for the cases below: `units` units, every third dosed on the second tick ---

/** `every`: the dose reaches one unit in `every`. `archetypes`: 2 puts odd units in a second archetype. */
const makeDosed = (runtimeKind: RuntimeKind, units: number, { every = 3, archetypes = 2 }: { readonly every?: number; readonly archetypes?: 1 | 2 } = {}) => {
  const runtime = makeRuntime(runtimeKind)
  const ids: Array<Id> = []
  const Seed = Game.System("Staged/SeedDosed", {
    commands: Game.System.commands(Game.System.spawns(Hp, Armor, Note, Pos, Poison, Venom, Mark, Elite, Mode))
  }, ({ commands }) => {
    for (let unit = 0; unit < units; unit++) {
      // Two archetypes, so the second tick stages two batches.
      ids.push(commands.spawn(archetypes === 1 || unit % 2 === 0
        ? Game.Command.extend(draft(), [Mode, { _tag: "Idle" }])
        : Game.Command.extend(draft(), [Mode, { _tag: "Idle" }], [Elite, {}])))
    }
  })
  const Dose = Game.System("Staged/Dose", { queries: { doses: Doses } }, ({ queries }) => {
    for (let unit = 0; unit < units; unit += every) {
      const found = queries.doses.get(ids[unit]!)
      if (found.ok) queries.doses.update(found.value, "poison", (poison) => poison + 7)
    }
  })
  const Read = Game.Inspector("Staged/ReadDosed", {
    queries: {
      units: Game.Query({
        selection: { hp: Game.Query.read(Hp), armor: Game.Query.read(Armor), pos: Game.Query.read(Pos), note: Game.Query.read(Note), mode: Game.Query.read(Mode) }
      })
    }
  }, ({ queries }) => {
    const rows = queries.units.rows()
    return ids.map((id) => rows.find((row) => row.id === id)!.values)
  })
  const setup = Game.Schedule(Seed, Game.Schedule.applyDeferred())
  return { runtime, ids, dosed: () => ids.map((_, unit) => unit).filter((unit) => unit % every === 0), Dose, Read, setup }
}

const Poisoned = Game.Query({
  selection: { poison: Game.Query.read(Poison), hp: Game.Query.write(Hp), pos: Game.Query.write(Pos), note: Game.Query.write(Note) },
  filters: [Game.Query.changed(Poison)]
})
const UnitHp = Game.Query({ selection: { hp: Game.Query.write(Hp) } })

// A staged column writes its first rows one at a time and the rest by saving the chunk column: 12 units stay in
// the first way, 240 reach the second.
const cases = runtimes.flatMap((runtimeKind) => [12, 240].map((units) => ({ runtimeKind, units })))

describe.each(cases)("staged writes and the rest of a run ($runtimeKind runtime, $units units)", ({ runtimeKind, units }) => {
  it("shows every row's latest assignment to a read through another query, across batches of many rows", () => {
    const { runtime, ids, dosed, Dose, Read, setup } = makeDosed(runtimeKind, units * 5)
    let stale = 0
    let ran = 0
    const Apply = Game.System("Staged/ApplyMany", { queries: { poisoned: Poisoned, units: UnitHp } }, ({ queries }) => {
      ran += 1
      if (ran === 1) return
      for (const batch of queries.poisoned.each()) {
        const { count, entities, hp } = batch
        for (let row = 0; row < count; row++) {
          hp[row] = hp[row]! + row + 1
          const found = queries.units.get(entities[row]!)
          if (!found.ok || queries.units.read(found.value, "hp") !== hp[row]) stale += 1
          hp[row] = hp[row]! + 1000
        }
      }
    })
    expect(runtime.tick(Game.Schedule(setup, Apply)).ok).toBe(true)
    expect(runtime.tick(Game.Schedule(Dose, Apply)).ok).toBe(true)
    expect(stale).toBe(0)
    const after = runtime.inspect(Read)
    // Rows of a batch are in spawn order within their archetype: even units in one batch, odd units in the other.
    const rowOf = new Map<number, number>()
    for (const parity of [0, 1]) dosed().filter((unit) => unit % 2 === parity).forEach((unit, row) => rowOf.set(unit, row))
    expect(after.map((values) => values.hp)).toEqual(ids.map((_, unit) => rowOf.has(unit) ? 100 + rowOf.get(unit)! + 1 + 1000 : 100))
  })

  it("applies a staged assignment before a write or an update of the same value through another query", () => {
    const { runtime, dosed, ids, Dose, Read, setup } = makeDosed(runtimeKind, units)
    let ran = 0
    const Apply = Game.System("Staged/ApplyOrdered", { queries: { poisoned: Poisoned, units: UnitHp } }, ({ queries }) => {
      ran += 1
      if (ran === 1) return
      for (const batch of queries.poisoned.each()) {
        const { count, entities, hp } = batch
        for (let row = 0; row < count; row++) {
          hp[row] = hp[row]! + 1
          const found = queries.units.get(entities[row]!)
          if (!found.ok) continue
          // The update starts from the staged 101; the write that follows is the last word on the value.
          if (ids.indexOf(entities[row]!) % 2 === 0) queries.units.update(found.value, "hp", (current) => current + 1000)
          else queries.units.write(found.value, "hp", 500)
        }
      }
    })
    expect(runtime.tick(Game.Schedule(setup, Apply)).ok).toBe(true)
    expect(runtime.tick(Game.Schedule(Dose, Apply)).ok).toBe(true)
    const staged = dosed()
    expect(runtime.inspect(Read).map((values) => values.hp)).toEqual(
      ids.map((_, unit) => !staged.includes(unit) ? 100 : unit % 2 === 0 ? 1101 : 500)
    )
  })

  it("copies a column of another staged batch from the values assigned so far, not from when the batch was made", () => {
    const { runtime, dosed, ids, Dose, Read, setup } = makeDosed(runtimeKind, units)
    const Peek = Game.Query({ selection: { hp: Game.Query.read(Hp), pos: Game.Query.read(Pos) }, filters: [Game.Query.changed(Poison)] })
    const mismatched: Array<string> = []
    let ran = 0
    const Apply = Game.System("Staged/ApplyPeek", { queries: { poisoned: Poisoned, peek: Peek } }, ({ queries }) => {
      ran += 1
      if (ran === 1) return
      const batches = queries.poisoned.each()
      // The second query's batches exist before any assignment; their columns are first asked for after.
      const peeks = queries.peek.each()
      for (let b = 0; b < batches.length; b++) {
        const { count, hp } = batches[b]!
        const { x } = batches[b]!.pos
        for (let row = 0; row < count; row++) {
          hp[row] = hp[row]! + 5
          x[row] = x[row]! + 9
        }
        const peek = peeks[b]!
        for (let row = 0; row < count; row++) {
          if (peek.hp[row] !== 105 || peek.pos.x[row] !== 9) mismatched.push(`batch ${b} row ${row}: ${peek.hp[row]} ${peek.pos.x[row]}`)
        }
      }
    })
    expect(runtime.tick(Game.Schedule(setup, Apply)).ok).toBe(true)
    expect(runtime.tick(Game.Schedule(Dose, Apply)).ok).toBe(true)
    expect(mismatched).toEqual([])
    const staged = dosed()
    expect(runtime.inspect(Read).map((values) => [values.hp, values.pos.x])).toEqual(
      ids.map((_, unit) => staged.includes(unit) ? [105, 9] : [100, 0])
    )
  })

  it.each(kinds.filter((kind) => kind !== "constructed number"))("shows a later changed reader exactly the rows assigned after a call (%s column)", (kind) => {
    const { runtime, ids, Dose, setup } = makeDosed(runtimeKind, units)
    const changedOf = {
      "numeric transient": Game.Query({ selection: { hp: Game.Query.read(Hp) }, filters: [Game.Query.changed(Hp)] }),
      object: Game.Query({ selection: { hp: Game.Query.read(Hp) }, filters: [Game.Query.changed(Note)] }),
      "struct fields": Game.Query({ selection: { hp: Game.Query.read(Hp) }, filters: [Game.Query.changed(Pos)] })
    }
    // Of the dosed units (0, 3, 6, 9, ...) only the odd ones are assigned, and only after the call.
    const assigned = Array.from({ length: units }, (_, unit) => unit).filter((unit) => unit % 6 === 3)
    let ran = 0
    const Apply = Game.System("Staged/ApplySome", { queries: { poisoned: Poisoned, units: UnitHp } }, ({ queries }) => {
      ran += 1
      if (ran === 1) return
      for (const batch of queries.poisoned.each()) {
        const { count, entities, hp, note } = batch
        const { y } = batch.pos
        for (let row = 0; row < count; row++) {
          queries.units.get(entities[row]!)
          if (!assigned.includes(ids.indexOf(entities[row]!))) continue
          if (kind === "numeric transient") hp[row] = hp[row]! - 1
          else if (kind === "object") note[row] = { hits: note[row]!.hits + 1 }
          else y[row] = y[row]! + 4
        }
      }
    })
    const seen: Array<Array<number>> = []
    const Watch = Game.System("Staged/Watch", { queries: { changed: changedOf[kind] } }, ({ queries }) => {
      const units: Array<number> = []
      for (const batch of queries.changed.each()) {
        for (let row = 0; row < batch.count; row++) units.push(ids.indexOf(batch.entities[row]!))
      }
      seen.push(units.sort((a, b) => a - b))
    })
    expect(runtime.tick(Game.Schedule(setup, Apply, Watch)).ok).toBe(true)
    expect(runtime.tick(Game.Schedule(Dose, Apply, Watch)).ok).toBe(true)
    expect(seen[1]).toEqual(assigned)
    // Nothing is left to report on a tick with no assignment.
    expect(runtime.tick(Game.Schedule(Watch)).ok).toBe(true)
    expect(seen[2]).toEqual([])
  })

  it("keeps the methods of a held EntityState column working after a call", () => {
    const { runtime, dosed, ids, Dose, Read, setup } = makeDosed(runtimeKind, units)
    const Modes = Game.Query({ selection: { mode: Game.Query.write(Mode) }, filters: [Game.Query.changed(Poison)] })
    let ran = 0
    const Apply = Game.System("Staged/ApplyModes", { queries: { modes: Modes, units: UnitHp } }, ({ queries }) => {
      ran += 1
      if (ran === 1) return
      for (const batch of queries.modes.each()) {
        const { count, entities, mode } = batch
        for (let row = 0; row < count; row++) {
          queries.units.get(entities[row]!)
          expect(mode.transition(row, { from: "Idle", to: "Charging", data: { charge: 1 } }).ok).toBe(true)
          queries.units.get(entities[row]!)
          expect(mode.update(row, { state: "Charging", data: (state) => ({ charge: state.charge + 2 }) }).ok).toBe(true)
        }
      }
    })
    expect(runtime.tick(Game.Schedule(setup, Apply)).ok).toBe(true)
    expect(runtime.tick(Game.Schedule(Dose, Apply)).ok).toBe(true)
    const staged = dosed()
    expect(runtime.inspect(Read).map((values) => values.mode)).toEqual(
      ids.map((_, unit) => staged.includes(unit) ? { _tag: "Charging", charge: 3 } : { _tag: "Idle" })
    )
  })

  it.each([true, false])("rolls every staged assignment back when the system fails (call between them: %s)", (withCall) => {
    const { runtime, dosed, ids, Dose, Read, setup } = makeDosed(runtimeKind, units)
    let ran = 0
    let fail = true
    const Apply = Game.System("Staged/ApplyFailing", { queries: { poisoned: Poisoned, units: UnitHp } }, ({ queries }) => {
      ran += 1
      if (ran === 1) return
      for (const batch of queries.poisoned.each()) {
        const { count, entities, hp, note } = batch
        const { x } = batch.pos
        for (let row = 0; row < count; row++) {
          hp[row] = hp[row]! - 1
          x[row] = x[row]! + 2
          if (withCall) {
            const found = queries.units.get(entities[row]!)
            if (found.ok) queries.units.read(found.value, "hp")
          }
          hp[row] = hp[row]! - 10
          note[row] = { hits: 1 }
        }
      }
      return fail ? Result.failure("boom" as const) : undefined
    })
    const Touch = Game.System("Staged/Touch", { queries: { marks: Marks } }, ({ queries }) => {
      for (const batch of queries.marks.each()) {
        const { count, mark } = batch
        for (let row = 0; row < count; row++) mark[row] = mark[row]! + 1
      }
    })
    const untouched = () => ids.map(() => [100, 0, 0])
    const read = () => runtime.inspect(Read).map((values) => [values.hp, values.pos.x, values.note.hits])

    expect(runtime.tick(Game.Schedule(setup, Apply)).ok).toBe(true)
    expect(runtime.tick(Game.Schedule(Dose, Apply))).toEqual({
      ok: false,
      error: { kind: "SystemFailure", system: "Staged/ApplyFailing", error: "boom" }
    })
    expect(read()).toEqual(untouched())

    // The failed run's columns are gone: a later system's commit writes nothing of them.
    expect(runtime.tick(Game.Schedule(Touch)).ok).toBe(true)
    expect(read()).toEqual(untouched())

    // The same system then succeeds, on the rows it still has to handle.
    fail = false
    expect(runtime.tick(Game.Schedule(Apply)).ok).toBe(true)
    const staged = dosed()
    expect(read()).toEqual(ids.map((_, unit) => staged.includes(unit) ? [89, 2, 1] : [100, 0, 0]))
  })
})

// --- A cell written through another query while a staged copy of it is held ---

const Everything = Game.Query({
  selection: {
    hp: Game.Query.write(Hp),
    armor: Game.Query.write(Armor),
    note: Game.Query.write(Note),
    pos: Game.Query.write(Pos),
    mode: Game.Query.write(Mode)
  }
})
const PoisonedAll = Game.Query({
  selection: {
    hp: Game.Query.write(Hp),
    armor: Game.Query.write(Armor),
    note: Game.Query.write(Note),
    pos: Game.Query.write(Pos),
    mode: Game.Query.write(Mode)
  },
  filters: [Game.Query.changed(Poison)]
})

const rewrites = ["write", "update", "setRaw", "updateRaw", "write of a struct", "write of an object", "transition"] as const

describe.each(cases)("a held staged column and a write of the same cell through another query ($runtimeKind runtime, $units units)", ({ runtimeKind, units }) => {
  it.each(rewrites)("reads the value %s wrote, and keeps a later assignment of the value it held before", (rewrite) => {
    const { runtime, ids, dosed, Dose, Read, setup } = makeDosed(runtimeKind, units)
    const wrong: Array<string> = []
    const charging = { _tag: "Charging" as const, charge: 1 }
    const mine = { hits: 5 }
    let ran = 0
    const Apply = Game.System("Staged/ApplyRewrite", { queries: { poisoned: PoisonedAll, all: Everything } }, ({ queries }) => {
      ran += 1
      if (ran === 1) return
      for (const batch of queries.poisoned.each()) {
        const { count, entities, hp, armor, note, mode } = batch
        const { x, y } = batch.pos
        for (let row = 0; row < count; row++) {
          const found = queries.all.get(entities[row]!)
          if (!found.ok) continue
          const expectRead = (what: string, read: unknown, wanted: unknown): void => {
            if (read !== wanted) wrong.push(`row ${row}: ${what} read ${String(read)}, not ${String(wanted)}`)
          }
          // The column holds 5 (or its like), another query then writes 7 to the cell, and the system assigns 5
          // again: the held column reads 7 in between, and 5 is the last write of the run.
          switch (rewrite) {
            case "write":
              hp[row] = 5
              queries.all.write(found.value, "hp", 7)
              expectRead("hp", hp[row], 7)
              hp[row] = 5
              break
            case "update":
              hp[row] = 5
              queries.all.update(found.value, "hp", (current) => current + 2)
              expectRead("hp", hp[row], 7)
              hp[row] = 5
              break
            case "setRaw":
              armor[row] = 5
              expectRead("setRaw", queries.all.setRaw(entities[row]!, "armor", 7).ok, true)
              expectRead("armor", armor[row], 7)
              armor[row] = 5
              break
            case "updateRaw":
              armor[row] = 5
              expectRead("updateRaw", queries.all.updateRaw(found.value, "armor", (current) => current + 2).ok, true)
              expectRead("armor", armor[row], 7)
              armor[row] = 5
              break
            case "write of a struct":
              x[row] = 5
              queries.all.write(found.value, "pos", { x: 7, y: 1 })
              expectRead("pos.x", x[row], 7)
              expectRead("pos.y", y[row], 1)
              x[row] = 5
              break
            case "write of an object": {
              const theirs = { hits: 7 }
              note[row] = mine
              queries.all.write(found.value, "note", theirs)
              expectRead("note", note[row], theirs)
              note[row] = mine
              break
            }
            case "transition":
              mode.set(row, charging)
              expectRead("transition", queries.all.transition(found.value, "mode", { from: "Charging", to: "Idle" }).ok, true)
              expectRead("mode", mode.get(row)._tag, "Idle")
              mode.set(row, charging)
              break
          }
        }
      }
    })
    expect(runtime.tick(Game.Schedule(setup, Apply)).ok).toBe(true)
    expect(runtime.tick(Game.Schedule(Dose, Apply)).ok).toBe(true)
    expect(wrong).toEqual([])
    const staged = dosed()
    const untouched = { hp: 100, armor: 50, note: { hits: 0 }, pos: { x: 0, y: 0 }, mode: { _tag: "Idle" } }
    const touched = {
      ...untouched,
      ...(rewrite === "write" || rewrite === "update" ? { hp: 5 } : {}),
      ...(rewrite === "setRaw" || rewrite === "updateRaw" ? { armor: 5 } : {}),
      ...(rewrite === "write of a struct" ? { pos: { x: 5, y: 1 } } : {}),
      ...(rewrite === "write of an object" ? { note: { hits: 5 } } : {}),
      ...(rewrite === "transition" ? { mode: { _tag: "Charging", charge: 1 } } : {})
    }
    expect(runtime.inspect(Read)).toEqual(ids.map((_, unit) => staged.includes(unit) ? touched : untouched))
  })
})

// --- Values a debug runtime freezes ---

const Notes = Game.Query({ selection: { note: Game.Query.read(Note) } })

describe("object values assigned to a staged column", () => {
  // 240 units in two archetypes, every third dosed: two batches of 40 rows, past the 16 written one at a time.
  const run = (runtimeKind: RuntimeKind, lookup: "read" | "each", mutate: boolean) => {
    const { runtime, ids, dosed, Dose, Read, setup } = makeDosed(runtimeKind, 240)
    const threw: Array<number> = []
    let rows = 0
    let ran = 0
    const Apply = Game.System("Staged/ApplyNotes", { queries: { poisoned: Poisoned, notes: Notes } }, ({ queries }) => {
      ran += 1
      if (ran === 1) return
      for (const batch of queries.poisoned.each()) {
        const { count, entities, note } = batch
        rows += count
        const mine: Array<{ hits: number }> = []
        for (let row = 0; row < count; row++) {
          mine.push({ hits: row + 1 })
          note[row] = mine[row]!
          if (lookup === "read") {
            const found = queries.notes.get(entities[row]!)
            if (found.ok) queries.notes.read(found.value, "note")
          }
        }
        if (lookup === "each") queries.notes.each()
        if (!mutate) continue
        // Each value is in the world now: it is the world's, and changing it is not a write.
        for (let row = 0; row < count; row++) {
          try {
            mine[row]!.hits = 999
          } catch {
            threw.push(ids.indexOf(entities[row]!))
          }
        }
      }
    })
    expect(runtime.tick(Game.Schedule(setup, Apply)).ok).toBe(true)
    expect(runtime.tick(Game.Schedule(Dose, Apply)).ok).toBe(true)
    return { rows, threw, staged: dosed(), notes: runtime.inspect(Read).map((values) => values.note.hits) }
  }

  it.each(["read", "each"] as const)("are frozen by a debug runtime on every row once a %s wrote them to the world", (lookup) => {
    const { rows, threw, staged, notes } = run("debug", lookup, true)
    expect(rows).toBe(80)
    expect(threw.sort((a, b) => a - b)).toEqual(staged)
    // No mutation went through: every row holds the value assigned.
    expect(Math.max(...notes)).toBe(40)
  })

  it.each(["read", "each"] as const)("are the same in a release and a debug runtime when nothing changes them after (%s)", (lookup) => {
    const debug = run("debug", lookup, false)
    const release = run("release", lookup, false)
    expect(debug.notes).toEqual(release.notes)
    expect(debug.notes.filter((hits) => hits > 0).length).toBe(80)
  })
})

// --- The methods of a held EntityState column ---

describe.each(cases)("set and setRaw of a held EntityState column ($runtimeKind runtime, $units units)", ({ runtimeKind, units }) => {
  it("land before and after other query calls, and setRaw says whether the value was valid", () => {
    const { runtime, ids, dosed, Dose, Read, setup } = makeDosed(runtimeKind, units)
    const Modes = Game.Query({ selection: { mode: Game.Query.write(Mode) }, filters: [Game.Query.changed(Poison)] })
    const ModesRead = Game.Query({ selection: { mode: Game.Query.read(Mode) } })
    const wrong: Array<string> = []
    let ran = 0
    const Apply = Game.System("Staged/ApplySet", { queries: { modes: Modes, all: ModesRead } }, ({ queries }) => {
      ran += 1
      if (ran === 1) return
      for (const batch of queries.modes.each()) {
        const { count, entities, mode } = batch
        for (let row = 0; row < count; row++) {
          const unit = ids.indexOf(entities[row]!)
          const stored = (): unknown => {
            const found = queries.all.get(entities[row]!)
            return found.ok ? queries.all.read(found.value, "mode") : undefined
          }
          const check = (step: string, wanted: unknown): void => {
            const got = stored()
            if (JSON.stringify(got) !== JSON.stringify(wanted)) wrong.push(`unit ${unit}, ${step}: ${JSON.stringify(got)}`)
            if (JSON.stringify(mode.get(row)) !== JSON.stringify(wanted)) wrong.push(`unit ${unit}, ${step}, column: ${JSON.stringify(mode.get(row))}`)
          }
          // Before any call.
          mode.set(row, { _tag: "Charging", charge: 1 })
          check("set", { _tag: "Charging", charge: 1 })
          // After a call: a value the schema rejects changes nothing, a valid one lands.
          const rejected = mode.setRaw(row, { _tag: "Charging", charge: Number.NaN })
          if (rejected.ok || (rejected.error as { readonly _tag?: string })._tag !== "SchemaIssues") wrong.push(`unit ${unit}: setRaw accepted an invalid value`)
          check("rejected setRaw", { _tag: "Charging", charge: 1 })
          const accepted = mode.setRaw(row, { _tag: "Charging", charge: 5 })
          if (!accepted.ok) wrong.push(`unit ${unit}: setRaw rejected a valid value`)
          check("setRaw", { _tag: "Charging", charge: 5 })
          // After the last call: only the commit writes these.
          if (unit % 2 === 0) mode.set(row, { _tag: "Idle" })
          else if (!mode.setRaw(row, { _tag: "Charging", charge: 9 }).ok) wrong.push(`unit ${unit}: last setRaw failed`)
        }
      }
    })
    expect(runtime.tick(Game.Schedule(setup, Apply)).ok).toBe(true)
    expect(runtime.tick(Game.Schedule(Dose, Apply)).ok).toBe(true)
    expect(wrong).toEqual([])
    const staged = dosed()
    expect(runtime.inspect(Read).map((values) => values.mode)).toEqual(
      ids.map((_, unit) => !staged.includes(unit) ? { _tag: "Idle" } : unit % 2 === 0 ? { _tag: "Idle" } : { _tag: "Charging", charge: 9 })
    )
  })
})

// --- Around the number of rows a staged column writes one at a time ---

const thresholds = runtimes.flatMap((runtimeKind) =>
  [15, 16, 17, 40].flatMap((rows) => (["numeric transient", "object", "struct fields"] as const).map((kind) => ({ runtimeKind, rows, kind }))))

describe.each(thresholds)("$rows staged rows of a $kind column, mixed with writes through another query ($runtimeKind runtime)", ({ runtimeKind, rows, kind }) => {
  it("shows a later changed reader exactly the rows whose value differs", () => {
    // One archetype, one chunk: `rows` staged rows, each followed by four units the batch does not hold.
    const { runtime, ids, dosed, Dose, Read, setup } = makeDosed(runtimeKind, rows * 5, { every: 5, archetypes: 1 })
    const numberOf = (values: { readonly hp: number; readonly note: { readonly hits: number }; readonly pos: { readonly x: number } }): number =>
      kind === "numeric transient" ? values.hp : kind === "object" ? values.note.hits : values.pos.x
    const start = kind === "numeric transient" ? 100 : 0
    const changedOf = {
      "numeric transient": Game.Query({ selection: { hp: Game.Query.read(Hp) }, filters: [Game.Query.changed(Hp)] }),
      object: Game.Query({ selection: { hp: Game.Query.read(Hp) }, filters: [Game.Query.changed(Note)] }),
      "struct fields": Game.Query({ selection: { hp: Game.Query.read(Hp) }, filters: [Game.Query.changed(Pos)] })
    }
    let ran = 0
    const Apply = Game.System("Staged/ApplyThreshold", { queries: { poisoned: Poisoned, all: Everything } }, ({ queries }) => {
      ran += 1
      if (ran === 1) return
      for (const batch of queries.poisoned.each()) {
        const { count, entities, hp, note } = batch
        const { x } = batch.pos
        const assign = (row: number, value: number): void => {
          if (kind === "numeric transient") hp[row] = value
          else if (kind === "object") note[row] = { hits: value }
          else x[row] = value
        }
        /** Writes `value` to `unit` through the other query, or with no `value` the value the unit already has. */
        const writeThrough = (unit: number, value?: number): void => {
          const found = queries.all.get(ids[unit]!)
          if (!found.ok) return
          if (kind === "numeric transient") queries.all.update(found.value, "hp", (current) => value ?? current)
          else if (kind === "object") queries.all.update(found.value, "note", (current) => value === undefined ? current : { hits: value })
          else queries.all.update(found.value, "pos", (current) => value === undefined ? current : { x: value, y: 0 })
        }
        const before = kind === "object" ? Array.from({ length: count }, (_, row) => note[row]!) : []
        for (let row = 0; row < count; row++) {
          const unit = ids.indexOf(entities[row]!)
          // Every staged row is assigned; the commit writes the ones no call below wrote first.
          assign(row, start + row + 1)
          // Every third row is then written through the other query, which writes the staged value first.
          if (row % 3 === 1) writeThrough(unit, 500 + row)
          // A unit the batch does not hold, in the same chunk: a new value, or the value it already has.
          writeThrough(unit + 1, row % 2 === 0 ? 900 : undefined)
        }
        // The last row goes back to what it held when the run began, after a call wrote the assignment above.
        const last = count - 1
        queries.all.get(entities[last]!)
        queries.poisoned.count()
        writeThrough(ids.indexOf(entities[last]!) + 2, 901)
        for (const direct of queries.all.each()) void direct.count
        if (kind === "numeric transient") hp[last] = start
        else if (kind === "object") note[last] = before[last]!
        else x[last] = start
      }
    })
    const seen: Array<Array<number>> = []
    const Watch = Game.System("Staged/WatchThreshold", { queries: { changed: changedOf[kind] } }, ({ queries }) => {
      const units: Array<number> = []
      for (const batch of queries.changed.each()) {
        for (let row = 0; row < batch.count; row++) units.push(ids.indexOf(batch.entities[row]!))
      }
      seen.push(units.sort((a, b) => a - b))
    })
    expect(runtime.tick(Game.Schedule(setup, Apply, Watch)).ok).toBe(true)
    const beforeValues = runtime.inspect(Read).map(numberOf)
    expect(runtime.tick(Game.Schedule(Dose, Apply, Watch)).ok).toBe(true)
    const afterValues = runtime.inspect(Read).map(numberOf)

    const staged = dosed()
    const last = staged[staged.length - 1]!
    const wanted = ids.map((_, unit) => {
      const row = Math.floor(unit / 5)
      if (unit % 5 === 0) return unit === last ? start : row % 3 === 1 ? 500 + row : start + row + 1
      if (unit % 5 === 1) return row % 2 === 0 ? 900 : start
      return unit === last + 2 ? 901 : start
    })
    expect(afterValues).toEqual(wanted)
    expect(seen[1]).toEqual(ids.map((_, unit) => unit).filter((unit) => afterValues[unit] !== beforeValues[unit]))
    expect(runtime.tick(Game.Schedule(Watch)).ok).toBe(true)
    expect(seen[2]).toEqual([])
  })
})

// --- Checkpoints and snapshots around a tick with held staged columns ---

describe.each(cases)("a tick with held staged columns and lookups ($runtimeKind runtime, $units units)", ({ runtimeKind, units }) => {
  const PoisonedRead = Game.Query({ selection: { poison: Game.Query.read(Poison) }, filters: [Game.Query.changed(Poison)] })

  /** `staged` writes through columns held from the batch; the twin makes the same writes per entity through another query. */
  const makeSide = (staged: boolean) => {
    const { runtime, ids, Dose, Read, setup } = makeDosed(runtimeKind, units)
    const stale: Array<string> = []
    const Apply = staged
      ? Game.System("Staged/ApplyTick", { queries: { poisoned: PoisonedAll, all: Everything } }, ({ queries }) => {
        for (const batch of queries.poisoned.each()) {
          const { count, entities, hp, armor, mode } = batch
          const { x } = batch.pos
          for (let row = 0; row < count; row++) {
            const unit = ids.indexOf(entities[row]!)
            hp[row] = hp[row]! - 3
            armor[row] = armor[row]! + 2
            const found = queries.all.get(entities[row]!)
            if (!found.ok) continue
            if (queries.all.read(found.value, "hp") !== hp[row] || queries.all.read(found.value, "armor") !== armor[row]) stale.push(`unit ${unit}`)
            if (mode.get(row)._tag === "Idle") mode.transition(row, { from: "Idle", to: "Charging", data: { charge: unit } })
            else mode.update(row, { state: "Charging", data: (state) => ({ charge: state.charge + 1 }) })
            if (JSON.stringify(queries.all.read(found.value, "mode")) !== JSON.stringify(mode.get(row))) stale.push(`unit ${unit}, mode`)
            armor[row] = armor[row]! + 5
            x[row] = x[row]! + 1
          }
        }
      })
      : Game.System("Staged/ApplyTick", { queries: { poisoned: PoisonedRead, all: Everything } }, ({ queries }) => {
        for (const batch of queries.poisoned.each()) {
          for (let row = 0; row < batch.count; row++) {
            const unit = ids.indexOf(batch.entities[row]!)
            const found = queries.all.get(batch.entities[row]!)
            if (!found.ok) continue
            queries.all.update(found.value, "hp", (hp) => hp - 3)
            queries.all.update(found.value, "armor", (armor) => armor + 2)
            if (queries.all.read(found.value, "mode")._tag === "Idle") queries.all.transition(found.value, "mode", { from: "Idle", to: "Charging", data: { charge: unit } })
            else queries.all.update(found.value, "mode", { state: "Charging", data: (state) => ({ charge: state.charge + 1 }) })
            queries.all.update(found.value, "armor", (armor) => armor + 5)
            queries.all.update(found.value, "pos", (pos) => ({ x: pos.x + 1, y: pos.y }))
          }
        }
      })
    const frame = Game.Schedule(Dose, Apply)
    /** What a save holds: the constructed components (`Armor`, `Mode`), not the transient ones. */
    const saved = () => {
      const sum = runtime.checksum()
      return { checksum: sum.ok ? sum.value : "failed", world: worldOf(runtime.snapshot()) }
    }
    const state = () => ({ values: runtime.inspect(Read), ...saved() })
    return { runtime, stale, setup: Game.Schedule(setup, Apply), frame, state, saved }
  }

  it("rewinds to before and after it like a twin that writes each entity through another query", () => {
    const staged = makeSide(true)
    const twin = makeSide(false)
    const states: Array<ReturnType<typeof staged.state>> = []
    const both = <T>(run: (side: typeof staged) => T): T => {
      const result = run(staged)
      run(twin)
      const state = staged.state()
      expect(state).toEqual(twin.state())
      states.push(state)
      return result
    }
    both((side) => expect(side.runtime.tick(side.setup).ok).toBe(true))
    const first = { staged: staged.runtime.checkpoint(staged.frame), twin: twin.runtime.checkpoint(twin.frame) }
    both((side) => expect(side.runtime.tick(side.frame).ok).toBe(true))
    const second = { staged: staged.runtime.checkpoint(staged.frame), twin: twin.runtime.checkpoint(twin.frame) }
    both((side) => expect(side.runtime.tick(side.frame).ok).toBe(true))
    const [atSetup, afterOne, afterTwo] = states
    expect(afterOne).not.toEqual(atSetup)
    expect(afterTwo).not.toEqual(afterOne)

    // Back to right after the first staged tick, then the same tick again.
    both((side) => expect(side.runtime.rewind(side === staged ? second.staged : second.twin).ok).toBe(true))
    expect(states[states.length - 1]).toEqual(afterOne)
    both((side) => expect(side.runtime.tick(side.frame).ok).toBe(true))
    expect(states[states.length - 1]).toEqual(afterTwo)

    // Back to before any staged tick, then both ticks again.
    both((side) => expect(side.runtime.rewind(side === staged ? first.staged : first.twin).ok).toBe(true))
    expect(states[states.length - 1]).toEqual(atSetup)
    both((side) => expect(side.runtime.tick(side.frame).ok).toBe(true))
    expect(states[states.length - 1]).toEqual(afterOne)
    both((side) => expect(side.runtime.tick(side.frame).ok).toBe(true))
    expect(states[states.length - 1]).toEqual(afterTwo)
    expect(staged.stale).toEqual([])
  })

  it("saves and restores what it wrote like the twin", () => {
    const staged = makeSide(true)
    const twin = makeSide(false)
    for (const side of [staged, twin]) {
      expect(side.runtime.tick(side.setup).ok).toBe(true)
      expect(side.runtime.tick(side.frame).ok).toBe(true)
    }
    const save = staged.saved()
    expect(staged.state()).toEqual(twin.state())

    // The save holds the staged values: a runtime restored from it has them.
    const restored = makeSide(true)
    expect(restored.runtime.tick(restored.setup).ok).toBe(true)
    expect(restored.saved()).not.toEqual(save)
    expect(restored.runtime.restore(JSON.parse(JSON.stringify(save.world))).ok).toBe(true)
    expect(restored.saved()).toEqual(save)

    // And so has this one, after another staged tick moved it on.
    for (const side of [staged, twin]) expect(side.runtime.tick(side.frame).ok).toBe(true)
    expect(staged.state()).toEqual(twin.state())
    expect(staged.saved().checksum).not.toBe(save.checksum)
    for (const side of [staged, twin]) expect(side.runtime.restore(JSON.parse(JSON.stringify(save.world))).ok).toBe(true)
    expect(staged.saved()).toEqual(save)
    expect(twin.saved()).toEqual(save)
    expect(staged.stale).toEqual([])
  })
})
