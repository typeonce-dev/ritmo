/**
 * Structural fingerprint of a game's saved world schema: every constructed
 * component, constructed resource, relation, and state machine, using Standard
 * JSON Schema v1 (`~standard.jsonSchema`).
 *
 * Schemas that cannot describe their shape via Standard JSON Schema v1 fail
 * loudly instead of silently falling back to a vendor tag.
 *
 * Pure and platform-independent (64-bit FNV-1a as 16 hex digits), so it
 * matches across Node, browsers, and CI.
 *
 * @internal
 */
import type { Codec, Descriptor } from "../Descriptor.ts"
import * as DescriptorModule from "../Descriptor.ts"
import type * as Machine from "./modules/Machine.ts"
import type * as Relation from "./modules/Relation.ts"
import * as Result from "../Result.ts"
import type { Schema } from "../Schema.ts"
import { constructionOf, isStandardSchema } from "./schema.ts"

interface StandardJsonSchema {
  readonly input?: (options: { readonly target: string; readonly libraryOptions?: Record<string, unknown> }) => unknown
}

/** One saved descriptor or machine state whose schema could not produce Standard JSON Schema v1. */
export interface UndescribableCodec {
  readonly kind: "component" | "resource" | "machine"
  readonly name: string
  readonly vendor: string
  readonly reason: string
}

/**
 * One part of a saved schema whose JSON Schema admits any value (`{}`,
 * `true`, or annotations only), so a change to it never moves the
 * fingerprint. `path` is `""` for the whole value, otherwise field names
 * joined by `.`, with `[]` for array items, `[n]` for tuple items, and `*`
 * for record values.
 */
export interface UnconstrainedField {
  readonly kind: "component" | "resource" | "machine"
  readonly name: string
  readonly vendor: string
  readonly path: string
}

/** Why a fingerprint could not be computed: schemas that cannot describe themselves, and parts that describe themselves as anything. */
export interface FingerprintProblems {
  readonly undescribable: ReadonlyArray<UndescribableCodec>
  readonly unconstrained: ReadonlyArray<UnconstrainedField>
}

/** Keywords that annotate a schema without constraining the value it admits. */
const annotationKeywords = new Set([
  "$schema", "$id", "$anchor", "$dynamicAnchor", "$comment", "$defs", "definitions",
  "title", "description", "default", "examples", "deprecated", "readOnly", "writeOnly"
])

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value)

/** Whether a JSON Schema admits every value: `true`, `{}`, or only annotation keywords. */
const admitsAnything = (node: unknown): boolean =>
  node === true || (isRecord(node) && Object.keys(node).every((key) => annotationKeywords.has(key)))

const hasType = (node: Record<string, unknown>, type: string): boolean =>
  node.type === type || (Array.isArray(node.type) && node.type.includes(type))

const join = (path: string, key: string): string => (path === "" ? key : `${path}.${key}`)

/**
 * The paths of every part of `root` that admits any value, walked by
 * keyword: an object's `properties` (an empty `properties: {}` is an empty
 * object, not a hole), a record's values, array and tuple items, and union
 * branches. Extra properties next to declared ones are not saved, so
 * `additionalProperties: true` on a struct is not a hole.
 */
