/**
 * Storage keeps every value exactly: what a system writes is what every
 * read, snapshot, restore, and rewind gives back, compared with `Object.is`
 * (so `-0` is not `0`, and `NaN` is `NaN`).
 *
 * A numeric column is a `Float64Array`, which turns a string into `NaN`,
 * `undefined` into `NaN`, `null` and `false` into `0`, and `"12"` into `12`.
 * So a column is numeric only for a schema that takes numbers alone. Two
 * checks decide it, and the tests here pin both, and that no path changes a
 * value in either kind of column:
 *   - the type: a schema whose value is a number and a string, an object, or
 *     an array does not compile, because no probe finds the string it takes;
 *   - the probe: a number schema that also takes `null`, `undefined`, `true`,
 *     or `false` (each is tried, as saved input and through `"~encode"`) gets
 *     an array column.
 *
 * Soak the random part without editing this file:
 *   RITMO_FUZZ_SEEDS=2000 pnpm exec vitest run packages/core/test/Runtime.stored-values.test.ts
 */
import { describe, expect, it } from "vitest"
import { Checkpoint, Command, Debug, Descriptor, HostClock, Inspector, Schema, Snapshot, Query } from "@typeonce/ritmo"
import type { StandardSchema } from "@typeonce/ritmo/Descriptor"
import { isProvenNumericCodec } from "@typeonce/ritmo/internal/schema"
import { type } from "arktype"
import { Schema as S } from "effect"
import * as v from "valibot"
import { z } from "zod"
import { array, boolean, literal, nullable, number as finite, primitiveOf, string, struct } from "./codecs.ts"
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

// A number that can also be `null`, `undefined`, `true`, or `false`: every value of those types, so Ritmo tries each.
const numberOr = <const Others extends ReadonlyArray<null | undefined | boolean>>(...others: Others) =>
  primitiveOf(`a number, or one of ${others.map(String).join(", ")}`, (raw): raw is number | Others[number] =>
    typeof raw === "number" || others.includes(raw as Others[number]))
const orNull = numberOr(null)
const orUndefined = numberOr(undefined)
const orNullish = numberOr(null, undefined)
const orBoolean = numberOr(true, false)
const orTrue = numberOr(true)
const orFalse = numberOr(false)
const orEvery = numberOr(null, undefined, true, false)

const schemaOf = <Input, Output>(validate: StandardSchema<Input, Output>["~standard"]["validate"]): StandardSchema<Input, Output> =>
  ({ "~standard": { version: 1, vendor: "ritmo-test", validate } })
const refuse = (expected: string) => ({ issues: [{ message: `Expected ${expected}` }] })

// A number saved with -1 for "none". The value is `null`, which only "~encode" takes: the schema refuses a saved `null`.
const decodeSentinel = schemaOf<number, number | null>((raw) => typeof raw === "number" ? { value: raw === -1 ? null : raw } : refuse("a number"))
const encodeSentinel = schemaOf<number | null, number>((value) => value === null ? { value: -1 } : typeof value === "number" ? { value } : refuse("a number or null"))
const sentinel = { "~standard": decodeSentinel["~standard"], "~encode": encodeSentinel }
// A number saved as "none" when absent: the value is `undefined`, which only "~encode" takes.
const decodeAbsent = schemaOf<number | "none", number | undefined>((raw) => raw === "none" ? { value: undefined } : typeof raw === "number" ? { value: raw } : refuse("a number or none"))
const encodeAbsent = schemaOf<number | undefined, number | "none">((value) => value === undefined ? { value: "none" } : typeof value === "number" ? { value } : refuse("a number or undefined"))
const absent = { "~standard": decodeAbsent["~standard"], "~encode": encodeAbsent }

type LooseValue = number | string | bigint | boolean | null | undefined | { readonly hp: number | undefined }

