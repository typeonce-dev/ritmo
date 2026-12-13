/**
 * Storage keeps every value exactly: what a system writes is what every
 * read, snapshot, restore, and rewind gives back, compared with `Object.is`
 * (so `-0` is not `0`, and `NaN` is `NaN`).
 *
 * A numeric column is a `Float64Array`, which turns a string into `NaN`,
 * `undefined` into `NaN`, `null` and `false` into `0`, and `"12"` into `12`.
 * So a column is numeric only for a component whose type is a number alone,
 * and the tests here pin both halves: which columns are numeric, and that no
 * path changes a value in either kind of column.
 *
 * Soak the random part without editing this file:
 *   RITMO_FUZZ_SEEDS=2000 pnpm exec vitest run packages/core/test/Runtime.stored-values.test.ts
 */
import { describe, expect, it } from "vitest"
import { Descriptor, HostClock, Schema } from "@typeonce/ritmo"
import type { StandardSchema } from "@typeonce/ritmo/Descriptor"
import { isProvenNumericCodec } from "@typeonce/ritmo/internal/schema"
import { type } from "arktype"
import { Schema as S } from "effect"
import * as v from "valibot"
import { z } from "zod"
import { number as finite, primitiveOf, string, struct } from "./codecs.ts"
import { effectCodec } from "./libraries.ts"
import { worldOf } from "./saved.ts"

// Every number, `NaN`, the infinities, and `-0` included: a schema is free to allow them.
const anyNumber = primitiveOf("a number", (raw): raw is number => typeof raw === "number")
// The schema of the report: an integer, or a name of two characters or more.
const idOrName = primitiveOf("an integer or a name", (raw): raw is number | string =>
  Number.isSafeInteger(raw) || (typeof raw === "string" && raw.length >= 2))
// Takes a number and decodes it to a string: the saved form is the number.
const decodeTicket: StandardSchema<number, string> = {
  "~standard": {
    version: 1,
    vendor: "ritmo-test",
    validate: (raw) => typeof raw === "number" ? { value: `#${raw}` } : { issues: [{ message: "Expected a number" }] }
  }
}
const encodeTicket: StandardSchema<string, number> = {
  "~standard": {
    version: 1,
    vendor: "ritmo-test",
    validate: (value) => typeof value === "string" && value.startsWith("#")
      ? { value: Number(value.slice(1)) }
      : { issues: [{ message: "Expected a ticket" }] }
  }
}
const ticket = { "~standard": decodeTicket["~standard"], "~encode": encodeTicket }

type LooseValue = number | string | bigint | boolean | null | undefined | { readonly hp: number | undefined }

const Num = Descriptor.ConstructedComponent(anyNumber)("Stored/Num")
const Vec = Descriptor.ConstructedComponent({ x: anyNumber, y: anyNumber, label: string })("Stored/Vec")
// A number or a string in one component: one object schema, as the compile error says.
const Wrapped = Descriptor.ConstructedComponent(struct({ value: idOrName }))("Stored/Wrapped")
const Text = Descriptor.ConstructedComponent(string)("Stored/Text")
const Ticket = Descriptor.ConstructedComponent(ticket)("Stored/Ticket")
const Speed = Descriptor.TransientComponent(0)("Stored/Speed")
const Drift = Descriptor.TransientComponent({ x: 0, label: "" })("Stored/Drift")
const Loose = Descriptor.TransientComponent<LooseValue>()("Stored/Loose")

const Root = Schema.defineRoot("Stored")
const Game = Schema.bind(Schema.fragment({ components: { Num, Vec, Wrapped, Text, Ticket, Speed, Drift, Loose } }), Root)

// --- What a kind of component is driven with -------------------------------------------------

type Rng = { readonly next: () => number; readonly below: (count: number) => number }

const random = (seed: number): Rng => {
  let state = seed >>> 0
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return { next, below: (count: number) => Math.floor(next() * count) }
}

