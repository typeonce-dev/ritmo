/** Value checks used by sessions. */
import type * as Debug from "@typeonce/ritmo/Debug"

// V8 answers this call from the `for in` loop's own key list, which it does not do for `Object.hasOwn`: half the time on a flat object.
const hasOwnProperty = Object.prototype.hasOwnProperty

/**
 * The path of the first NaN or infinite number inside a value (`""` for the
 * value itself), or `undefined`. Walks arrays and the own enumerable
 * properties of objects; stops at `depth` levels and at objects already
 * visited.
 */
export const nonFinitePath = (value: unknown, depth = 6, seen?: Set<object>): string | undefined => {
  if (typeof value === "number") return Number.isFinite(value) ? undefined : ""
  if (typeof value !== "object" || value === null || depth === 0) return undefined
  if (seen !== undefined) {
    if (seen.has(value)) return undefined
    seen.add(value)
  }
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index++) {
      const entry: unknown = value[index]
      let path: string | undefined
      if (typeof entry === "number") {
        path = Number.isFinite(entry) ? undefined : ""
      } else if (typeof entry === "object" && entry !== null) {
        // The set of visited objects exists once a value nests one: a flat value, which most writes are, allocates nothing.
        seen ??= new Set<object>([value])
        path = nonFinitePath(entry, depth - 1, seen)
      }
      if (path !== undefined) return `[${index}]${path}`
    }
    return undefined
  }
  // `for in` with the own-key test reads the keys `Object.keys` lists, in its order, without making the array.
  for (const key in value) {
    if (!hasOwnProperty.call(value, key)) continue
    const entry = (value as Readonly<Record<string, unknown>>)[key]
    let path: string | undefined
    if (typeof entry === "number") {
      path = Number.isFinite(entry) ? undefined : ""
    } else if (typeof entry === "object" && entry !== null) {
      seen ??= new Set<object>([value])
      path = nonFinitePath(entry, depth - 1, seen)
    }
    if (path !== undefined) return `.${key}${path}`
  }
  return undefined
}

/**
 * Whether a value a debug runtime stored can no longer change: a primitive,
 * or a frozen plain object or array whose every own property holds such a
 * value. The runtime's freeze leaves the contents of a `Map`, a `Set`, a
 * `Date`, and a typed array writable, and reaches no private state of a
 * class instance, so those can change in place with no write.
 */
export const cannotChange = (value: unknown, depth = 6): boolean => {
  if (typeof value !== "object" || value === null) return typeof value !== "function"
  if (depth === 0 || !Object.isFrozen(value)) return false
  const prototype: unknown = Object.getPrototypeOf(value)
  if (prototype !== (Array.isArray(value) ? Array.prototype : Object.prototype) && prototype !== null) return false
  for (const key of Reflect.ownKeys(value)) {
    const property = Object.getOwnPropertyDescriptor(value, key)!
    // A getter can answer differently each time.
    if (!("value" in property) || !cannotChange(property.value, depth - 1)) return false
  }
  return true
}

/** One issue of a rejected value on one line: its path, when it has one, then its message. */
export const issueLine = (issue: Issue | undefined): string => {
  if (issue === undefined) return "the schema rejected it"
  const path = (issue.path ?? []).map(segmentKey).map(String).join(".")
  return path === "" ? issue.message : `${path}: ${issue.message}`
}

type Issue = Debug.SaveRoundTripError extends infer E ? E extends { readonly error: { readonly issues: ReadonlyArray<infer I> } } ? I : never : never

const segmentKey = (segment: NonNullable<Issue["path"]>[number]): PropertyKey =>
  typeof segment === "object" && segment !== null ? segment.key : segment

/** Whether an issue is about a NaN or an infinite number of `value`: its path leads to one. */
const atNonFinite = (value: unknown, issue: Issue): boolean => {
  let at = value
  for (const segment of issue.path ?? []) {
    if (typeof at !== "object" || at === null) return false
    at = (at as Readonly<Record<PropertyKey, unknown>>)[segmentKey(segment)]
  }
  return typeof at === "number" && !Number.isFinite(at)
}

/**
 * The first issue of a rejected value that a NaN or an infinite number in it
 * does not explain, or `undefined` when each issue is about one: that value
 * has its `non-finite-value` warning, and nothing else breaks its save.
 */
export const issueBesidesNonFinite = (value: unknown, issues: ReadonlyArray<Issue>): Issue | undefined => {
  for (const issue of issues) if (!atNonFinite(value, issue)) return issue
  return undefined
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