const Num = Descriptor.ConstructedComponent(anyNumber)("Stored/Num")
const Vec = Descriptor.ConstructedComponent({ x: anyNumber, y: anyNumber, label: string })("Stored/Vec")
// A number or a string in one component: one object schema, as the compile error says.
const Wrapped = Descriptor.ConstructedComponent(struct({ value: idOrName }))("Stored/Wrapped")
const Text = Descriptor.ConstructedComponent(string)("Stored/Text")
const Ticket = Descriptor.ConstructedComponent(ticket)("Stored/Ticket")
// A number schema that also takes null, undefined, or a boolean: an array column, picked by asking the schema.
const OrNull = Descriptor.ConstructedComponent(orNull)("Stored/OrNull")
const OrUndefined = Descriptor.ConstructedComponent(orUndefined)("Stored/OrUndefined")
const OrNullish = Descriptor.ConstructedComponent(orNullish)("Stored/OrNullish")
const OrBoolean = Descriptor.ConstructedComponent(orBoolean)("Stored/OrBoolean")
const OrTrue = Descriptor.ConstructedComponent(orTrue)("Stored/OrTrue")
const OrFalse = Descriptor.ConstructedComponent(orFalse)("Stored/OrFalse")
const OrEvery = Descriptor.ConstructedComponent(orEvery)("Stored/OrEvery")
const Sentinel = Descriptor.ConstructedComponent(sentinel)("Stored/Sentinel")
const Absent = Descriptor.ConstructedComponent(absent)("Stored/Absent")
// The same shapes as fields, beside a field of numbers alone.
const Sparse = Descriptor.ConstructedComponent({
  at: anyNumber, since: orNull, target: orUndefined, both: orNullish, flag: orBoolean, on: orTrue, off: orFalse, every: orEvery, rest: sentinel, gap: absent
})("Stored/Sparse")
// What the lint rule `ritmo/no-infinity-in-simulation-data` tells a game to write for "never":
// a field typed `number | null`, with a nullable number schema.
const Dash = Descriptor.ConstructedComponent({ remaining: z.number(), since: z.number().nullable() })("Stored/Dash")
const Target = Descriptor.ConstructedComponent(z.int().optional())("Stored/Target")
// The other kinds of value a schema can hold, as the single schema and as fields: none is a number alone.
const Flag = Descriptor.ConstructedComponent(boolean)("Stored/Flag")
const Name = Descriptor.ConstructedComponent(nullable(string))("Stored/Name")
// Numbers alone, in a column that is an array: the schema refuses the 0 Ritmo asks it about.
const Level = Descriptor.ConstructedComponent(literal(1, 2))("Stored/Level")
const List = Descriptor.ConstructedComponent(array(anyNumber))("Stored/List")
const Parts = Descriptor.ConstructedComponent({ at: anyNumber, on: boolean, name: nullable(string), level: literal(1, 2), list: array(anyNumber) })("Stored/Parts")
const Speed = Descriptor.TransientComponent(0)("Stored/Speed")
const Drift = Descriptor.TransientComponent({ x: 0, label: "" })("Stored/Drift")
const Loose = Descriptor.TransientComponent<LooseValue>()("Stored/Loose")

const Root = Schema.defineRoot("Stored")
const Game = Schema.bind(Schema.fragment({
  components: {
    Num, Vec, Wrapped, Text, Ticket, Speed, Drift, Loose,
    OrNull, OrUndefined, OrNullish, OrBoolean, OrTrue, OrFalse, OrEvery, Sentinel, Absent, Sparse, Dash, Target,
    Flag, Name, Level, List, Parts
  }
}), Root)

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
/** A number, or one of `others` one time in three. */
const numberOrOne = (others: ReadonlyArray<unknown>) => (rng: Rng): unknown => rng.below(3) === 0 ? pick(rng, others) : numberOf(rng)
/** A kind whose single schema takes a number or one of `others`: an array column. */
const beside = (name: string, descriptor: Descriptor.Descriptor.Any, slot: string, others: ReadonlyArray<unknown>): Kind =>
  ({ name, descriptor, slot, fields: undefined, constructed: true, raw: same, numeric: false, values: [...others, ...numbers], value: numberOrOne(others) })
// -1 is the saved form of `null` in `sentinel`, so it is not one of its values.
const notMinusOne = numbers.filter((value) => value !== -1)
const sentinelRaw = (value: unknown): unknown => value === null ? -1 : value
const absentRaw = (value: unknown): unknown => value === undefined ? "none" : value
type SparseValue = Readonly<Record<"at" | "since" | "target" | "both" | "flag" | "on" | "off" | "every" | "rest" | "gap", unknown>>
const sparse = (at: number, since: unknown, target: unknown, both: unknown, flag: unknown, on: unknown, off: unknown, every: unknown, rest: unknown, gap: unknown): SparseValue =>
  ({ at, since, target, both, flag, on, off, every, rest, gap })
