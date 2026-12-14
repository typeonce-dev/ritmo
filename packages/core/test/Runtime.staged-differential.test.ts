/**
 * Staged batches against a twin that never uses one.
 *
 * Random small programs run on two runtimes. One writes through the columns
 * of a filtered query's batches, held for the whole run, mixed with every
 * other query call. It calls `each()` on that query again at random points,
 * taking every column, one column or none from the batches of the call, and
 * holds the columns of every call, writing and reading through any of them.
 * The twin makes the same writes one entity at a time
 * through an unfiltered query (`get` then `write`), which touches no staged
 * batch. Every value read during a run, the world after each tick, what each
 * `changed` reader saw, and the checksum must be the same on both.
 *
 * The seeds are fixed, so a failure names the seed, the tick and the step to
 * run again. The generator leaves out what a staged batch does not promise;
 * each such limit is marked `Limit:` where it is applied.
 */
import { describe, expect, it } from "vitest"
import { Command, Debug, Descriptor, HostClock, Inspector, Result, Schema, Snapshot } from "@typeonce/ritmo"
import type * as Entity from "@typeonce/ritmo/Entity"
import * as Codecs from "./codecs.ts"

const Hp = Descriptor.TransientComponent(0)("Twin/Hp")
const Armor = Descriptor.ConstructedComponent(Codecs.number)("Twin/Armor")
const Note = Descriptor.TransientComponent<{ readonly hits: number }>()("Twin/Note")
const Pos = Descriptor.TransientComponent({ x: 0, y: 0 })("Twin/Pos")
const Poison = Descriptor.TransientComponent(0)("Twin/Poison")
const Venom = Descriptor.TransientComponent(0)("Twin/Venom")
/** Read by the staged query and written through the unfiltered one. */
const Rage = Descriptor.TransientComponent(0)("Twin/Rage")
const Elite = Descriptor.Tag("Twin/Elite")
const Config = Descriptor.TransientComponent(0)("Twin/Config")

const Root = Schema.defineRoot("Twin")
const Game = Schema.bind(Schema.fragment({ components: { Hp, Armor, Note, Pos, Poison, Venom, Rage, Elite, Config } }), Root)

type Id = Entity.EntityId<typeof Root>

const runtimes = ["release", "debug"] as const
type RuntimeKind = typeof runtimes[number]

const makeRuntime = (kind: RuntimeKind) => kind === "debug"
  ? Game.Runtime.make({ services: Game.Runtime.services(), debug: Debug.enable({ hostClock: HostClock.test() }) }).value
  : Game.Runtime.make({ services: Game.Runtime.services() }).value

// --- Queries ---

const written = {
  hp: Game.Query.write(Hp),
  armor: Game.Query.write(Armor),
  note: Game.Query.write(Note),
  pos: Game.Query.write(Pos)
}
const filters = {
  changed: Game.Query.changed(Poison),
  added: Game.Query.added(Poison),
  anyOf: Game.Query.anyOf(Game.Query.changed(Poison), Game.Query.changed(Venom))
}
type Filter = keyof typeof filters
const filterNames = Object.keys(filters) as ReadonlyArray<Filter>

/** What the staged side writes through, with one slot it only reads. */
const stagedSelection = { ...written, rage: Game.Query.read(Rage) }
const stagedQueries = {
  changed: Game.Query({ selection: stagedSelection, filters: [filters.changed] }),
  added: Game.Query({ selection: stagedSelection, filters: [filters.added] }),
  anyOf: Game.Query({ selection: stagedSelection, filters: [filters.anyOf] })
}
/** The same matches for the twin, with nothing to write: it only takes the entities. */
const matchedQueries = {
  changed: Game.Query({ selection: { poison: Game.Query.read(Poison) }, filters: [filters.changed] }),
  added: Game.Query({ selection: { poison: Game.Query.read(Poison) }, filters: [filters.added] }),
  anyOf: Game.Query({ selection: { poison: Game.Query.read(Poison) }, filters: [filters.anyOf] })
}
const All = Game.Query({ selection: { ...written, rage: Game.Query.write(Rage) } })
const AllRead = Game.Query({
  selection: {
    hp: Game.Query.read(Hp),
    armor: Game.Query.read(Armor),
    note: Game.Query.read(Note),
    pos: Game.Query.read(Pos),
    poison: Game.Query.read(Poison),
    venom: Game.Query.read(Venom),
    rage: Game.Query.read(Rage)
  }
})
const Doses = Game.Query({ selection: { poison: Game.Query.write(Poison), venom: Game.Query.write(Venom) } })
const Configs = Game.Query({ selection: { config: Game.Query.read(Config) } })

