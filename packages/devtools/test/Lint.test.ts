import { execFileSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import { Schema as EffectSchema } from "effect"
import { z } from "zod"
import { Descriptor, HostClock, Schema } from "@typeonce/ritmo"
import { Lint } from "@typeonce/ritmo-devtools"

const hostClock = HostClock.test()

const Ping = Descriptor.Event<number>()("LintTest/Ping")
const Score = Descriptor.Component<number>()("LintTest/Score")
const Root = Schema.defineRoot("LintTest")
const Game = Schema.bind(Schema.fragment({ components: { Score }, events: { Ping } }), Root)
const Emit = Game.System("LintTest/Emit", { events: { ping: Game.System.writeEvent(Ping) } }, ({ events }) => {
  events.ping.emit(1)
})
const Read = Game.System("LintTest/Read", { events: { ping: Game.System.readEvent(Ping) } }, () => {})
const Count = Game.System("LintTest/Count", {
  queries: { scores: Game.Query({ selection: { score: Game.Query.write(Score) } }) }
}, ({ queries }) => {
  const { data } = queries.scores
  for (const entity of queries.scores.each()) data.score.update(entity, (score) => score + 1)
})
/** Exact helper from `packages/core/skills/ritmo/references/effect.md`. */
const effectCodec = <S extends EffectSchema.Top & { readonly DecodingServices: never; readonly EncodingServices: never }>(schema: S) => {
  const json = EffectSchema.toCodecJson(schema)
  return {
    "~standard": EffectSchema.toStandardJSONSchemaV1(EffectSchema.toStandardSchemaV1(json))["~standard"],
    "~encode": EffectSchema.toStandardSchemaV1(EffectSchema.flip(json))
  }
}

const runtime = () => Game.Runtime.make({ services: Game.Runtime.services(), debug: { hostClock } }).value

const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url))
const entry = fileURLToPath(new URL("./fixtures/lint-entry.ts", import.meta.url))
const runCli = (env: Record<string, string>): { readonly status: number; readonly output: string } => {
  try {
    return { status: 0, output: execFileSync(process.execPath, [cli, "lint", entry], { encoding: "utf8", env: { ...process.env, ...env } }) }
  } catch (error) {
    const failed = error instanceof Error && "status" in error && "stdout" in error ? error : undefined
    return { status: typeof failed?.status === "number" ? failed.status : -1, output: typeof failed?.stdout === "string" ? failed.stdout : "" }
  }
}