const finites: ReadonlyArray<number> = [0, -0, 1, -1.5, 2 ** 53 + 2, 5e-324]
const lists: ReadonlyArray<ReadonlyArray<number>> = [[], [0], [-0, NaN], [2 ** 53 + 2, -Infinity, 1]]
const listOf = (rng: Rng): ReadonlyArray<number> => Array.from({ length: rng.below(4) }, () => numberOf(rng))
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
    } },
  beside("a number or null", OrNull, "orNull", [null]),
  beside("a number or undefined", OrUndefined, "orUndefined", [undefined]),
  beside("a number, null, or undefined", OrNullish, "orNullish", [null, undefined]),
  beside("a number or a boolean", OrBoolean, "orBoolean", [true, false]),
  beside("a number or true", OrTrue, "orTrue", [true]),
  beside("a number or false", OrFalse, "orFalse", [false]),
  beside("a number, null, undefined, or a boolean", OrEvery, "orEvery", [null, undefined, true, false]),
  { name: "a schema that decodes -1 to null", descriptor: Sentinel, slot: "sentinel", fields: undefined, constructed: true, raw: sentinelRaw, numeric: false,
    values: [null, ...notMinusOne], value: (rng) => rng.below(3) === 0 ? null : pick(rng, notMinusOne) },
  { name: "a schema that decodes \"none\" to undefined", descriptor: Absent, slot: "absent", fields: undefined, constructed: true, raw: absentRaw, numeric: false,
    values: [undefined, ...numbers], value: numberOrOne([undefined]) },
  { name: "field schemas of a number, null, undefined, or a boolean", descriptor: Sparse, slot: "sparse", constructed: true, numeric: ["at"],
    fields: ["at", "since", "target", "both", "flag", "on", "off", "every", "rest", "gap"],
    raw: (value) => ({ ...(value as SparseValue), rest: sentinelRaw((value as SparseValue).rest), gap: absentRaw((value as SparseValue).gap) }),
    values: [
      sparse(0, null, undefined, null, false, true, false, null, null, undefined),
      sparse(-0, 0, 0, undefined, true, 1, 0, undefined, 0, 0),
      sparse(NaN, -0, NaN, 0, 0, 0, -0, true, -0, NaN),
      sparse(1, NaN, -0, -0, 1, NaN, 1, false, NaN, -0),
      sparse(2 ** 53 + 2, 1, 1, NaN, NaN, -0, NaN, 0, 5e-324, 1)
    ],
    value: (rng) => sparse(numberOf(rng), numberOrOne([null])(rng), numberOrOne([undefined])(rng), numberOrOne([null, undefined])(rng),
      numberOrOne([true, false])(rng), numberOrOne([true])(rng), numberOrOne([false])(rng), numberOrOne([null, undefined, true, false])(rng),
      rng.below(3) === 0 ? null : pick(rng, notMinusOne), numberOrOne([undefined])(rng)) },
  { name: "a number or null field of a Zod schema", descriptor: Dash, slot: "dash", fields: ["remaining", "since"], constructed: true, raw: same, numeric: ["remaining"],
    values: [{ remaining: 0, since: null }, { remaining: -0, since: 0 }, { remaining: 1.5, since: -0 }, { remaining: 0, since: 3 }, { remaining: 2, since: null }],
    value: (rng) => ({ remaining: pick(rng, finites), since: rng.below(2) === 0 ? null : pick(rng, finites) }) },
  { name: "an optional integer of a Zod schema", descriptor: Target, slot: "target", fields: undefined, constructed: true, raw: same, numeric: false,
    values: [undefined, ...integers], value: (rng) => rng.below(3) === 0 ? undefined : pick(rng, integers) },
  { name: "a boolean schema", descriptor: Flag, slot: "flagOnly", fields: undefined, constructed: true, raw: same, numeric: false,
    values: [true, false], value: (rng) => rng.below(2) === 0 },
  { name: "a string or null", descriptor: Name, slot: "name", fields: undefined, constructed: true, raw: same, numeric: false,
    values: [null, ...strings], value: (rng) => rng.below(3) === 0 ? null : pick(rng, strings) },
  { name: "number literals that leave out 0", descriptor: Level, slot: "level", fields: undefined, constructed: true, raw: same, numeric: false,
    values: [1, 2], value: (rng) => 1 + rng.below(2) },
  { name: "an array of numbers", descriptor: List, slot: "list", fields: undefined, constructed: true, raw: same, numeric: false,
    values: lists, value: listOf },
  { name: "field schemas of every other kind", descriptor: Parts, slot: "parts", fields: ["at", "on", "name", "level", "list"], constructed: true, raw: same, numeric: ["at"],
    values: [
      { at: 0, on: false, name: null, level: 1, list: [] },
      { at: -0, on: true, name: "", level: 2, list: [0] },
      { at: NaN, on: false, name: "12", level: 2, list: [-0, NaN] },
      { at: 5e-324, on: true, name: "0", level: 1, list: [2 ** 53 + 2, -Infinity, 1] }
    ],
    value: (rng) => ({ at: numberOf(rng), on: rng.below(2) === 0, name: rng.below(3) === 0 ? null : pick(rng, strings), level: 1 + rng.below(2), list: listOf(rng) }) }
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
// oxlint-disable-next-line typescript/no-explicit-any -- one harness for every component type
type Untyped = any
const game: Untyped = Game
const all = kinds.map((kind) => kind.descriptor)
const writers = Object.fromEntries(kinds.map((kind) => [kind.slot, game.Query({ selection: { v: game.Query.write(kind.descriptor) } })]))
const stagers = Object.fromEntries(kinds.map((kind) => [kind.slot, game.Query({ selection: { v: game.Query.write(kind.descriptor) }, filters: [Query.changed(kind.descriptor as Untyped)] })]))
const readers = Object.fromEntries(kinds.map((kind) => [kind.slot, game.Query({ selection: { v: game.Query.read(kind.descriptor) } })]))
const commandAccess = Command.allow(Command.spawns(...(all as Untyped)), Command.inserts(...(all as Untyped)))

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
  Object.fromEntries(kinds.map((kind) => [kind.slot, Query.rows(queries[kind.slot]).map((row: Untyped) => row.values.v)])))

