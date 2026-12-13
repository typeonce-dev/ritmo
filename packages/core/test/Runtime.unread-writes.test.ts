import { describe, expect, it } from "vitest"
import { Descriptor, HostClock, Result, Schema } from "@typeonce/ritmo"
import { z } from "zod"
import * as Codecs from "./codecs.ts"

const Door = Descriptor.EntityState("Unread/Door", {
  open: {},
  closed: {},
  locked: Codecs.struct({ key: Codecs.integer })
})
const Score = Descriptor.ConstructedComponent(z.number().int().min(0))("Unread/Score")
const Best = Descriptor.ConstructedResource(z.number().int().min(0))("Unread/Best")
const Root = Schema.defineRoot("Unread")
const Game = Schema.bind(Schema.fragment({ components: { Door, Score }, resources: { Best } }), Root)
const Flow = Game.StateMachine("Unread/Flow", { Playing: {}, Menu: {} })

const Doors = Game.Query({ selection: { door: Game.Query.write(Door), score: Game.Query.write(Score) } })
/** A staged batch: a `changed` filter hands out copies written back at the end of the run. */
const ChangedDoors = Game.Query({
  selection: { door: Game.Query.write(Door), score: Game.Query.write(Score) },
  filters: [Game.Query.changed(Score)]
})
const Read = Game.Inspector("Unread/Read", {
  queries: { doors: Game.Query({ selection: { door: Game.Query.read(Door), score: Game.Query.read(Score) } }) },
  resources: { best: Game.System.readResource(Best) }
}, ({ queries, resources }) => ({
  rows: queries.doors.rows().map((row) => ({ door: row.values.door._tag, score: row.values.score })),
  best: resources.best.get()
}))

const Seed = Game.System("Unread/Seed", { commands: Game.System.commands(Game.System.spawns(Door, Score)) }, ({ commands }) => {
  for (let i = 0; i < 3; i++) commands.spawn(Game.Command.spawn([Door, { _tag: "open" }], [Score, i]))
})
const Idle = Game.System("Unread/Idle", {}, () => {})
const idle = Game.Schedule(Idle)

const make = (debug = true) => {
  const made = Game.Runtime.make({
    services: Game.Runtime.services(),
    resources: { Best: 0 },
    machines: Game.Runtime.machines(Game.Runtime.machine(Flow, { _tag: "Playing" })),
    ...(debug ? { debug: { hostClock: HostClock.test() } } : {})
  })
  if (!made.ok) throw new Error("the runtime was not made")
  const runtime = made.value
  expect(runtime.tick(Game.Schedule(Seed, Game.Schedule.applyDeferred())).ok).toBe(true)
  return runtime
}
const makeDebug = () => {
  const runtime = make(true)
  if (!("debug" in runtime) || runtime.debug === undefined) throw new Error("a debug runtime has a handle")
  return runtime
}

const unreadLints = (runtime: ReturnType<typeof makeDebug>) =>
  runtime.debug.describe().lints
    .filter((lint) => lint.code === "state-mismatch-unread" || lint.code === "schema-failure-unread")
    .map(({ severity, code, subject, message }) => ({ severity, code, subject, message }))

/** Runs `tick` (one tick of the systems under test), then passes the deadline (the next tick) and returns the lints. */
const lintsAfter = (runtime: ReturnType<typeof makeDebug>, tick: () => unknown): ReturnType<typeof unreadLints> => {
  tick()
  runtime.tick(idle)
  return unreadLints(runtime)
}

type Failed = Result.Result<void, unknown>
const reads = (result: Failed): boolean => result.ok

