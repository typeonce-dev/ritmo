/**
 * One non-number write, one report.
 *
 * A value that is not a number, written to a component stored as numbers, is
 * a `non-number-written` lint from the runtime. A session warns about some of
 * the same writes for what the column then holds: `non-finite-value` for a
 * NaN, `save-breaking-value` for a number the schema refuses, `out-of-range`
 * for a number outside the declared range. The lint leaves those writes to
 * the session, so each case here has one report in the session's report, and
 * the rows say which.
 */
import { describe, expect, it } from "vitest"
import { Descriptor, HostClock, Schema } from "@typeonce/ritmo"
import type { StandardSchema } from "@typeonce/ritmo/Descriptor"
import { Session } from "@typeonce/ritmo-devtools"
import { z } from "zod"

/** Takes every finite number. Typed `number | null`. */
const Any = Descriptor.ConstructedComponent(z.number().nullable().refine((value) => value !== null && Number.isFinite(value)))("NonNumberTools/Any")
/** Takes the numbers up to 0.5: it refuses the 1 a `true` is stored as, and the 12 of "12". */
const Low = Descriptor.ConstructedComponent(z.number().nullable().refine((value) => value !== null && value <= 0.5))("NonNumberTools/Low")
/** Not saved: no schema. */
const Speed = Descriptor.TransientComponent(0)("NonNumberTools/Speed")
/** A saved struct with a declared range that leaves 0 out. */
const Gear = Descriptor.ConstructedComponent({ armor: z.number(), name: z.string() })("NonNumberTools/Gear", { meta: { armor: { range: [1, 100] } } })
/** A saved struct whose field refuses 1 and more. */
const Charm = Descriptor.ConstructedComponent({ luck: z.number().max(0.5), name: z.string() })("NonNumberTools/Charm")

/**
 * Takes the numbers up to 0.5 and the string "12", which its type does not say: a save keeps a "12" a command was given,
 * so the session stops there, and the 12 the column holds is the lint's to report.
 */
const oddSchema: StandardSchema<number, number> = {
  "~standard": {
    version: 1,
    vendor: "test",
    validate: (raw) => (typeof raw === "number" && raw <= 0.5) || raw === "12" ? { value: raw as number } : { issues: [{ message: "not a low number" }] }
  }
}
const Odd = Descriptor.ConstructedComponent(oddSchema)("NonNumberTools/Odd")

const Root = Schema.defineRoot("NonNumberTools")
const Game = Schema.bind(Schema.fragment({ components: { Any, Low, Speed, Gear, Charm, Odd } }), Root)
const Units = Game.Query({
  selection: {
    any: Game.Query.write(Any),
    low: Game.Query.write(Low),
    speed: Game.Query.write(Speed),
    gear: Game.Query.write(Gear),
    charm: Game.Query.write(Charm),
    odd: Game.Query.write(Odd)
  }
})
const all = Game.System.spawns(Any, Low, Speed, Gear, Charm, Odd)
const valid = () => Game.Command.spawn([Any, 0.25], [Low, 0.25], [Speed, 0.25], [Gear, { armor: 5, name: "a" }], [Charm, { luck: 0.25, name: "a" }], [Odd, 0.25])

const Spawn = Game.System("NonNumberTools/Spawn", { commands: Game.System.commands(all) }, ({ commands }) => { commands.spawn(valid()) })
const setup = Game.Schedule(Spawn, Game.Schedule.applyDeferred())

const targets = ["any", "low", "speed", "gear.armor", "charm.luck", "odd"] as const
type Target = typeof targets[number]
const ways = ["write", "update", "spawn", "insert"] as const
type Way = typeof ways[number]
const values: ReadonlyArray<unknown> = [null, true, false, "12", "", undefined, "abc"]

type Reporter = "non-number-written" | "non-finite-value" | "save-breaking-value" | "out-of-range"

/** What a number column stores for a value. */
const storedOf = (value: unknown): number => {
  const store = new Float64Array(1)
  store[0] = value as number
  return store[0]!
}

