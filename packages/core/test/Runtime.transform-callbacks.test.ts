import { describe, expect, it } from "vitest"
import { Descriptor, Result, Schema } from "@typeonce/ritmo"

const X = Descriptor.TransientComponent<number>()("Callbacks/X")
const Y = Descriptor.TransientComponent<number>()("Callbacks/Y")
const Mixed = Descriptor.TransientComponent<number | { readonly n: number }>()("Callbacks/Mixed")
const Game = Schema.bind(Schema.fragment({ components: { X, Y, Mixed } }), Schema.defineRoot("Callbacks"))
const Horizontal = Game.Query({ selection: { value: Game.Query.write(X) } })
const Vertical = Game.Query({ selection: { value: Game.Query.write(Y) } })
const Both = Game.Query({ selection: { x: Game.Query.write(X), y: Game.Query.write(Y) } })
const Read = Game.Inspector("Callbacks/Read", {
  queries: { all: Game.Query({ selection: {
    x: Game.Query.read(X), y: Game.Query.read(Y), mixed: Game.Query.read(Mixed)
  } }) }
}, ({ queries }) => queries.all.rows().map((row) => row.values))

// Two complete pages plus a tail. Keep both a numeric and an object page
// so the same callback can leave the dense loop in either direction.
const initial = Array.from({ length: 513 }, (_, i) => ({
  x: i, y: i + 1, mixed: i < 256 ? i : { n: i }
}))
const Seed = Game.System("Callbacks/Seed", {
  commands: Game.System.commands(Game.System.spawns(X, Y, Mixed))
}, ({ commands }) => {
  for (const { x, y, mixed } of initial) commands.spawn(Game.Command.spawn([X, x], [Y, y], [Mixed, mixed]))
})
const make = () => {
  const runtime = Game.Runtime.make({ services: Game.Runtime.services(), checkpoints: 2 }).value
  expect(runtime.tick(Game.Schedule(Seed, Game.Schedule.applyDeferred())).ok).toBe(true)
  return runtime
}