describe("a failed write Result nobody read", () => {
  describe("stays silent when the Result was read", () => {
    /** Each shape gets every failing call of the batch slot and of the match form, and reads all of them. */
    const failing = (look: (result: Failed) => void) =>
      Game.System("Unread/Looks", { queries: { doors: Doors }, resources: { best: Game.System.writeResource(Best) } }, ({ queries, resources }) => {
        for (const { count, door, entities } of queries.doors.each()) {
          for (let i = 0; i < count; i++) {
            look(door.transition(i, { from: "closed", to: "open" }))
            look(door.update(i, { state: "locked", data: (locked) => locked }))
            look(door.setRaw(i, { _tag: "ajar" } as never))
            look(queries.doors.setRaw(entities[i]!, "score", -1))
            const match = queries.doors.get(entities[i]!)
            if (!match.ok) continue
            look(queries.doors.transition(match.value, "door", { from: "closed", to: "open" }))
            look(queries.doors.update(match.value, "door", { state: "locked", data: (locked) => locked }))
            look(queries.doors.updateRaw(match.value, "score", () => 1.5))
          }
        }
        look(resources.best.setRaw(-1))
        look(resources.best.updateRaw(() => 0.5))
      })

    const shapes: ReadonlyArray<readonly [string, (result: Failed) => void]> = [
      ["if (!result.ok)", (result) => { if (!result.ok) return }],
      ["result.ok ? … : …", (result) => { void (result.ok ? 1 : 0) }],
      ["const { ok } = result", (result) => { const { ok } = result; void ok }],
      ["a helper that reads ok", (result) => { reads(result) }],
      ["its error alone", (result) => { void (result as { readonly error?: unknown }).error }],
      ["JSON.stringify", (result) => { JSON.stringify(result) }],
      ["a spread", (result) => { void { ...result } }]
    ]
    for (const [name, look] of shapes) {
      it(name, () => {
        const runtime = makeDebug()
        expect(lintsAfter(runtime, () => runtime.tick(Game.Schedule(failing(look))))).toEqual([])
      })
    }

    it("kept in local and read later in the same tick", () => {
      const runtime = makeDebug()
      const failures: Array<boolean> = []
      const Keep = Game.System("Unread/Keep", {
        queries: { doors: Doors },
        local: () => ({ kept: [] as Array<Failed> })
      }, ({ queries, local }) => {
        for (const { count, door } of queries.doors.each()) {
          for (let i = 0; i < count; i++) local.kept.push(door.transition(i, { from: "closed", to: "open" }))
        }
        for (const result of local.kept) failures.push(!result.ok)
        local.kept.length = 0
      })
      expect(lintsAfter(runtime, () => runtime.tick(Game.Schedule(Keep)))).toEqual([])
      expect(failures).toEqual([true, true, true])
    })

    it("kept by one system and read by a later one in the same tick", () => {
      const runtime = makeDebug()
      const kept: Array<Failed> = []
      const Store = Game.System("Unread/Store", { queries: { doors: Doors } }, ({ queries }) => {
        for (const { count, entities } of queries.doors.each()) {
          for (let i = 0; i < count; i++) kept.push(queries.doors.setRaw(entities[i]!, "score", -1))
        }
      })
      let failed = 0
      const Check = Game.System("Unread/Check", {}, () => {
        for (const result of kept) if (!result.ok) failed += 1
      })
      expect(lintsAfter(runtime, () => runtime.tick(Game.Schedule(Store, Check)))).toEqual([])
      expect(failed).toBe(3)
    })

    it("kept by the system and read by the test after the tick", () => {
      const runtime = makeDebug()
      const results: Array<unknown> = []
      const Jump = Game.System("Unread/Jump", { queries: { doors: Doors } }, ({ queries }) => {
        for (const { count, door } of queries.doors.each()) {
          for (let i = 0; i < count; i++) results.push(door.transition(i, { from: "closed", to: "open" }))
        }
      })
      runtime.tick(Game.Schedule(Jump))
      // The deadline is the next tick: reading here, after the tick that made them, is in time.
      expect(results).toEqual(new Array(3).fill({ ok: false, error: { _tag: "EntityStateMismatch", component: "Unread/Door", expected: "closed", actual: "open" } }))
      runtime.tick(idle)
      runtime.debug.checkIgnoredFailures()
      expect(unreadLints(runtime)).toEqual([])
    })

    it("returned from a helper and read by its caller", () => {
      const runtime = makeDebug()
      const Close = Game.System("Unread/Close", { queries: { doors: Doors } }, ({ queries }) => {
        const close = (index: number, door: { transition(i: number, move: { from: "closed"; to: "locked"; data: { key: number } }): Failed }) =>
          door.transition(index, { from: "closed", to: "locked", data: { key: 1 } })
        for (const { count, door } of queries.doors.each()) {
          for (let i = 0; i < count; i++) {
            const closed = close(i, door)
            if (!closed.ok) continue
          }
        }
      })
      expect(lintsAfter(runtime, () => runtime.tick(Game.Schedule(Close)))).toEqual([])
    })

    it("a success that is dropped, and a call that cannot fail with the data passed", () => {
      const runtime = makeDebug()
      const Fine = Game.System("Unread/Fine", { queries: { doors: Doors }, resources: { best: Game.System.writeResource(Best) } }, ({ queries, resources }) => {
        for (const { count, door, entities } of queries.doors.each()) {
          for (let i = 0; i < count; i++) {
            door.transition(i, { from: "open", to: "closed" })
            door.update(i, { state: "closed", data: (closed) => closed })
            door.setRaw(i, { _tag: "open" })
            queries.doors.setRaw(entities[i]!, "score", 7)
            const match = queries.doors.get(entities[i]!)
            if (!match.ok) continue
            queries.doors.transition(match.value, "door", { from: "open", to: "closed" })
            queries.doors.updateRaw(match.value, "score", (score) => score + 1)
          }
        }
        resources.best.setRaw(3)
        resources.best.updateRaw((best) => best + 1)
      })
      expect(lintsAfter(runtime, () => runtime.tick(Game.Schedule(Fine)))).toEqual([])
      expect(runtime.inspect(Read)).toEqual({ rows: new Array(3).fill({ door: "closed", score: 8 }), best: 4 })
    })
  })

  describe("is reported when nothing read it", () => {
    it("a state mismatch from a batch slot: one info lint per system, component, and pair of states, with a count", () => {
      const runtime = makeDebug()
      const Slam = Game.System("Unread/Slam", { queries: { doors: Doors } }, ({ queries }) => {
        for (const { count, door } of queries.doors.each()) {
          for (let i = 0; i < count; i++) {
            door.transition(i, { from: "closed", to: "open" })
            door.update(i, { state: "locked", data: (locked) => locked })
          }
        }
      })
      runtime.tick(Game.Schedule(Slam))
      // Not yet: the Results can still be read until the next tick.
      expect(unreadLints(runtime)).toEqual([])
      runtime.tick(Game.Schedule(Slam))
      expect(unreadLints(runtime)).toEqual([
        {
          severity: "info",
          code: "state-mismatch-unread",
          subject: "Unread/Slam",
          message: "Unread/Slam called transition or update on Unread/Door for an entity in closed, the entity was in open, and nothing read the failed Result (3 times): the entity stayed in open"
        },
        {
          severity: "info",
          code: "state-mismatch-unread",
          subject: "Unread/Slam",
          message: "Unread/Slam called transition or update on Unread/Door for an entity in locked, the entity was in open, and nothing read the failed Result (3 times): the entity stayed in open"
        }
      ])
      // The end of a session counts the last tick's.
      runtime.debug.checkIgnoredFailures()
      expect(unreadLints(runtime).map((lint) => lint.message.includes("(6 times)"))).toEqual([true, true])
      // Counted once: asking again adds nothing.
      runtime.debug.checkIgnoredFailures()
      runtime.tick(idle)
      expect(unreadLints(runtime).map((lint) => lint.message.includes("(6 times)"))).toEqual([true, true])
      const lint = runtime.debug.describe().lints.find((found) => found.code === "state-mismatch-unread")!
      expect(lint.fix).toContain("move it if it is in this state")
      expect(lint.fix).toContain("read ok of the Result")
    })

    it("a state mismatch through a match", () => {
      const runtime = makeDebug()
      const Slam = Game.System("Unread/SlamMatch", { queries: { doors: Doors } }, ({ queries }) => {
        for (const { count, entities } of queries.doors.each()) {
          for (let i = 0; i < count; i++) {
            const match = queries.doors.get(entities[i]!)
            if (!match.ok) continue
            queries.doors.transition(match.value, "door", { from: "closed", to: "open" })
            queries.doors.update(match.value, "door", { state: "closed", data: (closed) => closed })
          }
        }
      })
      expect(lintsAfter(runtime, () => runtime.tick(Game.Schedule(Slam)))).toEqual([{
        severity: "info",
        code: "state-mismatch-unread",
        subject: "Unread/SlamMatch",
        message: "Unread/SlamMatch called transition or update on Unread/Door for an entity in closed, the entity was in open, and nothing read the failed Result (6 times): the entity stayed in open"
      }])
    })

    it("a schema failure from setRaw and updateRaw: one warning per system and component, with the first issue", () => {
      const runtime = makeDebug()
      const Raw = Game.System("Unread/Raw", { queries: { doors: Doors }, resources: { best: Game.System.writeResource(Best) } }, ({ queries, resources }) => {
        for (const { count, door, entities } of queries.doors.each()) {
          for (let i = 0; i < count; i++) {
            door.setRaw(i, { _tag: "ajar" } as never)
            queries.doors.setRaw(entities[i]!, "score", -1)
            const match = queries.doors.get(entities[i]!)
            if (match.ok) queries.doors.updateRaw(match.value, "score", () => 1.5)
          }
        }
        resources.best.setRaw(-1)
        resources.best.updateRaw(() => 0.5)
      })
      const lints = lintsAfter(runtime, () => runtime.tick(Game.Schedule(Raw)))
      expect(lints.map(({ severity, code, subject }) => ({ severity, code, subject }))).toEqual(
        new Array(3).fill({ severity: "warning", code: "schema-failure-unread", subject: "Unread/Raw" })
      )
      expect(lints.map((lint) => lint.message)).toEqual([
        "Unread/Raw passed setRaw or updateRaw a value the schema of Unread/Door rejects, and nothing read the failed Result (3 times), so nothing was written; first issue: Expected \"open\" | \"closed\" | \"locked\"",
        expect.stringMatching(/^Unread\/Raw passed setRaw or updateRaw a value the schema of Unread\/Score rejects, and nothing read the failed Result \(6 times\), so nothing was written; first issue: .*>=0/),
        expect.stringMatching(/^Unread\/Raw passed setRaw or updateRaw a value the schema of Unread\/Best rejects, and nothing read the failed Result \(2 times\), so nothing was written; first issue: /)
      ])
      // Nothing was written.
      expect(runtime.inspect(Read)).toEqual({ rows: [0, 1, 2].map((score) => ({ door: "open", score })), best: 0 })
      const lint = runtime.debug.describe().lints.find((found) => found.code === "schema-failure-unread")!
      expect(lint.fix).toContain("read ok of the Result")
    })

    it("on a staged batch (a query with a changed filter)", () => {
      const runtime = makeDebug()
      const Slam = Game.System("Unread/SlamChanged", { queries: { doors: ChangedDoors } }, ({ queries }) => {
        for (const { count, door, entities } of queries.doors.each()) {
          for (let i = 0; i < count; i++) {
            door.transition(i, { from: "closed", to: "open" })
            door.setRaw(i, { _tag: "ajar" } as never)
            queries.doors.setRaw(entities[i]!, "score", -1)
          }
        }
      })
      expect(lintsAfter(runtime, () => runtime.tick(Game.Schedule(Slam))).map(({ severity, code, message }) => ({ severity, code, times: /\((\d+ times|once)\)/.exec(message)?.[1] }))).toEqual([
        { severity: "info", code: "state-mismatch-unread", times: "3 times" },
        { severity: "warning", code: "schema-failure-unread", times: "3 times" },
        { severity: "warning", code: "schema-failure-unread", times: "3 times" }
      ])
    })

    it("read by one caller and dropped by another: only the dropped ones count", () => {
      const runtime = makeDebug()
      const Mixed = Game.System("Unread/Mixed", { queries: { doors: Doors } }, ({ queries }) => {
        for (const { count, door } of queries.doors.each()) {
          for (let i = 0; i < count; i++) {
            const moved = door.transition(i, { from: "closed", to: "open" })
            if (i === 0 && !moved.ok) continue
          }
        }
      })
      expect(lintsAfter(runtime, () => runtime.tick(Game.Schedule(Mixed))).map((lint) => /\((.*?)\)/.exec(lint.message)?.[1])).toEqual(["2 times"])
    })
  })

  describe("is not reported for a run that was undone", () => {
    const drop = (queries: { readonly doors: { each(): ReadonlyArray<{ readonly count: number; readonly door: { transition(i: number, move: { from: "closed"; to: "open" }): Failed; setRaw(i: number, raw: never): Failed } }> } }) => {
      for (const { count, door } of queries.doors.each()) {
        for (let i = 0; i < count; i++) {
          door.transition(i, { from: "closed", to: "open" })
          door.setRaw(i, { _tag: "ajar" } as never)
        }
      }
    }

    it("a system that fails and rolls back, and one that throws", () => {
      const runtime = makeDebug()
      const Fails = Game.System("Unread/Fails", { queries: { doors: Doors } }, ({ queries }) => {
        drop(queries)
        return Result.failure("no")
      })
      const Throws = Game.System("Unread/Throws", { queries: { doors: Doors } }, ({ queries }) => {
        drop(queries)
        throw new Error("boom")
      })
      expect(runtime.tick(Game.Schedule(Fails)).ok).toBe(false)
      expect(() => runtime.tick(Game.Schedule(Throws))).toThrow("boom")
      runtime.tick(idle)
      runtime.debug.checkIgnoredFailures()
      expect(unreadLints(runtime)).toEqual([])
    })

    it("keeps the unread Results of the systems that committed before the failing one", () => {
      const runtime = makeDebug()
      const Drops = Game.System("Unread/Drops", { queries: { doors: Doors } }, ({ queries }) => { drop(queries) })
      const Fails = Game.System("Unread/FailsAfter", { queries: { doors: Doors } }, ({ queries }) => {
        drop(queries)
        return Result.failure("no")
      })
      expect(runtime.tick(Game.Schedule(Drops, Fails)).ok).toBe(false)
      runtime.tick(idle)
      expect(unreadLints(runtime).map((lint) => lint.subject)).toEqual(["Unread/Drops", "Unread/Drops"])
    })

    it("a transition phase that rolls back takes the Results of the systems it had committed", () => {
      const runtime = makeDebug()
      const Before = Game.System("Unread/BeforePhase", { queries: { doors: Doors } }, ({ queries }) => { drop(queries) })
      const Leaving = Game.System("Unread/Leaving", { queries: { doors: Doors } }, ({ queries }) => { drop(queries) })
      const Busy = Game.System("Unread/Busy", {}, () => Result.failure("busy"))
      const ToMenu = Game.System("Unread/ToMenu", { nextMachines: { flow: Game.System.nextState(Flow) } }, ({ nextMachines }) => {
        nextMachines.flow.set({ _tag: "Menu" })
      })
      const transitions = Game.Schedule.transitions(
        Game.Schedule.onExit(Flow, "Playing", [Leaving]),
        Game.Schedule.onTransition(Flow, ["Playing", "Menu"], [Busy])
      )
      expect(runtime.tick(Game.Schedule(Before, ToMenu, Game.Schedule.applyStateTransitions(transitions))).ok).toBe(false)
      runtime.tick(idle)
      // Unread/Leaving committed, then the phase undid it.
      expect(unreadLints(runtime).map((lint) => lint.subject)).toEqual(["Unread/BeforePhase", "Unread/BeforePhase"])
    })

    it("a restore and a rewind drop what was pending, and neither brings a counted one back", () => {
      const runtime = makeDebug()
      const Drops = Game.System("Unread/DropsAgain", { queries: { doors: Doors } }, ({ queries }) => { drop(queries) })
      const drops = Game.Schedule(Drops)
      const times = () => unreadLints(runtime).map((lint) => /\((.*?)\)/.exec(lint.message)?.[1])

      runtime.tick(drops)
      runtime.tick(idle)
      expect(times()).toEqual(["3 times", "3 times"])

      // Counted Results stay counted once across a snapshot, a restore, a checkpoint, and a rewind.
      const saved = runtime.snapshot()
      if (!saved.ok) throw new Error("the world was not saved")
      const checkpoint = runtime.checkpoint(drops)
      expect(runtime.restore(saved.value).ok).toBe(true)
      runtime.tick(idle)
      expect(times()).toEqual(["3 times", "3 times"])

      // Pending at a restore: the world they were made in is replaced.
      runtime.tick(drops)
      expect(runtime.restore(saved.value).ok).toBe(true)
      runtime.tick(idle)
      expect(times()).toEqual(["3 times", "3 times"])

      // Pending at a rewind: the tick is undone, and the one run in its place counts.
      const mark = runtime.checkpoint(drops)
      runtime.tick(drops)
      expect(runtime.rewind(mark).ok).toBe(true)
      runtime.tick(idle)
      expect(times()).toEqual(["3 times", "3 times"])
      runtime.tick(drops)
      runtime.tick(idle)
      expect(times()).toEqual(["6 times", "6 times"])
      // A rejected rewind changes nothing: what is pending is still counted.
      runtime.tick(drops)
      expect(runtime.rewind(checkpoint).ok).toBe(false)
      runtime.tick(idle)
      expect(times()).toEqual(["9 times", "9 times"])
    })
  })

  describe("debug and release runtimes agree", () => {
    const failures = (debug: boolean) => {
      const runtime = make(debug)
      const results: Array<unknown> = []
      const Collect = Game.System("Unread/Collect", { queries: { doors: Doors, changed: ChangedDoors }, resources: { best: Game.System.writeResource(Best) } }, ({ queries, resources }) => {
        for (const { count, door, entities } of queries.doors.each()) {
          for (let i = 0; i < count; i++) {
            results.push(
              door.transition(i, { from: "closed", to: "open" }),
              door.update(i, { state: "locked", data: (locked) => locked }),
              door.setRaw(i, { _tag: "ajar" } as never),
              queries.doors.setRaw(entities[i]!, "score", -1)
            )
            const match = queries.doors.get(entities[i]!)
            if (!match.ok) continue
            results.push(
              queries.doors.transition(match.value, "door", { from: "closed", to: "open" }),
              queries.doors.update(match.value, "door", { state: "locked", data: (locked) => locked }),
              queries.doors.updateRaw(match.value, "score", () => 1.5),
              // Successes are the same values in both.
              queries.doors.transition(match.value, "door", { from: "open", to: "open" }),
              queries.doors.setRaw(entities[i]!, "score", 4)
            )
          }
        }
        for (const { count, door } of queries.changed.each()) {
          for (let i = 0; i < count; i++) results.push(door.transition(i, { from: "closed", to: "open" }), door.setRaw(i, { _tag: "ajar" } as never))
        }
        results.push(resources.best.setRaw(-1), resources.best.updateRaw(() => 0.5), resources.best.setRaw(2))
      })
      expect(runtime.tick(Game.Schedule(Collect)).ok).toBe(true)
      return { results, world: runtime.inspect(Read) }
    }

    it("a watched failure equals the release failure for toEqual, toStrictEqual, JSON, a spread, and structuredClone", () => {
      const release = failures(false)
      const debug = failures(true)
      expect(debug.results.length).toBe(release.results.length)
      expect(debug.results.length).toBeGreaterThan(30)
      expect(debug.results).toEqual(release.results)
      expect(debug.results).toStrictEqual(release.results)
      expect(release.results).toStrictEqual(debug.results)
      expect(JSON.stringify(debug.results)).toBe(JSON.stringify(release.results))
      expect(debug.results.map((result) => ({ ...(result as object) }))).toStrictEqual(release.results.map((result) => ({ ...(result as object) })))
      expect(structuredClone(debug.results)).toStrictEqual(structuredClone(release.results))
      expect(debug.results.map((result) => Object.keys(result as object))).toEqual(release.results.map((result) => Object.keys(result as object)))
      expect(debug.world).toEqual(release.world)
    })

    it("a release runtime hands out plain failures and the shared success", () => {
      const { results } = failures(false)
      for (const result of results) {
        const ok = Object.getOwnPropertyDescriptor(result, "ok")!
        expect(ok.get).toBeUndefined()
      }
    })
  })
})
