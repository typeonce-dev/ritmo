import { describe, expect, it } from "vitest"
import { Debug, Descriptor, HostClock, Result, Schema, Snapshot } from "@typeonce/ritmo"
import type { Codec, StandardSchema } from "@typeonce/ritmo/Descriptor"
import type { ExecutableScheduleDefinition } from "@typeonce/ritmo/Schedule"
import { Session } from "@typeonce/ritmo-devtools"
import { z } from "zod"
import * as Codecs from "../../core/test/codecs.ts"
import { zodCodec } from "../../core/test/libraries.ts"

const hostClock = HostClock.test()
const Root = Schema.defineRoot("Save")

const code = "save-breaking-value"

/**
 * One schema, a value it stores, the saved form of that value, and stored
 * values to try: some the save loads back, some it does not. The test does
 * not say which: a real `snapshot()` and `restore()` decide.
 */
interface Case {
  readonly name: string
  readonly schema: Codec<any, any>
  readonly stored: unknown
  readonly saved: unknown
  readonly values: ReadonlyArray<unknown>
}

const textNumber = zodCodec(z.codec(z.string().regex(/^-?\d+$/), z.number().int(), {
  decode: (text) => Number(text),
  encode: (value) => String(value)
}))
const isoDate = zodCodec(z.codec(z.iso.datetime(), z.date(), {
  decode: (text) => new Date(text),
  encode: (date) => date.toISOString()
}))

const cases: ReadonlyArray<Case> = [
  { name: "a plain number", schema: z.number(), stored: 1, saved: 1, values: [2, -1.5, Number.NaN, Number.POSITIVE_INFINITY, "3", null] },
  { name: "a refined number", schema: z.number().int().min(0), stored: 1, saved: 1, values: [0, 7, -1, -1.5, 2.5, Number.NaN] },
  { name: "a branded number", schema: z.number().int().min(0).brand<"Score">(), stored: 1, saved: 1, values: [0, 7, -1, 2.5] },
  { name: "a coerced number", schema: z.coerce.number(), stored: 1, saved: 1, values: [12, "12", "abc", null, true, Number.NaN] },
  { name: "a number with a default", schema: z.number().min(0).default(5), stored: 1, saved: 1, values: [3, -1, "3"] },
  { name: "text decoded to a number (~encode)", schema: textNumber, stored: 1, saved: "1", values: [12, -4, "12", 1.5, Number.NaN] },
  { name: "an ISO string decoded to a Date (~encode)", schema: isoDate, stored: new Date("2026-01-02T03:04:05.000Z"), saved: "2026-01-02T03:04:05.000Z", values: [new Date("2020-05-06T07:08:09.000Z"), new Date(Number.NaN), "2026-01-02T03:04:05.000Z", 12] },
  {
    name: "a nested object",
    schema: z.object({ at: z.object({ x: z.number(), y: z.number() }), hp: z.number().min(0) }),
    stored: { at: { x: 0, y: 0 }, hp: 1 },
    saved: { at: { x: 0, y: 0 }, hp: 1 },
    values: [{ at: { x: 1, y: 2 }, hp: 3 }, { at: { x: 1, y: 2 }, hp: -3 }, { at: { x: Number.NaN, y: 2 }, hp: 3 }, { at: { x: 1 }, hp: 3 }, { at: { x: 1, y: 2 }, hp: 3, extra: true }]
  },
  {
    name: "an object with an optional field",
    schema: z.object({ name: z.string().min(1), nick: z.string().optional() }),
    stored: { name: "a" },
    saved: { name: "a" },
    values: [{ name: "b" }, { name: "b", nick: "bee" }, { name: "b", nick: undefined }, { name: "b", nick: 3 }, { name: "" }]
  },
  { name: "a hand-written integer", schema: Codecs.integer, stored: 1, saved: 1, values: [4, 1.5, "4"] }
]

/** How a typed value reaches the world without being validated. */
const paths = ["column", "write", "update", "spawn", "insert", "overwrite", "resource set", "resource update"] as const
type Path = typeof paths[number]

const makeGame = (schema: Codec<any, any>) => {
  const Value = Descriptor.ConstructedComponent(schema)("Save/Value")
  const Marker = Descriptor.Tag("Save/Marker")
  const Kept = Descriptor.ConstructedResource(schema)("Save/Kept")
  const Game = Schema.bind(Schema.fragment({ components: { Value, Marker }, resources: { Kept } }), Root)
  return { Value, Marker, Kept, Game }
}

/** Writes `value` along `path` in a debug runtime under a session, and says whether the session warned and whether a real save of that world fails to load. */
const tryValue = (entry: Case, path: Path, value: unknown) => {
  const { Value, Marker, Kept, Game } = makeGame(entry.schema)
  const make = (debug: boolean) => {
    const made = Game.Runtime.make({
      services: Game.Runtime.services(),
      resources: { Kept: entry.saved as never },
      ...(debug ? { debug: Debug.enable({ hostClock }) } : {})
    })
    if (!made.ok) throw new Error(`${entry.name}: the runtime was not made: ${JSON.stringify(made.error)}`)
    return made.value
  }
  const Spawn = Game.System("Save/Spawn", { commands: Game.System.commands(Game.System.spawns(Value, Marker)) }, ({ commands }) => {
    commands.spawn(Game.Command.spawn([Value, entry.stored as never]))
    commands.spawn(Game.Command.spawn([Marker, {}]))
  })
  const Write = Game.System("Save/Write", {
    queries: {
      values: Game.Query({ selection: { value: Game.Query.write(Value) } }),
      bare: Game.Query({ selection: { marker: Game.Query.read(Marker) }, without: [Value] })
    },
    resources: { kept: Game.System.writeResource(Kept) },
    commands: Game.System.commands(Game.System.spawns(Value), Game.System.inserts(Value))
  }, ({ queries, resources, commands }) => {
    for (const batch of queries.values.each()) {
      for (let i = 0; i < batch.count; i++) {
        const match = queries.values.get(batch.entities[i]!)
        if (!match.ok) throw new Error("the entity is in its own query")
        if (path === "column") (batch.value as Array<unknown>)[i] = value
        if (path === "write") queries.values.write(match.value, "value", value)
        if (path === "update") queries.values.update(match.value, "value", (() => value) as never)
        if (path === "overwrite") commands.insert(batch.entities[i]!, [Value, value as never])
      }
    }
    if (path === "spawn") commands.spawn(Game.Command.spawn([Value, value as never]))
    if (path === "insert") {
      for (const batch of queries.bare.each()) {
        for (let i = 0; i < batch.count; i++) commands.insert(batch.entities[i]!, [Value, value as never])
      }
    }
    if (path === "resource set") resources.kept.set(value)
    if (path === "resource update") resources.kept.update((() => value) as never)
  })
  const setup = Game.Schedule(Spawn, Game.Schedule.applyDeferred())
  const update = Game.Schedule(Write, Game.Schedule.applyDeferred())
  const runtime = make(true)
  const session = Session.make(runtime as never, { hostClock, schedules: { setup, update } } as never) as unknown as {
    run(name: string): { readonly data: { readonly ok: boolean } }
    report(): { readonly data: { readonly warnings: ReadonlyArray<{ readonly code: string; readonly message: string; readonly count: number }> } }
  }
  expect(session.run("setup").data.ok).toBe(true)
  expect(session.run("update").data.ok).toBe(true)
  const warnings = session.report().data.warnings.filter((warning) => warning.code === code)
  const nonFinite = session.report().data.warnings.filter((warning) => warning.code === "non-finite-value")

  // The real thing: save this world, and load the save into a fresh runtime.
  let failure: string | undefined
  const saved = Snapshot.save(runtime)
  if (!saved.ok) {
    failure = saved.error._tag
  } else {
    const loaded = Snapshot.restore(make(false), saved.value)
    if (!loaded.ok) failure = loaded.error._tag
  }
  return { warnings, nonFinite, failure }
}