export const unconstrainedPaths = (root: unknown): ReadonlyArray<string> => {
  const found: Array<string> = []
  const visitedRefs = new Set<string>()
  const definitions = isRecord(root) ? { ...(isRecord(root.definitions) ? root.definitions : {}), ...(isRecord(root.$defs) ? root.$defs : {}) } : {}
  const walk = (node: unknown, path: string): void => {
    if (admitsAnything(node)) {
      found.push(path)
      return
    }
    if (!isRecord(node)) return
    if (typeof node.$ref === "string") {
      const ref = node.$ref
      const match = /^#\/(?:\$defs|definitions)\/(.+)$/.exec(ref)
      if (match !== null && !visitedRefs.has(ref)) {
        visitedRefs.add(ref)
        walk(definitions[match[1]!.replace(/~1/g, "/").replace(/~0/g, "~")], path)
      }
    }
    const properties = isRecord(node.properties) ? node.properties : undefined
    const patternProperties = isRecord(node.patternProperties) ? node.patternProperties : undefined
    if (properties !== undefined) {
      for (const key of Object.keys(properties)) walk(properties[key], join(path, key))
    }
    if (patternProperties !== undefined) {
      for (const key of Object.keys(patternProperties)) walk(patternProperties[key], join(path, "*"))
    }
    if (properties === undefined && patternProperties === undefined) {
      if (node.additionalProperties !== undefined) {
        if (node.additionalProperties !== false) walk(node.additionalProperties, join(path, "*"))
      } else if (hasType(node, "object")) {
        found.push(join(path, "*"))
      }
    } else if (node.additionalProperties !== undefined && node.additionalProperties !== false && !admitsAnything(node.additionalProperties)) {
      walk(node.additionalProperties, join(path, "*"))
    }
    const prefixItems = Array.isArray(node.prefixItems) ? node.prefixItems : undefined
    if (prefixItems !== undefined) prefixItems.forEach((item, index) => walk(item, `${path}[${index}]`))
    if (node.items !== undefined) {
      if (Array.isArray(node.items)) node.items.forEach((item, index) => walk(item, `${path}[${index}]`))
      else if (node.items !== false && !(prefixItems !== undefined && admitsAnything(node.items))) walk(node.items, `${path}[]`)
    } else if (prefixItems === undefined && hasType(node, "array")) {
      found.push(`${path}[]`)
    }
    for (const keyword of ["anyOf", "oneOf"] as const) {
      const branches = node[keyword]
      if (Array.isArray(branches)) for (const branch of branches) walk(branch, path)
    }
    if (Array.isArray(node.allOf)) {
      for (const branch of node.allOf) if (!admitsAnything(branch)) walk(branch, path)
    }
  }
  walk(root, "")
  return [...new Set(found)]
}

const canonical = (value: unknown): unknown => {
  if (value === null || typeof value !== "object") return value
  if (Array.isArray(value)) return value.map(canonical)
  const record = value as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const key of Object.keys(record).sort()) {
    if (key === "$schema") continue
    const entry = record[key]
    if (entry !== undefined) out[key] = canonical(entry)
  }
  return out
}

interface Described {
  readonly json: unknown
  readonly vendor: string
}

const describeCodec = (
  codec: Codec<unknown, unknown> | undefined
): Result.Result<Described | null, { readonly vendor: string; readonly reason: string }> => {
  if (codec === undefined) return Result.success(null)
  const std = codec["~standard"] as { readonly vendor?: string; readonly jsonSchema?: StandardJsonSchema } | undefined
  const vendor = std?.vendor ?? "custom"
  const toJson = std?.jsonSchema?.input
  if (typeof toJson !== "function") {
    return Result.failure({
      vendor,
      reason: `schema (vendor "${vendor}") does not implement Standard JSON Schema v1 (~standard.jsonSchema.input)`
    })
  }
  try {
    return Result.success({ json: canonical(toJson({ target: "draft-2020-12" })), vendor })
  } catch (firstError) {
    try {
      return Result.success({ json: canonical(toJson({ target: "draft-2020-12", libraryOptions: { unrepresentable: "any" } })), vendor })
    } catch (secondError) {
      const detail = secondError instanceof Error ? secondError.message : firstError instanceof Error ? firstError.message : String(secondError)
      return Result.failure({
        vendor,
        reason: `schema (vendor "${vendor}") failed to emit JSON Schema: ${detail}`
      })
    }
  }
}

interface Problems {
  readonly undescribable: Array<UndescribableCodec>
  readonly unconstrained: Array<UnconstrainedField>
}

/** Describes one saved schema, recording it as undescribable or recording its unconstrained parts. */
const describeSaved = (
  kind: "component" | "resource" | "machine",
  name: string,
  codec: Codec<unknown, unknown> | undefined,
  problems: Problems
): unknown => {
  const described = describeCodec(codec)
  if (!described.ok) {
    problems.undescribable.push({ kind, name, ...described.error })
    return null
  }
  if (described.value === null) return null
  for (const path of unconstrainedPaths(described.value.json)) {
    problems.unconstrained.push({ kind, name, vendor: described.value.vendor, path })
  }
  return described.value.json
}

const describeDescriptor = (
  kind: "component" | "resource",
  descriptor: Descriptor.Any,
  problems: Problems
): unknown => {
  const states = (descriptor as { readonly states?: Record<string, unknown> }).states
  if (states !== undefined && typeof states === "object" && states !== null) {
    return {
      kind: "entity-state",
      states: Object.keys(states).sort().map((stateName) => {
        const def = states[stateName]
        if (!isStandardSchema(def)) return [stateName, null] as const
        return [stateName, describeSaved(kind, `${descriptor.name}.${stateName}`, def, problems)] as const
      })
    }
  }
  return describeSaved(kind, descriptor.name, constructionOf(descriptor)?.codec, problems)
}

