/**
 * A value that is not a number, written to a component stored as numbers.
 *
 * A schema that decodes `0` and refuses `null`, `undefined` and `true` is
 * stored in a `Float64Array`, which holds numbers only. Its type can still
 * name `null` (`z.number().nullable().refine(...)` refuses the `null` its type
 * allows), and a cast gets any value past the type: the array then stores 0
 * for `null`, 1 for `true`, and NaN for `undefined`, and throws nothing. A
 * debug runtime reports it with the `non-number-written` lint on the paths
 * that are handed the value: `queries.x.write` and `update`, and a spawn or
 * an insert.
 */
import { describe, expect, it } from "vitest"
import { z } from "zod"
import { Debug, Descriptor, HostClock, Result, Schema } from "@typeonce/ritmo"

/** Typed `number | null`, and refuses `null`: a `Float64Array` column. */
const Maybe = Descriptor.ConstructedComponent(z.number().nullable().refine((value) => value !== null && Number.isFinite(value)))("NonNumber/Maybe")
/** A struct whose `armor` field is such a schema too, beside a string field. A struct's number field is typed `number` alone, so only a cast writes anything else. */
const Gear = Descriptor.ConstructedComponent({
  armor: z.number().nullable().refine((value) => value !== null),
  name: z.string()
})("NonNumber/Gear")
/** Takes the numbers up to 0.5: it refuses the 1 that `true` is stored as. */
const Low = Descriptor.ConstructedComponent(z.number().nullable().refine((value) => value !== null && value <= 0.5))("NonNumber/Low")
/** A struct whose `armor` declares a range that leaves 0 out. */
const Plate = Descriptor.ConstructedComponent({ armor: z.number(), name: z.string() })("NonNumber/Plate", { meta: { armor: { range: [1, 100] } } })
/** What the lint's fix says to write when `null` is a value: a schema that takes it, stored in an array. */
const Nullable = Descriptor.ConstructedComponent(z.number().nullable())("NonNumber/Nullable")

const Root = Schema.defineRoot("NonNumber")
const Game = Schema.bind(Schema.fragment({ components: { Maybe, Gear, Nullable, Low, Plate } }), Root)
const Flow = Game.StateMachine("NonNumber/Flow", { Playing: {}, Menu: {} })

const Units = Game.Query({ selection: { maybe: Game.Query.write(Maybe), gear: Game.Query.write(Gear), nullable: Game.Query.write(Nullable) } })
const spawns = Game.System.spawns(Maybe, Gear, Nullable)

const Seed = Game.System("NonNumber/Seed", { commands: Game.System.commands(spawns) }, ({ commands }) => {
  for (let n = 1; n <= 3; n++) commands.spawn(Game.Command.spawn([Maybe, n], [Gear, { armor: n, name: `unit ${n}` }], [Nullable, n]))
})

const make = (debug: boolean) => {
  const made = Game.Runtime.make({
    services: Game.Runtime.services(),
    machines: Game.Runtime.machines(Game.Runtime.machine(Flow, { _tag: "Playing" })),
    ...(debug ? { debug: Debug.enable({ hostClock: HostClock.test() }) } : {})
  })
  if (!made.ok) throw new Error("the runtime was not made")
  expect(made.value.tick(Game.Schedule(Seed, Game.Schedule.applyDeferred())).ok).toBe(true)
  return made.value
}
const makeDebug = () => {
  const runtime = make(true)
  if (!("debug" in runtime) || runtime.debug === undefined) throw new Error("a debug runtime has a handle")
  return runtime
}
type DebugRuntime = ReturnType<typeof makeDebug>

const lintsOf = (runtime: DebugRuntime) => runtime.debug.describe().lints.filter((lint) => lint.code === "non-number-written")
const messages = (runtime: DebugRuntime): Array<string> => lintsOf(runtime).map((lint) => lint.message)

const Rows = Game.Inspector("NonNumber/Rows", { queries: { units: Game.Query({ selection: { maybe: Game.Query.read(Maybe), gear: Game.Query.read(Gear), nullable: Game.Query.read(Nullable) } }) } }, ({ queries }) =>
  queries.units.rows().map((row) => row.values))
const maybes = (runtime: ReturnType<typeof make>): Array<unknown> => runtime.inspect(Rows).map((values) => values.maybe)