describe("transform callback dispatch", () => {
  it.each([1, 256])("rejects a removed component after another column reuses its page with %i rows", (count) => {
    const runtime = Game.Runtime.make({ services: Game.Runtime.services() }).value
    const Populate = Game.System("Callbacks/Reuse", {
      commands: Game.System.commands(Game.System.spawns(X))
    }, ({ commands }) => {
      for (let i = 0; i < count; i++) commands.spawn(Game.Command.spawn([X, i]))
    })
    expect(runtime.tick(Game.Schedule(Populate, Game.Schedule.applyDeferred())).ok).toBe(true)
    const Move = Game.System("Callbacks/Remove", {
      queries: { all: Game.Query({ selection: { x: Game.Query.read(X) } }) },
      commands: Game.System.commands(Game.System.removes(X), Game.System.inserts(Y))
    }, ({ commands, queries }) => {
      for (const entity of queries.all.each()) commands.remove(entity, X)
      for (const entity of queries.all.each()) commands.insert(entity, [Y, 42])
    })
    const During = Game.Inspector("Callbacks/Moving", {
      queries: { all: Game.Query({ selection: { x: Game.Query.read(X) } }) }
    }, ({ queries: { all } }) => {
      const { x } = all.data
      const entity = all.each()[0]!
      expect(x.get(entity)).toBe(0)
      expect(runtime.tick(Game.Schedule(Move, Game.Schedule.applyDeferred())).ok).toBe(true)
      expect(() => x.get(entity)).toThrow("that lost it")
    })
    runtime.inspect(During)
  })

  it("uses the current closure for each slot, query, system and runtime", () => {
    let offset = 0
    const Shift = Game.System("Callbacks/Shift", {
      queries: { horizontal: Horizontal, vertical: Vertical }
    }, ({ queries }) => {
      const by = offset
      queries.horizontal.transform("value", "value", (x) => x + by)
      queries.vertical.transform("value", "value", (y) => y - by)
    })
    const Mix = Game.System("Callbacks/Mix", { queries: { both: Both } }, ({ queries: { both } }) => {
      both.transform("x", "y", (x, y) => x + y)
      both.transform("y", "x", (y, x) => x - y)
    })
    const schedule = Game.Schedule(Shift, Mix)
    const left = make()
    const right = make()
    for (const runtime of [left, right, left]) {
      const before = runtime.inspect(Read)
      const by = ++offset
      expect(runtime.tick(schedule).ok).toBe(true)
      expect(runtime.inspect(Read)).toEqual(before.map(({ x, y, mixed }) => ({ x: x + y, y: x + by, mixed })))
    }
  })

  it("resumes an outer callback with live input after a nested pass on the same query", () => {
    const runtime = make()
    let calls = 0
    const Update = Game.System("Callbacks/Update", { queries: { both: Both } }, ({ queries: { both } }) => {
      both.transform("x", "y", (x, y) => {
        if (calls++ === 127) both.transform("y", "x", (value, input) => value - input)
        return x + y
      })
    })
    expect(runtime.tick(Game.Schedule(Update)).ok).toBe(true)
    expect(calls).toBe(initial.length)
    // The nested pass sees the written prefix. The outer call already read
    // both values for row 127, and reads the updated Y from row 128 on.
    expect(runtime.inspect(Read)).toEqual(initial.map(({ x, y, mixed }, i) => ({
      x: i <= 127 ? x + y : x + 1, y: i < 127 ? 0 - x : 1, mixed
    })))
  })

  it("sees a nested scaled transform that swaps the input buffer midway through a page", () => {
    const runtime = make()
    let calls = 0
    const Update = Game.System("Callbacks/Scaled", { queries: { both: Both } }, ({ queries: { both } }) => {
      both.transform("x", "y", (x, y) => {
        if (calls++ === 127) both.transform("y", "x", { addScaledBy: 1 })
        return x + y
      })
    })
    const schedule = Game.Schedule(Update)
    const mark = runtime.checkpoint(schedule)
    expect(runtime.tick(schedule).ok).toBe(true)
    expect(calls).toBe(initial.length)
    const rows = runtime.inspect(Read)
    for (const [i, { x, y }] of rows.entries()) {
      expect(y).toBe(i < 127 ? 3 * i + 2 : 2 * i + 1)
      expect(x).toBe(i <= 127 ? 2 * i + 1 : 3 * i + 1)
    }
    expect(runtime.rewind(mark).ok).toBe(true)
    expect(runtime.inspect(Read)).toEqual(initial)
  })

  it("hands off exactly once when a callback changes the representation of its own output", () => {
    const runtime = make()
    const shared = { n: -1 }
    let calls = 0
    const Convert = Game.System("Callbacks/Convert", {
      queries: { all: Game.Query({ selection: { m: Game.Query.write(Mixed) } }) }
    }, ({ queries: { all } }) => {
      const rows = all.each()
      const { m } = all.data
      all.transform("m", "m", (a, b) => {
        const i = calls++
        if (a !== b || a !== initial[i]!.mixed) throw new Error("wrong input or order")
        if (i === 1 || i === 257) {
          m.set(rows[i]!, i === 1 ? shared : -1)
          m.set(rows[i + 1]!, i === 1 ? shared : -1)
          m.set(rows[i + 1]!, initial[i + 1]!.mixed)
        }
        return typeof a === "number" ? a + 1 : a
      })
    })
    const schedule = Game.Schedule(Convert)
    const mark = runtime.checkpoint(schedule)
    expect(runtime.tick(schedule).ok).toBe(true)
    expect(calls).toBe(initial.length)
    const after = runtime.inspect(Read)
    for (const [i, { mixed }] of initial.entries()) {
      expect(after[i]!.mixed).toBe(typeof mixed === "number" ? mixed + 1 : mixed)
    }
    expect(runtime.rewind(mark).ok).toBe(true)
    const restored = runtime.inspect(Read)
    for (const [i, { mixed }] of initial.entries()) expect(restored[i]!.mixed).toBe(mixed)
  })

  it("keeps dense object and numeric originals separate across rolling checkpoints", () => {
    const runtime = make()
    const Advance = Game.System("Callbacks/Advance", {
      queries: { all: Game.Query({ selection: { x: Game.Query.write(X), m: Game.Query.write(Mixed) } }) }
    }, ({ queries: { all } }) => {
      all.transform("x", "x", (x) => x + 1)
      all.transform("m", "m", (m) => typeof m === "number" ? m + 1 : { n: m.n + 1 })
    })
    const schedule = Game.Schedule(Advance)
    const marks = []
    const snapshots = []
    for (let i = 0; i < 6; i++) {
      snapshots.push(runtime.inspect(Read))
      marks.push(runtime.checkpoint(schedule))
      expect(runtime.tick(schedule).ok).toBe(true)
    }
    expect(runtime.rewind(marks[3]!).ok).toBe(false)
    for (const i of [5, 4, 4]) {
      expect(runtime.rewind(marks[i]!).ok).toBe(true)
      const rows = runtime.inspect(Read)
      for (const [id, row] of rows.entries()) {
        expect(row.x).toBe(id + i)
        expect(row.mixed).toBe(snapshots[i]![id]!.mixed)
      }
      expect(runtime.tick(schedule).ok).toBe(true)
    }
  })

  it.each([1, 513])("refreshes live inspector slots across a nested rewind with %i rows", (count) => {
    const runtime = Game.Runtime.make({ services: Game.Runtime.services(), checkpoints: 2 }).value
    const Populate = Game.System("Callbacks/BeforeSeed", {
      commands: Game.System.commands(Game.System.spawns(X, Y, Mixed))
    }, ({ commands }) => {
      for (let i = 0; i < count; i++) commands.spawn(Game.Command.spawn([X, 128], [Y, 129], [Mixed, { n: 42 }]))
    })
    expect(runtime.tick(Game.Schedule(Populate, Game.Schedule.applyDeferred())).ok).toBe(true)
    const Move = Game.System("Callbacks/BeforeInspection", {
      queries: { both: Both, objects: Game.Query({ selection: { m: Game.Query.write(Mixed) } }) }
    }, ({ queries: { both, objects } }) => {
      both.transform("x", "y", (x, y) => x + y)
      objects.transform("m", "m", () => ({ n: 99 }))
    })
    const schedule = Game.Schedule(Move)
    const mark = runtime.checkpoint(schedule)
    expect(runtime.tick(schedule).ok).toBe(true)
    const Inner = Game.Inspector("Callbacks/Inner", {
      queries: { all: Game.Query({ selection: { mixed: Game.Query.read(Mixed) } }) }
    }, ({ queries: { all } }) => {
      const { mixed } = all.data
      const entity = all.each()[0]!
      const before = mixed.get(entity)
      expect(runtime.rewind(mark).ok).toBe(true)
      return [before, mixed.get(entity)]
    })
    const During = Game.Inspector("Callbacks/During", {
      queries: { all: Game.Query({ selection: { x: Game.Query.read(X) } }) }
    }, ({ queries: { all } }) => {
      const { x } = all.data
      const entity = all.each()[0]!
      const before = x.get(entity)
      const values = runtime.inspect(Inner)
      return [before, x.get(entity), ...values]
    })
    expect(runtime.inspect(During)).toEqual([257, 128, { n: 99 }, { n: 42 }])
  })

  it("gives restored numeric pages private markers before a representation change", () => {
    const runtime = Game.Runtime.make({ services: Game.Runtime.services(), checkpoints: 2 }).value
    const Populate = Game.System("Callbacks/Markers", {
      commands: Game.System.commands(Game.System.spawns(X, Y, Mixed))
    }, ({ commands }) => {
      for (let i = 0; i < 513; i++) commands.spawn(Game.Command.spawn([X, i], [Y, i], [Mixed, i]))
    })
    expect(runtime.tick(Game.Schedule(Populate, Game.Schedule.applyDeferred())).ok).toBe(true)
    const Move = Game.System("Callbacks/MarkersMove", {
      queries: { all: Game.Query({ selection: { m: Game.Query.write(Mixed), x: Game.Query.read(X) } }) }
    }, ({ queries: { all } }) => {
      all.transform("m", "x", (_, x) => x + 1)
    })
    const Change = Game.System("Callbacks/MarkersChange", {
      queries: { all: Game.Query({ selection: { m: Game.Query.write(Mixed) } }) }
    }, ({ queries: { all } }) => {
      all.data.m.set(all.each()[3]!, { n: 42 })
    })
    const schedule = Game.Schedule(Move)
    const first = runtime.checkpoint(schedule)
    expect(runtime.tick(schedule).ok).toBe(true)
    const second = runtime.checkpoint(schedule)
    expect(runtime.tick(schedule).ok).toBe(true)
    expect(runtime.rewind(second).ok).toBe(true)
    expect(runtime.tick(Game.Schedule(Change)).ok).toBe(true)
    const rows = runtime.inspect(Read)
    expect(rows[3]!.mixed).toEqual({ n: 42 })
    expect(rows[259]!.mixed).toBe(260)
    expect(runtime.rewind(first).ok).toBe(true)
    expect(runtime.inspect(Read).map((row) => row.mixed)).toEqual(Array.from({ length: 513 }, (_, i) => i))
  })

  it("isolates grouped numeric pages across swaps, failed writes and repeated rewind", () => {
    const runtime = Game.Runtime.make({ services: Game.Runtime.services(), checkpoints: 2 }).value
    const count = 49 * 256 + 3
    const Populate = Game.System("Callbacks/Populate", {
      commands: Game.System.commands(Game.System.spawns(X, Y, Mixed))
    }, ({ commands }) => {
      for (let i = 0; i < count; i++) commands.spawn(Game.Command.spawn([X, i], [Y, i + 1], [Mixed, i]))
    })
    expect(runtime.tick(Game.Schedule(Populate, Game.Schedule.applyDeferred())).ok).toBe(true)
    let fail = true
    const Move = Game.System("Callbacks/Move", { queries: { both: Both } }, ({ queries: { both } }) => {
      both.transform("x", "y", { addScaledBy: 2 })
      both.transform("y", "x", (y, x) => y - x)
      return fail ? Result.failure("retry") : Result.success(undefined)
    })
    const schedule = Game.Schedule(Move)
    const before = runtime.inspect(Read)
    const mark = runtime.checkpoint(schedule)
    const after = before.map(({ x, y, mixed }) => ({ x: x + 2 * y, y: -x - y, mixed }))
    for (let attempt = 0; attempt < 2; attempt++) {
      fail = true
      expect(runtime.tick(schedule).ok).toBe(false)
      expect(runtime.inspect(Read)).toEqual(before)
      fail = false
      expect(runtime.tick(schedule).ok).toBe(true)
      expect(runtime.inspect(Read)).toEqual(after)
      expect(runtime.rewind(mark).ok).toBe(true)
      expect(runtime.inspect(Read)).toEqual(before)
    }
  })

  it.each([0, 256, 512])("unwinds writes through aliases at row %i and preserves the preceding system", (stop) => {
    const runtime = make()
    const Commit = Game.System("Callbacks/Commit", { queries: { h: Horizontal } }, ({ queries }) => {
      queries.h.transform("value", "value", (x) => x + 1)
    })
    let calls = 0
    const Fail = Game.System("Callbacks/Fail", { queries: { both: Both } }, ({ queries: { both } }) => {
      const rows = both.each()
      both.transform("x", "y", (x, y) => {
        const i = calls++
        if (i === stop) {
          both.data.x.set(rows[i]!, -0)
          both.data.y.set(rows[i]!, NaN)
          throw new Error("stop here")
        }
        return x + y
      })
    })
    expect(() => runtime.tick(Game.Schedule(Commit, Fail))).toThrow("stop here")
    expect(calls).toBe(stop + 1)
    const committed = initial.map(({ x, y, mixed }) => ({ x: x + 1, y, mixed }))
    expect(runtime.inspect(Read)).toEqual(committed)
    const Reject = Game.System("Callbacks/Reject", { queries: { both: Both } }, ({ queries: { both } }) => {
      both.transform("x", "y", (x, y) => x - y)
      both.transform("y", "x", (y, x) => x - y)
      return Result.failure("retry")
    })
    expect(runtime.tick(Game.Schedule(Reject)).ok).toBe(false)
    expect(runtime.inspect(Read)).toEqual(committed)
  })
})
