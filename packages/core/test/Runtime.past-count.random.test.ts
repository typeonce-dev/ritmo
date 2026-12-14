/**
 * Random programs against the `write-past-count` lint.
 *
 * Each seed is a small game played for a few ticks on a debug runtime:
 * systems write random rows of every kind of column through direct batches,
 * staged batches and batches of a relation query; a system queues spawns,
 * despawns, inserts and removes that an `applyDeferred()` marker applies in
 * the middle of the schedule; a system fails on some ticks after writing;
 * and between ticks the world is checkpointed, rewound, saved and restored.
 * Every write is to a row below its batch's `count`, so the lint must stay
 * silent, whatever the seed.
 *
 * The same seed is then played again with one assignment added: a row at or
 * past `count`, in one column of one batch of one system on one tick. The
 * lint must then name that system, column, row and batch, once, and nothing
 * else, unless the write is one the lint is documented not to see (the
 * `Float64Array` has no such row and drops it) or its run failed.
 *
 * The seeds are fixed, so a failure names the seed to run again.
 * `RITMO_SOAK=5000 pnpm vitest run <this file>` plays that many.
 */
import { describe, expect, it } from "vitest"
import { z } from "zod"
import { Checkpoint, Debug, Descriptor, HostClock, Result, Schema, Snapshot } from "@typeonce/ritmo"
import { worldOf } from "./saved.ts"

const Hp = Descriptor.ConstructedComponent(z.number())("Rand/Hp")
const Note = Descriptor.ConstructedComponent(z.object({ hits: z.number() }))("Rand/Note")
const Pos = Descriptor.ConstructedComponent({ x: z.number(), y: z.number() })("Rand/Pos")
const Label = Descriptor.ConstructedComponent({ name: z.string(), level: z.number() })("Rand/Label")
const Shield = Descriptor.ConstructedComponent(z.number())("Rand/Shield")
const Poison = Descriptor.ConstructedComponent(z.number())("Rand/Poison")
const { relation: Owner } = Descriptor.Relation("Rand/Owner", "Rand/Owned")

const Root = Schema.defineRoot("Rand")
const Game = Schema.bind(Schema.fragment({ components: { Hp, Note, Pos, Label, Shield, Poison }, relations: { Owner } }), Root)

const written = { hp: Game.Query.write(Hp), note: Game.Query.write(Note), pos: Game.Query.write(Pos), label: Game.Query.write(Label) }
const Units = Game.Query({ selection: written })
const Poisoned = Game.Query({ selection: written, filters: [Game.Query.changed(Poison)] })
const Owned = Game.Query({ selection: { ...written, owner: Game.Query.readRelation(Owner) } })
const Doses = Game.Query({ selection: { poison: Game.Query.write(Poison) } })
const Shielded = Game.Query({ selection: { shield: Game.Query.read(Shield), hp: Game.Query.read(Hp) } })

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
type Random = ReturnType<typeof randomOf>

const columns = ["hp", "note", "pos.y", "label.name", "label.level"] as const
type ColumnName = typeof columns[number]
/** How the lint names each column. */
const lintName: Record<ColumnName, string> = {
  hp: "Rand/Hp",
  note: "Rand/Note",
  "pos.y": "Rand/Pos.y",
  "label.name": "Rand/Label.name",
  "label.level": "Rand/Label.level"
}

const writers = ["Rand/Direct", "Rand/Staged", "Rand/Owned", "Rand/DirectAfter", "Rand/StagedAfter", "Rand/Fails"] as const
type Writer = typeof writers[number]

/** The one assignment past `count` a program adds. */
interface Stray {
  readonly tick: number
  readonly system: Writer
  /** Which of the system's batches, modulo how many it gets. */
  readonly batch: number
  readonly column: ColumnName
  /** Rows past `count`: 0 is the off-by-one. */
  readonly offset: number
}

/** What the stray assignment did when it ran. */
interface Strayed {
  readonly system: Writer
  readonly column: ColumnName
  readonly index: number
  readonly rows: number
  /** Whether the storage has that row: a `Float64Array` drops an index at or past its length. */
  readonly stored: boolean
  /** Whether the run that made it then failed, and was rolled back. */
  readonly failed: boolean
}

interface Batch {
  readonly count: number
  readonly hp: { [row: number]: number }
  readonly note: { [row: number]: { readonly hits: number } }
  readonly pos: { readonly x: { [row: number]: number }; readonly y: { [row: number]: number } }
  readonly label: { readonly name: { [row: number]: string }; readonly level: { [row: number]: number } }
}

const lengthOf = (column: unknown): number => (column as { readonly length: number }).length

const TICKS = 7

