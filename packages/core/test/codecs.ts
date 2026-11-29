/**
 * Hand-written Standard Schemas for Ritmo's own tests, benches, and type
 * tests. Not published: games bring a schema library (Zod, Valibot, ArkType,
 * Effect). These exist so the repo proves the codec contract with no library
 * at all, and so a test reads like a game's schema without depending on one.
 */
import type * as Brand from "@typeonce/ritmo/Brand"
import type { Codec, StandardSchema } from "@typeonce/ritmo/Descriptor"
import * as Entity from "@typeonce/ritmo/Entity"
import type { Descriptor } from "@typeonce/ritmo/Descriptor"
import type { RootToken } from "@typeonce/ritmo/Schema"

type Issue = StandardSchema.Issue
type Check<T> = (raw: unknown) => { readonly value: T } | { readonly issues: ReadonlyArray<Issue> }

/** A codec whose saved form is its value. Paths are built only when a check fails. */
export interface TestCodec<T> extends StandardSchema<T, T> {
  readonly check: Check<T>
  readonly jsonSchema: unknown
}

const make = <T>(check: Check<T>, jsonSchema: unknown): TestCodec<T> => ({
  check,
  jsonSchema,
  "~standard": {
    version: 1,
    vendor: "ritmo-test",
    validate: check,
    jsonSchema: { input: () => jsonSchema }
  } as StandardSchema<T, T>["~standard"]
})

const fail = (message: string) => ({ issues: [{ message, path: [] }] })

// The issues of a nested check, under `key`.
const under = (key: PropertyKey, issues: ReadonlyArray<Issue>) => ({
  issues: issues.map((issue) => ({ message: issue.message, path: [key, ...(issue.path ?? [])] }))
})

const primitiveCheck = <T>(expected: string, test: (raw: unknown) => raw is T): Check<T> =>
  (raw) => test(raw) ? { value: raw } : fail(`Expected ${expected}`)

export const primitiveOf = <T>(expected: string, test: (raw: unknown) => raw is T, jsonSchema: unknown = { description: expected }): TestCodec<T> =>
  make(primitiveCheck(expected, test), jsonSchema)

export const number = primitiveOf("a finite number", (raw): raw is number => typeof raw === "number" && Number.isFinite(raw), { type: "number" })
export const integer = primitiveOf("an integer", (raw): raw is number => Number.isSafeInteger(raw), { type: "integer" })
export const string = primitiveOf("a string", (raw): raw is string => typeof raw === "string", { type: "string" })
export const boolean = primitiveOf("a boolean", (raw): raw is boolean => typeof raw === "boolean", { type: "boolean" })

export const literal = <const Values extends readonly [string | number | boolean | null, ...Array<string | number | boolean | null>]>(
  ...values: Values
): TestCodec<Values[number]> =>
  primitiveOf(
    values.map((value) => JSON.stringify(value)).join(" | "),
    (raw): raw is Values[number] => values.includes(raw as Values[number]),
    { enum: values }
  )

export const nullable = <T>(inner: TestCodec<T>): TestCodec<T | null> =>
  make<T | null>((raw) => raw === null ? { value: null } : inner.check(raw), { anyOf: [inner.jsonSchema, { type: "null" }] })

export const array = <T>(item: TestCodec<T>): TestCodec<ReadonlyArray<T>> =>
  make((raw) => {
    if (!Array.isArray(raw)) return fail("Expected an array")
    const values: Array<T> = []
    for (let index = 0; index < raw.length; index++) {
      const value = item.check(raw[index])
      if ("issues" in value) return under(index, value.issues)
      values.push(value.value)
    }
    return { value: values }
  }, { type: "array", items: item.jsonSchema })

const structCheck = <T>(entries: ReadonlyArray<readonly [string, TestCodec<any>]>): Check<T> =>
  (raw) => {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return fail("Expected an object")
    const value: Record<string, unknown> = {}
    for (const [key, field] of entries) {
      const decoded = field.check((raw as Record<string, unknown>)[key])
      if ("issues" in decoded) return under(key, decoded.issues)
      value[key] = decoded.value
    }
    return { value: value as T }
  }

