/**
 * The few hand-written Standard Schemas this game saves with, so a replay
 * can start from a saved world. A real game brings a schema library
 * (Effect, Zod, Valibot); these keep the integration free of one.
 */
import type { StandardSchema } from "@typeonce/ritmo/Descriptor"

type Check<T> = (raw: unknown) => { readonly value: T } | { readonly issues: ReadonlyArray<StandardSchema.Issue> }

export interface Codec<T> extends StandardSchema<T, T> {
  readonly check: Check<T>
  readonly jsonSchema: unknown
}

const make = <T>(check: Check<T>, jsonSchema: unknown): Codec<T> => ({
  check,
  jsonSchema,
  "~standard": {
    version: 1,
    vendor: "top-down",
    validate: check,
    jsonSchema: { input: () => jsonSchema }
  } as StandardSchema<T, T>["~standard"]
})

const fail = (message: string) => ({ issues: [{ message }] })

export const finite = make<number>((raw) => typeof raw === "number" && Number.isFinite(raw) ? { value: raw } : fail("Expected a finite number"), { type: "number" })

export const nonNegative = make<number>((raw) => typeof raw === "number" && Number.isFinite(raw) && raw >= 0 ? { value: raw } : fail("Expected a finite number, 0 or more"), { type: "number", minimum: 0 })

export const integer = make<number>((raw) => Number.isSafeInteger(raw) ? { value: raw as number } : fail("Expected an integer"), { type: "integer" })

export const string = make<string>((raw) => typeof raw === "string" ? { value: raw } : fail("Expected a string"), { type: "string" })

/** `base` narrowed by `test` (a Ritmo guard such as `Entity.isHandle`): saved as `base` is, so the save fingerprint sees its shape. */
export const refine = <B, T extends B>(base: Codec<B>, expected: string, test: (raw: unknown) => raw is T): Codec<T> =>
  make((raw) => {
    const decoded = base.check(raw)
    if ("issues" in decoded) return decoded
    return test(decoded.value) ? { value: decoded.value } : fail(`Expected ${expected}`)
  }, { ...(base.jsonSchema as object), description: expected })

export const nullable = <T>(inner: Codec<T>): Codec<T | null> =>
  make<T | null>((raw) => raw === null ? { value: null } : inner.check(raw), { anyOf: [inner.jsonSchema, { type: "null" }] })

export const struct = <const Fields extends Readonly<Record<string, Codec<any>>>>(
  fields: Fields
): Codec<{ readonly [K in keyof Fields]: Fields[K] extends Codec<infer T> ? T : never }> => {
  const entries = Object.entries(fields)
  const properties = Object.fromEntries(entries.map(([key, field]) => [key, field.jsonSchema]))
  return make((raw) => {
    if (typeof raw !== "object" || raw === null) return fail("Expected an object")
    const value: Record<string, unknown> = {}
    for (const [key, field] of entries) {
      const decoded = field.check((raw as Record<string, unknown>)[key])
      if ("issues" in decoded) return decoded
      value[key] = decoded.value
    }
    return { value: value as { readonly [K in keyof Fields]: Fields[K] extends Codec<infer T> ? T : never } }
  }, { type: "object", properties, required: entries.map(([key]) => key) })
}