// The numbers a Float64Array could get wrong if anything rounded, compared, or converted them.
const numbers: ReadonlyArray<number> = [
  0, -0, 1, -1, 0.1, -1.5, NaN, Infinity, -Infinity,
  2 ** 31, 2 ** 32 + 1, 2 ** 53, 2 ** 53 + 2, -(2 ** 53) - 2, Number.MAX_SAFE_INTEGER, Number.MAX_VALUE, Number.MIN_VALUE, 5e-324, 1e21
]
const strings: ReadonlyArray<string> = ["", "ab", "12", "0", "NaN", "-0", "null", "none"]
const integers: ReadonlyArray<number> = [0, 1, -1, 7, 2 ** 31, Number.MAX_SAFE_INTEGER, Number.MIN_SAFE_INTEGER]

const pick = <T>(rng: Rng, from: ReadonlyArray<T>): T => from[rng.below(from.length)]!
const numberOf = (rng: Rng): number => rng.below(3) === 0 ? (rng.next() - 0.5) * 2 ** (rng.below(120) - 60) : pick(rng, numbers)

interface Kind {
  readonly name: string
  readonly descriptor: Descriptor.Descriptor.Any
  readonly slot: string
  /** Field names of a struct component, whose batch slot is one column per field. */
  readonly fields: ReadonlyArray<string> | undefined
  readonly constructed: boolean
  /** The saved form of a value, for the raw paths. */
  readonly raw: (value: unknown) => unknown
  /** Every value worth one row of the matrix. */
  readonly values: ReadonlyArray<unknown>
  readonly value: (rng: Rng) => unknown
  /** Which batch columns must be a `Float64Array`: `true` for a scalar, or the numeric fields. */
  readonly numeric: boolean | ReadonlyArray<string>
}

const same = (value: unknown): unknown => value
const kinds: ReadonlyArray<Kind> = [
  { name: "a number schema", descriptor: Num, slot: "num", fields: undefined, constructed: true, raw: same, numeric: true,
    values: numbers, value: numberOf },
  { name: "field schemas", descriptor: Vec, slot: "vec", fields: ["x", "y", "label"], constructed: true, raw: same, numeric: ["x", "y"],
    values: [{ x: -0, y: 0, label: "" }, { x: NaN, y: 2 ** 53 + 2, label: "12" }, { x: 5e-324, y: -Infinity, label: "ab" }, { x: 0, y: -0, label: "0" }],
    value: (rng) => ({ x: numberOf(rng), y: numberOf(rng), label: pick(rng, strings) }) },
  { name: "a number or a string in an object schema", descriptor: Wrapped, slot: "wrapped", fields: undefined, constructed: true, raw: same, numeric: false,
    values: [{ value: 1 }, { value: "ab" }, { value: "12" }, { value: -0 }, { value: "NaN" }],
    value: (rng) => ({ value: rng.below(2) === 0 ? pick(rng, integers) : pick(rng, strings.filter((text) => text.length >= 2)) }) },
  { name: "a string schema", descriptor: Text, slot: "text", fields: undefined, constructed: true, raw: same, numeric: false,
    values: strings, value: (rng) => pick(rng, strings) },
  { name: "a schema that decodes a number to a string", descriptor: Ticket, slot: "ticket", fields: undefined, constructed: true, numeric: false,
    raw: (value) => Number((value as string).slice(1)),
    values: ["#5", "#0", "#-1", "#9007199254740992"], value: (rng) => `#${pick(rng, integers)}` },
  { name: "a transient number", descriptor: Speed, slot: "speed", fields: undefined, constructed: false, raw: same, numeric: true,
    values: numbers, value: numberOf },
  { name: "transient field defaults", descriptor: Drift, slot: "drift", fields: ["x", "label"], constructed: false, raw: same, numeric: ["x"],
    values: [{ x: -0, label: "" }, { x: NaN, label: "12" }, { x: 2 ** 53 + 2, label: "ab" }, { x: 0, label: "0" }],
    value: (rng) => ({ x: numberOf(rng), label: pick(rng, strings) }) },
  { name: "a transient value of any kind", descriptor: Loose, slot: "loose", fields: undefined, constructed: false, raw: same, numeric: false,
    values: [...numbers, ...strings, 2n, true, false, null, undefined, { hp: 3 }, { hp: undefined }],
    value: (rng) => {
      const roll = rng.below(8)
      return roll === 0 ? pick(rng, strings) : roll === 1 ? undefined : roll === 2 ? null : roll === 3 ? BigInt(rng.below(9))
        : roll === 4 ? rng.below(2) === 0 : roll === 5 ? { hp: rng.below(2) === 0 ? undefined : numberOf(rng) } : numberOf(rng)
    } }
]