/** The queries both sides have, as a system gets them. */
const Probe = Game.System("Twin/Probe", { queries: { all: All, configs: Configs } }, () => {})
type SharedQueries = Parameters<typeof Probe.run>[0]["queries"]

// --- Programs ---

/** A seeded generator (mulberry32): the same seed gives the same program on every machine. */
const randomOf = (seed: number) => {
  let state = seed >>> 0
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0
    let mixed = Math.imul(state ^ (state >>> 15), state | 1)
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61)
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296
  }
  return { below: (limit: number): number => Math.floor(next() * limit), chance: (odds: number): boolean => next() < odds }
}

const fields = ["hp", "armor", "note", "x", "y"] as const
type Field = typeof fields[number]

/**
 * One step of a run. `pick` chooses the unit when the step runs, from the units the step may use (the matched
 * ones, the others, or all), since only the runtime knows which units a filter matched. `call` chooses, among the
 * `each()` calls the run has made on the staged query so far, the one whose columns the step uses.
 */
type Step =
  | { readonly op: "held write" | "batch write"; readonly pick: number; readonly call: number; readonly field: Field; readonly value: number }
  | { readonly op: "write" | "update" | "direct write"; readonly pick: number; readonly field: Field; readonly value: number }
  | { readonly op: "held read" | "take again"; readonly pick: number; readonly call: number; readonly field: Field }
  | { readonly op: "read"; readonly pick: number; readonly field: Field }
  | { readonly op: "each on the same query" | "each on another query" | "rows"; readonly field: Field }
  | { readonly op: "read slot"; readonly pick: number; readonly value: number }
  | { readonly op: "get"; readonly pick: number }
  | { readonly op: "each, nothing taken" | "count" | "single" }

interface Tick {
  readonly spawn: number
  /** Picks among the live units. */
  readonly despawn: ReadonlyArray<number>
  /** The units one system doses, in this order, which is rarely the order of their ids. */
  readonly doses: ReadonlyArray<{ readonly pick: number; readonly venom: boolean }>
  /**
   * Picks among `doses`, for a second system to dose again: the change log then holds those units twice, and a
   * filter that reads it must still match each once.
   */
  readonly again: ReadonlyArray<number>
  readonly steps: ReadonlyArray<Step>
  readonly fails: boolean
}

interface Program {
  readonly filter: Filter
  readonly units: number
  readonly ticks: ReadonlyArray<Tick>
}

