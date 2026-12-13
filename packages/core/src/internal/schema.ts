/**
 * Running the Standard Schemas a game brings: synchronous validation that
 * returns a `Result`, and the internal schemas of Ritmo's own descriptors
 * (tags, clocks, states). Nothing here is exported from the package.
 */
import type { Codec, SchemaIssues, StandardSchema } from "../Descriptor.ts"
import * as Result from "../Result.ts"

const asyncIssues: SchemaIssues = {
  _tag: "SchemaIssues",
  issues: [{ message: "Asynchronous validation is not supported: Ritmo validates synchronously, so use a schema without async checks" }]
}

/**
 * Whether issues say the schema answered with a promise, at any depth (a
 * field of a struct): nothing about the value was decided.
 */
export const isAsync = (issues: SchemaIssues): boolean =>
  issues.issues.some((issue) => issue.message === asyncIssues.issues[0]!.message)

/** Runs one Standard Schema synchronously; a schema that answers with a promise fails. */
export const validate = <Output>(schema: StandardSchema<unknown, Output>, raw: unknown): Result.Result<Output, SchemaIssues> => {
  const outcome = schema["~standard"].validate(raw)
  if (outcome instanceof Promise) {
    // Avoid an unhandled rejection from the discarded promise.
    outcome.catch(() => {})
    return Result.failure(asyncIssues)
  }
  return outcome.issues === undefined
    ? Result.success(outcome.value)
    : Result.failure({ _tag: "SchemaIssues", issues: outcome.issues })
}

/**
 * What a constructed descriptor carries: `decode` turns raw (saved-form)
 * input into a value, and `encode`, when the schema has a `"~encode"`, turns
 * a value back into its saved form.
 */
export interface Construction {
  readonly codec: Codec<unknown, unknown>
  readonly decode: (raw: unknown) => Result.Result<unknown, SchemaIssues>
  readonly encode: ((value: unknown) => Result.Result<unknown, SchemaIssues>) | undefined
}

/** The key under which a constructed descriptor carries its {@link Construction}. */
export const constructionKey: unique symbol = Symbol("ritmo/DescriptorConstruction")

/** The construction a descriptor carries, or `undefined` for one without a schema. */
export const constructionOf = (descriptor: object): Construction | undefined =>
  (descriptor as { readonly [constructionKey]?: Construction })[constructionKey]

export const construction = (codec: Codec<unknown, unknown>): Construction => {
  const encoder = codec["~encode"]
  return {
    codec,
    decode: (raw) => validate(codec, raw),
    encode: encoder === undefined ? undefined : (value) => validate(encoder, value)
  }
}

/** A Standard Schema (with Standard JSON Schema v1) from a plain check, for Ritmo's own descriptors. */
export const standard = <Value>(
  check: (raw: unknown) => Result.Result<Value, string>,
  jsonSchema: Readonly<Record<string, unknown>>
): StandardSchema<Value, Value> => ({
  "~standard": {
    version: 1,
    vendor: "ritmo",
    validate: (raw) => {
      const checked = check(raw)
      return checked.ok ? { value: checked.value } : { issues: [{ message: checked.error }] }
    },
    jsonSchema: { input: () => jsonSchema }
  } as StandardSchema<Value, Value>["~standard"]
})

/**
 * Whether a value is a Standard Schema (a component's single schema, a state
 * with data) rather than a record of fields or `{}` (a state without). A
 * schema may be a function: every ArkType type is one.
 */
export const isStandardSchema = (value: unknown): value is StandardSchema<unknown, unknown> =>
  (typeof value === "object" || typeof value === "function") && value !== null && "~standard" in value

/** The schema of every `Descriptor.Tag`: an empty object. */
export const tagSchema = standard<{}>(
  (raw) => typeof raw === "object" && raw !== null && !Array.isArray(raw) ? Result.success({}) : Result.failure("Expected an object"),
  { type: "object", properties: {}, additionalProperties: false, description: "ritmo/Tag" }
)