/** Equal with `Object.is` at every leaf, and with the same keys: `{ hp: undefined }` is not `{}`. */
const identical = (left: unknown, right: unknown): boolean => {
  if (Object.is(left, right)) return true
  if (typeof left !== "object" || typeof right !== "object" || left === null || right === null) return false
  const keys = Object.keys(left)
  return keys.length === Object.keys(right).length
    && keys.every((key) => key in right && identical((left as Record<string, unknown>)[key], (right as Record<string, unknown>)[key]))
}

const print = (value: unknown): string =>
  typeof value === "bigint" ? `${value}n`
    : Object.is(value, -0) ? "-0"
    : typeof value === "string" ? JSON.stringify(value)
    : typeof value === "object" && value !== null ? `{ ${Object.entries(value).map(([key, field]) => `${key}: ${print(field)}`).join(", ")} }`
    : String(value)

/** What change tracking calls a change: a value to stage a write behind `Game.Query.changed`. */
const changes = (before: unknown, after: unknown): boolean => {
  if (typeof before === "object" && before !== null && typeof after === "object" && after !== null) {
    return Object.keys(after).some((key) => changes((before as Record<string, unknown>)[key], (after as Record<string, unknown>)[key]))
  }
  return before !== after && (before === before || after === after)
}

// --- One game for every kind: the paths are picked by a plan, so release and debug run the same systems ---

const paths = ["spawn", "entryRaw", "insert", "write", "update", "setRaw", "updateRaw", "each", "staged each"] as const
type Path = typeof paths[number]
const pathsOf = (kind: Kind): ReadonlyArray<Path> =>
  kind.constructed ? paths : paths.filter((path) => path !== "entryRaw" && path !== "setRaw" && path !== "updateRaw")

interface Plan {
  readonly kind: Kind
  readonly path: Path
  readonly id: number
  readonly value: unknown
  /** The stored value, and one that counts as a change from it: see `Touch` and `Settle`. */
  readonly before: unknown
  readonly touch: unknown
}

// The harness reaches every component through one loosely typed view: the components above are declared with their real types.
// oxlint-disable-next-line typescript/no-explicit-any -- one harness for eight component types
type Untyped = any
const game: Untyped = Game
const all = kinds.map((kind) => kind.descriptor)
const writers = Object.fromEntries(kinds.map((kind) => [kind.slot, game.Query({ selection: { v: game.Query.write(kind.descriptor) } })]))
const stagers = Object.fromEntries(kinds.map((kind) => [kind.slot, game.Query({ selection: { v: game.Query.write(kind.descriptor) }, filters: [game.Query.changed(kind.descriptor)] })]))
const readers = Object.fromEntries(kinds.map((kind) => [kind.slot, game.Query({ selection: { v: game.Query.read(kind.descriptor) } })]))
const commandAccess = game.System.commands(game.System.spawns(...all), game.System.inserts(...all))

let plan: Plan | undefined
let seeds: ReadonlyArray<ReadonlyArray<unknown>> = []
let failures: Array<string> = []
let stagedRows = 0

const note = (what: string, result: { readonly ok: boolean; readonly error?: unknown } | undefined): void => {
  if (result !== undefined && !result.ok) failures.push(`${what}: ${JSON.stringify(result.error)}`)
}

/** Writes one row of a batch slot: a struct slot is one column per field. */
const writeRow = (kind: Kind, slot: Untyped, row: number, value: unknown): void => {
  if (kind.fields === undefined) slot[row] = value
  else for (const field of kind.fields) slot[field][row] = (value as Record<string, unknown>)[field]
}
const readRow = (kind: Kind, slot: Untyped, row: number): unknown =>
  kind.fields === undefined ? slot[row] : Object.fromEntries(kind.fields.map((field) => [field, slot[field][row]]))
const rowOf = (batch: Untyped, id: number): number => {
  for (let row = 0; row < batch.count; row++) if (batch.entities[row] === id) return row
  return -1
}