export const struct = <const Fields extends Readonly<Record<string, TestCodec<any>>>>(
  fields: Fields
): TestCodec<{ readonly [K in keyof Fields]: Fields[K] extends TestCodec<infer T> ? T : never }> => {
  const entries = Object.entries(fields)
  const properties = Object.fromEntries(entries.map(([key, field]) => [key, field.jsonSchema]))
  return make(
    structCheck<{ readonly [K in keyof Fields]: Fields[K] extends TestCodec<infer T> ? T : never }>(entries),
    { type: "object", properties, required: entries.map(([key]) => key) }
  )
}

/** A plain `{ x, y }` of finite numbers. */
export const vector = struct({ x: number, y: number })

/** A `{ width, height }` of finite numbers, 0 or more. */
export const size = struct({
  width: primitiveOf("a finite number, 0 or more", (raw): raw is number => typeof raw === "number" && Number.isFinite(raw) && raw >= 0),
  height: primitiveOf("a finite number, 0 or more", (raw): raw is number => typeof raw === "number" && Number.isFinite(raw) && raw >= 0)
})

/** A vector only `safeVector` makes, as a schema library's `.brand()` gives: a plain object does not have the type. */
export type SafeVector = Brand.Branded<{ readonly x: number; readonly y: number }, "Test/SafeVector">
/** A size only `safeSize` makes. */
export type SafeSize = Brand.Branded<{ readonly width: number; readonly height: number }, "Test/SafeSize">

// Branding adds no runtime check: the brand only records that the check ran.
// The saved (raw) form stays the plain shape, so raw input goes in unbranded.
export const safeVector = vector as unknown as StandardSchema<{ readonly x: number; readonly y: number }, SafeVector>
export const safeSize = size as unknown as StandardSchema<{ readonly width: number; readonly height: number }, SafeSize>

/** A stored entity handle for schema root `Root`, built from `Entity.isHandle`. */
export const handle = <Root extends RootToken, const Intent extends Descriptor<"component", string, any> | undefined = undefined>(
  root: Root,
  intent?: Intent
): TestCodec<Entity.Handle<Root, Intent>> => {
  const isHandle = Entity.isHandle(root, intent)
  return make((raw) => isHandle(raw) ? { value: raw } : fail("Expected an entity handle"), { type: "integer", description: `handle:${root.name}:${intent?.name ?? ""}` })
}

/**
 * A codec whose value transforms: a `ReadonlyMap` saved as its entries, with
 * the `"~encode"` back to them. The shape of a codec a game gets from Effect's
 * `Schema.ReadonlyMap` or a Zod codec.
 */
export const map = <V>(value: TestCodec<V>): Codec<ReadonlyMap<string, V>, ReadonlyArray<readonly [string, V]>> & {
  readonly "~encode": StandardSchema<ReadonlyMap<string, V>, ReadonlyArray<readonly [string, V]>>
} => {
  const entries = array(make<readonly [string, V]>((raw) => {
    if (!Array.isArray(raw) || raw.length !== 2 || typeof raw[0] !== "string") return fail("Expected a [key, value] entry")
    const decoded = value.check(raw[1])
    return "issues" in decoded ? under(1, decoded.issues) : { value: [raw[0], decoded.value] as const }
  }, { type: "array", prefixItems: [{ type: "string" }, value.jsonSchema] }))
  return {
    "~standard": {
      version: 1,
      vendor: "ritmo-test",
      validate: (raw) => {
        const decoded = entries.check(raw)
        return "issues" in decoded ? decoded : { value: new Map(decoded.value) }
      },
      jsonSchema: { input: () => entries.jsonSchema }
    } as StandardSchema<ReadonlyArray<readonly [string, V]>, ReadonlyMap<string, V>>["~standard"],
    "~encode": {
      "~standard": {
        version: 1,
        vendor: "ritmo-test",
        validate: (raw) => raw instanceof Map ? { value: [...raw.entries()] } : fail("Expected a Map")
      }
    }
  }
}