/** A system that writes `value` to the first unit's `Maybe` with `queries.x.write`. */
const writes = (name: string, value: unknown) => Game.System(name, { queries: { units: Units } }, ({ queries }) => {
  for (const { entities } of queries.units.each()) {
    const first = queries.units.get(entities[0]!)
    if (first.ok) queries.units.write(first.value, "maybe", value as never)
  }
})

describe("a value that is not a number, written to a component stored as numbers", () => {
  it("reports null written with queries.x.write, a value the schema's type allows, with the system, the component and what was stored", () => {
    const runtime = makeDebug()
    const Clear = Game.System("NonNumber/Clear", { queries: { units: Units } }, ({ queries }) => {
      for (const { entities } of queries.units.each()) {
        const first = queries.units.get(entities[0]!)
        // No cast: the type of the schema is `number | null`.
        if (first.ok) queries.units.write(first.value, "maybe", null)
      }
    })
    expect(runtime.tick(Game.Schedule(Clear)).ok).toBe(true)
    expect(maybes(runtime)).toEqual([0, 2, 3])
    const lints = lintsOf(runtime)
    expect(lints).toHaveLength(1)
    expect(lints[0]).toMatchObject({ severity: "warning", code: "non-number-written", subject: "NonNumber/Clear" })
    expect(lints[0]!.message).toBe(
      "NonNumber/Clear wrote null to NonNumber/Maybe with queries.x.write or update (once): NonNumber/Maybe is stored as numbers, so 0 was stored instead"
    )
    expect(lints[0]!.fix).toContain("write a number in NonNumber/Clear")
    expect(runtime.tick(Game.Schedule(Clear)).ok).toBe(true)
    expect(runtime.tick(Game.Schedule(Clear)).ok).toBe(true)
    expect(messages(runtime)).toEqual([
      "NonNumber/Clear wrote null to NonNumber/Maybe with queries.x.write or update (3 times): NonNumber/Maybe is stored as numbers, so 0 was stored instead"
    ])
  })

  it("reports what queries.x.update returns, and the field of a struct", () => {
    const runtime = makeDebug()
    const Strip = Game.System("NonNumber/Strip", { queries: { units: Units } }, ({ queries }) => {
      for (const { entities } of queries.units.each()) {
        const first = queries.units.get(entities[0]!)
        if (!first.ok) continue
        queries.units.update(first.value, "maybe", () => null)
        queries.units.update(first.value, "gear", (gear) => ({ ...gear, armor: null as never }))
        queries.units.write(first.value, "gear", { armor: true as never, name: "plate" })
      }
    })
    expect(runtime.tick(Game.Schedule(Strip)).ok).toBe(true)
    expect(runtime.inspect(Rows)[0]).toEqual({ maybe: 0, gear: { armor: 1, name: "plate" }, nullable: 1 })
    expect(messages(runtime)).toEqual([
      "NonNumber/Strip wrote null to NonNumber/Maybe with queries.x.write or update (once): NonNumber/Maybe is stored as numbers, so 0 was stored instead",
      "NonNumber/Strip wrote null to NonNumber/Gear.armor with queries.x.write or update (once): NonNumber/Gear.armor is stored as numbers, so 0 was stored instead",
      "NonNumber/Strip wrote a boolean to NonNumber/Gear.armor with queries.x.write or update (once): NonNumber/Gear.armor is stored as numbers, so 1 was stored instead"
    ])
  })

  it("names each kind of value a cast gets past the type, and what a number column makes of it", () => {
    const runtime = makeDebug()
    const cases: ReadonlyArray<readonly [unknown, string, string]> = [
      [true, "a boolean", "1"],
      [false, "a boolean", "0"],
      ["12", "a string", "12"],
      ["", "a string", "0"],
      [" 3 ", "a string", "3"]
    ]
    cases.forEach(([value], at) => {
      expect(runtime.tick(Game.Schedule(writes(`NonNumber/Cast${at}`, value))).ok).toBe(true)
    })
    // One entry for a system and a kind of value: the two booleans are two systems here.
    expect(messages(runtime)).toEqual(cases.map(([, kind, stored], at) =>
      `NonNumber/Cast${at} wrote ${kind} to NonNumber/Maybe with queries.x.write or update (once): NonNumber/Maybe is stored as numbers, so ${stored} was stored instead`))
  })

  it("reports the value of a spawn and of an insert when it is applied, under the system that queued it", () => {
    const runtime = makeDebug()
    const Queue = Game.System("NonNumber/Queue", { queries: { units: Units }, commands: Game.System.commands(spawns, Game.System.inserts(Maybe, Gear)) }, ({ queries, commands }) => {
      commands.spawn(Game.Command.spawn([Maybe, null], [Gear, { armor: 1, name: "a" }], [Nullable, null]))
      commands.spawn(Game.Command.spawn([Maybe, undefined as never], [Gear, { armor: null as never, name: "b" }], [Nullable, 1]))
      for (const { entities } of queries.units.each()) {
        commands.insert(entities[0]!, [Maybe, null])
        commands.insert(entities[1]!, [Gear, { armor: "9" as never, name: "c" }])
      }
    })
    expect(runtime.tick(Game.Schedule(Queue)).ok).toBe(true)
    // Queued, not stored yet.
    expect(messages(runtime)).toEqual([])
    expect(runtime.tick(Game.Schedule(Game.System("NonNumber/Other", {}, () => {}), Game.Schedule.applyDeferred())).ok).toBe(true)
    expect(runtime.inspect(Rows)).toEqual([
      { maybe: 0, gear: { armor: 1, name: "unit 1" }, nullable: 1 },
      { maybe: 2, gear: { armor: 9, name: "c" }, nullable: 2 },
      { maybe: 3, gear: { armor: 3, name: "unit 3" }, nullable: 3 },
      { maybe: 0, gear: { armor: 1, name: "a" }, nullable: null },
      { maybe: Number.NaN, gear: { armor: 0, name: "b" }, nullable: 1 }
    ])
    expect(messages(runtime)).toEqual([
      "NonNumber/Queue wrote null to NonNumber/Maybe in a spawn or insert (2 times): NonNumber/Maybe is stored as numbers, so 0 was stored instead",
      "NonNumber/Queue wrote undefined to NonNumber/Maybe in a spawn or insert (once): NonNumber/Maybe is stored as numbers, so NaN was stored instead",
      "NonNumber/Queue wrote null to NonNumber/Gear.armor in a spawn or insert (once): NonNumber/Gear.armor is stored as numbers, so 0 was stored instead",
      "NonNumber/Queue wrote a string to NonNumber/Gear.armor in a spawn or insert (once): NonNumber/Gear.armor is stored as numbers, so 9 was stored instead"
    ])
  })

  it("reports the value that is stored when a spawn or an insert names a component twice: the last one", () => {
    const runtime = makeDebug()
    const Twice = Game.System("NonNumber/Twice", { queries: { units: Units }, commands: Game.System.commands(spawns, Game.System.inserts(Maybe)) }, ({ queries, commands }) => {
      commands.spawn(Game.Command.spawn([Maybe, null], [Gear, { armor: 1, name: "a" }], [Nullable, 1], [Maybe, 7]))
      for (const { entities } of queries.units.each()) commands.insert(entities[0]!, [Maybe, null], [Maybe, 8])
    })
    const Last = Game.System("NonNumber/Last", { queries: { units: Units }, commands: Game.System.commands(spawns, Game.System.inserts(Maybe)) }, ({ queries, commands }) => {
      commands.spawn(Game.Command.spawn([Maybe, 7], [Gear, { armor: 1, name: "a" }], [Nullable, 1], [Maybe, null]))
      for (const { entities } of queries.units.each()) commands.insert(entities[1]!, [Maybe, 8], [Maybe, null])
    })
    expect(runtime.tick(Game.Schedule(Twice, Game.Schedule.applyDeferred())).ok).toBe(true)
    expect(maybes(runtime)).toEqual([8, 2, 3, 7])
    expect(messages(runtime)).toEqual([])
    expect(runtime.tick(Game.Schedule(Last, Game.Schedule.applyDeferred())).ok).toBe(true)
    expect(maybes(runtime)).toEqual([8, 0, 3, 7, 0])
    expect(messages(runtime)).toEqual([
      "NonNumber/Last wrote null to NonNumber/Maybe in a spawn or insert (2 times): NonNumber/Maybe is stored as numbers, so 0 was stored instead"
    ])
  })

  it("reports nothing for an insert on an entity that is gone: nothing was stored", () => {
    const runtime = makeDebug()
    const Both = Game.System("NonNumber/Both", { queries: { units: Units }, commands: Game.System.commands(Game.System.inserts(Maybe), Game.System.despawns(Maybe)) }, ({ queries, commands }) => {
      for (const { entities } of queries.units.each()) {
        commands.despawn(entities[0]!)
        commands.insert(entities[0]!, [Maybe, null])
      }
    })
    expect(runtime.tick(Game.Schedule(Both, Game.Schedule.applyDeferred())).ok).toBe(true)
    expect(messages(runtime)).toEqual([])
  })

  it("reports nothing for a number, whatever number", () => {
    const runtime = makeDebug()
    const Numbers = Game.System("NonNumber/Numbers", { queries: { units: Units }, commands: Game.System.commands(spawns, Game.System.inserts(Maybe)) }, ({ queries, commands }) => {
      for (const { count, entities, maybe, gear } of queries.units.each()) {
        const armor = gear.armor
        for (let i = 0; i < count; i++) {
          maybe[i] = -0
          armor[i] = 1e308
        }
        const first = queries.units.get(entities[0]!)
        if (!first.ok) continue
        for (const value of [0, -0, 1.5, -1e308, Number.MAX_SAFE_INTEGER, Number.MIN_VALUE]) {
          queries.units.write(first.value, "maybe", value)
          queries.units.update(first.value, "maybe", () => value)
          queries.units.write(first.value, "gear", { armor: value, name: "n" })
          commands.insert(entities[1]!, [Maybe, value])
          commands.spawn(Game.Command.spawn([Maybe, value], [Gear, { armor: value, name: "n" }], [Nullable, value]))
        }
      }
    })
    expect(runtime.tick(Game.Schedule(Numbers, Game.Schedule.applyDeferred())).ok).toBe(true)
    expect(messages(runtime)).toEqual([])
  })

  it("reports nothing for a component whose schema takes the value: the fix the lint gives", () => {
    const runtime = makeDebug()
    const Clear = Game.System("NonNumber/ClearNullable", { queries: { units: Units }, commands: Game.System.commands(spawns, Game.System.inserts(Nullable)) }, ({ queries, commands }) => {
      for (const { entities, nullable } of queries.units.each()) {
        const first = queries.units.get(entities[0]!)
        if (first.ok) queries.units.write(first.value, "nullable", null)
        nullable[1] = null
        commands.insert(entities[2]!, [Nullable, null])
      }
    })
    expect(runtime.tick(Game.Schedule(Clear, Game.Schedule.applyDeferred())).ok).toBe(true)
    // Stored as given: the column is an array.
    expect(runtime.inspect(Rows).map((values) => values.nullable)).toEqual([null, null, null])
    expect(messages(runtime)).toEqual([])
  })

  it("counts nothing for a run that failed or threw, whose writes were rolled back", () => {
    const runtime = makeDebug()
    let outcome: "fail" | "throw" | "ok" = "fail"
    const Clear = Game.System("NonNumber/Sometimes", { queries: { units: Units } }, ({ queries }) => {
      for (const { entities } of queries.units.each()) {
        const first = queries.units.get(entities[0]!)
        if (first.ok) queries.units.write(first.value, "maybe", null)
      }
      if (outcome === "throw") throw new Error("boom")
      return outcome === "fail" ? Result.failure("no") : undefined
    })
    const clear = Game.Schedule(Clear)
    expect(runtime.tick(clear).ok).toBe(false)
    expect(maybes(runtime)).toEqual([1, 2, 3])
    expect(messages(runtime)).toEqual([])
    outcome = "throw"
    expect(() => runtime.tick(clear)).toThrow("boom")
    expect(messages(runtime)).toEqual([])
    outcome = "ok"
    expect(runtime.tick(clear).ok).toBe(true)
    expect(messages(runtime)).toEqual([
      "NonNumber/Sometimes wrote null to NonNumber/Maybe with queries.x.write or update (once): NonNumber/Maybe is stored as numbers, so 0 was stored instead"
    ])
  })

  it("a transition phase that rolls back takes the runs it had committed, and one that commits keeps them", () => {
    const runtime = makeDebug()
    const Before = writes("NonNumber/BeforePhase", null)
    const Leaving = writes("NonNumber/Leaving", null)
    let busy = true
    const Busy = Game.System("NonNumber/Busy", {}, () => busy ? Result.failure("busy") : undefined)
    const ToMenu = Game.System("NonNumber/ToMenu", { nextMachines: { flow: Game.System.nextState(Flow) } }, ({ nextMachines }) => {
      nextMachines.flow.set({ _tag: "Menu" })
    })
    const transitions = Game.Schedule.transitions(
      Game.Schedule.onExit(Flow, "Playing", [Leaving]),
      Game.Schedule.onTransition(Flow, ["Playing", "Menu"], [Busy])
    )
    const leave = Game.Schedule(Before, ToMenu, Game.Schedule.applyStateTransitions(transitions))
    expect(runtime.tick(leave).ok).toBe(false)
    expect(lintsOf(runtime).map((lint) => lint.subject)).toEqual(["NonNumber/BeforePhase"])
    busy = false
    expect(runtime.tick(leave).ok).toBe(true)
    const committed = [
      "NonNumber/BeforePhase wrote null to NonNumber/Maybe with queries.x.write or update (2 times): NonNumber/Maybe is stored as numbers, so 0 was stored instead",
      "NonNumber/Leaving wrote null to NonNumber/Maybe with queries.x.write or update (once): NonNumber/Maybe is stored as numbers, so 0 was stored instead"
    ]
    expect(messages(runtime)).toEqual(committed)
    // Back to Playing, and a second leave that is undone: it takes its own run, and leaves the committed one counted.
    const ToPlaying = Game.System("NonNumber/ToPlaying", { nextMachines: { flow: Game.System.nextState(Flow) } }, ({ nextMachines }) => {
      nextMachines.flow.set({ _tag: "Playing" })
    })
    expect(runtime.tick(Game.Schedule(ToPlaying, Game.Schedule.applyStateTransitions(transitions))).ok).toBe(true)
    busy = true
    expect(runtime.tick(Game.Schedule(ToMenu, Game.Schedule.applyStateTransitions(transitions))).ok).toBe(false)
    expect(messages(runtime)).toEqual(committed)
  })

  it("holds one entry for a system, a component and a kind of value, however many it writes", () => {
    const runtime = makeDebug()
    const Clear = writes("NonNumber/Often", null)
    const clear = Game.Schedule(Clear)
    for (let tick = 0; tick < 500; tick++) expect(runtime.tick(clear).ok).toBe(true)
    expect(messages(runtime)).toEqual([
      "NonNumber/Often wrote null to NonNumber/Maybe with queries.x.write or update (500 times): NonNumber/Maybe is stored as numbers, so 0 was stored instead"
    ])
  })
})

