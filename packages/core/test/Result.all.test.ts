import { describe, expect, it } from "vitest"
import { Result } from "@typeonce/ritmo"

/** A Result that notes each read of `ok`, as the failed raw write of a debug runtime does. */
const noting = <Value, Error>(result: Result.Result<Value, Error>, reads: Array<string>, name: string): Result.Result<Value, Error> =>
  new Proxy(result, {
    get: (target, key, receiver) => {
      if (key === "ok") reads.push(name)
      return Reflect.get(target, key, receiver) as unknown
    }
  })

describe("Result.all", () => {
  it("collects the values of an array in order, and of a record under its keys", () => {
    expect(Result.all([Result.success(1), Result.success("two")])).toEqual({ ok: true, value: [1, "two"] })
    expect(Result.all({ a: Result.success(1), b: Result.success("two") })).toEqual({ ok: true, value: { a: 1, b: "two" } })
    expect(Result.all([])).toEqual({ ok: true, value: [] })
    expect(Result.all({})).toEqual({ ok: true, value: {} })
  })

  it("answers with the first failure", () => {
    expect(Result.all([Result.success(1), Result.failure("first"), Result.failure("second")])).toEqual({ ok: false, error: "first" })
    expect(Result.all({ a: Result.success(1), b: Result.failure("first"), c: Result.failure("second") })).toEqual({ ok: false, error: "first" })
  })

  it("leaves out a record entry that is undefined", () => {
    const optional: { a: Result.Result<number, string>; b?: Result.Result<number, string> } = { a: Result.success(1), b: undefined as never }
    expect(Result.all(optional)).toEqual({ ok: true, value: { a: 1 } })
  })

  it("answers with the first failure when an entry after it is missing", () => {
    // The types do not allow these entries; a sparse array or an unchecked index makes them, and the reads after
    // the first failure threw on them.
    const failed = Result.failure("first")
    const sparse: Array<Result.Result<number, string>> = [failed]
    sparse[3] = Result.failure("last")
    expect(Result.all(sparse)).toEqual({ ok: false, error: "first" })
    expect(Result.all([failed, undefined as never])).toEqual({ ok: false, error: "first" })
    expect(Result.all([failed, null as never])).toEqual({ ok: false, error: "first" })
    expect(Result.all({ a: failed, b: undefined as never, c: null as never })).toEqual({ ok: false, error: "first" })
  })

  it("reads ok of every Result it is given, once, also of those after the first failure", () => {
    for (const form of ["array", "record"] as const) {
      const reads: Array<string> = []
      const a = noting(Result.success(1), reads, "a")
      const b = noting(Result.failure("b"), reads, "b")
      const c = noting(Result.failure("c"), reads, "c")
      const d = noting(Result.success(4), reads, "d")
      const all = form === "array" ? Result.all([a, b, c, d]) : Result.all({ a, b, c, d })
      expect(all).toEqual({ ok: false, error: "b" })
      expect(reads).toEqual(["a", "b", "c", "d"])
    }
  })
})