/** Which report a case has: the rule the lint's JSDoc states. */
const reporterOf = (target: Target, way: Way, value: unknown): Reporter => {
  const stored = storedOf(value)
  const inRun = way === "write" || way === "update"
  // A NaN a system's write stored is in its trace; one a command stored is not.
  if (!Number.isFinite(stored)) return inRun ? "non-finite-value" : "non-number-written"
  // The range is checked on what a write stored, and on what a command was given.
  if (inRun && target === "gear.armor" && (stored < 1 || stored > 100)) return "out-of-range"
  if ((target === "low" || target === "charm.luck") && stored > 0.5) return "save-breaking-value"
  // The session asks the save about a command's value as given, and the save keeps the "12".
  if (target === "odd" && stored > 0.5 && (inRun || value !== "12")) return "save-breaking-value"
  return "non-number-written"
}

const play = (target: Target, way: Way, value: unknown) => {
  const hostClock = HostClock.test()
  const runtime = Game.Runtime.make({ services: Game.Runtime.services(), debug: { hostClock } }).value
  let armed = true
  const given = value as never
  const Break = Game.System("NonNumberTools/Break", {
    queries: { units: Units },
    commands: Game.System.commands(all, Game.System.inserts(Any, Low, Speed, Gear, Charm, Odd))
  }, ({ queries, commands }) => {
    if (!armed) return
    armed = false
    const unit = queries.units.single()
    if (!unit.ok) return
    const gear = { armor: given, name: "b" }
    const charm = { luck: given, name: "b" }
    if (way === "write") {
      if (target === "any") queries.units.write(unit.value, "any", given)
      else if (target === "low") queries.units.write(unit.value, "low", given)
      else if (target === "speed") queries.units.write(unit.value, "speed", given)
      else if (target === "gear.armor") queries.units.write(unit.value, "gear", gear)
      else if (target === "odd") queries.units.write(unit.value, "odd", given)
      else queries.units.write(unit.value, "charm", charm)
    } else if (way === "update") {
      if (target === "any") queries.units.update(unit.value, "any", () => given)
      else if (target === "low") queries.units.update(unit.value, "low", () => given)
      else if (target === "speed") queries.units.update(unit.value, "speed", () => given)
      else if (target === "gear.armor") queries.units.update(unit.value, "gear", () => gear)
      else if (target === "odd") queries.units.update(unit.value, "odd", () => given)
      else queries.units.update(unit.value, "charm", () => charm)
    } else if (way === "insert") {
      for (const { entities } of queries.units.each()) {
        const entity = entities[0]!
        if (target === "any") commands.insert(entity, [Any, given])
        else if (target === "low") commands.insert(entity, [Low, given])
        else if (target === "speed") commands.insert(entity, [Speed, given])
        else if (target === "gear.armor") commands.insert(entity, [Gear, gear])
        else if (target === "odd") commands.insert(entity, [Odd, given])
        else commands.insert(entity, [Charm, charm])
      }
    } else {
      commands.spawn(Game.Command.spawn(
        [Any, target === "any" ? given : 0.25],
        [Low, target === "low" ? given : 0.25],
        [Speed, target === "speed" ? given : 0.25],
        [Gear, target === "gear.armor" ? gear : { armor: 5, name: "a" }],
        [Charm, target === "charm.luck" ? charm : { luck: 0.25, name: "a" }],
        [Odd, target === "odd" ? given : 0.25]
      ))
    }
  })
  const update = Game.Schedule(Break, Game.Schedule.applyDeferred())
  const session = Session.make(runtime, { hostClock, schedules: { setup, update } })
  session.run("setup")
  // The write, then a frame that ends with nothing queued.
  expect(session.run("update", { frames: 2 }).data.ok).toBe(true)
  const report = session.report().data
  const codes: ReadonlyArray<string> = ["non-finite-value", "save-breaking-value", "out-of-range"]
  return [
    ...report.lints.filter((lint) => lint.code === "non-number-written").map((lint) => lint.code),
    ...report.warnings.filter((warning) => codes.includes(warning.code)).map((warning) => warning.code)
  ]
}

describe("a non-number written to a component stored as numbers, in a session", () => {
  for (const way of ways) {
    for (const target of targets) {
      it(`has one report when ${way === "spawn" || way === "insert" ? `a ${way} gives it` : `${way} stores it`} to ${target}`, () => {
        const found: Record<string, ReadonlyArray<string>> = {}
        const expected: Record<string, ReadonlyArray<string>> = {}
        for (const value of values) {
          const label = typeof value === "string" ? JSON.stringify(value) : String(value)
          found[label] = play(target, way, value)
          expected[label] = [reporterOf(target, way, value)]
        }
        expect(found).toEqual(expected)
      })
    }
  }
})