const Spawn = game.System("Stored/Spawn", { commands: commandAccess }, ({ commands }: Untyped) => {
  for (const values of seeds) {
    const entries = kinds.map((kind, index) => {
      if (plan !== undefined && plan.path === "entryRaw" && plan.kind === kind && values === seeds[0]) {
        const entry = game.Command.entryRaw(kind.descriptor, kind.raw(values[index]))
        note("entryRaw", entry)
        return entry.ok ? entry.value : [kind.descriptor, values[index]]
      }
      return [kind.descriptor, values[index]]
    })
    commands.spawn(game.Command.spawn(...entries))
  }
})

// Two systems before `Apply` write the entity away and back: it counts as changed since the previous run
// of `Apply`, so its staged query matches it, and the staged batch starts from the value it held.
// (Away and back inside one system is no change.)
const touching = (name: string, value: (plan: Plan) => unknown) => game.System(name, { queries: writers }, ({ queries }: Untyped) => {
  if (plan === undefined || plan.path !== "staged each") return
  const found = queries[plan.kind.slot].get(plan.id)
  note(name, found)
  if (found.ok) queries[plan.kind.slot].write(found.value, "v", value(plan))
})
const Touch = touching("Stored/Touch", (plan) => plan.touch)
const Settle = touching("Stored/Settle", (plan) => plan.before)

const Apply = game.System("Stored/Apply", {
  queries: { ...writers, ...Object.fromEntries(kinds.map((kind) => [`staged:${kind.slot}`, stagers[kind.slot]])) },
  commands: commandAccess
}, ({ queries, commands }: Untyped) => {
  // Every staged query is read in every run, so each sees only what changed since the run before.
  const staged = Object.fromEntries(kinds.map((kind) => [kind.slot, queries[`staged:${kind.slot}`].each()]))
  if (plan === undefined || plan.path === "spawn") return
  const { kind, path, id, value } = plan
  const query = queries[kind.slot]
  if (path === "each" || path === "staged each") {
    let written = false
    for (const batch of path === "each" ? query.each() : staged[kind.slot]) {
      const row = rowOf(batch, id)
      if (row < 0) continue
      writeRow(kind, batch.v, row, value)
      written = true
      if (path === "staged each") stagedRows += batch.count
    }
    if (!written) failures.push(`${path}: entity ${id} is in no batch`)
    return
  }
  const found = query.get(id)
  note("get", found)
  if (!found.ok) return
  if (path === "insert") commands.insert(found.value, [kind.descriptor, value])
  else if (path === "entryRaw") {
    const entry = game.Command.entryRaw(kind.descriptor, kind.raw(value))
    note("entryRaw", entry)
    if (entry.ok) commands.insert(found.value, entry.value)
  } else if (path === "write") query.write(found.value, "v", value)
  else if (path === "update") query.update(found.value, "v", () => value)
  else if (path === "setRaw") note("setRaw", query.setRaw(found.value, "v", kind.raw(value)))
  else note("updateRaw", query.updateRaw(found.value, "v", () => kind.raw(value)))
})

type Seen = Record<string, Array<unknown>>
let throughRead: Seen = {}
let throughColumn: Seen = {}
let columnsAreNumeric: Record<string, boolean | Record<string, boolean>> = {}

// Reads every value twice: through a match, and through the batch's columns.
const Peek = game.System("Stored/Peek", { queries: readers }, ({ queries }: Untyped) => {
  throughRead = {}
  throughColumn = {}
  for (const kind of kinds) {
    const query = queries[kind.slot]
    const read: Array<unknown> = []
    const column: Array<unknown> = []
    for (const batch of query.each()) {
      for (let row = 0; row < batch.count; row++) {
        column.push(readRow(kind, batch.v, row))
        const found = query.get(batch.entities[row])
        read.push(found.ok ? query.read(found.value, "v") : "missing")
      }
      columnsAreNumeric[kind.slot] = kind.fields === undefined
        ? batch.v instanceof Float64Array
        : Object.fromEntries(kind.fields.map((field) => [field, batch.v[field] instanceof Float64Array]))
    }
    throughRead[kind.slot] = read
    throughColumn[kind.slot] = column
  }
})

