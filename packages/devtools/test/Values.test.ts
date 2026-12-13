import { describe, expect, it } from "vitest"
import type * as ValuesModule from "../src/internal/values.ts"

// The value checks are internal to sessions (the package exports no `internal/*`): load the source.
const { cannotChange, issueBesidesNonFinite, issueLine, nonFinitePath } = await import(new URL("../src/internal/values.ts", import.meta.url).href) as typeof ValuesModule

/** The walk as it was before it stopped allocating: `nonFinitePath` must answer as this does. */
const reference = (value: unknown, depth = 6, seen: Set<object> = new Set()): string | undefined => {
  if (typeof value === "number") return Number.isFinite(value) ? undefined : ""
  if (typeof value !== "object" || value === null || depth === 0 || seen.has(value)) return undefined
  seen.add(value)
  for (const [key, entry] of Array.isArray(value) ? value.entries() : Object.entries(value)) {
    const path = reference(entry, depth - 1, seen)
    if (path !== undefined) return `${typeof key === "number" ? `[${key}]` : `.${key}`}${path}`
  }
  return undefined
}

/** A small deterministic generator (mulberry32), so a failure names a value that can be made again. */
const generator = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

describe("nonFinitePath", () => {
  it("is the empty path for a non-finite number and undefined for a finite one", () => {
    expect(nonFinitePath(Number.NaN)).toBe("")
    expect(nonFinitePath(Number.POSITIVE_INFINITY)).toBe("")
    expect(nonFinitePath(Number.NEGATIVE_INFINITY)).toBe("")
    expect(nonFinitePath(0)).toBeUndefined()
    expect(nonFinitePath(-1.5)).toBeUndefined()
  })

  it("ignores values that are not numbers, arrays, or objects", () => {
    for (const value of ["NaN", true, null, undefined, 1n, Symbol("x"), () => Number.NaN]) {
      expect(nonFinitePath(value)).toBeUndefined()
    }
  })

  it("names the first field of a flat object and the first index of an array", () => {
    expect(nonFinitePath({ x: 1, y: Number.NaN, z: Number.NaN })).toBe(".y")
    expect(nonFinitePath({ x: 1, y: 2 })).toBeUndefined()
    expect(nonFinitePath([1, Number.POSITIVE_INFINITY, Number.NaN])).toBe("[1]")
    expect(nonFinitePath([1, 2])).toBeUndefined()
    expect(nonFinitePath({})).toBeUndefined()
    expect(nonFinitePath([])).toBeUndefined()
  })

  it("walks nested objects and arrays, joining the path", () => {
    expect(nonFinitePath({ body: { velocity: [0, { dx: Number.NaN }] } })).toBe(".body.velocity[1].dx")
    expect(nonFinitePath([{ a: 1 }, { a: [Number.NEGATIVE_INFINITY] }])).toBe("[1].a[0]")
    expect(nonFinitePath({ name: "a", tags: ["x"], at: { x: 1, y: 2 } })).toBeUndefined()
  })

  it("reads own enumerable keys only, and the indices of a typed array as keys", () => {
    class Point {
      x = 1
      get y(): number { return Number.NaN }
    }
    expect(nonFinitePath(new Point())).toBeUndefined()
    expect(nonFinitePath(Object.create({ inherited: Number.NaN }))).toBeUndefined()
    expect(nonFinitePath(new Float64Array([1, Number.NaN]))).toBe(".1")
    expect(nonFinitePath(new Map([["a", Number.NaN]]))).toBeUndefined()
  })

  it("stops at an object it already visited", () => {
    const loop: { value: number; self?: unknown; list: Array<unknown> } = { value: 1, list: [] }
    loop.self = loop
    loop.list.push(loop, { inner: loop })
    expect(nonFinitePath(loop)).toBeUndefined()
    // A cycle back to the value itself is not walked again: the path is the short one.
    const root: { child: { back?: unknown }; n: number } = { child: {}, n: Number.NaN }
    root.child.back = root
    expect(nonFinitePath(root)).toBe(".n")
    const list: Array<unknown> = [[], Number.NaN]
    ;(list[0] as Array<unknown>).push(list)
    expect(nonFinitePath(list)).toBe("[1]")
    const shared = { n: Number.NaN }
    expect(nonFinitePath({ first: shared, second: shared })).toBe(".first.n")
    const sharedFinite = { n: 1 }
    expect(nonFinitePath({ first: sharedFinite, second: sharedFinite, third: Number.NaN })).toBe(".third")
  })

  it("stops at the depth it is given, and still reads a number at that depth", () => {
    const nested = { a: { b: { c: Number.NaN } } }
    expect(nonFinitePath(nested)).toBe(".a.b.c")
    expect(nonFinitePath(nested, 3)).toBe(".a.b.c")
    expect(nonFinitePath(nested, 2)).toBeUndefined()
    expect(nonFinitePath(nested, 0)).toBeUndefined()
    expect(nonFinitePath(Number.NaN, 0)).toBe("")
    let deep: unknown = Number.NaN
    for (let level = 0; level < 6; level++) deep = { next: deep }
    expect(nonFinitePath(deep)).toBe(".next.next.next.next.next.next")
    expect(nonFinitePath({ next: deep })).toBeUndefined()
  })

  it("answers as the walk it replaced, on 20,000 generated values", () => {
    const random = generator(7)
    const pool: Array<object> = []
    const make = (depth: number): unknown => {
      const roll = random()
      if (roll < 0.3) return Math.floor(random() * 10)
      if (roll < 0.36) return [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY][Math.floor(random() * 3)]
      if (roll < 0.46) return ["text", true, null, undefined, 1n][Math.floor(random() * 5)]
      if (roll < 0.52 && pool.length > 0) return pool[Math.floor(random() * pool.length)]
      if (depth === 0) return 0
      const size = Math.floor(random() * 4)
      if (roll < 0.74) {
        const list: Array<unknown> = []
        pool.push(list)
        for (let index = 0; index < size; index++) list.push(make(depth - 1))
        // A hole reads as undefined.
        if (random() < 0.1) list.length += 1
        return list
      }
      if (roll < 0.78) return new Float64Array([1, random() < 0.5 ? Number.NaN : 2])
      if (roll < 0.8) return new Map([["a", Number.NaN]])
      // Sometimes an object with an inherited enumerable key and a non-enumerable own one, which neither walk reads.
      const record: Record<string, unknown> = random() < 0.1 ? Object.create({ inherited: Number.NaN }) as Record<string, unknown> : {}
      pool.push(record)
      // Index-like keys come first in both walks, whatever order they were added in.
      for (let index = 0; index < size; index++) record[["x", "y", "2", "0", "name"][Math.floor(random() * 5)]!] = make(depth - 1)
      if (random() < 0.1) Object.defineProperty(record, "hidden", { value: Number.NaN, enumerable: false })
      // A cycle.
      if (random() < 0.1) record["self"] = record
      return record
    }
    let found = 0
    for (let index = 0; index < 20_000; index++) {
      const value = make(8)
      const expected = reference(value)
      if (expected !== undefined) found += 1
      expect(nonFinitePath(value)).toBe(expected)
      expect(nonFinitePath(value, 2)).toBe(reference(value, 2))
    }
    // Both answers occur often.
    expect(found).toBeGreaterThan(2_000)
    expect(found).toBeLessThan(18_000)
  })
})