describe("Lint.run", () => {
  it("fails on a warning and prints each lint with its fix", () => {
    const report = Lint.run({ runtime: runtime(), schedules: { update: Game.Schedule(Emit) } })
    expect(report.data.ok).toBe(false)
    expect(report.data.warnings).toBe(1)
    expect(report.text).toContain("warning event-never-read LintTest/Ping: LintTest/Ping is emitted by LintTest/Emit but no described system reads it")
    expect(report.text).toContain("  fix: read LintTest/Ping in a system with Game.System.readEvent, or stop emitting it")
  })

  it("passes with info-level lints only", () => {
    const report = Lint.run({ runtime: runtime(), schedules: { update: Game.Schedule(Emit, Read, Count) } })
    expect(report.data).toMatchObject({ ok: true, warnings: 0, infos: 1 })
    expect(report.data.lints.map((lint) => lint.code)).toEqual(["component-never-read"])
  })

  it("counts declared host events as written", () => {
    const loud = Lint.run({ runtime: runtime(), schedules: { update: Game.Schedule(Read) } })
    expect(loud.data.lints.map((lint) => lint.code)).toEqual(["event-never-written"])
    expect(loud.text).toContain("declare it (debug.declareHostEvents, or hostEvents in a Session or lint target)")
    const quiet = Lint.run({ runtime: runtime(), schedules: { update: Game.Schedule(Read) }, hostEvents: [Ping] })
    expect(quiet.data.ok).toBe(true)
  })

  it("counts declared host reads as read", () => {
    const loud = Lint.run({ runtime: runtime(), schedules: { update: Game.Schedule(Emit) } })
    expect(loud.text).toContain("declare it (debug.declareHostReads, or hostReads in a Session or lint target)")
    const quiet = Lint.run({ runtime: runtime(), schedules: { update: Game.Schedule(Emit) }, hostReads: [Ping] })
    expect(quiet.data.ok).toBe(true)
    // A host reader alone does not write the event.
    const unwritten = Lint.run({ runtime: runtime(), schedules: { update: Game.Schedule() }, hostReads: [Ping] })
    expect(unwritten.text).toContain("warning event-never-written LintTest/Ping: LintTest/Ping is read by the host but no described system emits it")
  })

  it("counts describe-only schedules as readers", () => {
    const report = Lint.run({ runtime: runtime(), schedules: { update: Game.Schedule(Emit) }, describe: { render: Game.Schedule(Read) } })
    expect(report.data.ok).toBe(true)
  })

  it("reports (as info) ConstructedComponent flat records of 1-8 required plain numbers and ignores refined, optional, wide, or NumericRecord components", () => {
    const BoxedPos = Descriptor.ConstructedComponent(z.object({ x: z.number(), y: z.number() }))("NumLint/BoxedPos")
    const StrictVel = Descriptor.ConstructedComponent(z.strictObject({ vx: z.number(), vy: z.number() }))("NumLint/StrictVel")
    const FastPos = Descriptor.NumericRecord("NumLint/FastPos", ["x", "y"])
    const Bounded = Descriptor.ConstructedComponent(z.object({ width: z.number().min(0), height: z.number().min(0) }))("NumLint/Bounded")
    const IntegerPair = Descriptor.ConstructedComponent(z.object({ col: z.number().int(), row: z.number().int() }))("NumLint/IntegerPair")
    const OptionalField = Descriptor.ConstructedComponent(z.object({ x: z.number(), y: z.number().optional() }))("NumLint/OptionalField")
    const CatchallObj = Descriptor.ConstructedComponent(z.object({ x: z.number(), y: z.number() }).catchall(z.number()))("NumLint/CatchallObj")
    const Empty = Descriptor.ConstructedComponent(z.object({}))("NumLint/Empty")
    const Mixed = Descriptor.ConstructedComponent(z.object({ x: z.number(), label: z.string() }))("NumLint/Mixed")
    const Nine = Descriptor.ConstructedComponent(z.object({
      a: z.number(), b: z.number(), c: z.number(), d: z.number(),
      e: z.number(), f: z.number(), g: z.number(), h: z.number(), i: z.number()
    }))("NumLint/Nine")
    const NumRoot = Schema.defineRoot("NumLint")
    const NumGame = Schema.bind(Schema.fragment({
      components: { BoxedPos, StrictVel, FastPos, Bounded, IntegerPair, OptionalField, CatchallObj, Empty, Mixed, Nine }
    }), NumRoot)
    const numRuntime = NumGame.Runtime.make({ services: NumGame.Runtime.services(), debug: { hostClock } }).value
    const report = Lint.run({ runtime: numRuntime, schedules: { update: NumGame.Schedule() } })
    const numericLints = report.data.lints.filter((lint) => lint.code === "use-numeric-record")
    expect(numericLints.map((lint) => lint.subject)).toEqual(["NumLint/BoxedPos", "NumLint/StrictVel"])
    // Reported, never failing: converting changes what the game observes.
    expect(numericLints[0]!.severity).toBe("info")
    expect(numericLints.map((lint) => lint.severity)).toEqual(["info", "info"])
    expect(numericLints[0]!.fix).toContain("The saved shape's fingerprint changes too: add the next Snapshot.migration(n, (save) => save)")
    // It says what converting costs, and to measure before keeping it.
    expect(numericLints[0]!.fix).toContain("each get() builds a new object, so it pays in loops over thousands of entities that read and write in place, and can slow a game with few entities or one that keeps or passes on the values")
    expect(numericLints[0]!.fix).toContain("time the tick of a runtime made without debug before and after, and keep the faster")
    expect(numericLints[0]!.fix).toContain('Descriptor.NumericRecord("NumLint/BoxedPos", ["x","y"])')
    expect(numericLints[0]!.fix).toContain("an equal value written again is not a change")
    expect(numericLints[1]!.fix).toContain('Descriptor.NumericRecord("NumLint/StrictVel", ["vx","vy"])')
    // Using NumericRecord + refined/empty components produces no use-numeric-record finding.
    const CleanRoot = Schema.defineRoot("CleanNum")
    const CleanGame = Schema.bind(Schema.fragment({ components: { FastPos, Bounded, Empty } }), CleanRoot)
    const cleanRuntime = CleanGame.Runtime.make({ services: CleanGame.Runtime.services(), debug: { hostClock } }).value
    const cleanReport = Lint.run({ runtime: cleanRuntime, schedules: { update: CleanGame.Schedule() } })
    expect(cleanReport.data.lints.filter((lint) => lint.code === "use-numeric-record")).toEqual([])
  })

  it("reports Effect structs of Number or Finite fields, and says when NaN and Infinity stop saving", () => {
    const NumberPos = Descriptor.ConstructedComponent(effectCodec(EffectSchema.Struct({ x: EffectSchema.Number, y: EffectSchema.Number })))("EffNum/NumberPos")
    const FinitePos = Descriptor.ConstructedComponent(effectCodec(EffectSchema.Struct({ x: EffectSchema.Finite, y: EffectSchema.Finite })))("EffNum/FinitePos")
    const Bounded = Descriptor.ConstructedComponent(effectCodec(EffectSchema.Struct({
      x: EffectSchema.Finite.pipe(EffectSchema.check(EffectSchema.isGreaterThanOrEqualTo(0)))
    })))("EffNum/Bounded")
    const Ints = Descriptor.ConstructedComponent(effectCodec(EffectSchema.Struct({ col: EffectSchema.Int, row: EffectSchema.Int })))("EffNum/Ints")
    const Optional = Descriptor.ConstructedComponent(effectCodec(EffectSchema.Struct({ x: EffectSchema.Finite, y: EffectSchema.optionalKey(EffectSchema.Finite) })))("EffNum/Optional")
    class Vec extends EffectSchema.Class<Vec>("Vec")({ x: EffectSchema.Finite, y: EffectSchema.Finite }) {}
    const Classed = Descriptor.ConstructedComponent(effectCodec(Vec))("EffNum/Classed")
    const EffRoot = Schema.defineRoot("EffNum")
    const EffGame = Schema.bind(Schema.fragment({ components: { NumberPos, FinitePos, Bounded, Ints, Optional, Classed } }), EffRoot)
    const effRuntime = EffGame.Runtime.make({ services: EffGame.Runtime.services(), debug: { hostClock } }).value
    const numericLints = Lint.run({ runtime: effRuntime, schedules: { update: EffGame.Schedule() } }).data.lints
      .filter((lint) => lint.code === "use-numeric-record")
    expect(numericLints.map((lint) => lint.subject)).toEqual(["EffNum/NumberPos", "EffNum/FinitePos"])
    expect(numericLints[0]!.fix).toContain('Descriptor.NumericRecord("EffNum/NumberPos", ["x","y"])')
    expect(numericLints[0]!.fix).toContain("NumericRecord saves finite numbers only, while this schema (Effect's Schema.Number) also admits NaN and Infinity")
    expect(numericLints[1]!.fix).toContain('Descriptor.NumericRecord("EffNum/FinitePos", ["x","y"])')
    expect(numericLints[1]!.fix).not.toContain("finite numbers only")
  })
})