const Rows = game.Inspector("Stored/Rows", { queries: readers }, ({ queries }: Untyped) =>
  Object.fromEntries(kinds.map((kind) => [kind.slot, queries[kind.slot].rows().map((row: Untyped) => row.values.v)])))

const spawn = game.Schedule(Spawn, game.Schedule.applyDeferred())
const change = game.Schedule(Touch, Settle, Apply, game.Schedule.applyDeferred())
const peek = game.Schedule(Peek)

const makeRuntime = (debug: boolean): Untyped => game.Runtime.make({
  services: game.Runtime.services(),
  checkpoints: 16,
  ...(debug ? { debug: { hostClock: HostClock.test() } } : {})
}).value

const expectOk = (what: string, result: { readonly ok: boolean; readonly error?: unknown }): void => {
  if (!result.ok) throw new Error(`${what} failed: ${JSON.stringify(result.error)}`)
}

/** The stored values of every entity, read the three ways, each checked against `model`. */
const expectStored = (runtime: Untyped, model: ReadonlyArray<ReadonlyArray<unknown>>, where: string): void => {
  expectOk(`${where}: peek`, runtime.tick(peek))
  const rows = runtime.inspect(Rows) as Seen
  kinds.forEach((kind, index) => {
    const expected = model.map((values) => values[index])
    for (const [how, seen] of [["rows()", rows[kind.slot]], ["read(match)", throughRead[kind.slot]], ["a batch column", throughColumn[kind.slot]]] as const) {
      if (!identical(seen, expected)) {
        throw new Error(`${where}: ${kind.name} read through ${how} is ${print(seen)}, expected ${print(expected)}`)
      }
    }
  })
}

const first = (kind: Kind): unknown => kind.values[0]
/** A value change tracking sees as a change from `current`: to it, `-0` is `0`. */
const touchFor = (kind: Kind, current: unknown): unknown => kind.values.find((candidate) => changes(current, candidate))

/**
 * One write of `value` to one kind of component through one path, on a runtime
 * holding three entities, then every read, a save into a second runtime, and
 * a rewind to before the write. Returns what a second runtime mode must match.
 */
const writeOnce = (debug: boolean, kind: Kind, path: Path, value: unknown, before: unknown): unknown => {
  const where = `${debug ? "debug" : "release"}, ${kind.name}, ${path}, ${print(before)} then ${print(value)}`
  const index = kinds.indexOf(kind)
  const runtime = makeRuntime(debug)
  const spawned = path === "spawn" || (path === "entryRaw" && before === value)
  const start = kinds.map((other) => other === kind ? (spawned ? value : before) : first(other))
  failures = []
  stagedRows = 0
  seeds = [start, kinds.map(first), kinds.map(first)]
  plan = spawned ? { kind, path, id: 1, value, before: undefined, touch: undefined } : undefined
  expectOk(`${where}: spawn`, runtime.tick(spawn))
  const model = seeds.map((values) => [...values])
  expectStored(runtime, model, `${where}, after the spawn`)
  // One run with nothing to do: from here a staged query sees only what changes next.
  plan = undefined
  expectOk(`${where}: idle`, runtime.tick(change))

  const mark = runtime.checkpoint(change)
  if (!spawned) {
    plan = { kind, path, id: 1, value, before, touch: touchFor(kind, before) }
    expectOk(`${where}: change`, runtime.tick(change))
    model[0]![index] = value
  }
  expect(failures, where).toEqual([])
  // A staged batch holds only the changed entity: a batch of all three would be the direct path.
  if (path === "staged each") expect(stagedRows, `${where}: rows in the staged batch`).toBe(1)
  expectStored(runtime, model, where)

  const snapshot: Untyped = worldOf(runtime.snapshot())
  const other = makeRuntime(debug)
  expectOk(`${where}: restore`, other.restore(snapshot))
  // A restore keeps what a save holds: transient components come back absent.
  const restored = other.inspect(Rows) as Seen
  for (const saved of kinds.filter((each) => each.constructed)) {
    const expected = model.map((values) => values[kinds.indexOf(saved)])
    if (!identical(restored[saved.slot], expected)) {
      throw new Error(`${where}: ${saved.name} restored as ${print(restored[saved.slot])}, expected ${print(expected)}`)
    }
  }

  plan = undefined
  expectOk(`${where}: rewind`, runtime.rewind(mark))
  expectStored(runtime, seeds, `${where}, after the rewind`)
  return { rows: runtime.inspect(Rows), saved: snapshot.entities }
}