describe("what the lint leaves alone", () => {
  it("a value that write or update stores as NaN: the stored number is in the run's trace, where a devtools Session warns non-finite-value for it", () => {
    const runtime = makeDebug()
    expect(runtime.tick(Game.Schedule(writes("NonNumber/Undefined", undefined), writes("NonNumber/Word", "abc"), writes("NonNumber/Object", {}))).ok).toBe(true)
    expect(maybes(runtime)).toEqual([Number.NaN, 2, 3])
    expect(messages(runtime)).toEqual([])
  })

  it("a number the save refuses: a devtools Session warns save-breaking-value for the place while it holds it", () => {
    const runtime = makeDebug()
    const Lows = Game.Query({ selection: { low: Game.Query.write(Low) } })
    const Break = Game.System("NonNumber/Low", { queries: { lows: Lows }, commands: Game.System.commands(Game.System.spawns(Low)) }, ({ queries, commands }) => {
      commands.spawn(Game.Command.spawn([Low, true as never]))
      for (const { entities } of queries.lows.each()) {
        const first = queries.lows.get(entities[0]!)
        if (first.ok) queries.lows.write(first.value, "low", true as never)
      }
    })
    const SpawnLow = Game.System("NonNumber/SpawnLow", { commands: Game.System.commands(Game.System.spawns(Low)) }, ({ commands }) => {
      commands.spawn(Game.Command.spawn([Low, 0.25]))
    })
    expect(runtime.tick(Game.Schedule(SpawnLow, Game.Schedule.applyDeferred())).ok).toBe(true)
    expect(runtime.tick(Game.Schedule(Break, Game.Schedule.applyDeferred())).ok).toBe(true)
    expect(runtime.debug.saveRoundTrip("component", "NonNumber/Low", 1).ok).toBe(false)
    expect(messages(runtime)).toEqual([])
    // The 0 that null is stored as is a number the schema takes: nothing else would ever say so.
    const Clear = Game.System("NonNumber/ClearLow", { queries: { lows: Lows }, commands: Game.System.commands(Game.System.spawns(Low)) }, ({ queries, commands }) => {
      commands.spawn(Game.Command.spawn([Low, null]))
      for (const { entities } of queries.lows.each()) {
        const first = queries.lows.get(entities[0]!)
        if (first.ok) queries.lows.write(first.value, "low", null)
      }
    })
    expect(runtime.tick(Game.Schedule(Clear, Game.Schedule.applyDeferred())).ok).toBe(true)
    expect(messages(runtime)).toEqual([
      "NonNumber/ClearLow wrote null to NonNumber/Low with queries.x.write or update (once): NonNumber/Low is stored as numbers, so 0 was stored instead",
      "NonNumber/ClearLow wrote null to NonNumber/Low in a spawn or insert (once): NonNumber/Low is stored as numbers, so 0 was stored instead"
    ])
  })

  it("a number write or update stores outside the field's declared range: a devtools Session warns out-of-range for it", () => {
    const runtime = makeDebug()
    const Plates = Game.Query({ selection: { plate: Game.Query.write(Plate) } })
    const SpawnPlate = Game.System("NonNumber/SpawnPlate", { commands: Game.System.commands(Game.System.spawns(Plate)) }, ({ commands }) => {
      commands.spawn(Game.Command.spawn([Plate, { armor: 5, name: "a" }]))
    })
    const Strip = Game.System("NonNumber/StripPlate", { queries: { plates: Plates }, commands: Game.System.commands(Game.System.spawns(Plate)) }, ({ queries, commands }) => {
      for (const { entities } of queries.plates.each()) {
        const first = queries.plates.get(entities[0]!)
        // Stored as 0, below the range, and then as 1, inside it.
        if (first.ok) queries.plates.write(first.value, "plate", { armor: null as never, name: "b" })
        if (first.ok) queries.plates.update(first.value, "plate", (plate) => ({ ...plate, armor: true as never }))
      }
      // A command's value is checked against the range as given, and null is in no range.
      commands.spawn(Game.Command.spawn([Plate, { armor: null as never, name: "c" }]))
    })
    expect(runtime.tick(Game.Schedule(SpawnPlate, Game.Schedule.applyDeferred())).ok).toBe(true)
    expect(runtime.tick(Game.Schedule(Strip, Game.Schedule.applyDeferred())).ok).toBe(true)
    expect(messages(runtime)).toEqual([
      "NonNumber/StripPlate wrote a boolean to NonNumber/Plate.armor with queries.x.write or update (once): NonNumber/Plate.armor is stored as numbers, so 1 was stored instead",
      "NonNumber/StripPlate wrote null to NonNumber/Plate.armor in a spawn or insert (once): NonNumber/Plate.armor is stored as numbers, so 0 was stored instead"
    ])
  })

  it("an assignment to a batch column, which is the typed array itself: nothing is handed the value", () => {
    const runtime = makeDebug()
    const Assign = Game.System("NonNumber/Assign", { queries: { units: Units } }, ({ queries }) => {
      for (const { maybe, gear } of queries.units.each()) {
        maybe[0] = null
        gear.armor[1] = true as never
      }
    })
    expect(runtime.tick(Game.Schedule(Assign)).ok).toBe(true)
    expect(runtime.inspect(Rows).map((values) => [values.maybe, values.gear.armor])).toEqual([[0, 1], [2, 1], [3, 3]])
    expect(messages(runtime)).toEqual([])
  })

  it("an object or an array, which a number column converts by running its valueOf or toString: once, as in a release runtime", () => {
    for (const debug of [false, true]) {
      const runtime = make(debug)
      let calls = 0
      const counter = { valueOf: () => (calls += 1) }
      const Objects = Game.System("NonNumber/Objects", { queries: { units: Units }, commands: Game.System.commands(spawns) }, ({ queries, commands }) => {
        for (const { entities } of queries.units.each()) {
          const first = queries.units.get(entities[0]!)
          const second = queries.units.get(entities[1]!)
          if (first.ok) queries.units.write(first.value, "maybe", counter as never)
          if (second.ok) queries.units.write(second.value, "maybe", [7] as never)
          if (second.ok) queries.units.write(second.value, "gear", { armor: [] as never, name: "n" })
        }
        commands.spawn(Game.Command.spawn([Maybe, counter as never], [Gear, { armor: [8] as never, name: "n" }], [Nullable, 1]))
      })
      expect(runtime.tick(Game.Schedule(Objects, Game.Schedule.applyDeferred())).ok).toBe(true)
      expect(maybes(runtime)).toEqual([1, 7, 3, 2])
      expect(calls).toBe(2)
      if ("debug" in runtime && runtime.debug !== undefined) {
        expect(runtime.debug.describe().lints.filter((lint) => lint.code === "non-number-written")).toEqual([])
      }
    }
  })

  it("a struct given an object in another number field: what the component then holds is not known", () => {
    const Vec = Descriptor.TransientComponent({ x: 0, y: 0 })("NonNumber/Vec")
    const Vecs = Schema.bind(Schema.fragment({ components: { Vec } }), Schema.defineRoot("NonNumber/Vecs"))
    const All = Vecs.Query({ selection: { vec: Vecs.Query.write(Vec) } })
    const made = Vecs.Runtime.make({ services: Vecs.Runtime.services(), debug: Debug.enable({ hostClock: HostClock.test() }) }).value
    const SpawnVec = Vecs.System("NonNumber/SpawnVec", { commands: Vecs.System.commands(Vecs.System.spawns(Vec)) }, ({ commands }) => {
      commands.spawn(Vecs.Command.spawn([Vec, { x: 1, y: 1 }]))
    })
    let other: unknown = [4]
    const Break = Vecs.System("NonNumber/BreakVec", { queries: { all: All } }, ({ queries }) => {
      const one = queries.all.single()
      if (one.ok) queries.all.write(one.value, "vec", { x: null as never, y: other as never })
    })
    const found = () => made.debug.describe().lints.filter((lint) => lint.code === "non-number-written").map((lint) => lint.message)
    expect(made.tick(Vecs.Schedule(SpawnVec, Vecs.Schedule.applyDeferred())).ok).toBe(true)
    expect(made.tick(Vecs.Schedule(Break)).ok).toBe(true)
    expect(found()).toEqual([])
    other = 4
    expect(made.tick(Vecs.Schedule(Break)).ok).toBe(true)
    expect(found()).toEqual([
      "NonNumber/BreakVec wrote null to NonNumber/Vec.x with queries.x.write or update (once): NonNumber/Vec.x is stored as numbers, so 0 was stored instead"
    ])
  })

  it("a bigint, which a number column refuses with a TypeError, in a release runtime as in a debug one", () => {
    for (const debug of [false, true]) {
      const runtime = make(debug)
      expect(() => runtime.tick(Game.Schedule(writes("NonNumber/Big", 1n)))).toThrow(TypeError)
      expect(maybes(runtime)).toEqual([1, 2, 3])
      if ("debug" in runtime && runtime.debug !== undefined) {
        expect(runtime.debug.describe().lints.filter((lint) => lint.code === "non-number-written")).toEqual([])
      }
    }
  })
})

