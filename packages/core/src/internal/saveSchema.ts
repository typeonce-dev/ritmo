/**
 * Structural fingerprint of a game's saved world schema: every constructed
 * component, constructed resource, relation, and state machine, using Standard
 * JSON Schema v1 (`~standard.jsonSchema`) when the game's schema library
 * provides it (Zod 4, Effect Schema 4, Valibot, etc.).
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
import type { Schema } from "../Schema.ts"
import { constructionOf, isStandardSchema } from "./schema.ts"

interface StandardJsonSchema {
  readonly input?: (options: { readonly target: string; readonly libraryOptions?: Record<string, unknown> }) => unknown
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

const describeCodec = (codec: Codec<unknown, unknown> | undefined): unknown => {
  if (codec === undefined) return null
  const std = codec["~standard"] as { readonly vendor?: string; readonly jsonSchema?: StandardJsonSchema } | undefined
  const toJson = std?.jsonSchema?.input
  if (typeof toJson === "function") {
    try {
      return canonical(toJson({ target: "draft-2020-12" }))
    } catch {
      try {
        return canonical(toJson({ target: "draft-2020-12", libraryOptions: { unrepresentable: "any" } }))
      } catch {
        // Fall through to vendor marker when a schema cannot produce JSON Schema.
      }
    }
  }
  return { vendor: std?.vendor ?? "custom" }
}

const describeDescriptor = (descriptor: Descriptor.Any): unknown => {
  const states = (descriptor as { readonly states?: Record<string, unknown> }).states
  if (states !== undefined && typeof states === "object" && states !== null) {
    return {
      kind: "entity-state",
      states: Object.keys(states).sort().map((name) => {
        const def = states[name]
        return [name, isStandardSchema(def) ? describeCodec(def) : null] as const
      })
    }
  }
  return describeCodec(constructionOf(descriptor)?.codec)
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

/** Computes the deterministic 16-hex-digit fingerprint of a game's saved schema. */
export const fingerprint = (
  schema: Schema.Any,
  machines: ReadonlyArray<Machine.StateMachine.Any>
): string => {
  const components = (Object.values(schema.components) as ReadonlyArray<Descriptor.Any>)
    .filter((d) => !DescriptorModule.isTransient(d) && DescriptorModule.hasConstructor(d))
    .sort(byName)
    .map((d) => [d.name, describeDescriptor(d)] as const)

  const resources = (Object.values(schema.resources) as ReadonlyArray<Descriptor.Any>)
    .filter((d) => !DescriptorModule.isTransient(d) && DescriptorModule.hasConstructor(d))
    .sort(byName)
    .map((d) => [d.name, describeDescriptor(d)] as const)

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
          return [stateName, isStandardSchema(def) ? describeCodec(def) : null] as const
        })
      ] as const
    })

  return hash64(JSON.stringify({ components, resources, relations, machines: machineEntries }))
}