const programOf = (seed: number): Program => {
  const random = randomOf(seed)
  // Small worlds stage a few rows; large ones pass the 16 rows a staged column writes one at a time, and have
  // enough entities for a filter to read the change log instead of scanning the chunk.
  const units = random.chance(0.5) ? 4 + random.below(12) : 40 + random.below(120)
  const field = (): Field => fields[random.below(fields.length)]!
  // A few values only, so a write of the value a cell already has, and a write back to an older value, are common.
  // One of them is `NaN`, which equals nothing: over a number it is a write, over `NaN` it is not.
  const value = (): number => {
    const drawn = random.below(5)
    return drawn === 4 ? Number.NaN : drawn
  }
  const step = (): Step => {
    const roll = random.below(100)
    const pick = random.below(1 << 20)
    const call = random.below(1 << 20)
    if (roll < 22) return { op: "held write", pick, call, field: field(), value: value() }
    if (roll < 30) return { op: "batch write", pick, call, field: field(), value: value() }
    if (roll < 42) return { op: "held read", pick, call, field: field() }
    if (roll < 52) return { op: "write", pick, field: field(), value: value() }
    if (roll < 60) return { op: "update", pick, field: field(), value: 1 + random.below(2) }
    if (roll < 68) return { op: "read", pick, field: field() }
    if (roll < 72) return { op: "direct write", pick, field: field(), value: value() }
    if (roll < 77) return { op: "each on the same query", field: field() }
    if (roll < 81) return { op: "each, nothing taken" }
    if (roll < 85) return { op: "take again", pick, call, field: field() }
    if (roll < 88) return { op: "read slot", pick, value: 1 + random.below(4) }
    if (roll < 91) return { op: "each on another query", field: field() }
    if (roll < 94) return { op: "rows", field: field() }
    if (roll < 97) return { op: "get", pick }
    if (roll < 99) return { op: "count" }
    return { op: "single" }
  }
  const ticks: Array<Tick> = []
  for (let tick = 0; tick < 5; tick++) {
    const dosed = random.chance(0.3) ? 1 + random.below(units) : 1 + random.below(Math.max(1, units >> 3))
    ticks.push({
      spawn: random.chance(0.4) ? 1 + random.below(4) : 0,
      despawn: random.chance(0.4) ? Array.from({ length: 1 + random.below(3) }, () => random.below(1 << 20)) : [],
      doses: Array.from({ length: dosed }, () => ({ pick: random.below(1 << 20), venom: random.chance(0.3) })),
      again: Array.from({ length: random.below(4) }, () => random.below(1 << 20)),
      steps: Array.from({ length: 5 + random.below(40) }, step),
      fails: random.chance(0.15)
    })
  }
  return { filter: filterNames[random.below(filterNames.length)]!, units, ticks }
}

// --- One side ---

interface Values {
  readonly hp: number
  readonly armor: number
  readonly note: { readonly hits: number }
  readonly pos: { readonly x: number; readonly y: number }
}

const numberOf = (values: Values, field: Field): number =>
  field === "hp" ? values.hp : field === "armor" ? values.armor : field === "note" ? values.note.hits : field === "x" ? values.pos.x : values.pos.y

const draft = (unit: number) => {
  const base = Game.Command.spawn(
    [Hp, 1],
    [Armor, 2],
    [Note, { hits: 3 }],
    [Pos, { x: 0, y: 1 }],
    [Poison, 0],
    [Venom, 0],
    [Rage, 0]
  )
  // Two archetypes, so a filter stages more than one batch.
  return unit % 3 === 0 ? Game.Command.extend(base, [Elite, {}]) : base
}