/** Plays the program of `seed`, with `stray` added when given. */
const play = (seed: number, stray: Stray | undefined) => {
  const program = randomOf(seed)
  /** What the systems of the running tick draw from: the same draws with and without the stray. */
  let random: Random = randomOf(0)
  let tick = 0
  let fails = false
  const strayed: Array<Strayed> = []
  let rowsWritten = 0
  let stagedBatches = 0

  const write = (system: Writer, batches: ReadonlyArray<Batch>): void => {
    let at = 0
    for (const { count, hp, note, pos, label } of batches) {
      const x = pos.x
      const y = pos.y
      const name = label.name
      const level = label.level
      if (lengthOf(hp) === count && count < 16) stagedBatches += 1
      // Some runs write every row, the last one included; others a few.
      const odds = random.chance(0.3) ? 1 : 0.4
      for (let i = 0; i < count; i++) {
        if (random.chance(odds)) hp[i] = hp[i]! + 1
        if (random.chance(odds)) note[i] = { hits: random.below(9) }
        if (random.chance(odds)) x[i] = random.below(100)
        if (random.chance(odds)) y[i] = y[i]! - 1
        if (random.chance(odds)) name[i] = `n${random.below(9)}`
        if (random.chance(odds)) level[i] = random.below(5)
        rowsWritten += 1
      }
      // Once: a system that reads two queries in a run is handed two sets of batches.
      if (stray !== undefined && strayed.length === 0 && stray.tick === tick && stray.system === system && stray.batch % batches.length === at) {
        const index = count + stray.offset
        const column = stray.column
        if (column === "note") note[index] = { hits: -1 }
        else if (column === "label.name") name[index] = "stray"
        else {
          const numbers = column === "hp" ? hp : column === "pos.y" ? y : level
          numbers[index] = numbers[index] === 4242 ? 2424 : 4242
        }
        const storage = column === "note" ? note : column === "label.name" ? name : column === "hp" ? hp : column === "pos.y" ? y : level
        strayed.push({ system, column, index, rows: count, stored: Array.isArray(storage) || index < lengthOf(storage), failed: system === "Rand/Fails" && fails })
      }
      at += 1
    }
  }

  const writer = <const Name extends Writer>(name: Name, query: "units" | "poisoned" | "owned") =>
    Game.System(name, { queries: { units: Units, poisoned: Poisoned, owned: Owned } }, ({ queries }) => {
      write(name, query === "units" ? queries.units.each() : query === "poisoned" ? queries.poisoned.each() : queries.owned.each())
      // Now and then a second query in the same run, over the same columns.
      if (random.chance(0.2)) write(name, queries.units.each())
    })
  const dose = <const Name extends string>(name: Name) => Game.System(name, { queries: { doses: Doses } }, ({ queries }) => {
    const odds = random.chance(0.15) ? 1 : 0.3
    for (const { count, poison } of queries.doses.each()) {
      for (let i = 0; i < count; i++) if (random.chance(odds)) poison[i] = poison[i]! + 1
    }
  })

  const draft = (n: number) => Game.Command.spawn(
    [Hp, n],
    [Note, { hits: n }],
    [Pos, { x: n, y: 0 - n }],
    [Label, { name: `unit ${n}`, level: n }],
    [Poison, 0]
  )
  let spawned = 0
  const Structure = Game.System("Rand/Structure", {
    queries: { units: Units, shielded: Shielded },
    commands: Game.System.commands(
      Game.System.spawns(Hp, Note, Pos, Label, Shield, Poison),
      Game.System.despawns(Hp),
      Game.System.inserts(Shield),
      Game.System.removes(Shield),
      Game.System.relates(Owner)
    )
  }, ({ queries, commands }) => {
    const everything = random.chance(0.06)
    const none = random.chance(0.3)
    for (const { count, entities } of queries.units.each()) {
      for (let i = 0; i < count; i++) {
        if (everything) commands.despawn(entities[i]!)
        else if (none) continue
        // The last row and a middle row both go, by chance.
        else if (random.chance(0.12) || (i === count - 1 && random.chance(0.3))) commands.despawn(entities[i]!)
        else if (random.chance(0.15)) commands.insert(entities[i]!, [Shield, 1])
      }
    }
    if (!none) {
      for (const { count, entities } of queries.shielded.each()) {
        for (let i = 0; i < count; i++) if (random.chance(0.4)) commands.remove(entities[i]!, Shield)
      }
    }
    // A few spawns, or enough to fill a chunk's first storage and grow it.
    const spawns = random.chance(0.1) ? 20 + random.below(30) : random.below(4)
    const owner = random.chance(0.5) ? commands.spawn(Game.Command.spawn([Shield, 0])) : undefined
    for (let n = 0; n < spawns; n++) {
      spawned += 1
      commands.spawn(owner !== undefined && random.chance(0.5) ? Game.Command.relate(draft(spawned), Owner, owner) : draft(spawned))
    }
  })
  const Fails = Game.System("Rand/Fails", { queries: { units: Units, poisoned: Poisoned } }, ({ queries }) => {
    write("Rand/Fails", random.chance(0.5) ? queries.units.each() : queries.poisoned.each())
    return fails ? Result.failure("no") : undefined
  })

  const schedule = Game.Schedule(
    writer("Rand/Direct", "units"),
    dose("Rand/Dose"),
    writer("Rand/Staged", "poisoned"),
    writer("Rand/Owned", "owned"),
    Structure,
    Game.Schedule.applyDeferred(),
    writer("Rand/DirectAfter", "units"),
    dose("Rand/DoseAfter"),
    writer("Rand/StagedAfter", "poisoned"),
    Fails
  )

  const made = Game.Runtime.make({ services: Game.Runtime.services(), debug: Debug.enable({ hostClock: HostClock.test() }) })
  if (!made.ok) throw new Error("the runtime was not made")
  const runtime = made.value
  const checkpoints = Checkpoint.make(runtime, { window: 3 })
  let mark: ReturnType<typeof checkpoints.take> | undefined
  let saved: unknown

  for (tick = 0; tick < TICKS; tick++) {
    random = randomOf(seed * 7919 + tick)
    fails = program.chance(0.25)
    if (program.chance(0.2)) mark = checkpoints.take(schedule)
    if (program.chance(0.2)) saved = worldOf(Snapshot.save(runtime) as Result.Result<unknown, unknown>)
    expect(runtime.tick(schedule).ok, `seed ${seed}, tick ${tick}`).toBe(!fails)
    // Either can be refused (a mark the runtime no longer holds): the program goes on from where it is.
    if (mark !== undefined && program.chance(0.2)) {
      checkpoints.rewind(mark)
      mark = undefined
    }
    if (saved !== undefined && program.chance(0.15)) expect(Snapshot.restore(runtime, saved as never).ok, `seed ${seed}, restore`).toBe(true)
  }
  const lints = runtime.debug.describe().lints.filter((lint) => lint.code === "write-past-count")
  return { lints, strayed: strayed[0], rowsWritten, stagedBatches }
}

