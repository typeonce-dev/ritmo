import { describe, expect, it } from "vitest"
import type * as ValuesModule from "../src/internal/values.ts"

// The value checks are internal to sessions (the package exports no `internal/*`): load the source.
const { nonFinitePath } = await import(new URL("../src/internal/values.ts", import.meta.url).href) as typeof ValuesModule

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
})