const spawn = game.Schedule(Spawn, game.Schedule.applyDeferred())
const change = game.Schedule(Touch, Settle, Apply, game.Schedule.applyDeferred())
const peek = game.Schedule(Peek)

const makeRuntime = (debug: boolean): Untyped => game.Runtime.make({
  services: game.Runtime.services(),
  ...(debug ? { debug: Debug.enable({ hostClock: HostClock.test() }) } : {})
}).value

const expectOk = (what: string, result: { readonly ok: boolean; readonly error?: unknown }): void => {
  if (!result.ok) throw new Error(`${what} failed: ${JSON.stringify(result.error)}`)
}

/** The stored values of every entity, read the three ways, each checked against `model`. */
const expectStored = (runtime: Untyped, model: ReadonlyArray<ReadonlyArray<unknown>>, where: string): void => {
  expectOk(`${where}: peek`, runtime.tick(peek))
  const rows = Inspector.run(runtime, Rows) as Seen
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

  const checkpoints = Checkpoint.make(runtime, { window: 16 })
  const mark = checkpoints.take(change)
  if (!spawned) {
    plan = { kind, path, id: 1, value, before, touch: touchFor(kind, before) }
    expectOk(`${where}: change`, runtime.tick(change))
    model[0]![index] = value
  }
  expect(failures, where).toEqual([])
  // A staged batch holds only the changed entity: a batch of all three would be the direct path.
  if (path === "staged each") expect(stagedRows, `${where}: rows in the staged batch`).toBe(1)
  expectStored(runtime, model, where)

  const snapshot: Untyped = worldOf(Snapshot.save(runtime))
  const other = makeRuntime(debug)
  expectOk(`${where}: restore`, Snapshot.restore(other, snapshot))
  // A restore keeps what a save holds: transient components come back absent.
  const restored = Inspector.run(other, Rows) as Seen
  for (const saved of kinds.filter((each) => each.constructed)) {
    const expected = model.map((values) => values[kinds.indexOf(saved)])
    if (!identical(restored[saved.slot], expected)) {
      throw new Error(`${where}: ${saved.name} restored as ${print(restored[saved.slot])}, expected ${print(expected)}`)
    }
  }

  plan = undefined
  expectOk(`${where}: rewind`, checkpoints.rewind(mark))
  expectStored(runtime, seeds, `${where}, after the rewind`)
  return { rows: Inspector.run(runtime, Rows), saved: snapshot.entities }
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
      expect(isProvenNumericCodec(schema), library).toBe(true)
    }
  })

  it("takes no schema that decodes a number to something else", () => {
    // A string from a number: the value is not a number, though the schema takes one.
    expect(isProvenNumericCodec(ticket)).toBe(false)
    expect(isProvenNumericCodec(z.number().transform(String))).toBe(false)
    expect(isProvenNumericCodec(z.string())).toBe(false)
  })

  it("takes no number schema that also takes null, undefined, true, or false", () => {
    // Each of the four is tried: these all compile, and their column is an array.
    const beside = {
      "hand-written, null": orNull,
      "hand-written, undefined": orUndefined,
      "hand-written, true": orTrue,
      "hand-written, false": orFalse,
      "zod nullable": z.number().nullable(),
      "zod optional": z.number().optional(),
      "zod nullish": z.number().nullish(),
      "zod number | undefined": z.union([z.number(), z.undefined()]),
      "zod number | boolean": z.union([z.number(), z.boolean()]),
      "zod number | true": z.union([z.number(), z.literal(true)]),
      "zod number | false": z.union([z.number(), z.literal(false)]),
      "zod nullable with a default": z.number().nullable().default(null),
      "zod nullable with a catch": z.number().nullable().catch(null),
      "zod lazy nullable": z.lazy(() => z.number().nullable()),
      "zod preprocess": z.preprocess((raw) => raw === null ? undefined : raw, z.number().optional()),
      "zod nan or null": z.nan().nullable(),
      "zod custom": z.custom<number | null>((raw) => raw === null || typeof raw === "number"),
      "valibot nullable": v.nullable(v.number()),
      "valibot optional": v.optional(v.number()),
      "valibot number | boolean": v.union([v.number(), v.boolean()]),
      "arktype nullable": type("number | null"),
      "arktype optional": type("number | undefined"),
      "arktype number | boolean": type("number | boolean"),
      "effect nullable": effectCodec(S.NullOr(S.Finite)),
      "effect optional": effectCodec(S.UndefinedOr(S.Finite)),
      "effect number | boolean": effectCodec(S.Union([S.Finite, S.Boolean]))
    }
    for (const [name, schema] of Object.entries(beside)) {
      expect(isProvenNumericCodec(schema), name).toBe(false)
      // And it compiles, as the single schema and as a field. (An ArkType schema is a function, which
      // the single-schema form reads as a record of fields at runtime: it is declared as a field only.)
      if (typeof schema === "object") expect(Descriptor.ConstructedComponent(schema)("Stored/Beside").name, name).toBe("Stored/Beside")
      expect(Descriptor.ConstructedComponent({ value: schema })("Stored/BesideField").name, name).toBe("Stored/BesideField")
    }
  })

  it("asks \"~encode\" too: a schema can refuse a saved null and decode a number to null", () => {
    // Only "~encode" takes the `null` and the `undefined` these two hold.
    expect(decodeSentinel["~standard"].validate(null)).toHaveProperty("issues")
    expect(decodeAbsent["~standard"].validate(undefined)).toHaveProperty("issues")
    expect(isProvenNumericCodec(sentinel)).toBe(false)
    expect(isProvenNumericCodec(absent)).toBe(false)
    // Without their "~encode" they are number schemas to every probe.
    expect(isProvenNumericCodec({ "~standard": decodeSentinel["~standard"] })).toBe(true)
    expect(isProvenNumericCodec({ "~standard": decodeAbsent["~standard"] })).toBe(true)
    // One "~encode" for each of the four values.
    for (const other of [null, undefined, true, false]) {
      const encode = schemaOf<unknown, number>((value) => value === other ? { value: -1 } : typeof value === "number" ? { value } : refuse("a number"))
      expect(isProvenNumericCodec({ "~standard": anyNumber["~standard"], "~encode": encode }), String(other)).toBe(false)
    }
    // A number schema with a "~encode" of numbers alone keeps its Float64Array.
    expect(isProvenNumericCodec({ "~standard": anyNumber["~standard"], "~encode": anyNumber })).toBe(true)
  })

  it("counts a promise as accepting: Ritmo cannot wait for the answer", () => {
    const number = (raw: unknown) => typeof raw === "number" ? { value: raw } : refuse("a number")
    for (const other of [null, undefined, true, false, "", {}]) {
      const matches = (raw: unknown): boolean => typeof other === "object" && other !== null ? typeof raw === "object" && raw !== null : raw === other
      const decode = schemaOf<unknown, unknown>((raw) => matches(raw) ? Promise.resolve({ value: raw }) : number(raw))
      expect(isProvenNumericCodec(decode), `validate of ${print(other)}`).toBe(false)
      // The same schema answering at once, and refusing, is a number schema.
      expect(isProvenNumericCodec(schemaOf<unknown, unknown>((raw) => matches(raw) ? refuse("a number") : number(raw))), `refusing ${print(other)}`).toBe(true)
    }
    for (const other of [null, undefined, true, false]) {
      const encode = schemaOf<unknown, unknown>((value) => value === other ? Promise.resolve({ value: -1 }) : number(value))
      expect(isProvenNumericCodec({ "~standard": anyNumber["~standard"], "~encode": encode }), `"~encode" of ${print(other)}`).toBe(false)
    }
    // A promise that rejects is not an unhandled rejection, and still counts.
    expect(isProvenNumericCodec(schemaOf<unknown, unknown>((raw) => raw === null ? Promise.reject(new Error("later")) : number(raw)))).toBe(false)
    // A schema that answers a number with a promise is no number schema either: it cannot be validated at all.
    expect(isProvenNumericCodec(schemaOf<unknown, unknown>((raw) => Promise.resolve(number(raw))))).toBe(false)
  })

  it("counts a throw as refusing", () => {
    const throwing = schemaOf<number, number>((raw) => {
      if (typeof raw !== "number") throw new TypeError("not a number")
      return { value: raw }
    })
    expect(isProvenNumericCodec(throwing)).toBe(true)
    expect(isProvenNumericCodec({ "~standard": anyNumber["~standard"], "~encode": throwing })).toBe(true)
  })

  it("asks a validate that reads `this` as the runtime does, on its object", () => {
    // Called off its object it threw, which counted as refusing: a `null` only "~encode" takes was stored as 0.
    const reading = (takes: (value: unknown) => boolean) => ({
      "~standard": {
        version: 1 as const,
        vendor: "test",
        takes,
        validate(this: { takes: (value: unknown) => boolean }, value: unknown) {
          return this.takes(value) ? { value } : refuse("a number")
        }
      }
    })
    const isNumber = (value: unknown): boolean => typeof value === "number"
    expect(isProvenNumericCodec(reading(isNumber))).toBe(true)
    expect(isProvenNumericCodec(reading((value) => isNumber(value) || value === null))).toBe(false)
    expect(isProvenNumericCodec({ "~standard": anyNumber["~standard"], "~encode": reading(isNumber) })).toBe(true)
    expect(isProvenNumericCodec({ "~standard": anyNumber["~standard"], "~encode": reading((value) => isNumber(value) || value === null) })).toBe(false)
  })

  it("cannot tell a number or a name from a number, which is why the type rejects that schema", () => {
    // The schema of the report: no sample finds the string it takes, so nothing at runtime can
    // keep it out of a Float64Array. `Descriptor.ConstructedComponent(idOrName)` does not compile.
    expect(isProvenNumericCodec(idOrName)).toBe(true)
    expect(isProvenNumericCodec(z.union([z.number().int(), z.string().min(2)]))).toBe(true)
    // The same schema with a type that says nothing: z.any() does not compile either.
    expect(isProvenNumericCodec(z.any().refine((value) => Number.isInteger(value) || (typeof value === "string" && value.length >= 2)))).toBe(true)
    // @ts-expect-error this schema takes a number and a string, object, or array
    Descriptor.ConstructedComponent(idOrName)
    // @ts-expect-error hp takes a number and a string, object, or array
    Descriptor.ConstructedComponent({ hp: idOrName, at: anyNumber })
    // @ts-expect-error this schema decodes to any
    Descriptor.ConstructedComponent(z.any())
    // @ts-expect-error hp decodes to any
    Descriptor.ConstructedComponent({ hp: z.any() })
    // One object schema is how a component holds both: its column is an array of objects.
    expect(isProvenNumericCodec(struct({ value: idOrName }))).toBe(false)
  })
})