describe("which columns are numeric", () => {
  it("is a Float64Array for a number alone, and an array for everything else", () => {
    const runtime = makeRuntime(false)
    seeds = [kinds.map(first)]
    plan = undefined
    columnsAreNumeric = {}
    expectOk("spawn", runtime.tick(spawn))
    expectOk("peek", runtime.tick(peek))
    for (const kind of kinds) {
      const expected = kind.fields === undefined
        ? kind.numeric
        : Object.fromEntries(kind.fields.map((field) => [field, (kind.numeric as ReadonlyArray<string>).includes(field)]))
      expect(columnsAreNumeric[kind.slot], kind.name).toEqual(expected)
    }
  })

  it("takes a number schema of every library", () => {
    const numeric = {
      "hand-written": finite,
      "hand-written, every number": anyNumber,
      zod: z.number(),
      "zod integer": z.int(),
      valibot: v.number(),
      arktype: type("number"),
      effect: effectCodec(S.Finite)
    }
    for (const [library, schema] of Object.entries(numeric)) {
      expect(isProvenNumericCodec(schema["~standard"].validate), library).toBe(true)
    }
  })

  it("takes no schema that decodes a number to something else, or that also takes a boolean", () => {
    // A string from a number: the value is not a number, though the schema takes one.
    expect(isProvenNumericCodec(ticket["~standard"].validate)).toBe(false)
    expect(isProvenNumericCodec(z.number().transform(String)["~standard"].validate)).toBe(false)
    expect(isProvenNumericCodec(z.union([z.number(), z.literal(false)])["~standard"].validate)).toBe(false)
    expect(isProvenNumericCodec(z.union([z.number(), z.literal(true)])["~standard"].validate)).toBe(false)
    expect(isProvenNumericCodec(z.number().optional()["~standard"].validate)).toBe(false)
    expect(isProvenNumericCodec(z.number().nullable()["~standard"].validate)).toBe(false)
    expect(isProvenNumericCodec(z.string()["~standard"].validate)).toBe(false)
  })

  it("cannot tell a number or a name from a number, which is why the type rejects that schema", () => {
    // The schema of the report: no sample finds the string it takes, so nothing at runtime can
    // keep it out of a Float64Array. `Descriptor.ConstructedComponent(idOrName)` does not compile.
    expect(isProvenNumericCodec(idOrName["~standard"].validate)).toBe(true)
    expect(isProvenNumericCodec(z.union([z.number().int(), z.string().min(2)])["~standard"].validate)).toBe(true)
    // @ts-expect-error this schema takes a number and something else
    Descriptor.ConstructedComponent(idOrName)
    // @ts-expect-error hp takes a number and something else
    Descriptor.ConstructedComponent({ hp: idOrName, at: anyNumber })
    // One object schema is how a component holds both: its column is an array of objects.
    expect(isProvenNumericCodec(struct({ value: idOrName })["~standard"].validate)).toBe(false)
  })
})

