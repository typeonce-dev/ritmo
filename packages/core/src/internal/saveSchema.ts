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
import type * as Machine from "../Machine.ts"
import type * as Relation from "../Relation.ts"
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

const describeCodec = (
  codec: Codec<unknown, unknown> | undefined
): Result.Result<unknown, { readonly vendor: string; readonly reason: string }> => {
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
    return Result.success(canonical(toJson({ target: "draft-2020-12" })))
  } catch (firstError) {
    try {
      return Result.success(canonical(toJson({ target: "draft-2020-12", libraryOptions: { unrepresentable: "any" } })))
    } catch (secondError) {
      const detail = secondError instanceof Error ? secondError.message : firstError instanceof Error ? firstError.message : String(secondError)
      return Result.failure({
        vendor,
        reason: `schema (vendor "${vendor}") failed to emit JSON Schema: ${detail}`
      })
    }
  }
}

const describeDescriptor = (
  kind: "component" | "resource",
  descriptor: Descriptor.Any,
  undescribable: Array<UndescribableCodec>
): unknown => {
  const states = (descriptor as { readonly states?: Record<string, unknown> }).states
  if (states !== undefined && typeof states === "object" && states !== null) {
    return {
      kind: "entity-state",
      states: Object.keys(states).sort().map((stateName) => {
        const def = states[stateName]
        if (!isStandardSchema(def)) return [stateName, null] as const
        const described = describeCodec(def)
        if (!described.ok) {
          undescribable.push({ kind, name: `${descriptor.name}.${stateName}`, ...described.error })
          return [stateName, null] as const
        }
        return [stateName, described.value] as const
      })
    }
  }
  const described = describeCodec(constructionOf(descriptor)?.codec)
  if (!described.ok) {
    undescribable.push({ kind, name: descriptor.name, ...described.error })
    return null
  }
  return described.value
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
 * JSON Schema v1.
 */
export const fingerprint = (
  schema: Schema.Any,
  machines: ReadonlyArray<Machine.StateMachine.Any>
): Result.Result<string, ReadonlyArray<UndescribableCodec>> => {
  const undescribable: Array<UndescribableCodec> = []

  const components = (Object.values(schema.components) as ReadonlyArray<Descriptor.Any>)
    .filter((d) => !DescriptorModule.isTransient(d) && DescriptorModule.hasConstructor(d))
    .sort(byName)
    .map((d) => [d.name, describeDescriptor("component", d, undescribable)] as const)

  const resources = (Object.values(schema.resources) as ReadonlyArray<Descriptor.Any>)
    .filter((d) => !DescriptorModule.isTransient(d) && DescriptorModule.hasConstructor(d))
    .sort(byName)
    .map((d) => [d.name, describeDescriptor("resource", d, undescribable)] as const)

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
          const described = describeCodec(def)
          if (!described.ok) {
            undescribable.push({ kind: "machine", name: `${machine.name}.${stateName}`, ...described.error })
            return [stateName, null] as const
          }
          return [stateName, described.value] as const
        })
      ] as const
    })

  if (undescribable.length > 0) return Result.failure(undescribable)
  return Result.success(hash64(JSON.stringify({ components, resources, relations, machines: machineEntries })))
}
