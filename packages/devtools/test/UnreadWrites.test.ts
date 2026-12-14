import { describe, expect, it } from "vitest"
import { Debug, Descriptor, HostClock, Schema } from "@typeonce/ritmo"
import type * as Result from "@typeonce/ritmo/Result"
import { Lint, Session } from "@typeonce/ritmo-devtools"
import { z } from "zod"

const Door = Descriptor.EntityState("UnreadTools/Door", { open: {}, closed: {} })
const Score = Descriptor.ConstructedComponent(z.number().int().min(0))("UnreadTools/Score")
const Root = Schema.defineRoot("UnreadTools")
const Game = Schema.bind(Schema.fragment({ components: { Door, Score } }), Root)
const Doors = Game.Query({ selection: { door: Game.Query.write(Door), score: Game.Query.write(Score) } })

const Spawn = Game.System("UnreadTools/Spawn", { commands: Game.System.commands(Game.System.spawns(Door, Score)) }, ({ commands }) => {
  commands.spawn(Game.Command.spawn([Door, { _tag: "open" }], [Score, 0]))
  commands.spawn(Game.Command.spawn([Door, { _tag: "closed" }], [Score, 0]))
})
/** The compare-and-set idiom: open every closed door, and leave the rest. */
const OpenClosed = Game.System("UnreadTools/OpenClosed", { queries: { doors: Doors } }, ({ queries }) => {
  for (const { count, door } of queries.doors.each()) {
    for (let i = 0; i < count; i++) door.transition(i, { from: "closed", to: "open" })
  }
})
/** A bug: outside data written without looking at whether the schema took it. */
const LoadScores = Game.System("UnreadTools/LoadScores", { queries: { doors: Doors } }, ({ queries }) => {
  for (const { count, entities } of queries.doors.each()) {
    for (let i = 0; i < count; i++) queries.doors.setRaw(entities[i]!, "score", -1)
  }
})
const setup = Game.Schedule(Spawn, Game.Schedule.applyDeferred())

const make = () => {
  const hostClock = HostClock.test()
  const runtime = Game.Runtime.make({ services: Game.Runtime.services(), debug: Debug.enable({ hostClock }) }).value
  return { runtime, hostClock }
}

describe("failed writes nobody read, in devtools", () => {
  it("says nothing about a dropped state mismatch: no lint, no warning, in the run, the report, and a lint check", () => {
    const { runtime, hostClock } = make()
    const update = Game.Schedule(OpenClosed)
    const session = Session.make(runtime, { hostClock, schedules: { setup, update } })
    session.run("setup")
    const run = session.run("update", { frames: 3 })
    expect(run.data.ok).toBe(true)
    // The game's one lint warning is its unpinned save schema.
    expect(run.data.lintWarnings).toBe(1)
    expect(run.text).toContain("1 lint warnings (see describe() or report()): save-schema-unpinned")
    const report = session.report()
    expect(report.data.warnings).toEqual([])
    expect(report.text).not.toContain("unread")
    const lint = Lint.run({ runtime, schedules: { setup, update } })
    expect(lint.data.lints.filter((found) => found.severity === "warning").map((found) => found.code)).toEqual(["save-schema-unpinned"])
    expect(lint.text).not.toContain("unread")
  })

  it("lists a dropped schema failure as a warning, counted in the run and failing a lint check", () => {
    const { runtime, hostClock } = make()
    const update = Game.Schedule(LoadScores)
    const session = Session.make(runtime, { hostClock, schedules: { setup, update } })
    session.run("setup")
    // Not listed yet: the system has not run again, and no later tick has ended.
    expect(session.run("update").text).not.toContain("schema-failure-unread")
    const run = session.run("update", { frames: 2 })
    expect(run.data.ok).toBe(true)
    expect(run.data.lintWarnings).toBe(2)
    expect(run.text).toContain("2 lint warnings (see describe() or report()): schema-failure-unread UnreadTools/LoadScores, save-schema-unpinned")
    // Two entities in each of the first two frames.
    expect(session.report().text).toContain(
      "warning schema-failure-unread: UnreadTools/LoadScores passed setRaw or updateRaw a value that the schema of UnreadTools/Score rejects (4 times), so UnreadTools/Score was not written, and nothing has read the failed Result; the first issue of one of them: Too small: expected number to be >=0"
    )
    const lint = Lint.run({ runtime, schedules: { setup, update } })
    expect(lint.data.ok).toBe(false)
    expect(lint.data.lints.filter((found) => found.severity === "warning").map((found) => found.code)).toEqual(["schema-failure-unread", "save-schema-unpinned"])
    expect(lint.text).toContain("fix: read ok of the Result that setRaw or updateRaw returns in UnreadTools/LoadScores")
  })

  it("drops from the next report a Result that was read after a report listed it", () => {
    const { runtime, hostClock } = make()
    const kept: Array<Result.Result<void, unknown>> = []
    const Collect = Game.System("UnreadTools/Collect", { queries: { doors: Doors } }, ({ queries }) => {
      for (const { count, entities } of queries.doors.each()) {
        for (let i = 0; i < count; i++) kept.push(queries.doors.setRaw(entities[i]!, "score", -1))
      }
    })
    const update = Game.Schedule(Collect)
    const session = Session.make(runtime, { hostClock, schedules: { setup, update } })
    session.run("setup")
    session.run("update", { frames: 3 })
    const codes = () => session.report().data.lints.filter((lint) => lint.code === "schema-failure-unread").map((lint) => /\((\d+ times|once)\)/.exec(lint.message)?.[1])
    // The first two frames' Results: the system has not run again since the third.
    expect(codes()).toEqual(["4 times"])
    // A test that collects Results over the run and asserts afterwards has read them.
    expect(kept.map((result) => result.ok)).toEqual(new Array(6).fill(false))
    expect(codes()).toEqual([])
    expect(Lint.run({ runtime, schedules: { setup, update } }).data.lints.map((lint) => lint.code)).not.toContain("schema-failure-unread")
  })

  it("says nothing about a system that keeps its Results in local and reads them in its next run, with a render schedule run in between", () => {
    const { runtime, hostClock } = make()
    const Keep = Game.System("UnreadTools/Keep", {
      queries: { doors: Doors },
      local: () => ({ kept: [] as Array<Result.Result<void, unknown>> })
    }, ({ queries, local }) => {
      for (const result of local.kept) if (!result.ok) continue
      local.kept.length = 0
      for (const { count, entities } of queries.doors.each()) {
        for (let i = 0; i < count; i++) local.kept.push(queries.doors.setRaw(entities[i]!, "score", -1))
      }
    })
    const update = Game.Schedule(Keep)
    const render = Game.Schedule(Game.System("UnreadTools/Render", {}, () => {}))
    const session = Session.make(runtime, { hostClock, schedules: { setup, update, render } })
    session.run("setup")
    for (let loop = 0; loop < 5; loop++) {
      expect(session.run("update").text).not.toContain("schema-failure-unread")
      expect(session.run("render").text).not.toContain("schema-failure-unread")
    }
    expect(session.report().data.lints.map((lint) => lint.code)).not.toContain("schema-failure-unread")
    expect(Lint.run({ runtime, schedules: { setup, update, render } }).data.lints.map((lint) => lint.code)).not.toContain("schema-failure-unread")
  })
})
