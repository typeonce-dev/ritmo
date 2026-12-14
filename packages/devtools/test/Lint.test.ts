import { describe, expect, it } from "vitest"
import { Debug, Descriptor, HostClock, Schema } from "@typeonce/ritmo"
import { Lint } from "@typeonce/ritmo-devtools"

const hostClock = HostClock.test()

const Ping = Descriptor.Event<number>()("LintTest/Ping")
const Score = Descriptor.TransientComponent(0)("LintTest/Score")
const Root = Schema.defineRoot("LintTest")
const Game = Schema.bind(Schema.fragment({ components: { Score }, events: { Ping } }), Root)
const Emit = Game.System("LintTest/Emit", { events: { ping: Game.System.writeEvent(Ping) } }, ({ events }) => {
  events.ping.emit(1)
})
const Read = Game.System("LintTest/Read", { events: { ping: Game.System.readEvent(Ping) } }, () => {})
const Count = Game.System("LintTest/Count", {
  queries: { scores: Game.Query({ selection: { score: Game.Query.write(Score) } }) }
}, ({ queries }) => {
  for (const { count, score } of queries.scores.each()) {
    for (let i = 0; i < count; i++) score[i] = score[i]! + 1
  }
})
const runtime = () => Game.Runtime.make({ services: Game.Runtime.services(), debug: Debug.enable({ hostClock }) }).value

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
})
