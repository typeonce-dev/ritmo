/** Value checks used by sessions. */
import type * as Debug from "@typeonce/ritmo/Debug"

/**
 * The path of the first NaN or infinite number inside a value (`""` for the
 * value itself), or `undefined`. Walks arrays and object properties; stops at
 * `depth` levels and at objects already visited.
 */
export const nonFinitePath = (value: unknown, depth = 6, seen?: Set<object>): string | undefined => {
  if (typeof value === "number") return Number.isFinite(value) ? undefined : ""
  if (typeof value !== "object" || value === null || depth === 0) return undefined
  if (seen !== undefined) {
    if (seen.has(value)) return undefined
    seen.add(value)
  }
  const keys = Array.isArray(value) ? undefined : Object.keys(value)
  const length = keys === undefined ? (value as ReadonlyArray<unknown>).length : keys.length
  for (let index = 0; index < length; index++) {
    const key = keys === undefined ? index : keys[index]!
    const entry = (value as Readonly<Record<string | number, unknown>>)[key]
    let path: string | undefined
    if (typeof entry === "number") {
      path = Number.isFinite(entry) ? undefined : ""
    } else if (typeof entry === "object" && entry !== null) {
      // The set of visited objects exists once a value nests one: a flat value, which most writes are, allocates nothing.
      seen ??= new Set<object>([value])
      path = nonFinitePath(entry, depth - 1, seen)
    }
    if (path !== undefined) return `${keys === undefined ? `[${index}]` : `.${key}`}${path}`
  }
  return undefined
}

/** The first issue of a rejected value on one line: its path, when it has one, then its message. */
export const firstIssue = (error: Debug.SaveRoundTripError & { readonly _tag: "Invalid" | "Unencodable" }): string => {
  const issue = error.error.issues[0]
  if (issue === undefined) return "the schema rejected it"
  const path = (issue.path ?? []).map((segment) => String(typeof segment === "object" && segment !== null ? segment.key : segment)).join(".")
  return path === "" ? issue.message : `${path}: ${issue.message}`
}

/** The names of the components and resources a save holds: the constructed ones (a transient one has no schema and is not saved). */
export const savedOf = (description: Debug.Description): {
  readonly component: ReadonlySet<string>
  readonly resource: ReadonlySet<string>
} => ({
  component: new Set(description.components.filter((entry) => entry.storage === "constructed").map((entry) => entry.name)),
  resource: new Set(description.resources.filter((entry) => entry.storage === "constructed").map((entry) => entry.name))
})

/** The declared ranges (`meta` with `range`) of one descriptor's fields. */
export type FieldRanges = ReadonlyArray<readonly [field: string, min: number, max: number]>

const rangesBy = (entries: ReadonlyArray<{ readonly name: string; readonly meta: Debug.ComponentDescription["meta"] }>): ReadonlyMap<string, FieldRanges> => {
  const ranges = new Map<string, FieldRanges>()
  for (const { name, meta } of entries) {
    const fields = Object.entries(meta).flatMap(([field, entry]) => entry.range === undefined ? [] : [[field, entry.range[0], entry.range[1]] as const])
    if (fields.length > 0) ranges.set(name, fields)
  }
  return ranges
}

/** Every declared field range, by component and by resource name; descriptors without one are left out. */
export const rangesOf = (description: Debug.Description): {
  readonly component: ReadonlyMap<string, FieldRanges>
  readonly resource: ReadonlyMap<string, FieldRanges>
} => ({ component: rangesBy(description.components), resource: rangesBy(description.resources) })