/** Whether a value holds a NaN or an infinite number, which the session reports as `non-finite-value`. */
const holdsNonFinite = (value: unknown): boolean =>
  typeof value === "number"
    ? !Number.isFinite(value)
    : typeof value === "object" && value !== null && !(value instanceof Date) && Object.values(value).some(holdsNonFinite)

const show = (value: unknown): string =>
  value instanceof Date ? `Date(${Number.isNaN(value.getTime()) ? "invalid" : value.toISOString()})` : typeof value === "number" ? String(value) : JSON.stringify(value) ?? String(value)

describe("save-breaking-value", () => {
  describe("warns if and only if a real snapshot() then restore() of the world fails", () => {
    for (const entry of cases) {
      it(entry.name, () => {
        let broke = 0
        let held = 0
        for (const value of entry.values) {
          for (const path of paths) {
            const { warnings, nonFinite, failure } = tryValue(entry, path, value)
            const where = `${entry.name}, ${show(value)} by ${path}`
            if (failure === undefined) {
              held += 1
              expect(warnings.map((warning) => warning.message), where).toEqual([])
            } else if (holdsNonFinite(value)) {
              broke += 1
              // One cause, one report: the NaN or infinite number is the `non-finite-value` warning of the same write.
              expect(warnings.map((warning) => warning.message), where).toEqual([])
              expect(nonFinite.map((warning) => warning.count), where).toEqual([1])
              expect(nonFinite[0]!.message, where).toContain(path.startsWith("resource") ? "Save/Kept" : "Save/Value")
            } else {
              broke += 1
              const resource = path.startsWith("resource")
              // The save breaks on this value and nothing else.
              expect([`Invalid${resource ? "Resource" : "Component"}`, `Unencodable${resource ? "Resource" : "Component"}`], where).toContain(failure)
              expect(warnings.length, where).toBe(1)
              expect(warnings[0]!.count, where).toBe(1)
              expect(warnings[0]!.message, where).toContain(`fails with ${failure}`)
              expect(nonFinite, where).toEqual([])
            }
          }
        }
        // Each schema is tried with values of both kinds.
        expect(held).toBeGreaterThan(0)
        expect(broke).toBeGreaterThan(0)
      })
    }

    it("a struct declared as fields", () => {
      const Body = Descriptor.ConstructedComponent({ x: z.number(), y: z.number().min(0) })("Save/Body")
      const Game = Schema.bind(Schema.fragment({ components: { Body } }), Root)
      const Spawn = Game.System("Save/SpawnBody", { commands: Game.System.commands(Game.System.spawns(Body)) }, ({ commands }) => {
        commands.spawn(Game.Command.spawn([Body, { x: 1, y: 1 }]))
      })
      const Bodies = Game.Query({ selection: { body: Game.Query.write(Body) } })
      for (const [how, next] of [["column", { x: 2, y: 3 }], ["column", { x: 2, y: -3 }], ["write", { x: 2, y: 3 }], ["write", { x: Number.NaN, y: 3 }], ["spawn", { x: 0, y: -1 }], ["spawn", { x: 0, y: 1 }]] as const) {
        const Write = Game.System("Save/WriteBody", { queries: { bodies: Bodies }, commands: Game.System.commands(Game.System.spawns(Body)) }, ({ queries, commands }) => {
          for (const batch of queries.bodies.each()) {
            for (let i = 0; i < batch.count; i++) {
              if (how === "column") {
                batch.body.x[i] = next.x
                batch.body.y[i] = next.y
              }
              const match = queries.bodies.get(batch.entities[i]!)
              if (how === "write" && match.ok) queries.bodies.write(match.value, "body", next)
            }
          }
          if (how === "spawn") commands.spawn(Game.Command.spawn([Body, next]))
        })
        const make = (debug: boolean) => Game.Runtime.make({ services: Game.Runtime.services(), ...(debug ? { debug: Debug.enable({ hostClock }) } : {}) }).value
        const runtime = make(true)
        const session = Session.make(runtime as never, {
          hostClock,
          schedules: { setup: Game.Schedule(Spawn, Game.Schedule.applyDeferred()), update: Game.Schedule(Write, Game.Schedule.applyDeferred()) }
        } as never) as unknown as { run(name: string): unknown; report(): { readonly data: { readonly warnings: ReadonlyArray<{ readonly code: string }> } } }
        session.run("setup")
        session.run("update")
        const saved = Snapshot.save(runtime)
        const fails = !saved.ok || !Snapshot.restore(make(false), saved.value).ok
        expect(fails, `${how} ${JSON.stringify(next)}`).toBe(next.y < 0 || Number.isNaN(next.x))
        const codes = session.report().data.warnings.map((warning) => warning.code).filter((found) => found === code || found === "non-finite-value")
        // The NaN is reported as the non-finite number it is, once.
        expect(codes, `${how} ${JSON.stringify(next)}`).toEqual(!fails ? [] : Number.isNaN(next.x) ? ["non-finite-value"] : [code])
      }
    })
  })

  describe("judges what the world holds when the frame ends", () => {
    const Health = Descriptor.ConstructedComponent(z.number().min(0))("Save/Health")
    const Armor = Descriptor.ConstructedComponent(z.number().min(0))("Save/Armor")
    const Scratch = Descriptor.TransientComponent(0)("Save/Scratch")
    const Total = Descriptor.ConstructedResource(z.number().int())("Save/Total")
    const Game = Schema.bind(Schema.fragment({ components: { Health, Armor, Scratch }, resources: { Total } }), Root)
    const Living = Game.Query({ selection: { health: Game.Query.write(Health), armor: Game.Query.write(Armor), scratch: Game.Query.write(Scratch) } })

    const Spawn = Game.System("Save/SpawnLiving", { commands: Game.System.commands(Game.System.spawns(Health, Armor, Scratch)) }, ({ commands }) => {
      for (let i = 0; i < 3; i++) commands.spawn(Game.Command.spawn([Health, 2], [Armor, 1], [Scratch, 0]))
    })
    const Damage = Game.System("Save/Damage", { queries: { living: Living } }, ({ queries }) => {
      for (const { count, health } of queries.living.each()) {
        for (let i = 0; i < count; i++) health[i] = health[i]! - 5
      }
    })
    const Death = Game.System("Save/Death", {
      queries: { living: Game.Query({ selection: { health: Game.Query.read(Health) } }) },
      commands: Game.System.commands(Game.System.despawns(Health))
    }, ({ queries, commands }) => {
      for (const { count, health, entities } of queries.living.each()) {
        for (let i = 0; i < count; i++) if (health[i]! < 0) commands.despawn(entities[i]!)
      }
    })
    const Clamp = Game.System("Save/Clamp", { queries: { living: Living } }, ({ queries }) => {
      for (const { count, health } of queries.living.each()) {
        for (let i = 0; i < count; i++) if (health[i]! < 0) health[i] = 0
      }
    })
    const Strip = Game.System("Save/Strip", {
      queries: { living: Game.Query({ selection: { health: Game.Query.read(Health) } }) },
      commands: Game.System.commands(Game.System.removes(Health))
    }, ({ queries, commands }) => {
      for (const { count, entities } of queries.living.each()) {
        for (let i = 0; i < count; i++) commands.remove(entities[i]!, Health)
      }
    })

    const sessionOf = (update: ExecutableScheduleDefinition<typeof Game.schema, any, typeof Root, any, any>) => {
      const made = Game.Runtime.make({ services: Game.Runtime.services(), resources: { Total: 0 }, debug: Debug.enable({ hostClock }) })
      if (!made.ok) throw new Error("the runtime was not made")
      const runtime = made.value
      const session = Session.make(runtime, { hostClock, schedules: { setup: Game.Schedule(Spawn, Game.Schedule.applyDeferred()), update } })
      expect(session.run("setup").data.ok).toBe(true)
      const fresh = () => {
        const other = Game.Runtime.make({ services: Game.Runtime.services(), resources: { Total: 0 } })
        if (!other.ok) throw new Error("the runtime was not made")
        return other.value
      }
      /** Whether a save of the world as it is now loads into a fresh runtime. */
      const loads = (): boolean => {
        const saved = Snapshot.save(runtime)
        return saved.ok && Snapshot.restore(fresh(), saved.value).ok
      }
      const warned = () => session.report().data.warnings.filter((warning) => warning.code === code)
      return { runtime, session, loads, warned }
    }

    it("stays silent when a later system of the same tick despawns the entity", () => {
      const { session, loads, warned } = sessionOf(Game.Schedule(Damage, Death, Game.Schedule.applyDeferred()))
      expect(session.run("update").data.ok).toBe(true)
      // Health was -3 between Damage and Death, and no save can be taken there.
      expect(loads()).toBe(true)
      expect(warned()).toEqual([])
    })

    it("stays silent when a later system of the same frame corrects the value", () => {
      const { session, loads, warned } = sessionOf(Game.Schedule(Damage, Clamp))
      expect(session.run("update", { frames: 3 }).data.ok).toBe(true)
      expect(loads()).toBe(true)
      expect(warned()).toEqual([])
    })

    it("stays silent when the entity lost the component before the frame ended", () => {
      const { session, loads, warned } = sessionOf(Game.Schedule(Damage, Strip, Game.Schedule.applyDeferred()))
      expect(session.run("update").data.ok).toBe(true)
      expect(loads()).toBe(true)
      expect(warned()).toEqual([])
    })

    it("stays silent for a system that failed: its writes were rolled back", () => {
      const Fails = Game.System("Save/DamageAndFail", { queries: { living: Living } }, ({ queries }) => {
        for (const { count, health } of queries.living.each()) {
          for (let i = 0; i < count; i++) health[i] = -9
        }
        return Result.failure("no")
      })
      const { session, loads, warned } = sessionOf(Game.Schedule(Fails))
      expect(session.run("update").data.ok).toBe(false)
      expect(loads()).toBe(true)
      expect(warned()).toEqual([])
    })

    it("never reports a transient component, whatever it holds", () => {
      const Mess = Game.System("Save/Mess", { queries: { living: Living } }, ({ queries }) => {
        for (const { count, scratch } of queries.living.each()) {
          for (let i = 0; i < count; i++) scratch[i] = -1.5
        }
      })
      const { session, loads, warned } = sessionOf(Game.Schedule(Mess))
      expect(session.run("update", { frames: 2 }).data.ok).toBe(true)
      expect(loads()).toBe(true)
      expect(warned()).toEqual([])
    })

    it("never reports what setRaw wrote or refused", () => {
      const Raw = Game.System("Save/Raw", { queries: { living: Living }, resources: { total: Game.System.writeResource(Total) } }, ({ queries, resources }) => {
        for (const { count, entities } of queries.living.each()) {
          for (let i = 0; i < count; i++) {
            const refused = queries.living.setRaw(entities[i]!, "health", -4)
            if (refused.ok) throw new Error("the schema refuses a negative health")
            const written = queries.living.setRaw(entities[i]!, "armor", 6)
            if (!written.ok) throw new Error("the schema accepts 6")
          }
        }
        const refused = resources.total.setRaw(1.5)
        if (refused.ok) throw new Error("the schema refuses a fraction")
      })
      const { session, loads, warned } = sessionOf(Game.Schedule(Raw))
      expect(session.run("update").data.ok).toBe(true)
      expect(loads()).toBe(true)
      expect(warned()).toEqual([])
    })

    it("warns once per system and subject, counting each entity and run, when a run ends with the value", () => {
      const Tally = Game.System("Save/Tally", { resources: { total: Game.System.writeResource(Total) } }, ({ resources }) => {
        resources.total.update((total) => total + 0.5)
      })
      const { session, loads, warned } = sessionOf(Game.Schedule(Damage, Tally))
      const first = session.run("update")
      expect(first.data.ok).toBe(true)
      expect(first.data.warnings).toEqual({ [code]: 4 })
      const second = session.run("update")
      expect(second.data.ok).toBe(true)
      // Frame 3 leaves Total at 1 (an integer), so only Damage's three entities warn again.
      expect(second.data.warnings).toEqual({ [code]: 3 })
      expect(loads()).toBe(false)
      expect(warned()).toEqual([
        {
          code,
          // Three entities in each of two runs.
          count: 6,
          firstFrame: 2,
          lastFrame: 3,
          message: "Save/Damage left e1 Save/Health as -3, which its schema rejects (Too small: expected number to be >=0): Snapshot.save(runtime) saves it, and Snapshot.restore(runtime, save) fails with InvalidComponent (first at f2). Write a value the schema accepts: a typed write (column[i] = v, write, update, set, a spawn) is not validated, and a schema whose output is branded makes the compiler require a validated value. If setRaw or updateRaw wrote this value, the schema changes its value when it decodes: give it a \"~encode\" that turns the stored value back into the saved form"
        },
        {
          code,
          // 0.5 after the first run; 1 after the second, which loads.
          count: 1,
          firstFrame: 2,
          lastFrame: 2,
          message: "Save/Tally left Save/Total as 0.5, which its schema rejects (Invalid input: expected int, received number): Snapshot.save(runtime) saves it, and Snapshot.restore(runtime, save) fails with InvalidResource (first at f2). Write a value the schema accepts: a typed write (column[i] = v, write, update, set, a spawn) is not validated, and a schema whose output is branded makes the compiler require a validated value. If setRaw or updateRaw wrote this value, the schema changes its value when it decodes: give it a \"~encode\" that turns the stored value back into the saved form"
        }
      ])
    })

    it("stays silent when a value goes bad on an earlier tick and is corrected before the run ends", () => {
      const Tally = Game.System("Save/Tally", { resources: { total: Game.System.writeResource(Total) } }, ({ resources }) => {
        resources.total.update((total) => total + 0.5)
      })
      const { session, loads, warned } = sessionOf(Game.Schedule(Tally))
      // Frame 2 leaves Total at 0.5 (bad); frame 3 leaves it at 1 (loads).
      const run = session.run("update", { frames: 2 })
      expect(run.data.ok).toBe(true)
      expect(run.data.warnings).toEqual({})
      expect(loads()).toBe(true)
      expect(warned()).toEqual([])
    })

    it("stays silent when a broken entity is despawned or loses the component later in the run", () => {
      let tick = 0
      const BreakThenFix = Game.System("Save/BreakThenFix", {
        queries: { living: Living },
        commands: Game.System.commands(Game.System.despawns(Health), Game.System.removes(Health))
      }, ({ queries, commands }) => {
        tick += 1
        for (const { count, entities, health } of queries.living.each()) {
          for (let i = 0; i < count; i++) {
            if (tick === 1) health[i] = -5
            if (tick === 4 && i === 0) commands.despawn(entities[i]!)
            if (tick === 4 && i === 1) commands.remove(entities[i]!, Health)
            if (tick === 4 && i === 2) health[i] = 10
          }
        }
      })
      const { session, loads, warned } = sessionOf(Game.Schedule(BreakThenFix, Game.Schedule.applyDeferred()))
      const run = session.run("update", { frames: 5 })
      expect(run.data.ok).toBe(true)
      expect(run.data.warnings).toEqual({})
      expect(loads()).toBe(true)
      expect(warned()).toEqual([])
    })

    it("blames the last system and frame that wrote the broken value, even many ticks later", () => {
      let tick = 0
      const First = Game.System("Save/First", { queries: { living: Living }, resources: { total: Game.System.writeResource(Total) } }, ({ queries, resources }) => {
        tick += 1
        if (tick === 1) {
          for (const { count, health } of queries.living.each()) {
            for (let i = 0; i < count; i++) health[i] = -2
          }
          resources.total.set(0.5)
        }
      })
      const Second = Game.System("Save/Second", { resources: { total: Game.System.writeResource(Total) } }, ({ resources }) => {
        if (tick === 4) resources.total.set(2.5)
      })
      const { session, loads, warned } = sessionOf(Game.Schedule(First, Second))
      // First breaks Health and Total on f2; Second overwrites Total on f5; f6..f8 write neither.
      const run = session.run("update", { frames: 7 })
      expect(run.data.ok).toBe(true)
      expect(run.data.warnings).toEqual({ [code]: 4 })
      expect(loads()).toBe(false)
      expect(warned().map(({ count, firstFrame, lastFrame, message }) => ({
        count,
        firstFrame,
        lastFrame,
        head: message.slice(0, message.indexOf(",")),
        wrote: /\(first at f(\d+)\)/.exec(message)?.[1]
      }))).toEqual([
        { count: 3, firstFrame: 2, lastFrame: 2, head: "Save/First left e1 Save/Health as -2", wrote: "2" },
        { count: 1, firstFrame: 5, lastFrame: 5, head: "Save/Second left Save/Total as 2.5", wrote: "5" }
      ])
    })

    it("judges direct runtime.tick writes on report() and close()", () => {
      const { runtime, session, warned } = sessionOf(Game.Schedule(Damage))
      expect(runtime.tick(Game.Schedule(Damage)).ok).toBe(true)
      session.close()
      // Post-close fix does not erase what was broken when the session closed.
      expect(runtime.tick(Game.Schedule(Clamp)).ok).toBe(true)
      expect(warned().map(({ count, message }) => ({ count, start: message.slice(0, message.indexOf(",")) }))).toEqual([
        { count: 3, start: "Save/Damage left e1 Save/Health as -3" }
      ])
    })

    it("warns for each of two components one system left broken on the same entity", () => {
      const Wreck = Game.System("Save/Wreck", { queries: { living: Living } }, ({ queries }) => {
        for (const { count, health, armor } of queries.living.each()) {
          for (let i = 0; i < count; i++) {
            health[i] = -3
            armor[i] = -1
          }
        }
      })
      const { session, loads, warned } = sessionOf(Game.Schedule(Wreck))
      expect(session.run("update").data.ok).toBe(true)
      expect(loads()).toBe(false)
      expect(warned().map(({ count, message }) => ({ count, left: /left e1 (\S+) as (\S+),/.exec(message)?.slice(1) }))).toEqual([
        { count: 3, left: ["Save/Health", "-3"] },
        { count: 3, left: ["Save/Armor", "-1"] }
      ])
    })

    it("waits while commands are queued at the frame's end: no save can be taken there, and the next applyDeferred() despawns the entity", () => {
      const { runtime, session, loads, warned } = sessionOf(Game.Schedule(Game.Schedule.applyDeferred(), Damage, Death))
      expect(session.run("update").data.ok).toBe(true)
      // Health is -3 and the despawns are queued: a real snapshot() refuses this world.
      expect(Snapshot.save(runtime)).toMatchObject({ ok: false, error: { _tag: "QueuedCommands" } })
      expect(warned()).toEqual([])
      expect(session.run("update", { frames: 2 }).data.ok).toBe(true)
      expect(loads()).toBe(true)
      expect(warned()).toEqual([])
    })

    it("warns at the first frame end without queued commands when the value is still stored then", () => {
      let frame = 0
      const HurtOnce = Game.System("Save/HurtOnce", { queries: { living: Living } }, ({ queries }) => {
        frame += 1
        if (frame > 1) return
        for (const { count, health } of queries.living.each()) {
          for (let i = 0; i < count; i++) health[i] = -3
        }
      })
      const QueueOnce = Game.System("Save/QueueOnce", { commands: Game.System.commands(Game.System.spawns(Health, Armor, Scratch)) }, ({ commands }) => {
        if (frame === 1) commands.spawn(Game.Command.spawn([Health, 2], [Armor, 1], [Scratch, 0]))
      })
      const { runtime, session, loads, warned } = sessionOf(Game.Schedule(Game.Schedule.applyDeferred(), HurtOnce, QueueOnce))
      expect(session.run("update").data.ok).toBe(true)
      expect(Snapshot.save(runtime)).toMatchObject({ ok: false, error: { _tag: "QueuedCommands" } })
      expect(warned()).toEqual([])
      // The spawn is applied, nothing else is queued, and the three entities still hold -3.
      expect(session.run("update").data.ok).toBe(true)
      expect(loads()).toBe(false)
      expect(warned().map(({ count, firstFrame, lastFrame, message }) => ({ count, firstFrame, lastFrame, wrote: /\(first at f(\d+)\)/.exec(message)?.[1] }))).toEqual([
        // Counted once per entity, at the frame that wrote them.
        { count: 3, firstFrame: 2, lastFrame: 2, wrote: "2" }
      ])
      expect(session.run("update", { frames: 2 }).data.ok).toBe(true)
      expect(warned().map((warning) => warning.count)).toEqual([3])
    })

    it("reports a NaN once, as the non-finite number it is", () => {
      const Break = Game.System("Save/Break", { queries: { living: Living }, resources: { total: Game.System.writeResource(Total) } }, ({ queries, resources }) => {
        for (const { count, health } of queries.living.each()) {
          for (let i = 0; i < count; i++) health[i] = Number.NaN
        }
        resources.total.set(Number.POSITIVE_INFINITY)
      })
      const { session, loads } = sessionOf(Game.Schedule(Break))
      expect(session.run("update").data.ok).toBe(true)
      // The save does not load, and one warning per subject says why.
      expect(loads()).toBe(false)
      expect(session.report().data.warnings.map(({ code: found, count }) => ({ code: found, count }))).toEqual([
        { code: "non-finite-value", count: 3 },
        { code: "non-finite-value", count: 1 }
      ])
    })

    it("judges a stepped frame at its last step", () => {
      const { session, loads, warned } = sessionOf(Game.Schedule(Damage, Clamp))
      const stepped = session.step("update")
      stepped.next()
      // Mid-frame: Health is -3, and the frame is not over.
      expect(warned()).toEqual([])
      stepped.finish()
      expect(loads()).toBe(true)
      expect(warned()).toEqual([])

      const broken = sessionOf(Game.Schedule(Damage))
      broken.session.step("update").finish()
      expect(broken.loads()).toBe(false)
      expect(broken.warned().map((warning) => warning.count)).toEqual([3])
    })

    it("judges the frame a failed tick ended, by what the systems before the failure committed", () => {
      const Stop = Game.System("Save/Stop", {}, () => Result.failure("stop"))
      const { session, loads, warned } = sessionOf(Game.Schedule(Damage, Stop, Clamp))
      expect(session.run("update").data.ok).toBe(false)
      expect(loads()).toBe(false)
      expect(warned().map((warning) => warning.count)).toEqual([3])
    })

    it("stops when the session is closed", () => {
      const { runtime, session, warned } = sessionOf(Game.Schedule(Damage))
      session.close()
      expect(runtime.tick(Game.Schedule(Damage)).ok).toBe(true)
      expect(warned()).toEqual([])
    })
  })

  describe("a later write that a transition phase rolled back", () => {
    const Health = Descriptor.ConstructedComponent(z.number().min(0))("Phase/Health")
    const Game = Schema.bind(Schema.fragment({ components: { Health } }), Root)
    const Flow = Game.StateMachine("Phase/Flow", { Playing: {}, Menu: {} })
    const Living = Game.Query({ selection: { health: Game.Query.write(Health) } })
    const Spawn = Game.System("Phase/Spawn", { commands: Game.System.commands(Game.System.spawns(Health)) }, ({ commands }) => {
      for (let i = 0; i < 3; i++) commands.spawn(Game.Command.spawn([Health, 2]))
    })
    const Damage = Game.System("Phase/Damage", { queries: { living: Living } }, ({ queries }) => {
      for (const { count, health } of queries.living.each()) {
        for (let i = 0; i < count; i++) health[i] = -3
      }
    })
    const Clamp = Game.System("Phase/Clamp", { queries: { living: Living } }, ({ queries }) => {
      for (const { count, health } of queries.living.each()) {
        for (let i = 0; i < count; i++) if (health[i]! < 0) health[i] = 0
      }
    })
    const ToMenu = Game.System("Phase/ToMenu", { nextMachines: { flow: Game.System.nextState(Flow) } }, ({ nextMachines }) => {
      nextMachines.flow.set({ _tag: "Menu" })
    })
    const Busy = Game.System("Phase/Busy", {}, () => Result.failure("busy"))
    const make = (debug: boolean) => {
      const made = Game.Runtime.make({
        services: Game.Runtime.services(),
        machines: Game.Runtime.machines(Game.Runtime.machine(Flow, { _tag: "Playing" })),
        ...(debug ? { debug: Debug.enable({ hostClock }) } : {})
      })
      if (!made.ok) throw new Error("the runtime was not made")
      return made.value
    }
    const play = (leaving: ReadonlyArray<typeof Clamp | typeof Busy>) => {
      const runtime = make(true)
      const update = Game.Schedule(Damage, ToMenu, Game.Schedule.applyStateTransitions(Game.Schedule.transitions(Game.Schedule.onExit(Flow, "Playing", leaving))))
      const session = Session.make(runtime as never, { hostClock, schedules: { setup: Game.Schedule(Spawn, Game.Schedule.applyDeferred()), update } } as never) as unknown as {
        run(name: string): { readonly data: { readonly ok: boolean } }
        report(): { readonly data: { readonly warnings: ReadonlyArray<{ readonly code: string; readonly count: number; readonly message: string }> } }
      }
      expect(session.run("setup").data.ok).toBe(true)
      const ok = session.run("update").data.ok
      const saved = Snapshot.save(runtime)
      if (!saved.ok) throw new Error("the world was not saved")
      const loaded = Snapshot.restore(make(false), saved.value)
      return { ok, loaded, warned: session.report().data.warnings.filter((warning) => warning.code === code) }
    }

    it("leaves the earlier value in the world, and the warning with it", () => {
      // Clamp corrects the three values and commits; Busy fails, and the phase undoes Clamp's writes.
      const { ok, loaded, warned } = play([Clamp, Busy])
      expect(ok).toBe(false)
      expect(loaded).toMatchObject({ ok: false, error: { _tag: "InvalidComponent" } })
      expect(warned.map(({ count, message }) => ({ count, start: message.slice(0, message.indexOf(",")) }))).toEqual([
        { count: 3, start: "Phase/Damage left e1 Phase/Health as -3" }
      ])
    })

    it("stays silent when the phase commits the correction", () => {
      const { ok, loaded, warned } = play([Clamp])
      expect(ok).toBe(true)
      expect(loaded.ok).toBe(true)
      expect(warned).toEqual([])
    })
  })

  describe("a stored value that changes in place", () => {
    // A debug runtime freezes what it stores, and these four stay writable: a system can change one with no write.
    const kinds: ReadonlyArray<{
      readonly name: string
      readonly schema: Codec<any, any>
      readonly fine: () => unknown
      readonly broken: () => unknown
      readonly mend: (value: unknown) => void
    }> = [
      {
        name: "a Map",
        schema: z.map(z.string(), z.number().min(0)),
        fine: () => new Map([["gold", 1]]),
        broken: () => new Map([["gold", -5]]),
        mend: (value) => { (value as Map<string, number>).set("gold", 0) }
      },
      {
        name: "a Set",
        schema: z.set(z.number().min(0)),
        fine: () => new Set([1]),
        broken: () => new Set([-5]),
        mend: (value) => {
          (value as Set<number>).delete(-5)
          ;(value as Set<number>).add(5)
        }
      },
      {
        name: "a Date",
        schema: z.date().min(new Date(0)),
        fine: () => new Date(1000),
        broken: () => new Date(-1000),
        mend: (value) => { (value as Date).setTime(1000) }
      },
      {
        name: "a typed array",
        schema: z.instanceof(Float32Array).refine((array) => array[0]! >= 0, "Expected a first number of 0 or more"),
        fine: () => new Float32Array([1]),
        broken: () => new Float32Array([-5]),
        mend: (value) => { (value as Float32Array)[0] = 5 }
      }
    ]
    const play = (kind: typeof kinds[number], where: "component" | "resource", mends: boolean) => {
      const { Value, Kept, Game } = makeGame(kind.schema)
      const make = (debug: boolean) => {
        const made = Game.Runtime.make({ services: Game.Runtime.services(), resources: { Kept: kind.fine() as never }, ...(debug ? { debug: Debug.enable({ hostClock }) } : {}) })
        if (!made.ok) throw new Error(`${kind.name}: the runtime was not made: ${JSON.stringify(made.error)}`)
        return made.value
      }
      const Spawn = Game.System("Save/SpawnHeld", { commands: Game.System.commands(Game.System.spawns(Value)) }, ({ commands }) => {
        commands.spawn(Game.Command.spawn([Value, kind.fine() as never]))
      })
      const Break = Game.System("Save/BreakHeld", {
        queries: { values: Game.Query({ selection: { value: Game.Query.write(Value) } }) },
        resources: { kept: Game.System.writeResource(Kept) }
      }, ({ queries, resources }) => {
        if (where === "resource") {
          resources.kept.set(kind.broken())
          return
        }
        for (const batch of queries.values.each()) {
          for (let i = 0; i < batch.count; i++) (batch.value as Array<unknown>)[i] = kind.broken()
        }
      })
      // No write: it reads the stored value and changes it in place.
      const Mend = Game.System("Save/MendHeld", {
        queries: { values: Game.Query({ selection: { value: Game.Query.read(Value) } }) },
        resources: { kept: Game.System.readResource(Kept) }
      }, ({ queries, resources }) => {
        if (where === "resource") {
          kind.mend(resources.kept.get())
          return
        }
        for (const batch of queries.values.each()) {
          for (let i = 0; i < batch.count; i++) kind.mend((batch.value as ReadonlyArray<unknown>)[i])
        }
      })
      const runtime = make(true)
      const update = mends ? Game.Schedule(Break, Mend) : Game.Schedule(Break)
      const session = Session.make(runtime as never, { hostClock, schedules: { setup: Game.Schedule(Spawn, Game.Schedule.applyDeferred()), update } } as never) as unknown as {
        run(name: string): { readonly data: { readonly ok: boolean } }
        report(): { readonly data: { readonly warnings: ReadonlyArray<{ readonly code: string; readonly count: number; readonly message: string }> } }
      }
      expect(session.run("setup").data.ok).toBe(true)
      expect(session.run("update").data.ok).toBe(true)
      const saved = Snapshot.save(runtime)
      if (!saved.ok) throw new Error(`${kind.name}: the world was not saved`)
      return { loads: Snapshot.restore(make(false), saved.value).ok, warned: session.report().data.warnings.filter((warning) => warning.code === code) }
    }

    for (const kind of kinds) {
      for (const where of ["component", "resource"] as const) {
        it(`${kind.name} in a ${where}: asks the schema again at the frame's end, and stays silent once the value was mended`, () => {
          const broken = play(kind, where, false)
          expect(broken.loads).toBe(false)
          expect(broken.warned.map((warning) => warning.count)).toEqual([1])
          const mended = play(kind, where, true)
          // The real save loads: the value the world holds at the frame's end is one the schema accepts.
          expect(mended.loads).toBe(true)
          expect(mended.warned.map((warning) => warning.message)).toEqual([])
        })
      }
    }
  })

  describe("a value with a NaN and another reason the save rejects it", () => {
    const play = (schema: Codec<any, any>, value: unknown) => {
      const { Value, Game } = makeGame(schema)
      const make = (debug: boolean) => {
        const made = Game.Runtime.make({ services: Game.Runtime.services(), resources: { Kept: { at: 0, hp: 1 } as never }, ...(debug ? { debug: Debug.enable({ hostClock }) } : {}) })
        if (!made.ok) throw new Error("the runtime was not made")
        return made.value
      }
      const Spawn = Game.System("Save/SpawnBoth", { commands: Game.System.commands(Game.System.spawns(Value)) }, ({ commands }) => {
        commands.spawn(Game.Command.spawn([Value, { at: 0, hp: 1 } as never]))
      })
      const Write = Game.System("Save/WriteBoth", { queries: { values: Game.Query({ selection: { value: Game.Query.write(Value) } }) } }, ({ queries }) => {
        for (const batch of queries.values.each()) {
          for (let i = 0; i < batch.count; i++) (batch.value as Array<unknown>)[i] = value
        }
      })
      const runtime = make(true)
      const session = Session.make(runtime as never, {
        hostClock,
        schedules: { setup: Game.Schedule(Spawn, Game.Schedule.applyDeferred()), update: Game.Schedule(Write) }
      } as never) as unknown as {
        run(name: string): { readonly data: { readonly ok: boolean } }
        report(): { readonly data: { readonly warnings: ReadonlyArray<{ readonly code: string; readonly count: number; readonly message: string }> } }
      }
      expect(session.run("setup").data.ok).toBe(true)
      expect(session.run("update").data.ok).toBe(true)
      const saved = Snapshot.save(runtime)
      if (!saved.ok) throw new Error("the world was not saved")
      const warnings = session.report().data.warnings.filter((warning) => warning.code === code || warning.code === "non-finite-value")
      return { loads: Snapshot.restore(make(false), saved.value).ok, warnings: warnings.map((warning) => [warning.code, warning.message] as const) }
    }
    const strict = z.object({ at: z.number(), hp: z.number().min(0) })
    // This schema takes a NaN: the save of one loads back.
    const lenient = z.object({ at: z.any(), hp: z.number().min(0) })

    it("reports the NaN once when every issue of the schema is about it", () => {
      const { loads, warnings } = play(strict, { at: Number.NaN, hp: 3 })
      expect(loads).toBe(false)
      expect(warnings).toEqual([["non-finite-value", expect.stringContaining("Save/Value.at")]])
    })

    it("also reports the save, naming the issue that is not about the NaN", () => {
      const { loads, warnings } = play(strict, { at: Number.NaN, hp: -3 })
      expect(loads).toBe(false)
      expect(warnings).toEqual([
        ["non-finite-value", expect.stringContaining("Save/Value.at")],
        [code, expect.stringMatching(/^Save\/WriteBoth left e1 Save\/Value as .*, which its schema rejects \(hp: Too small: expected number to be >=0\): /)]
      ])
    })

    it("reports the save when the schema takes the NaN and rejects another field", () => {
      const { loads, warnings } = play(lenient, { at: Number.NaN, hp: -3 })
      expect(loads).toBe(false)
      expect(warnings).toEqual([
        ["non-finite-value", expect.stringContaining("Save/Value.at")],
        [code, expect.stringMatching(/which its schema rejects \(hp: Too small: expected number to be >=0\): /)]
      ])
    })

    it("reports only the NaN when the schema takes it and the save loads", () => {
      const { loads, warnings } = play(lenient, { at: Number.NaN, hp: 3 })
      expect(loads).toBe(true)
      expect(warnings).toEqual([["non-finite-value", expect.stringContaining("Save/Value.at")]])
    })
  })

  describe("a component and a resource with one name", () => {
    it("are told apart: a transient component does not hide the saved resource of its name", () => {
      const Same = Descriptor.TransientComponent(0)("Save/Same")
      const SameKept = Descriptor.ConstructedResource(z.number().min(0))("Save/Same")
      const Game = Schema.bind(Schema.fragment({ components: { Same }, resources: { SameKept } }), Root)
      const Spawn = Game.System("Save/SpawnSame", { commands: Game.System.commands(Game.System.spawns(Same)) }, ({ commands }) => {
        commands.spawn(Game.Command.spawn([Same, 0]))
      })
      // One system writes the component, then the resource: the session checks them one after the other.
      const Write = Game.System("Save/WriteSame", {
        queries: { same: Game.Query({ selection: { same: Game.Query.write(Same) } }) },
        resources: { kept: Game.System.writeResource(SameKept) }
      }, ({ queries, resources }) => {
        for (const { count, same } of queries.same.each()) {
          for (let i = 0; i < count; i++) same[i] = -1
        }
        resources.kept.set(-2)
      })
      const made = Game.Runtime.make({ services: Game.Runtime.services(), resources: { SameKept: 0 }, debug: Debug.enable({ hostClock }) })
      if (!made.ok) throw new Error("the runtime was not made")
      const session = Session.make(made.value, { hostClock, schedules: { setup: Game.Schedule(Spawn, Game.Schedule.applyDeferred()), update: Game.Schedule(Write) } })
      expect(session.run("setup").data.ok).toBe(true)
      expect(session.run("update").data.ok).toBe(true)
      expect(session.report().data.warnings.filter((warning) => warning.code === code).map(({ count, message }) => ({ count, start: message.slice(0, message.indexOf(",")) }))).toEqual([
        { count: 1, start: "Save/WriteSame left Save/Same as -2" }
      ])
    })
  })

  describe("a schema that transforms without a ~encode", () => {
    it("stores an output its own validation rejects, even through setRaw: the warning is true, and says to give the schema a ~encode", () => {
      const { Value, Kept, Game } = makeGame(z.string().transform((text) => text.length))
      const make = (debug: boolean) => {
        const made = Game.Runtime.make({ services: Game.Runtime.services(), resources: { Kept: "ab" as never }, ...(debug ? { debug: Debug.enable({ hostClock }) } : {}) })
        if (!made.ok) throw new Error("the runtime was not made")
        return made.value
      }
      const Spawn = Game.System("Save/SpawnText", { commands: Game.System.commands(Game.System.spawns(Value)) }, ({ commands }) => {
        // The stored value is the schema's output, a length.
        commands.spawn(Game.Command.spawn([Value, 2 as never]))
      })
      const Load = Game.System("Save/LoadText", {
        queries: { values: Game.Query({ selection: { value: Game.Query.write(Value) } }) },
        resources: { kept: Game.System.writeResource(Kept) }
      }, ({ queries, resources }) => {
        for (const { count, entities } of queries.values.each()) {
          for (let i = 0; i < count; i++) {
            const written = queries.values.setRaw(entities[i]!, "value", "abcd")
            if (!written.ok) throw new Error("the schema accepts a string")
          }
        }
        const written = resources.kept.setRaw("abcdef")
        if (!written.ok) throw new Error("the schema accepts a string")
      })
      const runtime = make(true)
      const session = Session.make(runtime as never, {
        hostClock,
        schedules: { setup: Game.Schedule(Spawn, Game.Schedule.applyDeferred()), update: Game.Schedule(Load) }
      } as never) as unknown as { run(name: string): { readonly data: { readonly ok: boolean } }; report(): { readonly data: { readonly warnings: ReadonlyArray<{ readonly code: string; readonly message: string }> } } }
      expect(session.run("setup").data.ok).toBe(true)
      expect(session.run("update").data.ok).toBe(true)
      // setRaw stored the lengths, 4 and 6, and the schema takes only strings back.
      const saved = Snapshot.save(runtime)
      if (!saved.ok) throw new Error("the world was not saved")
      expect(Snapshot.restore(make(false), saved.value)).toMatchObject({ ok: false, error: { _tag: expect.stringMatching(/^Invalid(Component|Resource)$/) } })
      const messages = session.report().data.warnings.filter((warning) => warning.code === code && warning.message.startsWith("Save/LoadText")).map((warning) => warning.message)
      expect(messages).toEqual([
        expect.stringMatching(/^Save\/LoadText left e1 Save\/Value as 4, which its schema rejects \(.*\): Snapshot\.save\(runtime\) saves it, and Snapshot\.restore\(runtime, save\) fails with InvalidComponent/),
        expect.stringMatching(/^Save\/LoadText left Save\/Kept as 6, which its schema rejects \(.*\): Snapshot\.save\(runtime\) saves it, and Snapshot\.restore\(runtime, save\) fails with InvalidResource/)
      ])
      for (const message of messages) {
        expect(message).toContain("If setRaw or updateRaw wrote this value, the schema changes its value when it decodes: give it a \"~encode\" that turns the stored value back into the saved form")
        expect(message).not.toContain("write outside data with setRaw")
      }
    })
  })

  describe("reports nothing it could not decide", () => {
    const undecided = (name: string, validate: (raw: unknown) => ReturnType<StandardSchema<number, number>["~standard"]["validate"]>) => {
      const schema: StandardSchema<number, number> = { "~standard": { version: 1, vendor: "test", validate } }
      const Odd = Descriptor.ConstructedComponent(schema)(`Save/${name}`)
      const Game = Schema.bind(Schema.fragment({ components: { Odd } }), Root)
      const Spawn = Game.System(`Save/Spawn${name}`, { commands: Game.System.commands(Game.System.spawns(Odd)) }, ({ commands }) => {
        commands.spawn(Game.Command.spawn([Odd, 1]))
      })
      const Write = Game.System(`Save/Write${name}`, { queries: { odd: Game.Query({ selection: { odd: Game.Query.write(Odd) } }) } }, ({ queries }) => {
        for (const { count, odd } of queries.odd.each()) {
          for (let i = 0; i < count; i++) odd[i] = odd[i]! - 5
        }
      })
      const runtime = Game.Runtime.make({ services: Game.Runtime.services(), debug: Debug.enable({ hostClock }) }).value
      const session = Session.make(runtime, { hostClock, schedules: { update: Game.Schedule(Spawn, Game.Schedule.applyDeferred(), Write) } })
      const run = session.run("update", { frames: 2 })
      return { run, warnings: session.report().data.warnings.filter((warning) => warning.code === code) }
    }

    it("a schema that validates asynchronously", () => {
      const { run, warnings } = undecided("Async", (raw) => Promise.resolve(typeof raw === "number" && raw >= 0 ? { value: raw } : { issues: [{ message: "negative" }] }))
      expect(run.data.ok).toBe(true)
      expect(warnings).toEqual([])
    })

    it("a schema that throws, without changing what the tick does", () => {
      const { run, warnings } = undecided("Throws", () => { throw new Error("the schema broke") })
      expect(run.data.ok).toBe(true)
      expect(run.data.stop).toEqual({ reason: "completed" })
      expect(warnings).toEqual([])
    })
  })

  describe("validation cost stays bounded by dirty places, not writes or ticks", () => {
    const counting = <A>(inner: StandardSchema<A, A>) => {
      let calls = 0
      const schema: StandardSchema<A, A> = {
        "~standard": {
          version: 1,
          vendor: "counting",
          validate: (raw) => {
            calls += 1
            return inner["~standard"].validate(raw)
          }
        }
      }
      return { schema, calls: () => calls, reset: () => { calls = 0 } }
    }

    it("many writes to the same saved component and resource in one frame validate once each and blame the last writer", () => {
      const compCount = counting(z.number().min(0))
      const resCount = counting(z.number().min(0))
      const Health = Descriptor.ConstructedComponent(compCount.schema)("Cost/Health")
      const Score = Descriptor.ConstructedResource(resCount.schema)("Cost/Score")
      const Game = Schema.bind(Schema.fragment({ components: { Health }, resources: { Score } }), Root)
      const All = Game.Query({ selection: { health: Game.Query.write(Health) } })
      const Spawn = Game.System("Cost/Spawn", { commands: Game.System.commands(Game.System.spawns(Health)) }, ({ commands }) => {
        commands.spawn(Game.Command.spawn([Health, 1]))
      })
      const Churn = Game.System("Cost/Churn", { queries: { all: All }, resources: { score: Game.System.writeResource(Score) } }, ({ queries, resources }) => {
        const entity = queries.all.single()
        if (!entity.ok) return
        for (let step = 0; step < 50; step++) {
          queries.all.write(entity.value, "health", step % 2 === 0 ? -step - 1 : step + 1)
          resources.score.set(step % 2 === 0 ? -step - 1 : step + 1)
        }
      })
      let breakLast = false
      const Finish = Game.System("Cost/Finish", { queries: { all: All }, resources: { score: Game.System.writeResource(Score) } }, ({ queries, resources }) => {
        const entity = queries.all.single()
        if (!entity.ok) return
        queries.all.write(entity.value, "health", breakLast ? -7 : 10)
        resources.score.set(breakLast ? -9 : 10)
      })
      const made = Game.Runtime.make({ services: Game.Runtime.services(), resources: { Score: 0 }, debug: Debug.enable({ hostClock }) })
      if (!made.ok) throw new Error("the runtime was not made")
      const session = Session.make(made.value, {
        hostClock,
        schedules: { setup: Game.Schedule(Spawn, Game.Schedule.applyDeferred()), update: Game.Schedule(Churn, Finish) }
      })
      expect(session.run("setup").data.ok).toBe(true)
      compCount.reset()
      resCount.reset()
      // 51 writes each in one frame, ending valid: one validation each, no warnings.
      expect(session.run("update").data.ok).toBe(true)
      expect(compCount.calls()).toBe(1)
      expect(resCount.calls()).toBe(1)
      expect(session.report().data.warnings.filter((warning) => warning.code === code)).toEqual([])

      compCount.reset()
      resCount.reset()
      breakLast = true
      // 51 writes each in one frame, ending invalid: one validation each, blaming Finish.
      expect(session.run("update").data.ok).toBe(true)
      expect(compCount.calls()).toBe(1)
      expect(resCount.calls()).toBe(1)
      expect(session.report().data.warnings.filter((warning) => warning.code === code).map(({ count, message }) => ({
        count,
        start: message.slice(0, message.indexOf(","))
      }))).toEqual([
        { count: 1, start: "Cost/Finish left e1 Cost/Health as -7" },
        { count: 1, start: "Cost/Finish left Cost/Score as -9" }
      ])
    })

    it("a large value written every tick validates once at run end, and skips an already-checked frozen reference", () => {
      const boardSchema = z.object({
        rev: z.number().int().min(0),
        cells: z.array(z.number().int().min(0)),
        past: z.array(z.array(z.number().int().min(0)))
      })
      const boardCount = counting(boardSchema)
      const Board = Descriptor.ConstructedResource(boardCount.schema)("Cost/Board")
      const Game = Schema.bind(Schema.fragment({ resources: { Board } }), Root)
      let mode: "grow" | "repeat" | "break" = "grow"
      let keptRef: { readonly rev: number; readonly cells: ReadonlyArray<number>; readonly past: ReadonlyArray<ReadonlyArray<number>> } | undefined
      const Step = Game.System("Cost/Step", { resources: { board: Game.System.writeResource(Board) } }, ({ resources }) => {
        if (mode === "repeat" && keptRef !== undefined) {
          resources.board.set(keptRef)
          return
        }
        const current = resources.board.get()
        const nextCells = current.cells.map((cell, index) => (index === current.rev % current.cells.length ? cell + 1 : cell))
        const next = {
          rev: mode === "break" ? -1 : current.rev + 1,
          cells: nextCells,
          past: [...current.past, nextCells]
        }
        resources.board.set(next)
      })
      const initial = { rev: 0, cells: Array.from({ length: 64 }, (_, i) => i), past: [] as Array<Array<number>> }
      const made = Game.Runtime.make({ services: Game.Runtime.services(), resources: { Board: initial }, debug: Debug.enable({ hostClock }) })
      if (!made.ok) throw new Error("the runtime was not made")
      const session = Session.make(made.value, { hostClock, schedules: { update: Game.Schedule(Step) } })
      boardCount.reset()
      // 200 ticks growing the undo history every tick: validated ONCE at the end of the run.
      expect(session.run("update", { frames: 200 }).data.ok).toBe(true)
      expect(boardCount.calls()).toBe(1)
      expect(session.report().data.warnings.filter((warning) => warning.code === code)).toEqual([])
      // Calling report() again re-validates nothing.
      expect(boardCount.calls()).toBe(1)

      // Writing the exact same already-checked frozen object reference again skips validation.
      keptRef = made.value.debug.dump({ limit: 0 }).resources["Cost/Board"] as typeof keptRef
      mode = "repeat"
      boardCount.reset()
      expect(session.run("update", { frames: 5 }).data.ok).toBe(true)
      expect(boardCount.calls()).toBe(0)
      expect(session.report().data.warnings.filter((warning) => warning.code === code)).toEqual([])

      // Writing a broken value still validates once and blames Cost/Step at the last tick.
      mode = "break"
      boardCount.reset()
      expect(session.run("update").data.ok).toBe(true)
      expect(boardCount.calls()).toBe(1)
      expect(session.report().data.warnings.filter((warning) => warning.code === code).map(({ count, firstFrame, message }) => ({
        count,
        firstFrame,
        start: message.slice(0, message.indexOf(" as "))
      }))).toEqual([
        { count: 1, firstFrame: 206, start: "Cost/Step left Cost/Board" }
      ])
    })

    it("does not skip a mutable Map written again, so an in-place break is caught", () => {
      const entriesCodec = zodCodec(z.codec(z.array(z.tuple([z.string(), z.number().min(0)])), z.map(z.string(), z.number().min(0)), {
        decode: (entries) => new Map(entries),
        encode: (bag) => [...bag.entries()]
      }))
      let encodeCalls = 0
      let decodeCalls = 0
      const countedMap = {
        "~standard": {
          ...entriesCodec["~standard"],
          validate: (raw: unknown) => {
            decodeCalls += 1
            return entriesCodec["~standard"].validate(raw)
          }
        },
        "~encode": {
          "~standard": {
            ...entriesCodec["~encode"]["~standard"],
            validate: (raw: unknown) => {
              encodeCalls += 1
              return entriesCodec["~encode"]["~standard"].validate(raw)
            }
          }
        }
      }
      const Bag = Descriptor.ConstructedResource(countedMap)("Cost/Bag")
      const Game = Schema.bind(Schema.fragment({ resources: { Bag } }), Root)
      const shared = new Map<string, number>([["gold", 1]])
      let corrupt = false
      const Touch = Game.System("Cost/Touch", { resources: { bag: Game.System.writeResource(Bag) } }, ({ resources }) => {
        if (corrupt) shared.set("gold", -3)
        resources.bag.set(shared)
      })
      const made = Game.Runtime.make({ services: Game.Runtime.services(), resources: { Bag: [["gold", 1]] }, debug: Debug.enable({ hostClock }) })
      if (!made.ok) throw new Error("the runtime was not made")
      const session = Session.make(made.value, { hostClock, schedules: { update: Game.Schedule(Touch) } })
      encodeCalls = 0
      decodeCalls = 0
      expect(session.run("update").data.ok).toBe(true)
      expect(encodeCalls).toBe(1)
      expect(decodeCalls).toBe(1)
      expect(session.report().data.warnings.filter((warning) => warning.code === code)).toEqual([])

      // Same Map reference, mutated in place: must NOT be skipped (encode rejects -3 before decode).
      corrupt = true
      encodeCalls = 0
      decodeCalls = 0
      expect(session.run("update").data.ok).toBe(true)
      expect(encodeCalls).toBe(1)
      expect(session.report().data.warnings.filter((warning) => warning.code === code).map((warning) => warning.count)).toEqual([1])
    })
  })
})