describe("a release runtime", () => {
  it("stores what a debug runtime stores for the same writes, and throws nothing", () => {
    const run = (debug: boolean) => {
      const runtime = make(debug)
      const All = Game.System("NonNumber/All", { queries: { units: Units }, commands: Game.System.commands(spawns, Game.System.inserts(Maybe)) }, ({ queries, commands }) => {
        for (const { entities, maybe } of queries.units.each()) {
          const first = queries.units.get(entities[0]!)
          if (first.ok) {
            queries.units.write(first.value, "maybe", null)
            queries.units.update(first.value, "gear", (gear) => ({ ...gear, armor: true as never }))
          }
          maybe[1] = undefined as never
          commands.insert(entities[2]!, [Maybe, null])
        }
        commands.spawn(Game.Command.spawn([Maybe, undefined as never], [Gear, { armor: null as never, name: "b" }], [Nullable, null]))
      })
      expect(runtime.tick(Game.Schedule(All, Game.Schedule.applyDeferred())).ok).toBe(true)
      return runtime.inspect(Rows)
    }
    const release = run(false)
    expect(release).toEqual([
      { maybe: 0, gear: { armor: 1, name: "unit 1" }, nullable: 1 },
      { maybe: Number.NaN, gear: { armor: 2, name: "unit 2" }, nullable: 2 },
      { maybe: 0, gear: { armor: 3, name: "unit 3" }, nullable: 3 },
      { maybe: Number.NaN, gear: { armor: 0, name: "b" }, nullable: null }
    ])
    expect(run(true)).toEqual(release)
  })
})