const byName = (a: { readonly name: string }, b: { readonly name: string }): number =>
  a.name < b.name ? -1 : a.name > b.name ? 1 : 0

/** 64-bit FNV-1a as 16 hex digits (two independent 32-bit FNV-1a lanes). */
const hash64 = (text: string): string => {
  let h1 = 0x811c9dc5
  let h2 = 0x050c5d1f
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index)
    h1 ^= code
    h1 = Math.imul(h1, 0x01000193) >>> 0
    h2 ^= code ^ ((index + 1) & 0xff)
    h2 = Math.imul(h2, 0x01000193) >>> 0
  }
  return h1.toString(16).padStart(8, "0") + h2.toString(16).padStart(8, "0")
}

/**
 * Whether this game has saveable state: every non-transient component and
 * resource has a schema (so `runtime.snapshot()` / `restore()` are enabled),
 * and at least one saved component, resource, relation, or machine exists.
 */
export const hasSavedState = (
  schema: Schema.Any,
  machines: ReadonlyArray<Machine.StateMachine.Any>
): boolean => {
  const allComponents = Object.values(schema.components) as ReadonlyArray<Descriptor.Any>
  const allResources = Object.values(schema.resources) as ReadonlyArray<Descriptor.Any>
  for (const descriptor of allComponents) {
    if (!DescriptorModule.isTransient(descriptor) && !DescriptorModule.hasConstructor(descriptor)) return false
  }
  for (const descriptor of allResources) {
    if (!DescriptorModule.isTransient(descriptor) && !DescriptorModule.hasConstructor(descriptor)) return false
  }
  const savedComponents = allComponents.some((d) => !DescriptorModule.isTransient(d) && DescriptorModule.hasConstructor(d))
  const savedResources = allResources.some((d) => !DescriptorModule.isTransient(d) && DescriptorModule.hasConstructor(d))
  const savedRelations = Object.keys(schema.relations).length > 0
  return savedComponents || savedResources || savedRelations || machines.length > 0
}

/**
 * Computes the deterministic 16-hex-digit fingerprint of a game's saved schema,
 * or returns every saved descriptor/machine whose schema cannot emit Standard
 * JSON Schema v1 and every saved part that admits any value (whose changes the
 * fingerprint could not see).
 */
export const fingerprint = (
  schema: Schema.Any,
  machines: ReadonlyArray<Machine.StateMachine.Any>
): Result.Result<string, FingerprintProblems> => {
  const problems: Problems = { undescribable: [], unconstrained: [] }

  const components = (Object.values(schema.components) as ReadonlyArray<Descriptor.Any>)
    .filter((d) => !DescriptorModule.isTransient(d) && DescriptorModule.hasConstructor(d))
    .sort(byName)
    .map((d) => [d.name, describeDescriptor("component", d, problems)] as const)

  const resources = (Object.values(schema.resources) as ReadonlyArray<Descriptor.Any>)
    .filter((d) => !DescriptorModule.isTransient(d) && DescriptorModule.hasConstructor(d))
    .sort(byName)
    .map((d) => [d.name, describeDescriptor("resource", d, problems)] as const)

  const relations = (Object.values(schema.relations) as ReadonlyArray<Relation.Relation.Any>)
    .slice()
    .sort(byName)
    .map((r) => [r.name, r.relationKind, r.ordered, r.linkedDespawn] as const)

  const machineEntries = machines
    .slice()
    .sort(byName)
    .map((machine) => {
      const states = machine.states as Record<string, unknown>
      return [
        machine.name,
        Object.keys(states).sort().map((stateName) => {
          const def = states[stateName]
          if (!isStandardSchema(def)) return [stateName, null] as const
          return [stateName, describeSaved("machine", `${machine.name}.${stateName}`, def, problems)] as const
        })
      ] as const
    })

  if (problems.undescribable.length > 0 || problems.unconstrained.length > 0) return Result.failure(problems)
  return Result.success(hash64(JSON.stringify({ components, resources, relations, machines: machineEntries })))
}
