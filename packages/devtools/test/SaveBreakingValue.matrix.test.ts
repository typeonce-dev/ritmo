import { expect, it } from "vitest"
import { Debug, Descriptor, HostClock, Result, Schema, Snapshot } from "@typeonce/ritmo"
import type { Codec } from "@typeonce/ritmo/Descriptor"
import { Session } from "@typeonce/ritmo-devtools"
import { z } from "zod"
import * as Codecs from "../../core/test/codecs.ts"
import { zodCodec } from "../../core/test/libraries.ts"

/**
 * The session's `save-breaking-value` warning against a real `snapshot()` and
 * `restore()`, over schemas, values, write paths, and what a frame can do to a
 * write afterwards. The test does not say which value breaks a save: after
 * each tick it saves the world, loads it into a release runtime, and compares
 * that with what the session warned about in the tick.
 */
const hostClock = HostClock.test()
const Root = Schema.defineRoot("Matrix")
const code = "save-breaking-value"

interface Case { readonly name: string; readonly schema: Codec<any, any>; readonly stored: unknown; readonly saved: unknown; readonly values: ReadonlyArray<unknown> }
const textNumber = zodCodec(z.codec(z.string().regex(/^-?\d+$/), z.number().int(), { decode: (text) => Number(text), encode: (value) => String(value) }))
const isoDate = zodCodec(z.codec(z.iso.datetime(), z.date(), { decode: (text) => new Date(text), encode: (date) => date.toISOString() }))
const cases: ReadonlyArray<Case> = [
  { name: "a plain number", schema: z.number(), stored: 1, saved: 1, values: [2, -1.5, Number.NaN, Number.POSITIVE_INFINITY, "3", null] },
  { name: "a refined number", schema: z.number().int().min(0), stored: 1, saved: 1, values: [0, 7, -1, -1.5, 2.5, Number.NaN] },
  { name: "a branded number", schema: z.number().int().min(0).brand<"Score">(), stored: 1, saved: 1, values: [0, 7, -1, 2.5] },
  { name: "a coerced number", schema: z.coerce.number(), stored: 1, saved: 1, values: [12, "12", "abc", null, true, Number.NaN] },
  { name: "a number with a default", schema: z.number().min(0).default(5), stored: 1, saved: 1, values: [3, -1, "3"] },
  { name: "text decoded to a number", schema: textNumber, stored: 1, saved: "1", values: [12, -4, "12", 1.5, Number.NaN] },
  { name: "an ISO string decoded to a Date", schema: isoDate, stored: new Date("2026-01-02T03:04:05.000Z"), saved: "2026-01-02T03:04:05.000Z", values: [new Date("2020-05-06T07:08:09.000Z"), new Date(Number.NaN), "2026-01-02T03:04:05.000Z", 12] },
  { name: "a nested object", schema: z.object({ at: z.object({ x: z.number(), y: z.number() }), hp: z.number().min(0) }), stored: { at: { x: 0, y: 0 }, hp: 1 }, saved: { at: { x: 0, y: 0 }, hp: 1 },
    values: [{ at: { x: 1, y: 2 }, hp: 3 }, { at: { x: 1, y: 2 }, hp: -3 }, { at: { x: Number.NaN, y: 2 }, hp: 3 }, { at: { x: Number.NaN, y: 2 }, hp: -3 }, { at: { x: 1 }, hp: 3 }, { at: { x: 1, y: 2 }, hp: 3, extra: true }] },
  { name: "an object that takes a NaN", schema: z.object({ at: z.any(), hp: z.number().min(0) }), stored: { at: 0, hp: 1 }, saved: { at: 0, hp: 1 },
    values: [{ at: 1, hp: 3 }, { at: Number.NaN, hp: 3 }, { at: Number.NaN, hp: -3 }, { at: 1, hp: -3 }] },
  { name: "an object with an optional field", schema: z.object({ name: z.string().min(1), nick: z.string().optional() }), stored: { name: "a" }, saved: { name: "a" },
    values: [{ name: "b" }, { name: "b", nick: "bee" }, { name: "b", nick: undefined }, { name: "b", nick: 3 }, { name: "" }] },
  { name: "a hand-written integer", schema: Codecs.integer, stored: 1, saved: 1, values: [4, 1.5, "4"] },
  { name: "a Map", schema: z.map(z.string(), z.number().min(0)), stored: new Map([["gold", 1]]), saved: new Map([["gold", 1]]), values: [new Map([["gold", 2]]), new Map([["gold", -5]]), new Map(), new Map([["gold", Number.NaN]])] },
  { name: "a Set", schema: z.set(z.number().min(0)), stored: new Set([1]), saved: new Set([1]), values: [new Set([2]), new Set([-5]), new Set()] },
  { name: "a Date", schema: z.date().min(new Date(0)), stored: new Date(1000), saved: new Date(1000), values: [new Date(2000), new Date(-1000), new Date(Number.NaN)] },
  { name: "a typed array", schema: z.instanceof(Float32Array).refine((array) => array[0]! >= 0, "negative"), stored: new Float32Array([1]), saved: new Float32Array([1]), values: [new Float32Array([2]), new Float32Array([-5])] }
]
/** A fresh copy, so a run never shares an object with another. */
const copy = (value: unknown): unknown =>
  value instanceof Map ? new Map(value) : value instanceof Set ? new Set(value) : value instanceof Date ? new Date(value.getTime()) : value instanceof Float32Array ? new Float32Array(value) : typeof value === "object" && value !== null ? structuredClone(value) : value