/** Whether a descriptor was built with `Descriptor.Tag`. */
export const isTag = (descriptor: object): boolean => constructionOf(descriptor)?.codec === tagSchema

/** The key under which a SoA struct descriptor carries its ordered field names. */
export const structFieldsKey: unique symbol = Symbol("ritmo/StructFields")

/** Ordered field names of a SoA struct component descriptor, or `undefined` for single-column components. */
export const structFieldsOf = (descriptor: object): ReadonlyArray<string> | undefined =>
  (descriptor as { readonly [structFieldsKey]?: ReadonlyArray<string> })[structFieldsKey]

/** Whether a descriptor declares Structure-of-Arrays fields. */
export const isStructDescriptor = (descriptor: object): boolean =>
  structFieldsOf(descriptor) !== undefined

/** Marks a scalar component descriptor whose values are statically guaranteed to be numbers. */
export const provenNumericKey: unique symbol = Symbol("ritmo/ProvenNumeric")

/** Whether a scalar component descriptor is statically guaranteed to store numbers. */
export const isProvenNumeric = (descriptor: object): boolean =>
  (descriptor as { readonly [provenNumericKey]?: boolean })[provenNumericKey] === true

/** Carries per-field proven-numeric flags for a SoA struct component descriptor. */
export const structFieldNumericKey: unique symbol = Symbol("ritmo/StructFieldNumeric")

/** Per-field proven-numeric flags of a SoA struct descriptor, aligned with `structFieldsOf`. */
export const structFieldNumericOf = (descriptor: object): ReadonlyArray<boolean> | undefined =>
  (descriptor as { readonly [structFieldNumericKey]?: ReadonlyArray<boolean> })[structFieldNumericKey]

/**
 * What a schema answers to one probed value: its result when it accepts,
 * `"async"` for a promise (Ritmo validates synchronously, so the answer is
 * not known), and `undefined` when it refuses or throws.
 */
const answerOf = (schema: StandardSchema<unknown, unknown>, value: unknown): { readonly value?: unknown } | "async" | undefined => {
  try {
    // Called as the runtime calls it, on its object: a `validate` may read `this`.
    const answer = schema["~standard"].validate(value) as { readonly issues?: unknown; readonly value?: unknown } | Promise<unknown>
    if (answer instanceof Promise) {
      // Avoid an unhandled rejection from the discarded promise.
      answer.catch(() => {})
      return "async"
    }
    return answer !== null && typeof answer === "object" && answer.issues === undefined ? answer : undefined
  } catch {
    return undefined
  }
}

// Every value of the types a number schema may also take: `Descriptor.ConstructedComponent` rejects the rest.
const besideNumber: ReadonlyArray<unknown> = [null, undefined, true, false]

/**
 * Whether a column of this schema's values is a `Float64Array`, which holds
 * only numbers: it turns `null` and `false` into `0`, and `undefined` and a
 * string that is not a number into `NaN`.
 *
 * It is one when the schema decodes `0` to a number, refuses `""` and `{}`,
 * and refuses `null`, `undefined`, `true`, and `false` both as saved input
 * and, when it has one, through its `"~encode"` (a codec can decode a saved
 * `-1` to `null`, which only `"~encode"` takes). A promise counts as
 * accepting, and a throw as refusing.
 *
 * What this proves: the schema accepts none of the four values that
 * `Descriptor.ConstructedComponent` lets a number schema also take, which
 * are all the values of their types. The decoded `0` is checked because a
 * schema can take a number and decode it to a string or a `Date`.
 *
 * What it does not prove, and the type does instead: that the schema takes
 * no string, object, or array. `""` and `{}` are two samples, and
 * `number | string` with a minimum length refuses both, so
 * `Descriptor.ConstructedComponent` does not compile for a schema whose
 * value is a number and one of those.
 *
 * What neither proves: that the schema takes every value its type names. A
 * schema typed `number | null` that refuses `null` (a refinement, a `validate`
 * that throws on it) gets a `Float64Array`, and a system's typed write of
 * `null` is stored as `0`.
 */
