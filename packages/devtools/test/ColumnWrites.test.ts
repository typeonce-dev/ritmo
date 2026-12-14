import { describe, expect, it } from "vitest"
import { Debug, Descriptor, HostClock, Schema } from "@typeonce/ritmo"
import { Lint, Session } from "@typeonce/ritmo-devtools"
import { z } from "zod"

const Hp = Descriptor.ConstructedComponent(z.number())("ColumnTools/Hp")
const Cooldown = Descriptor.ConstructedComponent(z.number().nullable().refine((value) => value !== null && value >= 0))("ColumnTools/Cooldown")
const Root = Schema.defineRoot("ColumnTools")
const Game = Schema.bind(Schema.fragment({ components: { Hp, Cooldown } }), Root)
const Units = Game.Query({ selection: { hp: Game.Query.write(Hp), cooldown: Game.Query.write(Cooldown) } })

const Spawn = Game.System("ColumnTools/Spawn", { commands: Game.System.commands(Game.System.spawns(Hp, Cooldown)) }, ({ commands }) => {
  for (let unit = 0; unit < 3; unit++) commands.spawn(Game.Command.spawn([Hp, 10], [Cooldown, 30]))
})
/** A bug: the loop takes one row more than the batch has. */
const Heal = Game.System("ColumnTools/Heal", { queries: { units: Units } }, ({ queries }) => {
  for (const { count, hp } of queries.units.each()) {
    for (let i = 0; i <= count; i++) hp[i] = hp[i]! + 1
  }
})
/** A bug: "no cooldown" written as the null the schema's type allows and the schema refuses. */
const Ready = Game.System("ColumnTools/Ready", { queries: { units: Units } }, ({ queries }) => {
  for (const { entities } of queries.units.each()) {
    const first = queries.units.get(entities[0]!)
    if (first.ok) queries.units.write(first.value, "cooldown", null)
  }
})
/** The same systems without the bugs. */
const HealRows = Game.System("ColumnTools/HealRows", { queries: { units: Units } }, ({ queries }) => {
  for (const { count, hp, cooldown } of queries.units.each()) {
    for (let i = 0; i < count; i++) {
      hp[i] = hp[i]! + 1
      cooldown[i] = 0
    }
  }
})
const setup = Game.Schedule(Spawn, Game.Schedule.applyDeferred())

const make = () => {
  const hostClock = HostClock.test()
  const runtime = Game.Runtime.make({ services: Game.Runtime.services(), debug: Debug.enable({ hostClock }) }).value
  return { runtime, hostClock }
}

describe("column writes the types let through, in devtools", () => {
  it("lists a row past count and a non-number as lint warnings: counted in the run, printed in the report, failing a lint check", () => {
    const { runtime, hostClock } = make()
    const update = Game.Schedule(Heal, Ready)
    const session = Session.make(runtime, { hostClock, schedules: { setup, update } })
    session.run("setup")
    const run = session.run("update", { frames: 3 })
    expect(run.data.ok).toBe(true)
    // The third is the game's unpinned save schema.
    expect(run.data.lintWarnings).toBe(3)
    expect(run.text).toContain("3 lint warnings (see describe() or report()): write-past-count ColumnTools/Heal, non-number-written ColumnTools/Ready, save-schema-unpinned")
    const report = session.report()
    expect(report.text).toContain(
      "warning write-past-count: ColumnTools/Heal assigned row 3 of a ColumnTools/Hp column in a batch of 3 rows (first in frame 2, in 3 runs): a batch's rows are 0 to count - 1, so the value is no entity's and nothing reads it"
    )
    expect(report.text).toContain(
      "warning non-number-written: ColumnTools/Ready wrote null to ColumnTools/Cooldown with queries.x.write or update (3 times): ColumnTools/Cooldown is stored as numbers, so 0 was stored instead"
    )
    // The session has nothing of its own to say about either: the stray row is no entity's, and 0 is a number the schema takes.
    expect(report.data.warnings).toEqual([])
    const lint = Lint.run({ runtime, schedules: { setup, update } })
    expect(lint.data.ok).toBe(false)
    expect(lint.data.lints.filter((found) => found.severity === "warning").map((found) => found.code)).toEqual(["write-past-count", "non-number-written", "save-schema-unpinned"])
    expect(lint.text).toContain("fix: in ColumnTools/Heal, loop `for (let i = 0; i < count; i++)` with the count of the batch the column came from")
    expect(lint.text).toContain("fix: write a number in ColumnTools/Ready")
  })

  it("says nothing about systems that write their rows, numbers only", () => {
    const { runtime, hostClock } = make()
    const update = Game.Schedule(HealRows)
    const session = Session.make(runtime, { hostClock, schedules: { setup, update } })
    session.run("setup")
    const run = session.run("update", { frames: 3 })
    expect(run.data.lintWarnings).toBe(1)
    expect(session.report().text).not.toContain("write-past-count")
    expect(session.report().text).not.toContain("non-number-written")
    expect(Lint.run({ runtime, schedules: { setup, update } }).data.lints.filter((found) => found.severity === "warning").map((found) => found.code)).toEqual(["save-schema-unpinned"])
  })
})
