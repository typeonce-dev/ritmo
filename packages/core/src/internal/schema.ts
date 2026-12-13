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

/** Whether a value is a Standard Schema (a state with data) rather than `{}` (a state without). */
export const isStandardSchema = (value: unknown): value is StandardSchema<unknown, unknown> =>
  typeof value === "object" && value !== null && "~standard" in value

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

/** Probes a Standard Schema codec once to determine if it strictly accepts only numbers. */
export const isProvenNumericCodec = (validate: (raw: unknown) => unknown): boolean => {
  const probe = (v: unknown): boolean => {
    try {
      const r = validate(v) as { readonly issues?: unknown } | Promise<unknown>
      if (r instanceof Promise) {
        r.catch(() => {})
        return false
      }
      return r !== null && typeof r === "object" && r.issues === undefined
    } catch {
      return false
    }
  }
  return probe(0) && !probe("") && !probe({}) && !probe(null) && !probe(undefined) && !probe(true)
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