const SEEDS = Number(process.env["RITMO_SOAK"] ?? 300)

describe("random programs and the write-past-count lint", () => {
  it(`never reports a program that writes inside its rows, for ${SEEDS} seeds`, () => {
    let rows = 0
    let staged = 0
    for (let seed = 1; seed <= SEEDS; seed++) {
      const { lints, rowsWritten, stagedBatches } = play(seed, undefined)
      expect(lints.map((lint) => lint.message), `seed ${seed}`).toEqual([])
      rows += rowsWritten
      staged += stagedBatches
    }
    // The programs did write, and through copies too.
    expect(rows).toBeGreaterThan(SEEDS * 50)
    expect(staged).toBeGreaterThan(SEEDS)
  }, 120_000)

  it(`reports one stray assignment exactly, and nothing else, for ${SEEDS} seeds`, () => {
    let reported = 0
    let dropped = 0
    let unreached = 0
    for (let seed = 1; seed <= SEEDS; seed++) {
      const pick = randomOf(seed + 1_000_003)
      const stray: Stray = {
        tick: pick.below(TICKS),
        system: writers[pick.below(writers.length)]!,
        batch: pick.below(8),
        column: columns[pick.below(columns.length)]!,
        offset: pick.chance(0.6) ? 0 : pick.below(5)
      }
      const { lints, strayed } = play(seed, stray)
      const messages = lints.map((lint) => `${lint.subject}: ${lint.message}`)
      const where = `seed ${seed}: ${JSON.stringify(stray)}`
      if (strayed === undefined) {
        // The system had no batch on that tick.
        unreached += 1
        expect(messages, where).toEqual([])
      } else if (strayed.failed || !strayed.stored) {
        // The run was rolled back, or the number column has no such row.
        dropped += 1
        expect(messages, where).toEqual([])
      } else {
        reported += 1
        const rows = strayed.rows === 1 ? "1 row" : `${strayed.rows} rows`
        expect(messages, where).toHaveLength(1)
        expect(messages[0], where).toContain(
          `${strayed.system}: ${strayed.system} assigned row ${strayed.index} of a ${lintName[strayed.column]} column in a batch of ${rows} (first in frame `
        )
        expect(messages[0], where).toContain(", in one run): ")
      }
    }
    // Most strays are seen; some are dropped by a typed array or a failed run; a few find no batch.
    expect(reported).toBeGreaterThan(SEEDS / 2)
    expect(dropped).toBeGreaterThan(0)
    expect(reported + dropped + unreached).toBe(SEEDS)
  }, 120_000)
})
