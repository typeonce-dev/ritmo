import { execFileSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import { Descriptor, HostClock, Schema } from "@typeonce/ritmo"
import { Lint } from "@typeonce/ritmo-devtools"

const hostClock = HostClock.test()

const Ping = Descriptor.Event<number>()("LintTest/Ping")
const Score = Descriptor.TransientComponent<number>()("LintTest/Score")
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
    expect(loud.text).toContain("list it in hostEvents of the devtools Session or lint target")
    const quiet = Lint.run({ runtime: runtime(), schedules: { update: Game.Schedule(Read) }, hostEvents: [Ping] })
    expect(quiet.data.ok).toBe(true)
  })

  it("keeps earlier declarations and schedule names: a later run without the option clears nothing", () => {
    const shared = runtime()
    expect(Lint.run({ runtime: shared, schedules: { update: Game.Schedule(Read) }, hostEvents: [Ping] }).data.ok).toBe(true)
    expect(Lint.run({ runtime: shared, schedules: { update: Game.Schedule(Read) } }).data.ok).toBe(true)
    const extra = Game.Schedule(Count)
    shared.debug.nameSchedules({ extra })
    Lint.run({ runtime: shared, schedules: { update: Game.Schedule(Read) } })
    expect(shared.debug.describe().schedules.map((schedule) => schedule.name).sort()).toEqual(["extra", "update"])
  })

  it("counts declared host reads as read", () => {
    const loud = Lint.run({ runtime: runtime(), schedules: { update: Game.Schedule(Emit) } })
    expect(loud.text).toContain("list it in hostReads of the devtools Session or lint target")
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
})