describe("a value is stored exactly", () => {
  for (const kind of kinds) {
    it(`${kind.name}: every value through every path, in release and debug`, () => {
      for (const path of pathsOf(kind)) {
        for (const value of kind.values) {
          // Over a first value that differs, and over one that compares equal with `===` where there is one.
          const befores = [kind.values.find((other) => !identical(other, value)), kind.values.find((other) => other === value || identical(other, value))]
          for (const before of path === "spawn" ? [value] : befores) {
            expect(writeOnce(false, kind, path, value, before)).toEqual(writeOnce(true, kind, path, value, before))
          }
        }
      }
    }, 30_000)
  }

  it("keeps -0 written over 0, and 0 over -0, through a staged batch", () => {
    // A staged batch writes back only the rows that changed: it compared with `!==`, to which -0 is 0.
    for (const debug of [false, true]) {
      for (const [before, value] of [[0, -0], [-0, 0]] as const) {
        writeOnce(debug, kinds[0]!, "staged each", value, before)
        writeOnce(debug, kinds[5]!, "staged each", value, before)
        writeOnce(debug, kinds[7]!, "staged each", value, before)
        writeOnce(debug, kinds[1]!, "staged each", { x: value, y: before, label: "" }, { x: before, y: value, label: "" })
      }
    }
  })

  it("keeps a string in a component that held a number", () => {
    for (const debug of [false, true]) {
      for (const path of paths) {
        writeOnce(debug, kinds[2]!, path, { value: "ab" }, { value: 1 })
        writeOnce(debug, kinds[2]!, path, { value: "12" }, { value: 12 })
      }
      for (const path of pathsOf(kinds[7]!)) {
        for (const value of ["ab", "12", undefined, null, false, 2n, { hp: undefined }]) writeOnce(debug, kinds[7]!, path, value, 1)
      }
    }
  })

  it("keeps the string a schema decodes from a number", () => {
    // The column was a Float64Array, because the schema takes numbers: "#5" read back NaN.
    for (const debug of [false, true]) {
      for (const path of paths) writeOnce(debug, kinds[4]!, path, "#5", "#1")
    }
  })
})

const SEEDS = Number(process.env.RITMO_FUZZ_SEEDS ?? 12)
const STEPS = Number(process.env.RITMO_FUZZ_STEPS ?? 60)
const ENTITIES = 5

/** One random program: writes through random paths, with rewinds, and a save at the end. */
const program = (seed: number, debug: boolean): unknown => {
  const rng = random(seed)
  const runtime = makeRuntime(debug)
  failures = []
  seeds = Array.from({ length: ENTITIES }, () => kinds.map((kind) => kind.value(rng)))
  plan = undefined
  expectOk("spawn", runtime.tick(spawn))
  let model = seeds.map((values) => [...values])
  const where = (step: number) => `${debug ? "debug" : "release"}, seed ${seed}, step ${step}`
  expectOk("idle", runtime.tick(change))
  expectStored(runtime, model, where(-1))
  let mark: { readonly checkpoint: unknown; readonly model: Array<Array<unknown>> } | undefined
  for (let step = 0; step < STEPS; step++) {
    const roll = rng.below(12)
    if (roll === 0) {
      mark = { checkpoint: runtime.checkpoint(change), model: model.map((values) => [...values]) }
    } else if (roll === 1 && mark !== undefined) {
      expectOk(`${where(step)}: rewind`, runtime.rewind(mark.checkpoint))
      model = mark.model.map((values) => [...values])
    } else {
      const kind = pick(rng, kinds)
      const path = pick(rng, pathsOf(kind).filter((each) => each !== "spawn"))
      const entity = rng.below(ENTITIES)
      const value = kind.value(rng)
      const current = model[entity]![kinds.indexOf(kind)]
      plan = { kind, path, id: entity + 1, value, before: current, touch: touchFor(kind, current) }
      expectOk(`${where(step)}: ${kind.name} through ${path}`, runtime.tick(change))
      model[entity]![kinds.indexOf(kind)] = value
      expect(failures, `${where(step)}: ${kind.name} through ${path}`).toEqual([])
    }
    expectStored(runtime, model, where(step))
  }
  const snapshot: Untyped = worldOf(runtime.snapshot())
  const other = makeRuntime(debug)
  expectOk(`${where(STEPS)}: restore`, other.restore(snapshot))
  const restored = other.inspect(Rows) as Seen
  for (const kind of kinds.filter((each) => each.constructed)) {
    const expected = model.map((values) => values[kinds.indexOf(kind)])
    if (!identical(restored[kind.slot], expected)) {
      throw new Error(`${where(STEPS)}: ${kind.name} restored as ${print(restored[kind.slot])}, expected ${print(expected)}`)
    }
  }
  return { rows: runtime.inspect(Rows), saved: snapshot.entities }
}

describe("random writes through every path", () => {
  it(`read back what was written, in release and debug, across ${SEEDS} seeds (${STEPS} steps each)`, () => {
    for (let seed = 0; seed < SEEDS; seed++) expect(program(seed, false), `seed ${seed}`).toEqual(program(seed, true))
  }, 30_000 + SEEDS * 200)
})