/** Runs `program` on one runtime, through held staged columns (`staged`) or one entity at a time (the twin). */
const runSide = (runtimeKind: RuntimeKind, program: Program, staged: boolean) => {
  const runtime = makeRuntime(runtimeKind)
  const ids: Array<Id> = []
  const dead = new Set<number>()
  /** What each tick observed, compared with the other side. */
  const seen: Array<string> = []
  let current: Tick = program.ticks[0]!
  const live = (): Array<number> => ids.map((_, unit) => unit).filter((unit) => !dead.has(unit))

  const Seed = Game.System("Twin/Seed", {
    commands: Command.allow(Command.spawns(Hp, Armor, Note, Pos, Poison, Venom, Rage, Elite, Config))
  }, ({ commands }) => {
    commands.spawn(Game.Command.spawn([Config, 1]))
    for (let unit = 0; unit < program.units; unit++) ids.push(commands.spawn(draft(unit)))
  })

  // Spawns and despawns between two runs of `Apply`: rows move, and a later match holds other rows.
  const Shuffle = Game.System("Twin/Shuffle", {
    queries: { all: All },
    commands: Command.allow(Command.spawns(Hp, Armor, Note, Pos, Poison, Venom, Rage, Elite), Command.despawns(Hp))
  }, ({ queries, commands }) => {
    const alive = live()
    for (const pick of current.despawn) {
      if (alive.length <= 2) break
      const unit = alive[pick % alive.length]!
      if (dead.has(unit)) continue
      const found = queries.all.get(ids[unit]!)
      if (!found.ok) continue
      commands.despawn(found.value)
      dead.add(unit)
    }
    for (let spawned = 0; spawned < current.spawn; spawned++) ids.push(commands.spawn(draft(ids.length)))
  })

  const dose = (name: string, doses: () => ReadonlyArray<{ readonly pick: number; readonly venom: boolean }>) =>
    Game.System(name, { queries: { doses: Doses } }, ({ queries }) => {
      const alive = live()
      for (const { pick, venom } of doses()) {
        const found = queries.doses.get(ids[alive[pick % alive.length]!]!)
        if (!found.ok) continue
        if (venom) queries.doses.update(found.value, "venom", (amount) => amount + 1)
        else queries.doses.update(found.value, "poison", (amount) => amount + 1)
      }
    })

  /** The steps both sides make the same way: through the unfiltered query, or with no column of a batch held. */
  const shared = (queries: SharedQueries, matched: ReadonlyArray<number>, matchedCount: number) => {
    const { all } = queries
    const readOf = (unit: number, field: Field): number | "gone" => {
      const found = all.get(ids[unit]!)
      if (!found.ok) return "gone"
      switch (field) {
        case "hp": return all.read(found.value, "hp")
        case "armor": return all.read(found.value, "armor")
        case "note": return all.read(found.value, "note").hits
        case "x": return all.read(found.value, "pos").x
        case "y": return all.read(found.value, "pos").y
      }
    }
    const writeTo = (unit: number, field: Field, value: number): void => {
      const found = all.get(ids[unit]!)
      if (!found.ok) return
      switch (field) {
        case "hp":
          all.write(found.value, "hp", value)
          break
        case "armor":
          all.write(found.value, "armor", value)
          break
        case "note":
          all.write(found.value, "note", { hits: value })
          break
        case "x":
          all.update(found.value, "pos", (pos) => ({ x: value, y: pos.y }))
          break
        case "y":
          all.update(found.value, "pos", (pos) => ({ x: pos.x, y: value }))
          break
      }
    }
    const raise = (unit: number, field: Field, by: number): void => {
      const found = all.get(ids[unit]!)
      if (!found.ok) return
      switch (field) {
        case "hp":
          all.update(found.value, "hp", (hp) => hp + by)
          break
        case "armor":
          all.update(found.value, "armor", (armor) => armor + by)
          break
        case "note":
          all.update(found.value, "note", (note) => ({ hits: note.hits + by }))
          break
        case "x":
          all.update(found.value, "pos", (pos) => ({ x: pos.x + by, y: pos.y }))
          break
        case "y":
          all.update(found.value, "pos", (pos) => ({ x: pos.x, y: pos.y + by }))
          break
      }
    }
    /** Every unit's value of `field`, read from the unfiltered query's batches, made for this step. */
    const eachOther = (field: Field, write?: { readonly unit: number; readonly value: number }): string => {
      const out: Array<string> = []
      for (const batch of all.each()) {
        for (let row = 0; row < batch.count; row++) {
          const unit = ids.indexOf(batch.entities[row]!)
          if (write !== undefined && write.unit === unit) {
            switch (field) {
              case "hp":
                batch.hp[row] = write.value
                break
              case "armor":
                batch.armor[row] = write.value
                break
              case "note":
                batch.note[row] = { hits: write.value }
                break
              case "x":
                batch.pos.x[row] = write.value
                break
              case "y":
                batch.pos.y[row] = write.value
                break
            }
          }
          out.push(`${unit}:${numberOf({ hp: batch.hp[row]!, armor: batch.armor[row]!, note: batch.note[row]!, pos: { x: batch.pos.x[row]!, y: batch.pos.y[row]! } }, field)}`)
        }
      }
      return out.sort().join(" ")
    }
    const others = live().filter((unit) => !matched.includes(unit))
    const everyone = ids.map((_, unit) => unit)
    return (step: Step): string | undefined => {
      switch (step.op) {
        case "write":
          writeTo(everyone[step.pick % everyone.length]!, step.field, step.value)
          return undefined
        case "update":
          raise(everyone[step.pick % everyone.length]!, step.field, step.value)
          return undefined
        case "read":
          return String(readOf(everyone[step.pick % everyone.length]!, step.field))
        case "direct write":
          // Limit: a column of an unfiltered query's batch and a staged column of the same component, both in
          // use, do not see each other's writes until the next query call. So the batch of the unfiltered query
          // is made for this step alone, and writes only a unit the staged batches do not hold.
          if (others.length === 0) return undefined
          return eachOther(step.field, { unit: others[step.pick % others.length]!, value: step.value })
        case "each on another query":
          return eachOther(step.field)
        case "read slot": {
          // A write through the unfiltered query to the component the staged query reads, and the value back.
          const found = all.get(ids[everyone[step.pick % everyone.length]!]!)
          if (!found.ok) return "gone"
          all.write(found.value, "rage", step.value)
          return String(all.read(found.value, "rage"))
        }
        case "get":
          return String(all.get(ids[everyone[step.pick % everyone.length]!]!).ok)
        case "count":
          return `${matchedCount} of ${all.count()}`
        case "single":
          return String(queries.configs.single().ok)
        default:
          return undefined
      }
    }
  }

  const observe = (tick: number, at: number, step: Step, read: string | undefined): void => {
    if (read !== undefined) seen.push(`tick ${tick}, step ${at} (${step.op}${"field" in step ? ` ${step.field}` : ""}): ${read}`)
  }
  let tickIndex = 0

  const Apply = staged
    ? Game.System("Twin/Apply", {
      queries: { staged: stagedQueries[program.filter], all: All, configs: Configs }
    }, ({ queries }) => {
      /** One `each()` call on the staged query: every write column is taken out once and kept for the run. */
      const call = () => {
        const held = queries.staged.each().map((batch) => ({
          batch,
          count: batch.count,
          entities: batch.entities,
          hp: batch.hp,
          armor: batch.armor,
          note: batch.note,
          x: batch.pos.x,
          y: batch.pos.y
        }))
        const where = new Map<number, { readonly from: typeof held[number]; readonly row: number }>()
        for (const from of held) {
          for (let row = 0; row < from.count; row++) {
            const unit = ids.indexOf(from.entities[row]!)
            // The twin has no such line: an entity in two rows, or rows out of id order, fails the comparison.
            if (where.has(unit) || (row > 0 && from.entities[row]! <= from.entities[row - 1]!)) seen.push(`tick ${tickIndex}: unit ${unit} is not one row, in id order`)
            where.set(unit, { from, row })
          }
        }
        return where
      }
      // The columns of every call are kept, and a step writes or reads through those of any of them. One query's
      // calls in a run hand out the same write columns (see `each` in queries.ts), so an assignment through an
      // older call's column and one through a newer call's land in the order they were made, as the twin's writes
      // do. A write column kept from before a later call is not copied again until it is taken again, and still
      // reads what the twin reads: every write the programs make to a cell it holds goes through it or through a
      // query method, which tells it.
      // Limit: that holds for one query. Two staged copies of one cell from two queries, both assigned, are
      // written in the order the copies were made, so the programs assign a cell through this query only.
      const calls = [call()]
      const matched = [...calls[0]!.keys()].sort((a, b) => a - b)
      const run = shared(queries, matched, queries.staged.count())
      current.steps.forEach((step, at) => {
        switch (step.op) {
          case "held write":
          case "batch write": {
            if (matched.length === 0) return
            const { from, row } = calls[step.call % calls.length]!.get(matched[step.pick % matched.length]!)!
            if (step.op === "held write") {
              if (step.field === "note") from.note[row] = { hits: step.value }
              else from[step.field][row] = step.value
            } else if (step.field === "note") from.batch.note[row] = { hits: step.value }
            else if (step.field === "x" || step.field === "y") from.batch.pos[step.field][row] = step.value
            else from.batch[step.field][row] = step.value
            return
          }
          case "held read": {
            if (matched.length === 0) return
            const { from, row } = calls[step.call % calls.length]!.get(matched[step.pick % matched.length]!)!
            observe(tickIndex, at, step, String(step.field === "note" ? from.note[row]!.hits : from[step.field][row]))
            return
          }
          case "each, nothing taken":
            // The batches are left as they come: the columns kept from the calls before go on being used.
            queries.staged.each()
            return
          case "take again": {
            if (matched.length === 0) return
            const { from, row } = calls[step.call % calls.length]!.get(matched[step.pick % matched.length]!)!
            // One slot's column, from the batch of an earlier call, after any number of calls since.
            const { batch } = from
            const column = step.field === "x" || step.field === "y" ? batch.pos[step.field] : batch[step.field]
            // The twin has no such line: a write column is one array for the run.
            if (column !== from[step.field]) seen.push(`tick ${tickIndex}, step ${at}: the batch gave another ${step.field} column`)
            observe(tickIndex, at, step, String(step.field === "note" ? batch.note[row]!.hits : (column as { readonly [row: number]: number })[row]))
            return
          }
          case "read slot": {
            if (matched.length === 0) return
            const unit = matched[step.pick % matched.length]!
            run({ ...step, pick: unit })
            // Limit: a read column taken before the write does not follow it. The batch of a call made after
            // the write gives a column that does.
            let read = "gone"
            for (const batch of queries.staged.each()) {
              const { rage } = batch
              for (let row = 0; row < batch.count; row++) if (ids.indexOf(batch.entities[row]!) === unit) read = String(rage[row])
            }
            observe(tickIndex, at, step, read)
            return
          }
          case "each on the same query": {
            // A run matches the same units at every call: the twin reads the units of its one call.
            const where = call()
            calls.push(where)
            const out: Array<string> = []
            for (const [unit, { from, row }] of where) {
              const values = { hp: from.hp[row]!, armor: from.armor[row]!, note: from.note[row]!, pos: { x: from.x[row]!, y: from.y[row]! } }
              out.push(`${unit}:${numberOf(values, step.field)}`)
            }
            observe(tickIndex, at, step, out.sort().join(" "))
            return
          }
          case "rows":
            observe(tickIndex, at, step, queries.all.rows().map((row) => `${ids.indexOf(row.id)}:${numberOf(row.values, step.field)}`).sort().join(" "))
            return
          default:
            observe(tickIndex, at, step, run(step))
        }
      })
      return current.fails ? Result.failure("boom" as const) : undefined
    })
    : Game.System("Twin/Apply", {
      queries: { matched: matchedQueries[program.filter], all: All, configs: Configs }
    }, ({ queries }) => {
      const matched: Array<number> = []
      for (const batch of queries.matched.each()) {
        for (let row = 0; row < batch.count; row++) matched.push(ids.indexOf(batch.entities[row]!))
      }
      matched.sort((a, b) => a - b)
      const run = shared(queries, matched, queries.matched.count())
      current.steps.forEach((step, at) => {
        switch (step.op) {
          case "held write":
          case "batch write":
            if (matched.length === 0) return
            run({ op: "write", pick: matched[step.pick % matched.length]!, field: step.field, value: step.value })
            return
          case "held read":
            if (matched.length === 0) return
            observe(tickIndex, at, step, run({ op: "read", pick: matched[step.pick % matched.length]!, field: step.field }))
            return
          case "each, nothing taken":
            return
          case "take again":
            if (matched.length === 0) return
            observe(tickIndex, at, step, run({ op: "read", pick: matched[step.pick % matched.length]!, field: step.field }))
            return
          case "read slot":
            if (matched.length === 0) return
            observe(tickIndex, at, step, run({ ...step, pick: matched[step.pick % matched.length]! }))
            return
          case "each on the same query": {
            const out: Array<string> = []
            for (const unit of matched) out.push(`${unit}:${run({ op: "read", pick: unit, field: step.field })}`)
            observe(tickIndex, at, step, out.sort().join(" "))
            return
          }
          case "rows":
            observe(tickIndex, at, step, queries.all.rows().map((row) => `${ids.indexOf(row.id)}:${numberOf(row.values, step.field)}`).sort().join(" "))
            return
          default:
            observe(tickIndex, at, step, run(step))
        }
      })
      return current.fails ? Result.failure("boom" as const) : undefined
    })

  // What a later system sees as changed, per component.
  const watch = (name: string, descriptor: typeof Hp | typeof Armor | typeof Note | typeof Pos) =>
    Game.System(`Twin/Watch${name}`, {
      queries: { changed: Game.Query({ selection: { poison: Game.Query.read(Poison) }, filters: [Game.Query.changed(descriptor)] }) }
    }, ({ queries }) => {
      const units: Array<number> = []
      for (const batch of queries.changed.each()) {
        for (let row = 0; row < batch.count; row++) units.push(ids.indexOf(batch.entities[row]!))
      }
      seen.push(`tick ${tickIndex}, changed ${name}: ${units.sort((a, b) => a - b).join()}`)
    })

  const Read = Game.Inspector("Twin/Read", { queries: { all: AllRead } }, ({ queries }) =>
    queries.all.rows().map((row) => `${ids.indexOf(row.id)}: ${JSON.stringify(row.values)}`))

  const frame = Game.Schedule(
    Shuffle,
    Game.Schedule.applyDeferred(),
    dose("Twin/Dose", () => current.doses),
    dose("Twin/DoseAgain", () => current.again.map((pick) => current.doses[pick % current.doses.length]!)),
    Apply,
    watch("Hp", Hp),
    watch("Armor", Armor),
    watch("Note", Note),
    watch("Pos", Pos)
  )

  runtime.tick(Game.Schedule(Seed, Game.Schedule.applyDeferred()))
  program.ticks.forEach((tick, index) => {
    current = tick
    tickIndex = index
    const result = runtime.tick(frame)
    const sum = Snapshot.checksum(runtime)
    seen.push(`tick ${index}: ${result.ok ? "ok" : JSON.stringify(result.error)}, checksum ${sum.ok ? sum.value : "failed"}`)
    for (const line of Inspector.run(runtime, Read)) seen.push(`tick ${index}, world: ${line}`)
  })
  return seen
}

const SEEDS = 300

describe.each(runtimes)("random programs on staged batches and on a twin without them (%s runtime)", (runtimeKind) => {
  it(`reads, writes and reports the same on both, for ${SEEDS} seeds`, () => {
    let stagedRows = 0
    for (let seed = 1; seed <= SEEDS; seed++) {
      const program = programOf(seed)
      const staged = runSide(runtimeKind, program, true)
      const twin = runSide(runtimeKind, program, false)
      const at = staged.findIndex((line, index) => line !== twin[index])
      if (at >= 0 || staged.length !== twin.length) {
        throw new Error(
          `seed ${seed} (${program.filter}, ${program.units} units): the staged side and the twin differ\n`
          + `  staged: ${staged[at] ?? "(nothing)"}\n  twin:   ${twin[at] ?? "(nothing)"}`
        )
      }
      stagedRows += staged.filter((line) => line.includes("(held read")).length
    }
    // The programs did read through held columns: the comparison above was not empty.
    expect(stagedRows).toBeGreaterThan(SEEDS)
    // About 1.5 s alone: the default 5 s was passed when the machine was busy with another build.
  }, 60_000)
})