describe("ritmo-devtools lint", () => {
  it("exits 1 and prints the warning with its fix", () => {
    const { status, output } = runCli({})
    expect(status).toBe(1)
    expect(output).toContain("warning event-never-read LintFixture/Noise")
    expect(output).toContain("fix:")
  })

  it("exits 0 when there is no warning", () => {
    expect(runCli({ LINT_QUIET: "1" })).toMatchObject({ status: 0 })
  })

  it.each([
    ["save-shape-change-without-migration.ts", "warning save-schema-changed"],
    ["save-shape-unpinned.ts", "warning save-schema-unpinned"],
    ["save-shape-undescribable-schema.ts", "warning save-schema-undescribable"],
    ["save-schema-declare-field.ts", "warning save-schema-unconstrained Game/Weapon"],
    ["upgrade-023-snapshot-queued-commands.ts", "warning queued-commands-unapplied"],
    ["upgrade-023-rendersync-written-renderable.ts", "warning rendersync-written-renderable"],
    ["core-render-writes-saved-world.ts", "warning render-writes-saved-world"],
    ["upgrade-023-transient-read-before-write.ts", "warning read-before-write"]
  ])("exits non-zero for new warning-level lint fixture %s (%s)", (fixture, expected) => {
    const fixturePath = fileURLToPath(new URL(`../../../integration/holes/${fixture}`, import.meta.url))
    let status = 0
    let output = ""
    try {
      output = execFileSync(process.execPath, [cli, "lint", fixturePath], { encoding: "utf8" })
    } catch (error) {
      const failed = error instanceof Error && "status" in error && "stdout" in error ? error : undefined
      status = typeof failed?.status === "number" ? failed.status : -1
      output = typeof failed?.stdout === "string" ? failed.stdout : ""
    }
    expect(status, output).toBe(1)
    expect(output).toContain(expected)
    expect(output).toContain("fix:")
  })

  it("exits 0 on use-numeric-record, an info finding, and prints its NumericRecord fix and what changes", () => {
    const fixturePath = fileURLToPath(new URL("../../../integration/holes/core-constructed-numeric-record.ts", import.meta.url))
    let status = 0
    let output = ""
    try {
      output = execFileSync(process.execPath, [cli, "lint", fixturePath], { encoding: "utf8" })
    } catch (error) {
      const failed = error instanceof Error && "status" in error && "stdout" in error ? error : undefined
      status = typeof failed?.status === "number" ? failed.status : -1
      output = typeof failed?.stdout === "string" ? failed.stdout : ""
    }
    expect(status, output).toBe(0)
    expect(output).toContain("info use-numeric-record Hole/Position")
    expect(output).toContain('Descriptor.NumericRecord("Hole/Position", ["x","y"])')
    expect(output).toContain("an equal value written again is not a change")
    expect(output).toContain("add the next Snapshot.migration(n, (save) => save), which returns the save unchanged")
    expect(output).toContain("0 warnings, 1 info")
  })
})