// The limit of both checks: the type names a value, and the schema refuses it. Nothing asks the type at
// runtime, and the probe finds a schema of numbers. These tests pin what happens, so a change is deliberate.
describe("a schema that refuses a value its type names", () => {
  const refusesNull = {
    // Not `(value) => value !== null`: TypeScript reads that as a type guard, and Zod then types the schema `number`.
    "a refinement": z.number().nullable().refine((value) => Number.isFinite(value)),
    "a custom schema with a guard of numbers": z.custom<number | null>((raw) => typeof raw === "number"),
    "a validate that throws on null": schemaOf<number | null, number | null>((raw) => {
      if (raw === null) throw new TypeError("null is not saved")
      return typeof raw === "number" ? { value: raw } : refuse("a number")
    }),
    "a \"~encode\" that refuses the null it is typed to take": {
      "~standard": schemaOf<number, number | null>((raw) => typeof raw === "number" ? { value: raw } : refuse("a number"))["~standard"],
      "~encode": schemaOf<number | null, number>((value) => typeof value === "number" ? { value } : refuse("a number"))
    }
  }

  it("gets a Float64Array column", () => {
    for (const [name, schema] of Object.entries(refusesNull)) {
      expect(isProvenNumericCodec(schema), name).toBe(true)
      expect(Descriptor.ConstructedComponent(schema)("Stored/Refuses").name, name).toBe("Stored/Refuses")
    }
    expect(isProvenNumericCodec(z.number().optional().refine((value) => Number.isFinite(value)))).toBe(true)
    expect(isProvenNumericCodec(z.union([z.number(), z.boolean()]).refine((value) => Number.isFinite(value)))).toBe(true)
    // A type a number fits without naming it has the same limit: {} is what Valibot and Effect type an
    // empty object as, so it compiles, and this schema of it takes numbers and names.
    const loose = schemaOf<{}, {}>((raw) => Number.isInteger(raw) || (typeof raw === "string" && raw.length >= 2) ? { value: raw as {} } : refuse("an integer or a name"))
    expect(isProvenNumericCodec(loose)).toBe(true)
    expect(Descriptor.ConstructedComponent(loose)("Stored/LooseObject").name).toBe("Stored/LooseObject")
    // The empty object those libraries mean is no number schema.
    expect(isProvenNumericCodec(v.object({}))).toBe(false)
    expect(isProvenNumericCodec(effectCodec(S.Struct({})))).toBe(false)
  })

  it("stores a typed write of that value as a number, and loads no save that holds it", () => {
    const Limit = Descriptor.ConstructedComponent(refusesNull["a refinement"])("Limit/Since")
    const Gap = Descriptor.ConstructedComponent({
      target: z.number().optional().refine((value) => Number.isFinite(value)),
      on: z.union([z.number(), z.boolean()]).refine((value) => Number.isFinite(value))
    })("Limit/Gap")
    const Limits = Schema.bind(Schema.fragment({ components: { Limit, Gap } }), Schema.defineRoot("StoredLimit"))
    const All = Limits.Query({ selection: { since: Limits.Query.write(Limit), gap: Limits.Query.write(Gap) } })
    let numeric: ReadonlyArray<boolean> = []
    const Spawn = Limits.System("Limit/Spawn", { commands: Command.allow(Command.spawns(Limit, Gap)) }, ({ commands }) => {
      // The type takes each of these: the schema would refuse them, and a typed write does not ask it.
      commands.spawn(Limits.Command.spawn([Limit, null], [Gap, { target: undefined, on: true }]))
      commands.spawn(Limits.Command.spawn([Limit, 7], [Gap, { target: 7, on: 7 }]))
    })
    const Write = Limits.System("Limit/Write", { queries: { all: All } }, ({ queries }) => {
      for (const { count, since, gap } of queries.all.each()) {
        numeric = [since instanceof Float64Array, gap.target instanceof Float64Array, gap.on instanceof Float64Array]
        for (let row = 0; row < count; row++) {
          if (since[row] !== 7) continue
          since[row] = null
          gap.target[row] = undefined
          gap.on[row] = false
        }
      }
    })
    const Values = Limits.Inspector("Limit/Values", { queries: { all: Limits.Query({ selection: { since: Limits.Query.read(Limit), gap: Limits.Query.read(Gap) } }) } }, ({ queries }) =>
      Query.rows(queries.all).map((row) => ({ since: row.values.since, ...row.values.gap })))
    for (const debug of [false, true]) {
      const runtime = Limits.Runtime.make({ services: Limits.Runtime.services(), ...(debug ? { debug: Debug.enable({ hostClock: HostClock.test() }) } : {}) }).value
      expectOk("spawn", runtime.tick(Limits.Schedule(Spawn, Limits.Schedule.applyDeferred(), Write)))
      expect(numeric).toEqual([true, true, true])
      // null is stored as 0, undefined as NaN, true as 1, and false as 0.
      expect(Inspector.run(runtime, Values)).toEqual([{ since: 0, target: NaN, on: 1 }, { since: 0, target: NaN, on: 0 }])
      // A save that holds the value does not load: the schema refuses it.
      const saved = worldOf(Snapshot.save(runtime))
      const withNull = { ...saved, entities: saved.entities.map((entity) => ({ ...entity, components: { ...entity.components, "Limit/Since": null } })) }
      const fresh = Limits.Runtime.make({ services: Limits.Runtime.services() }).value
      expect(Snapshot.restore(fresh, withNull as typeof saved).ok).toBe(false)
    }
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

  it("reads -0 assigned over 0 to a kept staged column through another query, in the same run", () => {
    // Before `queries.x.read` reads a cell it writes what a staged column was assigned for it: one row, compared on
    // its own. With `!==` there the read gave the older zero, though commit stored the new one.
    const Hp = Descriptor.TransientComponent(0)("Zero/Hp")
    const Dose = Descriptor.TransientComponent(0)("Zero/Dose")
    const Zero = Schema.bind(Schema.fragment({ components: { Hp, Dose } }), Schema.defineRoot("Zero"))
    const Dosed = Zero.Query({ selection: { hp: Zero.Query.write(Hp) }, filters: [Query.changed(Dose)] })
    const All = Zero.Query({ selection: { hp: Zero.Query.read(Hp), dose: Zero.Query.write(Dose) } })
    for (const debug of [false, true]) {
      for (const [before, value] of [[0, -0], [-0, 0]] as const) {
        const read: Array<unknown> = []
        let armed = false
        const Spawn = Zero.System("Zero/Spawn", { commands: Command.allow(Command.spawns(Hp, Dose)) }, ({ commands }) => {
          for (let unit = 0; unit < 4; unit++) commands.spawn(Zero.Command.spawn([Hp, before], [Dose, 0]))
        })
        // Two of the four rows change, so the batch of `Dosed` is a copy.
        const Stir = Zero.System("Zero/Stir", { queries: { all: All } }, ({ queries }) => {
          if (!armed) return
          for (const { dose } of queries.all.each()) {
            dose[0] = dose[0]! + 1
            dose[2] = dose[2]! + 1
          }
        })
        const Apply = Zero.System("Zero/Apply", { queries: { dosed: Dosed, all: All } }, ({ queries }) => {
          // Its first run sees all four rows as changed, since they were spawned: it only reads them off.
          if (!armed) return
          for (const { count, entities, hp } of queries.dosed.each()) {
            expect(hp).toBeInstanceOf(Float64Array)
            for (let row = 0; row < count; row++) {
              hp[row] = value
              const found = queries.all.get(entities[row]!)
              if (found.ok) read.push(queries.all.read(found.value, "hp"))
            }
          }
        })
        const runtime = Zero.Runtime.make({ services: Zero.Runtime.services(), ...(debug ? { debug: Debug.enable({ hostClock: HostClock.test() }) } : {}) }).value
        expectOk("spawn", runtime.tick(Zero.Schedule(Spawn, Zero.Schedule.applyDeferred())))
        expectOk("seen", runtime.tick(Zero.Schedule(Stir, Apply)))
        armed = true
        expectOk("write", runtime.tick(Zero.Schedule(Stir, Apply)))
        expect(read.map((each) => Object.is(each, value))).toEqual([true, true])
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
  const checkpoints = Checkpoint.make(runtime, { window: 16 })
  let mark: { readonly checkpoint: Checkpoint.Checkpoint<any>; readonly model: Array<Array<unknown>> } | undefined
  for (let step = 0; step < STEPS; step++) {
    const roll = rng.below(12)
    if (roll === 0) {
      mark = { checkpoint: checkpoints.take(change), model: model.map((values) => [...values]) }
    } else if (roll === 1 && mark !== undefined) {
      expectOk(`${where(step)}: rewind`, checkpoints.rewind(mark.checkpoint))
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
  const snapshot: Untyped = worldOf(Snapshot.save(runtime))
  const other = makeRuntime(debug)
  expectOk(`${where(STEPS)}: restore`, Snapshot.restore(other, snapshot))
  const restored = Inspector.run(other, Rows) as Seen
  for (const kind of kinds.filter((each) => each.constructed)) {
    const expected = model.map((values) => values[kinds.indexOf(kind)])
    if (!identical(restored[kind.slot], expected)) {
      throw new Error(`${where(STEPS)}: ${kind.name} restored as ${print(restored[kind.slot])}, expected ${print(expected)}`)
    }
  }
  return { rows: Inspector.run(runtime, Rows), saved: snapshot.entities }
}

describe("random writes through every path", () => {
  it(`read back what was written, in release and debug, across ${SEEDS} seeds (${STEPS} steps each)`, () => {
    for (let seed = 0; seed < SEEDS; seed++) expect(program(seed, false), `seed ${seed}`).toEqual(program(seed, true))
  }, 30_000 + SEEDS * 200)
})
