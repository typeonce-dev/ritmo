import { describe, expect, it } from "vitest"
import { Descriptor, HostClock, Schema } from "@typeonce/ritmo"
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
  const runtime = Game.Runtime.make({ services: Game.Runtime.services(), debug: { hostClock } }).value
  return { runtime, hostClock }
}

describe("failed writes nobody read, in devtools", () => {
  it("lists a dropped state mismatch as info: it never counts as a lint warning, and never fails a lint check", () => {
    const { runtime, hostClock } = make()
    const update = Game.Schedule(OpenClosed)
    const session = Session.make(runtime, { hostClock, schedules: { setup, update } })
    session.run("setup")
    const run = session.run("update", { frames: 3 })
    expect(run.data.ok).toBe(true)
    // The game's one lint warning is its unpinned save schema.
    expect(run.data.lintWarnings).toBe(1)
    expect(run.text).toContain("1 lint warnings (see describe() or report()): save-schema-unpinned")
    expect(run.text).not.toContain("state-mismatch-unread")
    const report = session.report()
    expect(report.data.warnings).toEqual([])
    // The door that was open in the first frame, and both doors in the two frames after it.
    expect(report.text).toContain(
      "info state-mismatch-unread: UnreadTools/OpenClosed called transition or update on UnreadTools/Door for an entity in closed, the entity was in open, and nothing read the failed Result (5 times): the entity stayed in open"
    )
    const lint = Lint.run({ runtime, schedules: { setup, update } })
    expect(lint.data.lints.filter((found) => found.severity === "warning").map((found) => found.code)).toEqual(["save-schema-unpinned"])
    expect(lint.data.lints.find((found) => found.code === "state-mismatch-unread")?.severity).toBe("info")
    expect(lint.text).toContain("info state-mismatch-unread UnreadTools/OpenClosed")
    expect(lint.text).toContain("fix: fine when the call means \"move it if it is in this state\"")
  })

  it("lists a dropped schema failure as a warning, counted in the run and failing a lint check", () => {
    const { runtime, hostClock } = make()
    const update = Game.Schedule(LoadScores)
    const session = Session.make(runtime, { hostClock, schedules: { setup, update } })
    session.run("setup")
    // The first frame's Results can be read until the second begins.
    expect(session.run("update").text).not.toContain("schema-failure-unread")
    const run = session.run("update")
    expect(run.data.ok).toBe(true)
    expect(run.data.lintWarnings).toBe(2)
    expect(run.text).toContain("2 lint warnings (see describe() or report()): schema-failure-unread UnreadTools/LoadScores, save-schema-unpinned")
    // The report is the session's end: it counts the last frame's too.
    expect(session.report().text).toContain(
      "warning schema-failure-unread: UnreadTools/LoadScores passed setRaw or updateRaw a value the schema of UnreadTools/Score rejects, and nothing read the failed Result (4 times), so nothing was written; first issue: Too small: expected number to be >=0"
    )
    const lint = Lint.run({ runtime, schedules: { setup, update } })
    expect(lint.data.ok).toBe(false)
    expect(lint.data.lints.filter((found) => found.severity === "warning").map((found) => found.code)).toEqual(["schema-failure-unread", "save-schema-unpinned"])
    expect(lint.text).toContain("fix: read ok of the Result that setRaw or updateRaw returns in UnreadTools/LoadScores")
  })
})
