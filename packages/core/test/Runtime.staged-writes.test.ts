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
import { Checkpoint, Command, Debug, Descriptor, HostClock, Inspector, Result, Schema, Snapshot } from "@typeonce/ritmo"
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

type Id = Entity.EntityId<typeof Root>

const runtimes = ["release", "debug"] as const
type RuntimeKind = typeof runtimes[number]

const makeRuntime = (kind: RuntimeKind) => kind === "debug"
  ? Game.Runtime.make({ services: Game.Runtime.services(), debug: Debug.enable({ hostClock: HostClock.test() }) }).value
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
    commands: Command.allow(Command.spawns(Hp, Armor, Note, Pos, Poison, Venom, Mark, Config), Command.relates(Owner))
  }, ({ commands }) => {
    const owner = commands.spawn(Game.Command.spawn([Config, 1]))
    for (let unit = 0; unit < 6; unit++) {
      ids.push(commands.spawn(unit < 4 ? Game.Command.relate(draft(), Owner, owner) : draft()))
    }
  })

  /** Makes the second tick's rows: a dose for the change filters, three more units for `added`. */
  const Stir = Game.System("Staged/Stir", {
    queries: { doses: Doses },
    commands: Command.allow(Command.spawns(Hp, Armor, Note, Pos, Poison, Venom, Mark))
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

          const { units, marks } = Inspector.run(runtime, Read)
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
    commands: Command.allow(Command.spawns(Hp, Armor, Note, Pos, Poison, Venom, Mark, Elite, Mode))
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
    const after = Inspector.run(runtime, Read)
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
    expect(Inspector.run(runtime, Read).map((values) => values.hp)).toEqual(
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
    expect(Inspector.run(runtime, Read).map((values) => [values.hp, values.pos.x])).toEqual(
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
    expect(Inspector.run(runtime, Read).map((values) => values.mode)).toEqual(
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
    const read = () => Inspector.run(runtime, Read).map((values) => [values.hp, values.pos.x, values.note.hits])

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
    expect(Inspector.run(runtime, Read)).toEqual(ids.map((_, unit) => staged.includes(unit) ? touched : untouched))
  })
})

// --- `each()` called again on the query whose columns are held ---

const slotKinds = ["numeric transient", "constructed number", "object", "struct fields", "entity state"] as const
type SlotKind = typeof slotKinds[number]

/** What `Read` gives for the slot of `kind` when its cell holds `value`, and every other slot as spawned. */
const slotValues = (kind: SlotKind, value: number | undefined) => ({
  hp: kind === "numeric transient" && value !== undefined ? value : 100,
  armor: kind === "constructed number" && value !== undefined ? value : 50,
  note: { hits: kind === "object" && value !== undefined ? value : 0 },
  pos: { x: kind === "struct fields" && value !== undefined ? value : 0, y: 0 },
  mode: kind === "entity state" && value !== undefined ? { _tag: "Charging", charge: value } : { _tag: "Idle" }
})

describe.each(cases)("each() called again on a staged query whose columns are held ($runtimeKind runtime, $units units)", ({ runtimeKind, units }) => {
  /**
   * Runs `body` in the second run of a system, on the dosed units, with `call`: one `each()` on the staged query,
   * giving for every unit it holds the cell of `kind`, read and assigned through columns taken out of the batch
   * once.
   */
  const withCalls = (
    kind: SlotKind,
    body: (
      call: () => Map<number, { readonly get: () => number; readonly set: (value: number) => void }>,
      stored: (unit: number) => number,
      staged: ReadonlyArray<number>
    ) => void
  ) => {
    const { runtime, ids, dosed, Dose, Read, setup } = makeDosed(runtimeKind, units)
    let ran = 0
    const Apply = Game.System("Staged/ApplyAgain", { queries: { poisoned: PoisonedAll, all: Everything } }, ({ queries }) => {
      ran += 1
      if (ran === 1) return
      const call = () => {
        const cells = new Map<number, { readonly get: () => number; readonly set: (value: number) => void }>()
        for (const batch of queries.poisoned.each()) {
          const { count, entities, hp, armor, note, mode } = batch
          const { x } = batch.pos
          for (let row = 0; row < count; row++) {
            const unit = ids.indexOf(entities[row]!)
            switch (kind) {
              case "numeric transient":
                cells.set(unit, { get: () => hp[row]!, set: (value) => { hp[row] = value } })
                break
              case "constructed number":
                cells.set(unit, { get: () => armor[row]!, set: (value) => { armor[row] = value } })
                break
              case "object":
                cells.set(unit, { get: () => note[row]!.hits, set: (value) => { note[row] = { hits: value } } })
                break
              case "struct fields":
                cells.set(unit, { get: () => x[row]!, set: (value) => { x[row] = value } })
                break
              case "entity state":
                cells.set(unit, {
                  get: () => {
                    const state = mode.get(row)
                    return state._tag === "Charging" ? state.charge : -1
                  },
                  set: (value) => { mode.set(row, { _tag: "Charging", charge: value }) }
                })
                break
            }
          }
        }
        return cells
      }
      /** The cell as the world holds it now, read through another query. */
      const stored = (unit: number): number => {
        const found = queries.all.get(ids[unit]!)
        if (!found.ok) return Number.NaN
        switch (kind) {
          case "numeric transient": return queries.all.read(found.value, "hp")
          case "constructed number": return queries.all.read(found.value, "armor")
          case "object": return queries.all.read(found.value, "note").hits
          case "struct fields": return queries.all.read(found.value, "pos").x
          case "entity state": {
            const state = queries.all.read(found.value, "mode")
            return state._tag === "Charging" ? state.charge : -1
          }
        }
      }
      body(call, stored, dosed())
    })
    expect(runtime.tick(Game.Schedule(setup, Apply)).ok).toBe(true)
    expect(runtime.tick(Game.Schedule(Dose, Apply)).ok).toBe(true)
    return { staged: dosed(), world: () => Inspector.run(runtime, Read), ids }
  }

  describe.each(slotKinds)("%s column", (kind) => {
    it("keeps a write through the first call's column made after the second call", () => {
      const { staged, world, ids } = withCalls(kind, (call) => {
        const first = call()
        call()
        for (const [unit, cell] of first) cell.set(1000 + unit)
      })
      expect(world()).toEqual(ids.map((_, unit) => slotValues(kind, staged.includes(unit) ? 1000 + unit : undefined)))
    })

    it("shows the second call's column what the first call's column was assigned, before and after the call", () => {
      const wrong: Array<string> = []
      const { staged, world, ids } = withCalls(kind, (call, stored) => {
        const first = call()
        for (const [unit, cell] of first) cell.set(200 + unit)
        const second = call()
        for (const [unit, cell] of second) {
          if (cell.get() !== 200 + unit) wrong.push(`unit ${unit}: the second call read ${cell.get()} after the first assigned ${200 + unit}`)
        }
        // Assigned through the first call's column after the second call: a third call and a read show it.
        for (const [unit, cell] of first) cell.set(300 + unit)
        for (const [unit, cell] of call()) {
          if (cell.get() !== 300 + unit) wrong.push(`unit ${unit}: the third call read ${cell.get()} after the first assigned ${300 + unit}`)
          if (stored(unit) !== 300 + unit) wrong.push(`unit ${unit}: the world holds ${stored(unit)}, not ${300 + unit}`)
        }
      })
      expect(wrong).toEqual([])
      expect(world()).toEqual(ids.map((_, unit) => slotValues(kind, staged.includes(unit) ? 300 + unit : undefined)))
    })

    it("keeps the writes through the columns of both calls, each to its own units", () => {
      const { staged, world, ids } = withCalls(kind, (call, stored, staged) => {
        const first = call()
        const second = call()
        // A unit is assigned through one call's column only, several times, with a read between.
        for (const cells of [first, second]) {
          for (const [unit, cell] of cells) {
            if ((staged.indexOf(unit) % 2 === 0) !== (cells === first)) continue
            cell.set(1)
            stored(unit)
            cell.set(cell.get() + 400 + unit)
          }
        }
      })
      expect(world()).toEqual(ids.map((_, unit) => slotValues(kind, staged.includes(unit) ? 401 + unit : undefined)))
    })

    it("keeps the later of two assignments to one cell, whichever call's column made it", () => {
      // Both calls hand out the same columns (see `each` in queries.ts), so the assignments land in their order.
      const { staged, world, ids } = withCalls(kind, (call, _stored, staged) => {
        const first = call()
        const second = call()
        for (const [unit, cell] of first) {
          const [earlier, later] = staged.indexOf(unit) % 2 === 0 ? [cell, second.get(unit)!] : [second.get(unit)!, cell]
          earlier.set(5)
          later.set(600 + unit)
        }
      })
      expect(world()).toEqual(ids.map((_, unit) => slotValues(kind, staged.includes(unit) ? 600 + unit : undefined)))
    })

    it("adds up fifty calls, each raising every cell through its own column and through the first call's", () => {
      const { staged, world, ids } = withCalls(kind, (call) => {
        const first = call()
        for (const cell of first.values()) cell.set(0)
        for (let calls = 0; calls < 50; calls++) {
          for (const [unit, cell] of call()) {
            cell.set(cell.get() + 1)
            const held = first.get(unit)!
            held.set(held.get() + 1)
          }
        }
      })
      expect(world()).toEqual(ids.map((_, unit) => slotValues(kind, staged.includes(unit) ? 100 : undefined)))
    })
  })
})

// --- A column kept from before a later `each()` ---
//
// A later `each()` on a query that stages write columns returns the batches of the first call, and copies nothing:
// a column is copied again when it is next taken from its batch. So a column the system kept from before the call
// shows what it showed, and one taken after it shows the cells as they are. A write column is one array for the
// whole run, and saves what is assigned to it whether it was taken before or after.

const KindProbe = Game.System("Staged/KindProbe", { queries: { all: Everything } }, () => {})
type KindBatch = ReturnType<Parameters<typeof KindProbe.run>[0]["queries"]["all"]["each"]>[number]
type ModeValue = ReturnType<KindBatch["mode"]["get"]>

/** The column of `kind`, taken out of `batch` once. */
const columnOf = (kind: SlotKind, batch: KindBatch): {
  readonly column: unknown
  readonly get: (row: number) => unknown
  readonly set: (row: number, value: unknown) => void
} => {
  switch (kind) {
    case "numeric transient": {
      const { hp } = batch
      return { column: hp, get: (row) => hp[row], set: (row, value) => { hp[row] = value as number } }
    }
    case "constructed number": {
      const { armor } = batch
      return { column: armor, get: (row) => armor[row], set: (row, value) => { armor[row] = value as number } }
    }
    case "object": {
      const { note } = batch
      return { column: note, get: (row) => note[row], set: (row, value) => { note[row] = value as { readonly hits: number } } }
    }
    case "struct fields": {
      const { x } = batch.pos
      return { column: x, get: (row) => x[row], set: (row, value) => { x[row] = value as number } }
    }
    case "entity state": {
      const { mode } = batch
      return { column: mode, get: (row) => mode.get(row), set: (row, value) => { mode.set(row, value as ModeValue) } }
    }
  }
}

/** A value for a cell of `kind` that holds `value`: a new object each time for the kinds that hold objects. */
const cellOf = (kind: SlotKind, value: number): unknown =>
  kind === "object" ? { hits: value } : kind === "entity state" ? { _tag: "Charging", charge: value } : value

const changedOfSlot = {
  "numeric transient": Game.Query({ selection: { hp: Game.Query.read(Hp) }, filters: [Game.Query.changed(Hp)] }),
  "constructed number": Game.Query({ selection: { hp: Game.Query.read(Hp) }, filters: [Game.Query.changed(Armor)] }),
  object: Game.Query({ selection: { hp: Game.Query.read(Hp) }, filters: [Game.Query.changed(Note)] }),
  "struct fields": Game.Query({ selection: { hp: Game.Query.read(Hp) }, filters: [Game.Query.changed(Pos)] }),
  "entity state": Game.Query({ selection: { hp: Game.Query.read(Hp) }, filters: [Game.Query.changed(Mode)] })
}

describe.each(cases)("a write column kept from before a later each() on its query ($runtimeKind runtime, $units units)", ({ runtimeKind, units }) => {
  /**
   * Runs `body` in the second run of a system that has the staged query and an unfiltered one with the same
   * slots, then a system that reports the units whose component of `kind` changed. `others` writes a cell of
   * `kind` of the given units through the unfiltered query's batch: the storage itself, which tells no staged
   * copy.
   */
  const withKept = (
    kind: SlotKind,
    body: (tools: {
      readonly each: () => ReadonlyArray<KindBatch>
      readonly others: (toUnits: ReadonlyArray<number>, value: number) => void
      readonly unitAt: (batch: KindBatch, row: number) => number
      readonly staged: ReadonlyArray<number>
    }) => void
  ) => {
    const { runtime, ids, dosed, Dose, Read, setup } = makeDosed(runtimeKind, units)
    let ran = 0
    const Apply = Game.System("Staged/ApplyKeptColumn", { queries: { poisoned: PoisonedAll, all: Everything } }, ({ queries }) => {
      ran += 1
      if (ran !== 2) return
      const unitAt = (batch: KindBatch, row: number): number => ids.indexOf(batch.entities[row]!)
      body({
        each: () => queries.poisoned.each(),
        others: (toUnits, value) => {
          for (const batch of queries.all.each()) {
            const cells = columnOf(kind, batch)
            for (let row = 0; row < batch.count; row++) {
              if (toUnits.includes(unitAt(batch, row))) cells.set(row, cellOf(kind, value))
            }
          }
        },
        unitAt,
        staged: dosed()
      })
    })
    const changed: Array<Array<number>> = []
    const Watch = Game.System("Staged/WatchKeptColumn", { queries: { changed: changedOfSlot[kind] } }, ({ queries }) => {
      const seen: Array<number> = []
      for (const batch of queries.changed.each()) {
        for (let row = 0; row < batch.count; row++) seen.push(ids.indexOf(batch.entities[row]!))
      }
      changed.push(seen.sort((a, b) => a - b))
    })
    expect(runtime.tick(Game.Schedule(setup, Apply, Watch)).ok).toBe(true)
    expect(runtime.tick(Game.Schedule(Dose, Apply, Watch)).ok).toBe(true)
    expect(ran).toBe(2)
    const world = Inspector.run(runtime, Read)
    // A tick in which nothing is assigned: no change is left to report.
    expect(runtime.tick(Game.Schedule(Apply, Watch)).ok).toBe(true)
    return { staged: dosed(), world, changed: changed[1]!, changedAfter: changed[2]!, ids }
  }

  describe.each(slotKinds)("%s column", (kind) => {
    it("saves what is assigned to it after calls that take nothing from their batches, once, as a change of those rows only", () => {
      let some: ReadonlyArray<number> = []
      const { staged, world, changed, changedAfter, ids } = withKept(kind, ({ each, unitAt, staged }) => {
        some = staged.filter((_, at) => at % 2 === 1)
        const first = each()
        const kept = first.map((batch) => columnOf(kind, batch))
        for (let calls = 0; calls < 3; calls++) each()
        first.forEach((batch, at) => {
          for (let row = 0; row < batch.count; row++) {
            const unit = unitAt(batch, row)
            if (some.includes(unit)) kept[at]!.set(row, cellOf(kind, 1000 + unit))
          }
        })
        each()
      })
      expect(some.length).toBeGreaterThan(0)
      expect(some.length).toBeLessThan(staged.length)
      expect(world).toEqual(ids.map((_, unit) => slotValues(kind, some.includes(unit) ? 1000 + unit : undefined)))
      expect(changed).toEqual(some)
      expect(changedAfter).toEqual([])
    })

    it("is filled again when taken from the batch of a later call: it reads what another batch wrote, and assigning the value it held before is a write", () => {
      const wrong: Array<string> = []
      const { world, changed, ids } = withKept(kind, ({ each, others, unitAt, staged }) => {
        const first = each()
        const kept = first.map((batch) => columnOf(kind, batch))
        const before = first.map((batch, at) => Array.from({ length: batch.count }, (_, row) => kept[at]!.get(row)))
        others(staged, 7)
        each().forEach((batch, at) => {
          const taken = columnOf(kind, batch)
          // One array for the slot, whichever call it was taken at.
          if (taken.column !== kept[at]!.column) wrong.push(`batch ${at}: the later call gave another column`)
          for (let row = 0; row < batch.count; row++) {
            const unit = unitAt(batch, row)
            for (const [name, cells] of [["taken after", taken], ["kept from before", kept[at]!]] as const) {
              if (JSON.stringify(cells.get(row)) !== JSON.stringify(cellOf(kind, 7))) wrong.push(`unit ${unit}: the column ${name} the call reads ${JSON.stringify(cells.get(row))}`)
            }
            // The very value the column held before the other batch wrote, objects included.
            kept[at]!.set(row, before[at]![row])
          }
        })
      })
      expect(wrong).toEqual([])
      // Every cell is back to what the run started with, so nothing changed.
      expect(world).toEqual(ids.map(() => slotValues(kind, undefined)))
      expect(changed).toEqual([])
    })

    it("takes the cells' values as written when it is filled again: nothing is written back, and no row changes but those another batch wrote", () => {
      let theirs: ReadonlyArray<number> = []
      const { world, changed, ids } = withKept(kind, ({ each, others, staged }) => {
        theirs = staged.filter((_, at) => at % 2 === 0)
        const kept = each().map((batch) => columnOf(kind, batch))
        others(theirs, 7)
        // Taken again twice, with a flush between and after: a copy that still differed from what it last wrote
        // would be written over the other batch's value.
        for (let calls = 0; calls < 2; calls++) for (const batch of each()) columnOf(kind, batch)
        expect(kept.length).toBeGreaterThan(0)
      })
      expect(theirs.length).toBeGreaterThan(0)
      expect(world).toEqual(ids.map((_, unit) => slotValues(kind, theirs.includes(unit) ? 7 : undefined)))
      expect(changed).toEqual(theirs)
    })

    it("keeps an assignment made before it is taken again", () => {
      const wrong: Array<string> = []
      const { staged, world, changed, ids } = withKept(kind, ({ each, unitAt }) => {
        const first = each()
        const kept = first.map((batch) => columnOf(kind, batch))
        each()
        // Assigned after the call returned the batch again, and before the batch is asked for the column.
        first.forEach((batch, at) => {
          for (let row = 0; row < batch.count; row++) kept[at]!.set(row, cellOf(kind, 500 + unitAt(batch, row)))
        })
        for (const batch of first) {
          const taken = columnOf(kind, batch)
          for (let row = 0; row < batch.count; row++) {
            const unit = unitAt(batch, row)
            if (JSON.stringify(taken.get(row)) !== JSON.stringify(cellOf(kind, 500 + unit))) wrong.push(`unit ${unit}: read ${JSON.stringify(taken.get(row))}`)
          }
        }
      })
      expect(wrong).toEqual([])
      expect(world).toEqual(ids.map((_, unit) => slotValues(kind, staged.includes(unit) ? 500 + unit : undefined)))
      expect(changed).toEqual(staged)
    })

    // The cost of a repeated `each()`, seen without a clock: a call copies no column. Were it to copy every
    // column the batch has handed out, as it once did, the kept column would read 7 here.
    it("is not copied again by a call that takes nothing: it shows what it showed, not what another batch wrote since", () => {
      const wrong: Array<string> = []
      const { staged, world, ids } = withKept(kind, ({ each, others, unitAt, staged }) => {
        const first = each()
        const kept = first.map((batch) => columnOf(kind, batch))
        const before = first.map((batch, at) => Array.from({ length: batch.count }, (_, row) => JSON.stringify(kept[at]!.get(row))))
        others(staged, 7)
        each()
        first.forEach((batch, at) => {
          for (let row = 0; row < batch.count; row++) {
            if (JSON.stringify(kept[at]!.get(row)) !== before[at]![row]) wrong.push(`unit ${unitAt(batch, row)}: the kept column reads ${JSON.stringify(kept[at]!.get(row))}`)
          }
        })
      })
      expect(wrong).toEqual([])
      expect(world).toEqual(ids.map((_, unit) => slotValues(kind, staged.includes(unit) ? 7 : undefined)))
    })
  })
})

const PoisonedRead = Game.Query({
  selection: { poison: Game.Query.read(Poison), hp: Game.Query.read(Hp) },
  filters: [Game.Query.changed(Poison)]
})

describe.each(runtimes.flatMap((runtimeKind) => ([1, 2] as const).map((archetypes) => ({ runtimeKind, archetypes }))))(
  "a read column kept from before a later each() on its query ($runtimeKind runtime, $archetypes archetypes)",
  ({ runtimeKind, archetypes }) => {
    // One archetype stages one batch, whose read copies of the first call are in buffers the query keeps across
    // runs: the copy of a later call must not be made in the same buffer.
    //
    // The two queries differ in one thing. A query with a write slot returns its first call's batches at the later
    // calls, so the first call's batch then gives the new copy too. A query that only reads stages new batches at
    // every call, and the first call's batch goes on giving its first copy.
    it.each(["a query with a write slot", "a query that only reads"] as const)("is the copy it was, and the batch of the later call gives a new one (%s)", (which) => {
      const { runtime, ids, dosed, Dose, setup } = makeDosed(runtimeKind, 12, { archetypes })
      const seen: Array<string> = []
      let ran = 0
      const Apply = Game.System("Staged/ApplyKeptRead", { queries: { writes: Poisoned, reads: PoisonedRead, doses: Doses } }, ({ queries }) => {
        ran += 1
        if (ran !== 2) return
        const each = () => which === "a query with a write slot" ? queries.writes.each() : queries.reads.each()
        const first = each().map((batch) => ({ batch, count: batch.count, entities: batch.entities, poison: batch.poison }))
        for (const { count, entities } of first) {
          for (let row = 0; row < count; row++) {
            const found = queries.doses.get(entities[row]!)
            if (found.ok) queries.doses.update(found.value, "poison", (poison) => poison + 5)
          }
        }
        each().forEach((batch, at) => {
          const { poison } = batch
          for (let row = 0; row < batch.count; row++) {
            seen.push(`unit ${ids.indexOf(batch.entities[row]!)}: kept ${first[at]!.poison[row]}, taken after ${poison[row]}, taken again ${batch.poison[row]}, from the first batch ${first[at]!.batch.poison[row]}`)
          }
        })
      })
      expect(runtime.tick(Game.Schedule(setup, Apply)).ok).toBe(true)
      expect(runtime.tick(Game.Schedule(Dose, Apply)).ok).toBe(true)
      const fromFirst = which === "a query with a write slot" ? 12 : 7
      expect(seen.sort()).toEqual(dosed().map((unit) => `unit ${unit}: kept 7, taken after 12, taken again 12, from the first batch ${fromFirst}`).sort())
    })
  }
)

describe.each(cases)("each() called again on a staged query after other queries wrote ($runtimeKind runtime, $units units)", ({ runtimeKind, units }) => {
  it("shows what they wrote, in a read slot and in a write slot, and keeps it", () => {
    const { runtime, ids, dosed, Dose, Read, setup } = makeDosed(runtimeKind, units)
    const wrong: Array<string> = []
    let ran = 0
    const Apply = Game.System("Staged/ApplyBetween", { queries: { poisoned: Poisoned, doses: Doses, units: UnitHp } }, ({ queries }) => {
      ran += 1
      if (ran === 1) return
      const first = queries.poisoned.each().map((batch) => ({ count: batch.count, entities: batch.entities, poison: batch.poison, hp: batch.hp, x: batch.pos.x }))
      for (const { count, entities, hp, x } of first) {
        for (let row = 0; row < count; row++) {
          hp[row] = 1
          x[row] = 2
          const found = queries.doses.get(entities[row]!)
          if (found.ok) queries.doses.update(found.value, "poison", (poison) => poison + 5)
        }
      }
      // A column of an unfiltered query's batch is the storage itself: nothing tells the staged copies of this.
      for (const batch of queries.units.each()) {
        for (let row = 0; row < batch.count; row++) batch.hp[row] = 321
      }
      const second = queries.poisoned.each()
      second.forEach((batch, at) => {
        for (let row = 0; row < batch.count; row++) {
          if (batch.poison[row] !== 12) wrong.push(`batch ${at} row ${row}: poison ${batch.poison[row]}`)
          if (batch.hp[row] !== 321) wrong.push(`batch ${at} row ${row}: hp ${batch.hp[row]}`)
          if (batch.pos.x[row] !== 2) wrong.push(`batch ${at} row ${row}: x ${batch.pos.x[row]}`)
          // The write column of the first call is the one just taken from the batch again, so it shows the same.
          // Its read column is the copy made before `doses.update` ran.
          if (first[at]!.hp[row] !== 321 || first[at]!.poison[row] !== 7) wrong.push(`batch ${at} row ${row}: first call ${first[at]!.hp[row]} ${first[at]!.poison[row]}`)
          // Every other row is assigned the value the column held before the other query wrote: a write again.
          if (row % 2 === 0) batch.hp[row] = 1
        }
      })
    })
    expect(runtime.tick(Game.Schedule(setup, Apply)).ok).toBe(true)
    expect(runtime.tick(Game.Schedule(Dose, Apply)).ok).toBe(true)
    expect(wrong).toEqual([])
    const staged = dosed()
    // Rows of a batch are in spawn order within their archetype: even units in one batch, odd units in the other.
    const rowOf = new Map<number, number>()
    for (const parity of [0, 1]) staged.filter((unit) => unit % 2 === parity).forEach((unit, row) => rowOf.set(unit, row))
    expect(Inspector.run(runtime, Read).map((values) => [values.hp, values.pos.x])).toEqual(
      ids.map((_, unit) => staged.includes(unit) ? [rowOf.get(unit)! % 2 === 0 ? 1 : 321, 2] : [321, 0])
    )
  })
})

describe.each(runtimes)("each() called again on a query with a relation slot (%s runtime)", (runtimeKind) => {
  it("gives the relation column and the write columns of every call, and keeps the writes of all of them", () => {
    const runtime = makeRuntime(runtimeKind)
    const ids: Array<Id> = []
    let owner: Id | undefined
    const Seed = Game.System("Staged/SeedOwned", {
      commands: Command.allow(Command.spawns(Hp, Armor, Note, Pos, Poison, Venom, Mark, Config), Command.relates(Owner))
    }, ({ commands }) => {
      owner = commands.spawn(Game.Command.spawn([Config, 1]))
      for (let unit = 0; unit < 6; unit++) ids.push(commands.spawn(unit < 4 ? Game.Command.relate(draft(), Owner, owner) : draft()))
    })
    const owners: Array<string> = []
    const Apply = Game.System("Staged/ApplyOwned", { queries: { owned: sources["relation slot"] } }, ({ queries }) => {
      const first = queries.owned.each().map((batch) => ({ hp: batch.hp, owner: batch.owner }))
      for (let calls = 0; calls < 4; calls++) {
        queries.owned.each().forEach((batch, at) => {
          const column = batch.owner
          for (let row = 0; row < batch.count; row++) {
            owners.push(column[row] === owner && first[at]!.owner[row] === owner ? "owner" : "other")
            batch.hp[row] = batch.hp[row]! + 1
            first[at]!.hp[row] = first[at]!.hp[row]! + 10
          }
        })
      }
    })
    const Read = Game.Inspector("Staged/ReadOwned", { queries: { units: Units } }, ({ queries }) => {
      const rows = queries.units.rows()
      return ids.map((id) => rows.find((row) => row.id === id)!.values.hp)
    })
    expect(runtime.tick(Game.Schedule(Seed, Game.Schedule.applyDeferred(), Apply)).ok).toBe(true)
    expect(owners).toEqual(Array.from({ length: 16 }, () => "owner"))
    expect(Inspector.run(runtime, Read)).toEqual([144, 144, 144, 144, 100, 100])
  })
})

// --- The rows a run matches ---

describe.each(runtimes)("the rows a staged query matches during one run (%s runtime)", (runtimeKind) => {
  const ModeChanged = Game.Query({ selection: { hp: Game.Query.write(Hp) }, filters: [Game.Query.changed(Mode)] })
  const matchers = {
    "changed": Game.Query({ selection: { hp: Game.Query.write(Hp) }, filters: [Game.Query.changed(Poison)] }),
    "anyOf": Game.Query({ selection: { hp: Game.Query.write(Hp) }, filters: [Game.Query.anyOf(Game.Query.changed(Poison), Game.Query.changed(Venom))] }),
    "changed entity state": ModeChanged
  }
  const matcherNames = Object.keys(matchers) as ReadonlyArray<keyof typeof matchers>

  // A staged query's batches are handed out again by the next `each()` of the run when it matches the same rows.
  // These show that it does: what a run writes reaches no filter before the run commits.
  it.each(matcherNames)("are the same at every each() and count(), whatever the run writes to what a %s filter watches", (name) => {
    const { runtime, ids, Dose, setup } = makeDosed(runtimeKind, 60)
    const matches: Array<{ readonly each: Array<Array<number>>; readonly counts: Array<number> }> = []
    let ran = 0
    const Apply = Game.System("Staged/ApplyStable", { queries: { staged: matchers[name], doses: Doses, all: Everything } }, ({ queries }) => {
      ran += 1
      if (ran === 1) return
      const each: Array<Array<number>> = []
      const counts: Array<number> = []
      matches.push({ each, counts })
      const look = (): void => {
        const units: Array<number> = []
        for (const batch of queries.staged.each()) {
          for (let row = 0; row < batch.count; row++) {
            units.push(ids.indexOf(batch.entities[row]!))
            batch.hp[row] = batch.hp[row]! + 1
          }
        }
        each.push(units.sort((a, b) => a - b))
        counts.push(queries.staged.count())
      }
      look()
      // Changes to what the filter watches, on units it matched and on units it did not.
      for (const unit of [0, 1, 2, 3, 4, 5]) {
        const dose = queries.doses.get(ids[unit]!)
        if (dose.ok) {
          queries.doses.update(dose.value, "poison", (poison) => poison + 1)
          queries.doses.write(dose.value, "venom", 9)
        }
        const found = queries.all.get(ids[unit]!)
        if (found.ok) queries.all.transition(found.value, "mode", { from: "Idle", to: "Charging", data: { charge: 1 } })
        look()
      }
      for (const batch of queries.doses.each()) {
        for (let row = 0; row < batch.count; row++) batch.poison[row] = batch.poison[row]! + 1
      }
      look()
    })
    const Change = Game.System("Staged/ChangeMode", { queries: { all: Everything } }, ({ queries }) => {
      for (const unit of [0, 3, 6, 9]) {
        const found = queries.all.get(ids[unit]!)
        if (found.ok) queries.all.write(found.value, "mode", { _tag: "Charging", charge: 0 })
      }
    })
    const Undo = Game.System("Staged/UndoMode", { queries: { all: Everything } }, ({ queries }) => {
      for (const unit of [0, 3, 6, 9]) {
        const found = queries.all.get(ids[unit]!)
        if (found.ok) queries.all.write(found.value, "mode", { _tag: "Idle" })
      }
    })
    expect(runtime.tick(Game.Schedule(setup, Apply)).ok).toBe(true)
    expect(runtime.tick(Game.Schedule(name === "changed entity state" ? Game.Schedule(Change, Undo) : Dose, Apply)).ok).toBe(true)
    const first = matches[0]!.each[0]!
    expect(first.length).toBeGreaterThan(3)
    expect(first.length).toBeLessThan(60)
    expect(matches[0]!.each.every((units) => units.join() === first.join())).toBe(true)
    expect(matches[0]!.counts.every((count) => count === first.length)).toBe(true)
    // Each of the eight calls raised every matched unit once.
    const hp = Inspector.run(runtime, Game.Inspector("Staged/ReadStable", { queries: { all: Units } }, ({ queries }) => {
      const rows = queries.all.rows()
      return ids.map((id) => rows.find((row) => row.id === id)!.values.hp)
    }))
    expect(hp).toEqual(ids.map((_, unit) => first.includes(unit) ? 108 : 100))
  })

  it("are the same at every each() while the run queues spawns and relation edits, which its next run matches", () => {
    const runtime = makeRuntime(runtimeKind)
    const ids: Array<Id> = []
    let owner: Id | undefined
    const Seed = Game.System("Staged/SeedQueued", {
      commands: Command.allow(Command.spawns(Hp, Armor, Note, Pos, Poison, Venom, Mark, Config), Command.relates(Owner))
    }, ({ commands }) => {
      owner = commands.spawn(Game.Command.spawn([Config, 1]))
      for (let unit = 0; unit < 6; unit++) ids.push(commands.spawn(unit < 4 ? Game.Command.relate(draft(), Owner, owner) : draft()))
    })
    const looks: Array<Array<string>> = []
    const Apply = Game.System("Staged/ApplyQueued", {
      queries: { owned: sources.withRelations, slotted: sources["relation slot"], added: sources.added },
      commands: Command.allow(Command.spawns(Hp, Armor, Note, Pos, Poison, Venom, Mark), Command.relates(Owner))
    }, ({ queries, commands }) => {
      const seen: Array<string> = []
      looks.push(seen)
      const unitsOf = (batches: ReadonlyArray<{ readonly count: number; readonly entities: { readonly [row: number]: Id }; readonly hp: { [row: number]: number } }>): string => {
        const units: Array<number> = []
        for (const batch of batches) {
          for (let row = 0; row < batch.count; row++) {
            units.push(ids.indexOf(batch.entities[row]!))
            batch.hp[row] = batch.hp[row]! + 1
          }
        }
        return units.sort((a, b) => a - b).join()
      }
      const look = (): void => {
        seen.push(`owned ${unitsOf(queries.owned.each())} (${queries.owned.count()}), slotted ${unitsOf(queries.slotted.each())}, added ${unitsOf(queries.added.each())} (${queries.added.count()})`)
      }
      look()
      ids.push(commands.spawn(draft()))
      look()
      commands.unrelate(ids[0]!, Owner)
      commands.relate(ids[5]!, Owner, owner!)
      look()
    })
    const Read = Game.Inspector("Staged/ReadQueued", { queries: { units: Units } }, ({ queries }) => {
      const rows = queries.units.rows()
      return ids.map((id) => rows.find((row) => row.id === id)!.values.hp)
    })
    expect(runtime.tick(Game.Schedule(Seed, Game.Schedule.applyDeferred(), Apply, Game.Schedule.applyDeferred())).ok).toBe(true)
    expect(runtime.tick(Game.Schedule(Apply, Game.Schedule.applyDeferred())).ok).toBe(true)
    const first = "owned 0,1,2,3 (4), slotted 0,1,2,3, added 0,1,2,3,4,5 (6)"
    const second = "owned 1,2,3,5 (4), slotted 1,2,3,5, added 6 (1)"
    expect(looks).toEqual([[first, first, first], [second, second, second]])
    // Each look raised a unit once per query that matched it.
    const raises = [9, 9 + 6, 9 + 6, 9 + 6, 3, 3 + 6, 3, 0]
    expect(Inspector.run(runtime, Read)).toEqual(raises.map((by) => 100 + by))
  })

  it("are those of each run: two systems with one query in a tick, and one system in ticks run back to back, match what changed since their own previous run", () => {
    const { runtime, ids, Dose, Read, setup } = makeDosed(runtimeKind, 60)
    const DoseMore = Game.System("Staged/DoseMore", { queries: { doses: Doses } }, ({ queries }) => {
      for (const unit of [1, 3, 5]) {
        const found = queries.doses.get(ids[unit]!)
        if (found.ok) queries.doses.update(found.value, "poison", (poison) => poison + 1)
      }
    })
    const matched: Array<string> = []
    /** Three `each()` calls on the one query both systems have, each raising every row it matched. */
    const apply = (name: string) => Game.System(`Staged/${name}`, { queries: { poisoned: Poisoned } }, ({ queries }) => {
      const units: Array<number> = []
      for (let calls = 0; calls < 3; calls++) {
        for (const batch of queries.poisoned.each()) {
          const { count, entities, hp } = batch
          for (let row = 0; row < count; row++) {
            if (calls === 0) units.push(ids.indexOf(entities[row]!))
            hp[row] = hp[row]! + 1
          }
        }
      }
      matched.push(`${name}: ${units.sort((a, b) => a - b).join()}`)
    })
    const First = apply("First")
    const Second = apply("Second")
    expect(runtime.tick(Game.Schedule(setup, First, Second)).ok).toBe(true)
    const all = ids.map((_, unit) => unit).join()
    const dosedFirst = ids.map((_, unit) => unit).filter((unit) => unit % 3 === 0)
    // One tick: `Second` runs after more units were dosed, and matches them too.
    expect(runtime.tick(Game.Schedule(Dose, First, DoseMore, Second)).ok).toBe(true)
    // Three ticks back to back, as a host does to catch up: nothing was dosed before the second and the third.
    expect(runtime.tick(Game.Schedule(DoseMore, First)).ok).toBe(true)
    expect(runtime.tick(Game.Schedule(First)).ok).toBe(true)
    expect(runtime.tick(Game.Schedule(First, Dose)).ok).toBe(true)
    expect(runtime.tick(Game.Schedule(First)).ok).toBe(true)
    expect(matched).toEqual([
      `First: ${all}`,
      `Second: ${all}`,
      `First: ${dosedFirst.join()}`,
      `Second: ${[...new Set([...dosedFirst, 1, 5])].sort((a, b) => a - b).join()}`,
      // What `DoseMore` wrote after `First` ran in the tick before, and in this tick.
      "First: 1,3,5",
      "First: ",
      "First: ",
      `First: ${dosedFirst.join()}`
    ])
    // Three calls a run, each raising the units the run matched.
    const raises = (unit: number): number =>
      3 + 3 + (dosedFirst.includes(unit) ? 3 + 3 + 3 : 0) + ([1, 5].includes(unit) ? 3 : 0) + ([1, 3, 5].includes(unit) ? 3 : 0)
    expect(Inspector.run(runtime, Read).map((values) => values.hp)).toEqual(ids.map((_, unit) => 100 + raises(unit)))
  })
})

// --- The rows an inspector matches around a tick it runs ---

const PoisonedHp = Game.Query({
  selection: { poison: Game.Query.read(Poison), hp: Game.Query.read(Hp) },
  filters: [Game.Query.changed(Poison)]
})
const PoisonedHpWritten = Game.Query({
  selection: { poison: Game.Query.read(Poison), hp: Game.Query.write(Hp) },
  filters: [Game.Query.changed(Poison)]
})

describe.each(runtimes)("the rows a staged query matches after a tick run between two each() calls (%s runtime)", (runtimeKind) => {
  // A system cannot tick during its run; an inspector can, and the world it reads then changes between two of its
  // calls. `each()` must not hand it the rows it matched before the tick.
  const queries = {
    "a query that only reads": PoisonedHp,
    // An inspector's type refuses a write slot. The cast puts the query that keeps its batches for a run under
    // the same test: a run with no transaction must keep none.
    "a query with a write slot": PoisonedHpWritten as unknown as typeof PoisonedHp
  }
  const queryNames = Object.keys(queries) as ReadonlyArray<keyof typeof queries>

  const makeLooked = (query: typeof PoisonedHp) => {
    const runtime = makeRuntime(runtimeKind)
    const ids: Array<Id> = []
    const Seed = Game.System("Staged/SeedLooked", {
      commands: Command.allow(Command.spawns(Hp, Armor, Note, Pos, Poison, Venom, Mark))
    }, ({ commands }) => {
      // One archetype, and a value of its own for every unit.
      for (let unit = 0; unit < 12; unit++) {
        ids.push(commands.spawn(Game.Command.spawn([Hp, 100 + unit], [Armor, 50], [Note, { hits: 0 }], [Pos, { x: 0, y: 0 }], [Poison, 0], [Venom, 0], [Mark, 0])))
      }
    })
    const dose = (name: string, units: ReadonlyArray<number>) => Game.System(`Staged/${name}`, { queries: { doses: Doses } }, ({ queries }) => {
      for (const unit of units) {
        const found = queries.doses.get(ids[unit]!)
        if (found.ok) queries.doses.update(found.value, "poison", (poison) => poison + 1)
      }
    })
    const Cull = Game.System("Staged/Cull", {
      queries: { units: UnitHp },
      commands: Command.allow(Command.despawns(Hp))
    }, ({ queries, commands }) => {
      const found = queries.units.get(ids[3]!)
      if (found.ok) commands.despawn(found.value)
    })
    let between: (() => void) | undefined
    const Look = Game.Inspector("Staged/Look", { queries: { poisoned: query } }, ({ queries }) => {
      if (between === undefined) return undefined
      const rows = (batches: ReturnType<typeof queries.poisoned.each>): Array<string> =>
        batches.flatMap((batch) => Array.from({ length: batch.count }, (_, row) => `unit ${ids.indexOf(batch.entities[row]!)}: ${batch.hp[row]}`))
      const first = queries.poisoned.each()
      const before = rows(first)
      between()
      const second = queries.poisoned.each()
      return { before, after: rows(second), sameBatch: second.some((batch) => first.includes(batch)) }
    })
    expect(runtime.tick(Game.Schedule(Seed, Game.Schedule.applyDeferred())).ok).toBe(true)
    // The inspector has seen the spawns: from here it matches what is dosed.
    Inspector.run(runtime, Look)
    return {
      runtime,
      dose,
      Cull,
      look: (run: () => void) => {
        between = run
        return Inspector.run(runtime, Look)
      }
    }
  }

  it.each(queryNames)("are those of the world after the tick, when it despawned one matched unit and dosed another (%s)", (name) => {
    const { runtime, dose, Cull, look } = makeLooked(queries[name])
    expect(runtime.tick(Game.Schedule(dose("DoseOdd", [1, 3, 5, 7]))).ok).toBe(true)
    const nested = Game.Schedule(Cull, Game.Schedule.applyDeferred(), dose("DoseNine", [9]))
    // Four rows before and four after, and one of them is another unit's.
    expect(look(() => { expect(runtime.tick(nested).ok).toBe(true) })).toEqual({
      before: ["unit 1: 101", "unit 3: 103", "unit 5: 105", "unit 7: 107"],
      after: ["unit 1: 101", "unit 5: 105", "unit 7: 107", "unit 9: 109"],
      sameBatch: false
    })
  })

  it.each(queryNames)("are those of the world after the tick, when it only applied a despawn queued earlier (%s)", (name) => {
    const { runtime, dose, Cull, look } = makeLooked(queries[name])
    // No `applyDeferred` here: the despawn waits, and the nested tick runs no system, so no transaction begins.
    expect(runtime.tick(Game.Schedule(dose("DoseOdd", [1, 3, 5, 7]), Cull)).ok).toBe(true)
    const nested = Game.Schedule(Game.Schedule.applyDeferred())
    expect(look(() => { expect(runtime.tick(nested).ok).toBe(true) })).toEqual({
      before: ["unit 1: 101", "unit 3: 103", "unit 5: 105", "unit 7: 107"],
      after: ["unit 1: 101", "unit 5: 105", "unit 7: 107"],
      sameBatch: false
    })
  })
})

// --- A staged column kept after its run ---

describe.each(runtimes)("a staged column kept after the run that handed it out (%s runtime)", (runtimeKind) => {
  // A batch is valid only during its run. A staged column is a copy, so assigning into one kept from an earlier
  // run reaches nothing: the world must not go on comparing the copies of a run that ended.
  const ends = ["a run that committed", "a run that failed", "a run that threw"] as const

  it.each(ends)("writes nothing when a later run assigns into it, after %s", (end) => {
    const { runtime, ids, dosed, Dose, Read, setup } = makeDosed(runtimeKind, 60)
    interface Kept {
      readonly hp: { [row: number]: number }
      readonly note: { [row: number]: { readonly hits: number } }
      readonly x: { [row: number]: number }
      readonly count: number
    }
    const kept: Array<Kept> = []
    let ran = 0
    const Apply = Game.System("Staged/ApplyKept", { queries: { poisoned: Poisoned } }, ({ queries }) => {
      ran += 1
      if (ran === 1) return
      for (const batch of queries.poisoned.each()) {
        kept.push({ hp: batch.hp, note: batch.note, x: batch.pos.x, count: batch.count })
        for (let row = 0; row < batch.count; row++) batch.hp[row] = 7
      }
      if (end === "a run that threw") throw new Error("boom")
      return end === "a run that failed" ? Result.failure("boom" as const) : undefined
    })
    // A later run, of another system or of the same one, that calls `each()` on nothing staged.
    const Late = Game.System("Staged/Late", { queries: { units: UnitHp, marks: Marks } }, ({ queries }) => {
      for (const column of kept) {
        for (let row = 0; row < column.count; row++) {
          column.hp[row] = 999
          column.note[row] = { hits: 999 }
          column.x[row] = 999
        }
      }
      queries.units.get(ids[0]!)
      for (const batch of queries.marks.each()) batch.mark[0] = batch.mark[0]! + 1
      queries.units.each()
    })
    expect(runtime.tick(Game.Schedule(setup, Apply)).ok).toBe(true)
    if (end === "a run that threw") expect(() => runtime.tick(Game.Schedule(Dose, Apply, Late))).toThrow("boom")
    else expect(runtime.tick(Game.Schedule(Dose, Apply, Late)).ok).toBe(end === "a run that committed")
    expect(kept.length).toBeGreaterThan(0)
    const staged = dosed()
    const expected = ids.map((_, unit) => [end === "a run that committed" && staged.includes(unit) ? 7 : 100, 0, 0])
    const read = () => Inspector.run(runtime, Read).map((values) => [values.hp, values.note.hits, values.pos.x])
    // In the same tick when the run committed (`Late` ran after it), and in the ticks after in every case.
    expect(read()).toEqual(expected)
    expect(runtime.tick(Game.Schedule(Late)).ok).toBe(true)
    expect(read()).toEqual(expected)
    expect(runtime.tick(Game.Schedule(Late)).ok).toBe(true)
    expect(read()).toEqual(expected)
  })
})

// --- NaN in a staged numeric column ---

const nanKinds = ["numeric transient", "constructed number", "struct fields"] as const
const nanCalls = ["no call", "read", "each on another query", "each on the same query"] as const

describe.each(runtimes.flatMap((runtimeKind) => nanKinds.map((kind) => ({ runtimeKind, kind }))))("NaN assigned to a staged $kind column ($runtimeKind runtime)", ({ runtimeKind, kind }) => {
  // `NaN` equals nothing, itself included, so the comparison that finds the rows a system assigned has to say it
  // differs from a number and not from `NaN`.
  it.each(nanCalls)("is a write over a number, a number is a write over it, and NaN over NaN is neither a write nor a change (%s after the assignment)", (call) => {
    // 100 units, one in five dosed: 20 staged rows, more than a staged column writes one row at a time.
    const { runtime, ids, dosed, Dose, Read, setup } = makeDosed(runtimeKind, 100, { every: 5, archetypes: 1 })
    const changedOf = {
      "numeric transient": Game.Query({ selection: { hp: Game.Query.read(Hp) }, filters: [Game.Query.changed(Hp)] }),
      "constructed number": Game.Query({ selection: { hp: Game.Query.read(Hp) }, filters: [Game.Query.changed(Armor)] }),
      "struct fields": Game.Query({ selection: { hp: Game.Query.read(Hp) }, filters: [Game.Query.changed(Pos)] })
    }
    const numberOf = (values: { readonly hp: number; readonly armor: number; readonly pos: { readonly y: number } }): number =>
      kind === "numeric transient" ? values.hp : kind === "constructed number" ? values.armor : values.pos.y
    let assign = Number.NaN
    const held: Array<number> = []
    let ran = 0
    const Apply = Game.System("Staged/ApplyNaN", { queries: { poisoned: PoisonedAll, all: Everything } }, ({ queries }) => {
      ran += 1
      if (ran === 1) return
      for (const batch of queries.poisoned.each()) {
        const { count, entities, hp, armor } = batch
        const { y } = batch.pos
        const column = kind === "numeric transient" ? hp : kind === "constructed number" ? armor : y
        for (let row = 0; row < count; row++) {
          column[row] = assign
          if (call === "read") {
            const found = queries.all.get(entities[row]!)
            if (found.ok) held.push(numberOf({ hp: queries.all.read(found.value, "hp"), armor: queries.all.read(found.value, "armor"), pos: queries.all.read(found.value, "pos") }))
          }
        }
        if (call === "each on another query") {
          for (const other of queries.all.each()) held.push(numberOf({ hp: other.hp[0]!, armor: other.armor[0]!, pos: { y: other.pos.y[0]! } }))
        } else if (call === "each on the same query") {
          for (const again of queries.poisoned.each()) held.push(numberOf({ hp: again.hp[0]!, armor: again.armor[0]!, pos: { y: again.pos.y[0]! } }))
        }
        for (let row = 0; row < count; row++) held.push(column[row]!)
      }
    })
    const seen: Array<Array<number>> = []
    const Watch = Game.System("Staged/WatchNaN", { queries: { changed: changedOf[kind] } }, ({ queries }) => {
      const units: Array<number> = []
      for (const batch of queries.changed.each()) {
        for (let row = 0; row < batch.count; row++) units.push(ids.indexOf(batch.entities[row]!))
      }
      seen.push(units.sort((a, b) => a - b))
    })
    const stored = () => Inspector.run(runtime, Read).map(numberOf)
    const start = kind === "numeric transient" ? 100 : kind === "constructed number" ? 50 : 0
    expect(runtime.tick(Game.Schedule(setup, Apply, Watch)).ok).toBe(true)
    const staged = dosed()

    // NaN over a number: written, and a change.
    expect(runtime.tick(Game.Schedule(Dose, Apply, Watch)).ok).toBe(true)
    expect(stored()).toEqual(ids.map((_, unit) => staged.includes(unit) ? Number.NaN : start))
    expect(seen[1]).toEqual(staged)

    // NaN over NaN: nothing to write, and no change.
    expect(runtime.tick(Game.Schedule(Dose, Apply, Watch)).ok).toBe(true)
    expect(stored()).toEqual(ids.map((_, unit) => staged.includes(unit) ? Number.NaN : start))
    expect(seen[2]).toEqual([])

    // A number over NaN: written, and a change.
    assign = 7
    expect(runtime.tick(Game.Schedule(Dose, Apply, Watch)).ok).toBe(true)
    expect(stored()).toEqual(ids.map((_, unit) => staged.includes(unit) ? 7 : start))
    expect(seen[3]).toEqual(staged)

    // And NaN over that number again.
    assign = Number.NaN
    expect(runtime.tick(Game.Schedule(Dose, Apply, Watch)).ok).toBe(true)
    expect(stored()).toEqual(ids.map((_, unit) => staged.includes(unit) ? Number.NaN : start))
    expect(seen[4]).toEqual(staged)

    // Whatever the system read back during those runs was the value it had assigned.
    expect(held.filter((value) => !Number.isNaN(value) && value !== 7)).toEqual([])
    expect(held.filter((value) => value === 7).length).toBeGreaterThan(0)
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
    return { rows, threw, staged: dosed(), notes: Inspector.run(runtime, Read).map((values) => values.note.hits) }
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
    expect(Inspector.run(runtime, Read).map((values) => values.mode)).toEqual(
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
    const beforeValues = Inspector.run(runtime, Read).map(numberOf)
    expect(runtime.tick(Game.Schedule(Dose, Apply, Watch)).ok).toBe(true)
    const afterValues = Inspector.run(runtime, Read).map(numberOf)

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
      const sum = Snapshot.checksum(runtime)
      return { checksum: sum.ok ? sum.value : "failed", world: worldOf(Snapshot.save(runtime)) }
    }
    const state = () => ({ values: Inspector.run(runtime, Read), ...saved() })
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
    const stagedCp = Checkpoint.make(staged.runtime)
    const twinCp = Checkpoint.make(twin.runtime)
    both((side) => expect(side.runtime.tick(side.setup).ok).toBe(true))
    const first = { staged: stagedCp.take(staged.frame), twin: twinCp.take(twin.frame) }
    both((side) => expect(side.runtime.tick(side.frame).ok).toBe(true))
    const second = { staged: stagedCp.take(staged.frame), twin: twinCp.take(twin.frame) }
    both((side) => expect(side.runtime.tick(side.frame).ok).toBe(true))
    const [atSetup, afterOne, afterTwo] = states
    expect(afterOne).not.toEqual(atSetup)
    expect(afterTwo).not.toEqual(afterOne)

    // Back to right after the first staged tick, then the same tick again.
    both((side) => expect((side === staged ? stagedCp : twinCp).rewind(side === staged ? second.staged : second.twin).ok).toBe(true))
    expect(states[states.length - 1]).toEqual(afterOne)
    both((side) => expect(side.runtime.tick(side.frame).ok).toBe(true))
    expect(states[states.length - 1]).toEqual(afterTwo)

    // Back to before any staged tick, then both ticks again.
    both((side) => expect((side === staged ? stagedCp : twinCp).rewind(side === staged ? first.staged : first.twin).ok).toBe(true))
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
    expect(Snapshot.restore(restored.runtime, JSON.parse(JSON.stringify(save.world))).ok).toBe(true)
    expect(restored.saved()).toEqual(save)

    // And so has this one, after another staged tick moved it on.
    for (const side of [staged, twin]) expect(side.runtime.tick(side.frame).ok).toBe(true)
    expect(staged.state()).toEqual(twin.state())
    expect(staged.saved().checksum).not.toBe(save.checksum)
    for (const side of [staged, twin]) expect(Snapshot.restore(side.runtime, JSON.parse(JSON.stringify(save.world))).ok).toBe(true)
    expect(staged.saved()).toEqual(save)
    expect(twin.saved()).toEqual(save)
    expect(staged.stale).toEqual([])
  })
})