const paths = ["column", "write", "update", "spawn", "insert", "overwrite", "resource set", "resource update"] as const
type Path = typeof paths[number]
type Shape = "one" | "two systems" | "two ticks" | "phase rolled back" | "phase committed" | "despawned" | "changed in place"

const run = (entry: Case, shape: Shape, path: Path, first: unknown, second: unknown) => {
  const Value = Descriptor.ConstructedComponent(entry.schema)("Matrix/Value")
  const Marker = Descriptor.Tag("Matrix/Marker")
  const Kept = Descriptor.ConstructedResource(entry.schema)("Matrix/Kept")
  const Game = Schema.bind(Schema.fragment({ components: { Value, Marker }, resources: { Kept } }), Root)
  const Flow = Game.StateMachine("Matrix/Flow", { Playing: {}, Menu: {} })
  const make = (debug: boolean) => {
    const made = Game.Runtime.make({
      services: Game.Runtime.services(),
      resources: { Kept: copy(entry.saved) as never },
      machines: Game.Runtime.machines(Game.Runtime.machine(Flow, { _tag: "Playing" })),
      ...(debug ? { debug: Debug.enable({ hostClock }) } : {})
    })
    if (!made.ok) throw new Error(`${entry.name}: not made: ${JSON.stringify(made.error)}`)
    return made.value
  }
  const Spawn = Game.System("Matrix/Spawn", { commands: Game.System.commands(Game.System.spawns(Value, Marker)) }, ({ commands }) => {
    commands.spawn(Game.Command.spawn([Value, copy(entry.stored) as never]))
    commands.spawn(Game.Command.spawn([Marker, {}]))
  })
  const writer = (name: string, value: unknown) => Game.System(name, {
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
  const One = writer("Matrix/One", first)
  const Two = writer("Matrix/Two", second)
  // No write: the stored value is replaced in place by the second value's contents.
  const InPlace = Game.System("Matrix/InPlace", {
    queries: { values: Game.Query({ selection: { value: Game.Query.read(Value) } }) },
    resources: { kept: Game.System.readResource(Kept) }
  }, ({ queries, resources }) => {
    const change = (held: unknown) => {
      if (held instanceof Map && second instanceof Map) { held.clear(); for (const [key, value] of second) held.set(key, value) }
      if (held instanceof Set && second instanceof Set) { held.clear(); for (const value of second) held.add(value) }
      if (held instanceof Date && second instanceof Date) held.setTime(second.getTime())
      if (held instanceof Float32Array && second instanceof Float32Array) held.set(second)
    }
    if (path.startsWith("resource")) change(resources.kept.get())
    else for (const batch of queries.values.each()) for (let i = 0; i < batch.count; i++) change((batch.value as ReadonlyArray<unknown>)[i])
  })
  const Despawn = Game.System("Matrix/Despawn", {
    queries: { values: Game.Query({ selection: { value: Game.Query.read(Value) } }) },
    commands: Game.System.commands(Game.System.despawns(Value))
  }, ({ queries, commands }) => {
    for (const batch of queries.values.each()) for (let i = 0; i < batch.count; i++) commands.despawn(batch.entities[i]!)
  })
  const ToMenu = Game.System("Matrix/ToMenu", { nextMachines: { flow: Game.System.nextState(Flow) } }, ({ nextMachines }) => { nextMachines.flow.set({ _tag: "Menu" }) })
  const Busy = Game.System("Matrix/Busy", {}, () => Result.failure("busy"))
  const apply = Game.Schedule.applyDeferred
  const leave = (systems: ReadonlyArray<typeof Two | typeof Busy>) => Game.Schedule.applyStateTransitions(Game.Schedule.transitions(Game.Schedule.onExit(Flow, "Playing", systems)))
  const schedules: Record<string, unknown> = { setup: Game.Schedule(Spawn, apply()) }
  const ticks: Array<string> = ["a"]
  if (shape === "one") schedules["a"] = Game.Schedule(One, apply())
  if (shape === "two systems") schedules["a"] = Game.Schedule(One, apply(), Two, apply())
  if (shape === "two ticks") { schedules["a"] = Game.Schedule(One, apply()); schedules["b"] = Game.Schedule(Two, apply()); ticks.push("b") }
  if (shape === "phase rolled back") schedules["a"] = Game.Schedule(One, ToMenu, leave([Two, Busy]))
  if (shape === "phase committed") schedules["a"] = Game.Schedule(One, ToMenu, leave([Two]))
  if (shape === "despawned") schedules["a"] = Game.Schedule(One, Despawn, apply())
  if (shape === "changed in place") schedules["a"] = Game.Schedule(One, InPlace)
  const runtime = make(true)
  const session = Session.make(runtime as never, { hostClock, schedules } as never) as unknown as {
    run(name: string): { readonly data: { readonly ok: boolean } }
    report(): { readonly data: { readonly warnings: ReadonlyArray<{ readonly code: string; readonly count: number }> } }
  }
  if (!session.run("setup").data.ok) throw new Error("setup failed")
  const counted = (warned: string) => session.report().data.warnings.reduce((total, warning) => warning.code === warned ? total + warning.count : total, 0)
  // One answer per tick: a warning is about the save that could be taken when its tick ended.
  return ticks.map((tick) => {
    const before = { save: counted(code), nonFinite: counted("non-finite-value") }
    session.run(tick)
    let failure: string | undefined
    const saved = Snapshot.save(runtime)
    if (!saved.ok) failure = saved.error._tag
    else {
      const loaded = Snapshot.restore(make(false), saved.value)
      if (!loaded.ok) failure = loaded.error._tag
    }
    return { warned: counted(code) > before.save, nonFinite: counted("non-finite-value") > before.nonFinite, failure }
  })
}

const show = (value: unknown): string =>
  value instanceof Date ? `Date(${value.getTime()})` : value instanceof Map ? `Map(${JSON.stringify([...value])})` : value instanceof Set ? `Set(${JSON.stringify([...value])})` : value instanceof Float32Array ? `F32(${[...value]})` : typeof value === "number" ? String(value) : JSON.stringify(value) ?? String(value)

it("warns in a tick only when a save taken at its end would not load back, and misses only a value changed in place with no write", () => {
  let ticks = 0
  let warnedAndBreaks = 0
  const falseReports: Array<string> = []
  const misses: Array<string> = []
  const count = (where: string, outcomes: ReturnType<typeof run>, rewritten = false) => {
    outcomes.forEach((outcome, tick) => {
      ticks += 1
      if (outcome.warned && outcome.failure !== undefined) warnedAndBreaks += 1
      if (outcome.warned && outcome.failure === undefined) falseReports.push(`${where}, tick ${tick + 1}`)
      // A NaN or an infinite number that breaks the save alone has its `non-finite-value` warning.
      if (outcome.warned || outcome.failure === undefined || outcome.nonFinite) return
      // A second tick that stores the number or string the first one stored changes nothing, so no write is traced: the
      // break is the one the first tick was warned about.
      const before = outcomes[tick - 1]
      if (rewritten && before !== undefined && (before.warned || before.nonFinite) && before.failure === outcome.failure) return
      misses.push(`${where}, tick ${tick + 1} -> ${outcome.failure}`)
    })
  }
  for (const entry of cases) {
    const all = [entry.stored, ...entry.values]
    for (const value of entry.values) {
      for (const path of paths) count(`${entry.name}: ${show(value)} by ${path}`, run(entry, "one", path, copy(value), undefined))
      for (const path of ["column", "resource set"] as const) count(`${entry.name}: ${show(value)} by ${path}, despawned`, run(entry, "despawned", path, copy(value), undefined))
    }
    for (const first of all) {
      for (const second of all) {
        for (const path of ["column", "write", "update", "resource set", "resource update"] as const) {
          for (const shape of ["two systems", "two ticks"] as const) {
            count(`${entry.name}: ${show(first)} then ${show(second)} by ${path}, ${shape}`, run(entry, shape, path, copy(first), copy(second)), (typeof first !== "object" || first === null) && Object.is(first, second))
          }
        }
        for (const path of ["column", "resource set"] as const) {
          for (const shape of ["phase rolled back", "phase committed", "changed in place"] as const) count(`${entry.name}: ${show(first)} then ${show(second)} by ${path}, ${shape}`, run(entry, shape, path, copy(first), copy(second)))
        }
      }
    }
  }
  expect(ticks).toBeGreaterThan(9000)
  expect(warnedAndBreaks).toBeGreaterThan(2000)
  expect(falseReports).toEqual([])
  // The known limit: a system that changes a stored `Map`, `Set`, `Date`, or typed array in place, with no write, into a value
  // the save rejects. The session checks the places a write was traced for, so nothing tells it to look here.
  expect(misses.filter((miss) => !miss.includes("changed in place"))).toEqual([])
}, 120_000)