export const isProvenNumericCodec = (codec: Codec<unknown, unknown>): boolean => {
  const zero = answerOf(codec, 0)
  if (zero === undefined || zero === "async" || typeof zero.value !== "number") return false
  if (answerOf(codec, "") !== undefined || answerOf(codec, {}) !== undefined) return false
  const encode = codec["~encode"]
  for (let i = 0; i < besideNumber.length; i++) {
    const value = besideNumber[i]
    if (answerOf(codec, value) !== undefined) return false
    if (encode !== undefined && answerOf(encode, value) !== undefined) return false
  }
  return true
}

/**
 * Combines per-field Standard Schema codecs into one struct codec for saves,
 * restores, and `setRaw` validation. Preserves exact per-field issue paths and
 * supports `"~encode"` on any field.
 */
export const structCodec = (
  fields: Readonly<Record<string, Codec<unknown, unknown>>>
): Codec<Record<string, unknown>, Record<string, unknown>> => {
  const keys = Object.keys(fields)
  const codecs = keys.map((key) => fields[key]!)
  const encoders = codecs.map((codec) => codec["~encode"])
  const hasEncoder = encoders.some((encoder) => encoder !== undefined)

  const decode: StandardSchema<Record<string, unknown>, Record<string, unknown>> = {
    "~standard": {
      version: 1,
      vendor: "ritmo",
      validate: (raw) => {
        if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
          return { issues: [{ message: "Expected an object" }] }
        }
        const input = raw as Record<string, unknown>
        const out: Record<string, unknown> = {}
        let issues: Array<StandardSchema.Issue> | undefined
        for (let i = 0; i < keys.length; i++) {
          const key = keys[i]!
          const outcome = codecs[i]!["~standard"].validate(input[key])
          if (outcome instanceof Promise) {
            outcome.catch(() => {})
            return { issues: [{ message: asyncIssues.issues[0]!.message, path: [key] }] }
          }
          if (outcome.issues !== undefined) {
            issues ??= []
            for (let j = 0; j < outcome.issues.length; j++) {
              const issue = outcome.issues[j]!
              issues.push({
                message: issue.message,
                path: issue.path === undefined ? [key] : [key, ...issue.path]
              })
            }
          } else {
            out[key] = outcome.value
          }
        }
        if (issues !== undefined) return { issues }
        return { value: out }
      }
    }
  }

  if (!hasEncoder) return decode

  const encode: StandardSchema<Record<string, unknown>, Record<string, unknown>> = {
    "~standard": {
      version: 1,
      vendor: "ritmo",
      validate: (raw) => {
        if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
          return { issues: [{ message: "Expected an object" }] }
        }
        const input = raw as Record<string, unknown>
        const out: Record<string, unknown> = {}
        let issues: Array<StandardSchema.Issue> | undefined
        for (let i = 0; i < keys.length; i++) {
          const key = keys[i]!
          const encoder = encoders[i]
          if (encoder === undefined) {
            out[key] = input[key]
            continue
          }
          const outcome = encoder["~standard"].validate(input[key])
          if (outcome instanceof Promise) {
            outcome.catch(() => {})
            return { issues: [{ message: asyncIssues.issues[0]!.message, path: [key] }] }
          }
          if (outcome.issues !== undefined) {
            issues ??= []
            for (let j = 0; j < outcome.issues.length; j++) {
              const issue = outcome.issues[j]!
              issues.push({
                message: issue.message,
                path: issue.path === undefined ? [key] : [key, ...issue.path]
              })
            }
          } else {
            out[key] = outcome.value
          }
        }
        if (issues !== undefined) return { issues }
        return { value: out }
      }
    }
  }

  return {
    "~standard": decode["~standard"],
    "~encode": encode
  }
}