describe("cannotChange", () => {
  // A typed array with elements cannot be frozen: the runtime's freeze skips it too.
  const frozen = <T>(value: T): T => ArrayBuffer.isView(value) ? value : Object.freeze(value)

  it("is true for a primitive", () => {
    for (const value of [0, Number.NaN, "text", true, null, undefined, 1n, Symbol("x")]) expect(cannotChange(value)).toBe(true)
  })

  it("is true for a frozen plain object or array of values that cannot change, at any depth it walks", () => {
    expect(cannotChange(frozen({}))).toBe(true)
    expect(cannotChange(frozen([]))).toBe(true)
    expect(cannotChange(frozen({ hp: 1, at: frozen({ x: 0, y: 0 }), tags: frozen(["a", frozen({ n: 1 })]) }))).toBe(true)
    expect(cannotChange(frozen(Object.assign(Object.create(null) as object, { hp: 1 })))).toBe(true)
  })

  it("is false for an object or array that is not frozen, at any depth", () => {
    expect(cannotChange({})).toBe(false)
    expect(cannotChange([])).toBe(false)
    expect(cannotChange(frozen({ at: { x: 0 } }))).toBe(false)
    expect(cannotChange(frozen([frozen([1]), [2]]))).toBe(false)
    // Sealed is not frozen: its fields can be written.
    expect(cannotChange(Object.seal({ hp: 1 }))).toBe(false)
  })

  it("is false for what a freeze leaves writable: a Map, a Set, a Date, a typed array, a class instance, a function", () => {
    class Purse {
      #gold = 0
      add(): void { this.#gold += 1 }
      get gold(): number { return this.#gold }
    }
    for (const value of [new Map(), new Set(), new Date(0), new Float32Array(1), new Purse(), () => 1]) {
      expect(cannotChange(frozen(value))).toBe(false)
      // And inside a frozen plain value.
      expect(cannotChange(frozen({ held: frozen(value) }))).toBe(false)
      expect(cannotChange(frozen([frozen(value)]))).toBe(false)
    }
  })

  it("is false for a getter, a hidden or symbol-keyed field that can change, and past the depth it walks", () => {
    let hp = 1
    expect(cannotChange(frozen({ get hp() { return hp++ } }))).toBe(false)
    expect(cannotChange(frozen(Object.defineProperty({}, "hidden", { value: new Map(), enumerable: false })))).toBe(false)
    expect(cannotChange(frozen({ [Symbol("bag")]: new Set() }))).toBe(false)
    expect(cannotChange(frozen(Object.defineProperty({}, "hidden", { value: 1, enumerable: false })))).toBe(true)
    let deep: unknown = 1
    for (let level = 0; level < 6; level++) deep = frozen({ next: deep })
    expect(cannotChange(deep)).toBe(true)
    expect(cannotChange(frozen({ next: deep }))).toBe(false)
    const loop: { self?: unknown } = {}
    loop.self = loop
    expect(cannotChange(frozen(loop))).toBe(false)
  })
})

describe("issueBesidesNonFinite", () => {
  const issue = (message: string, ...path: ReadonlyArray<PropertyKey | { readonly key: PropertyKey }>) => ({ message, path })

  it("is undefined when each issue is at a NaN or an infinite number of the value", () => {
    expect(issueBesidesNonFinite(Number.NaN, [{ message: "expected number" }])).toBeUndefined()
    expect(issueBesidesNonFinite(Number.POSITIVE_INFINITY, [issue("expected finite")])).toBeUndefined()
    expect(issueBesidesNonFinite({ at: Number.NaN, to: [1, Number.NEGATIVE_INFINITY] }, [issue("a", "at"), issue("b", "to", { key: 1 })])).toBeUndefined()
    expect(issueBesidesNonFinite(Number.NaN, [])).toBeUndefined()
  })

  it("is the first issue at anything else", () => {
    const value = { at: Number.NaN, hp: -3, to: [1, 2] }
    expect(issueBesidesNonFinite(value, [issue("a", "at"), issue("b", "hp"), issue("c", "to", 0)])).toEqual(issue("b", "hp"))
    // An issue of the whole value, of a field that is missing, and of a path through a number are not about the NaN.
    expect(issueBesidesNonFinite(value, [issue("whole")])).toEqual(issue("whole"))
    expect(issueBesidesNonFinite(value, [issue("a", "at"), issue("missing", "name")])).toEqual(issue("missing", "name"))
    expect(issueBesidesNonFinite(value, [issue("past", "at", "x")])).toEqual(issue("past", "at", "x"))
    expect(issueBesidesNonFinite(null, [issue("null", "at")])).toEqual(issue("null", "at"))
  })
})

describe("issueLine", () => {
  it("is the path, when the issue has one, then the message", () => {
    expect(issueLine({ message: "Too small" })).toBe("Too small")
    expect(issueLine({ message: "Too small", path: [] })).toBe("Too small")
    expect(issueLine({ message: "Too small", path: ["at", { key: 0 }, "x"] })).toBe("at.0.x: Too small")
    expect(issueLine(undefined)).toBe("the schema rejected it")
  })
})
