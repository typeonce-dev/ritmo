import { Console } from "node:console"
import { Writable } from "node:stream"
import { inspect } from "node:util"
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
const Body = Descriptor.ConstructedComponent(z.object({ hp: z.number().min(0) }))("Unread/Body")
const Best = Descriptor.ConstructedResource(z.number().int().min(0))("Unread/Best")
const Root = Schema.defineRoot("Unread")
const Game = Schema.bind(Schema.fragment({ components: { Door, Score, Body }, resources: { Best } }), Root)
const Flow = Game.StateMachine("Unread/Flow", { Playing: {}, Menu: {} })

const Doors = Game.Query({ selection: { door: Game.Query.write(Door), score: Game.Query.write(Score), body: Game.Query.write(Body) } })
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

const Seed = Game.System("Unread/Seed", { commands: Game.System.commands(Game.System.spawns(Door, Score, Body)) }, ({ commands }) => {
  for (let i = 0; i < 3; i++) commands.spawn(Game.Command.spawn([Door, { _tag: "open" }], [Score, i], [Body, { hp: 1 }]))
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
    .filter((lint) => lint.code === "schema-failure-unread")
    .map(({ severity, code, subject, message }) => ({ severity, code, subject, message }))
/** The count each `schema-failure-unread` lint carries. */
const times = (runtime: ReturnType<typeof makeDebug>) =>
  unreadLints(runtime).map((lint) => /\((\d+ times|once)\)/.exec(lint.message)?.[1])

type Failed = Result.Result<void, unknown>
const reads = (result: Failed): boolean => result.ok
/** A console that formats as Node's does and prints nowhere. */
const quiet = new Console(new Writable({ write: (_chunk, _encoding, done) => { done() } }))

/** Every rejected raw write of the batch slot, of the match form, and of a resource: 5 per entity and 2 more, each handed to `look`. */
const rejecting = (name: string, look: (result: Failed) => void) =>
  Game.System(name, { queries: { doors: Doors }, resources: { best: Game.System.writeResource(Best) } }, ({ queries, resources }) => {
    for (const { count, door, entities } of queries.doors.each()) {
      for (let i = 0; i < count; i++) {
        look(door.setRaw(i, { _tag: "ajar" } as never))
        look(queries.doors.setRaw(entities[i]!, "score", -1))
        look(queries.doors.setRaw(entities[i]!, "body", { hp: -3 }))
        const match = queries.doors.get(entities[i]!)
        if (!match.ok) continue
        look(queries.doors.updateRaw(match.value, "score", () => 1.5))
        look(queries.doors.updateRaw(match.value, "body", () => ({ hp: -1 })))
      }
    }
    look(resources.best.setRaw(-1))
    look(resources.best.updateRaw(() => 0.5))
  })

describe("a rejected raw write whose Result nobody read", () => {
  describe("stays silent when the Result was read", () => {
    const shapes: ReadonlyArray<readonly [string, (result: Failed) => void]> = [
      ["if (!result.ok)", (result) => { if (!result.ok) return }],
      ["result.ok ? … : …", (result) => { void (result.ok ? 1 : 0) }],
      ["const { ok } = result", (result) => { const { ok } = result; void ok }],
      ["switch (result.ok)", (result) => { switch (result.ok) { case true: return; case false: return } }],
      ["Result.match", (result) => { Result.match(result, { onSuccess: () => 1, onFailure: () => 0 }) }],
      ["a helper that reads ok", (result) => { reads(result) }],
      ["its error alone", (result) => { void (result as { readonly error?: unknown }).error }],
      ["JSON.stringify", (result) => { JSON.stringify(result) }],
      ["a spread", (result) => { void { ...result } }],
      ["structuredClone", (result) => { structuredClone(result) }],
      ["Object.entries", (result) => { Object.entries(result) }],
      ["Object.values", (result) => { Object.values(result) }],
      ["toEqual", (result) => { expect(result).toEqual({ ok: false, error: expect.anything() }) }],
      ["toMatchObject", (result) => { expect(result).toMatchObject({ ok: false }) }],
      ["console.log", (result) => { quiet.log(result) }],
      ["console.log of an object that holds it", (result) => { quiet.log("written", { result }) }],
      ["util.inspect", (result) => { inspect(result) }],
      ["a template string of util.inspect", (result) => { void `${inspect([result], { depth: 0 })}` }]
    ]
    for (const [name, look] of shapes) {
      it(name, () => {
        const runtime = makeDebug()
        expect(runtime.tick(Game.Schedule(rejecting("Unread/Looks", look))).ok).toBe(true)
        expect(unreadLints(runtime)).toEqual([])
        // And it stays so in the ticks after.
        runtime.tick(idle)
        expect(unreadLints(runtime)).toEqual([])
      })
    }

    it("kept by one system and read by a later one in the same tick", () => {
      const runtime = makeDebug()
      const kept: Array<Failed> = []
      const Store = rejecting("Unread/Store", (result) => { kept.push(result) })
      let failed = 0
      const Check = Game.System("Unread/Check", {}, () => {
        for (const result of kept) if (!result.ok) failed += 1
      })
      runtime.tick(Game.Schedule(Store, Check))
      expect(unreadLints(runtime)).toEqual([])
      expect(failed).toBe(17)
    })

    it("kept in local and read at the start of the system's next run", () => {
      const runtime = makeDebug()
      const seen: Array<boolean> = []
      const Keep = Game.System("Unread/Keep", {
        queries: { doors: Doors },
        local: () => ({ kept: [] as Array<Failed> })
      }, ({ queries, local }) => {
        for (const result of local.kept) seen.push(result.ok)
        local.kept.length = 0
        for (const { count, entities } of queries.doors.each()) {
          for (let i = 0; i < count; i++) local.kept.push(queries.doors.setRaw(entities[i]!, "score", -1))
        }
      })
      const keep = Game.Schedule(Keep)
      for (let frame = 0; frame < 4; frame++) {
        runtime.tick(keep)
        // The run's three are in local, unread until the next run: a Result of the last tick is not listed yet.
        expect(unreadLints(runtime)).toEqual([])
      }
      runtime.debug.checkIgnoredFailures()
      expect(unreadLints(runtime)).toEqual([])
      expect(seen).toEqual(new Array(9).fill(false))
      // The system stops running with three still in local: a tick later, nothing has read them.
      runtime.tick(idle)
      expect(times(runtime)).toEqual(["3 times"])
    })

    it("collected over three ticks and read by the test afterwards", () => {
      const runtime = makeDebug()
      const results: Array<Failed> = []
      const Collect = rejecting("Unread/Collect", (result) => { results.push(result) })
      for (let frame = 0; frame < 3; frame++) runtime.tick(Game.Schedule(Collect, Idle))
      runtime.debug.checkIgnoredFailures()
      expect(results.map((result) => result.ok)).toEqual(new Array(51).fill(false))
      expect(unreadLints(runtime)).toEqual([])
    })

    it("read after a describe() that listed it: the next describe() does not", () => {
      const runtime = makeDebug()
      const results: Array<Failed> = []
      const Collect = Game.System("Unread/Late", { queries: { doors: Doors } }, ({ queries }) => {
        for (const { count, entities } of queries.doors.each()) {
          for (let i = 0; i < count; i++) results.push(queries.doors.setRaw(entities[i]!, "score", -1))
        }
      })
      runtime.tick(Game.Schedule(Collect))
      runtime.tick(idle)
      expect(times(runtime)).toEqual(["3 times"])
      expect(results[0]!.ok).toBe(false)
      expect(times(runtime)).toEqual(["2 times"])
      // A second read of the same Result changes nothing.
      expect(results[0]!.ok).toBe(false)
      expect(JSON.stringify(results[0])).toContain("SchemaIssues")
      expect(times(runtime)).toEqual(["2 times"])
      expect(results.map((result) => result.ok)).toEqual([false, false, false])
      expect(unreadLints(runtime)).toEqual([])
    })

    it("a success that is dropped", () => {
      const runtime = makeDebug()
      const Fine = Game.System("Unread/Fine", { queries: { doors: Doors }, resources: { best: Game.System.writeResource(Best) } }, ({ queries, resources }) => {
        for (const { count, door, entities } of queries.doors.each()) {
          for (let i = 0; i < count; i++) {
            door.setRaw(i, { _tag: "closed" })
            queries.doors.setRaw(entities[i]!, "score", 7)
            const match = queries.doors.get(entities[i]!)
            if (match.ok) queries.doors.updateRaw(match.value, "score", (score) => score + 1)
          }
        }
        resources.best.setRaw(3)
        resources.best.updateRaw((best) => best + 1)
      })
      runtime.tick(Game.Schedule(Fine))
      runtime.tick(idle)
      expect(unreadLints(runtime)).toEqual([])
      expect(runtime.inspect(Read)).toEqual({ rows: new Array(3).fill({ door: "closed", score: 8 }), best: 4 })
    })
  })

  describe("is reported while nothing has read it", () => {
    it("one warning per system and component or resource, with a count, what was not written, and the first issue", () => {
      const runtime = makeDebug()
      runtime.tick(Game.Schedule(rejecting("Unread/Raw", () => {})))
      // Not yet: the code that holds a Result of the last tick can still read it in the next one.
      expect(unreadLints(runtime)).toEqual([])
      runtime.debug.checkIgnoredFailures()
      expect(unreadLints(runtime)).toEqual([])
      runtime.tick(idle)
      const lints = unreadLints(runtime)
      expect(lints.map(({ severity, code, subject }) => ({ severity, code, subject }))).toEqual(
        new Array(4).fill({ severity: "warning", code: "schema-failure-unread", subject: "Unread/Raw" })
      )
      expect(lints.map((lint) => lint.message)).toEqual([
        "Unread/Raw passed setRaw or updateRaw a value that the schema of Unread/Door rejects (3 times), so Unread/Door was not written, and nothing has read the failed Result; first issue: _tag: Expected \"open\" | \"closed\" | \"locked\"",
        expect.stringMatching(/^Unread\/Raw passed setRaw or updateRaw a value that the schema of Unread\/Score rejects \(6 times\), so Unread\/Score was not written, and nothing has read the failed Result; first issue: Too small: expected number to be >=0$/),
        // The issue of a field carries its path.
        expect.stringMatching(/^Unread\/Raw passed setRaw or updateRaw a value that the schema of Unread\/Body rejects \(6 times\), so Unread\/Body was not written, and nothing has read the failed Result; first issue: hp: Too small: expected number to be >=0$/),
        expect.stringMatching(/^Unread\/Raw passed setRaw or updateRaw a value that the schema of Unread\/Best rejects \(2 times\), so Unread\/Best was not written, and nothing has read the failed Result; first issue: Too small/)
      ])
      // Nothing was written.
      expect(runtime.inspect(Read)).toEqual({ rows: [0, 1, 2].map((score) => ({ door: "open", score })), best: 0 })
      const lint = runtime.debug.describe().lints.find((found) => found.code === "schema-failure-unread")!
      expect(lint.fix).toBe(
        "read ok of the Result that setRaw or updateRaw returns in Unread/Raw, and handle the failure: const written = queries.x.setRaw(...); if (!written.ok) return written fails the system with the schema's issues, or skip the input or write a fallback value there. Only a read of ok or error counts: \"error\" in written does not"
      )
    })

    it("counts every tick, in one entry per system and subject however long the session is", () => {
      const runtime = makeDebug()
      const drops = Game.Schedule(rejecting("Unread/Always", () => {}))
      for (let frame = 0; frame < 500; frame++) runtime.tick(drops)
      // All but the last tick's.
      expect(times(runtime)).toEqual(["1497 times", "2994 times", "2994 times", "998 times"])
      runtime.tick(idle)
      expect(times(runtime)).toEqual(["1500 times", "3000 times", "3000 times", "1000 times"])
    })

    it("on a staged batch (a query with a changed filter)", () => {
      const runtime = makeDebug()
      const Raw = Game.System("Unread/RawChanged", { queries: { doors: ChangedDoors } }, ({ queries }) => {
        for (const { count, door, entities } of queries.doors.each()) {
          for (let i = 0; i < count; i++) {
            door.setRaw(i, { _tag: "ajar" } as never)
            queries.doors.setRaw(entities[i]!, "score", -1)
          }
        }
      })
      runtime.tick(Game.Schedule(Raw))
      runtime.tick(idle)
      expect(times(runtime)).toEqual(["3 times", "3 times"])
    })

    it("read by one caller and dropped by another: only the dropped ones count, with the issue of the first of them", () => {
      const runtime = makeDebug()
      const Mixed = Game.System("Unread/Mixed", { queries: { doors: Doors } }, ({ queries }) => {
        for (const { count, entities } of queries.doors.each()) {
          for (let i = 0; i < count; i++) {
            // Read at once: a fraction.
            if (!queries.doors.setRaw(entities[i]!, "score", 0.5).ok && i > 0) queries.doors.setRaw(entities[i]!, "score", -1)
          }
        }
      })
      runtime.tick(Game.Schedule(Mixed))
      runtime.tick(idle)
      expect(unreadLints(runtime).map((lint) => lint.message)).toEqual([
        expect.stringMatching(/rejects \(2 times\).*first issue: Too small: expected number to be >=0$/)
      ])
    })

    it("a look that reads neither ok nor error is not seen: \"error\" in result, \"ok\" in result, Object.hasOwn", () => {
      // Seeing these takes a Proxy, which structuredClone refuses to copy. The limit is deliberate: read ok.
      const looks: ReadonlyArray<(result: Failed) => unknown> = [
        (result) => "error" in result,
        (result) => "ok" in result,
        (result) => Object.hasOwn(result, "error"),
        (result) => Object.keys(result),
        (result) => Object.getOwnPropertyDescriptor(result, "ok")
      ]
      for (const look of looks) {
        const runtime = makeDebug()
        const seen: Array<unknown> = []
        runtime.tick(Game.Schedule(rejecting("Unread/In", (result) => { seen.push(look(result)) })))
        runtime.tick(idle)
        expect(seen.length).toBe(17)
        expect(times(runtime)).toEqual(["3 times", "6 times", "6 times", "2 times"])
      }
    })
  })

  describe("leaves a failed transition or update of an entity state alone", () => {
    const moves = (debug: boolean) => {
      const runtime = make(debug)
      const results: Array<unknown> = []
      const Slam = Game.System("Unread/Slam", { queries: { doors: Doors, changed: ChangedDoors } }, ({ queries }) => {
        for (const { count, door, entities } of queries.doors.each()) {
          for (let i = 0; i < count; i++) {
            results.push(
              door.transition(i, { from: "closed", to: "open" }),
              door.update(i, { state: "locked", data: (locked) => locked })
            )
            const match = queries.doors.get(entities[i]!)
            if (!match.ok) continue
            results.push(
              queries.doors.transition(match.value, "door", { from: "closed", to: "open" }),
              queries.doors.update(match.value, "door", { state: "locked", data: (locked) => locked })
            )
          }
        }
        for (const { count, door } of queries.changed.each()) {
          for (let i = 0; i < count; i++) results.push(door.transition(i, { from: "closed", to: "open" }))
        }
      })
      expect(runtime.tick(Game.Schedule(Slam)).ok).toBe(true)
      return { runtime, results }
    }

    it("has no lint: a mismatch nobody reads is how \"move it if it is in this state\" is written", () => {
      const { runtime, results } = moves(true)
      expect(results.length).toBe(15)
      runtime.tick(idle)
      if (!("debug" in runtime) || runtime.debug === undefined) throw new Error("a debug runtime has a handle")
      expect(runtime.debug.describe().lints.filter((lint) => /unread/.test(lint.code) && lint.subject === "Unread/Slam")).toEqual([])
    })

    it("hands out the plain failure on a debug runtime, as a release runtime does", () => {
      const debug = moves(true).results
      const release = moves(false).results
      expect(debug).toStrictEqual(release)
      expect(debug[0]).toEqual({ ok: false, error: { _tag: "EntityStateMismatch", component: "Unread/Door", expected: "closed", actual: "open" } })
      for (const result of debug) {
        const ok = Object.getOwnPropertyDescriptor(result, "ok")!
        expect(ok.get).toBeUndefined()
        expect(ok.value).toBe(false)
        expect(Object.getOwnPropertySymbols(result)).toEqual([])
      }
    })
  })

  describe("is not reported for a run that was undone", () => {
    const drop = (queries: { readonly doors: { each(): ReadonlyArray<{ readonly count: number; readonly door: { setRaw(i: number, raw: never): Failed } }> } }) => {
      for (const { count, door } of queries.doors.each()) {
        for (let i = 0; i < count; i++) door.setRaw(i, { _tag: "ajar" } as never)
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
      expect(unreadLints(runtime)).toEqual([])
      expect(() => runtime.tick(Game.Schedule(Throws))).toThrow("boom")
      expect(unreadLints(runtime)).toEqual([])
      runtime.tick(idle)
      runtime.debug.checkIgnoredFailures()
      expect(unreadLints(runtime)).toEqual([])
    })

    it("a Result of an undone run that is read later takes nothing from the count of the runs that stayed", () => {
      const runtime = makeDebug()
      const kept: Array<Failed> = []
      let fail = false
      const Sometimes = Game.System("Unread/Sometimes", { queries: { doors: Doors } }, ({ queries }) => {
        for (const { count, door } of queries.doors.each()) {
          for (let i = 0; i < count; i++) kept.push(door.setRaw(i, { _tag: "ajar" } as never))
        }
        return fail ? Result.failure("no") : undefined
      })
      const sometimes = Game.Schedule(Sometimes)
      expect(runtime.tick(sometimes).ok).toBe(true)
      fail = true
      expect(runtime.tick(sometimes).ok).toBe(false)
      expect(times(runtime)).toEqual(["3 times"])
      // The second run's three were dropped with it: reading them changes nothing.
      for (const result of kept.slice(3)) expect(result.ok).toBe(false)
      expect(times(runtime)).toEqual(["3 times"])
      for (const result of kept.slice(0, 3)) expect(result.ok).toBe(false)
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
      expect(unreadLints(runtime).map((lint) => lint.subject)).toEqual(["Unread/Drops"])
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
      expect(unreadLints(runtime).map((lint) => lint.subject)).toEqual(["Unread/BeforePhase"])
    })

    it("a transition phase that commits keeps them", () => {
      const runtime = makeDebug()
      const Leaving = Game.System("Unread/LeavingFine", { queries: { doors: Doors } }, ({ queries }) => { drop(queries) })
      const ToMenu = Game.System("Unread/ToMenuFine", { nextMachines: { flow: Game.System.nextState(Flow) } }, ({ nextMachines }) => {
        nextMachines.flow.set({ _tag: "Menu" })
      })
      const transitions = Game.Schedule.transitions(Game.Schedule.onExit(Flow, "Playing", [Leaving]))
      expect(runtime.tick(Game.Schedule(ToMenu, Game.Schedule.applyStateTransitions(transitions))).ok).toBe(true)
      runtime.tick(idle)
      expect(unreadLints(runtime).map((lint) => lint.subject)).toEqual(["Unread/LeavingFine"])
    })

    it("a restore and a rewind forget the Results handed out before them, and the ticks after count again", () => {
      const runtime = makeDebug()
      const Drops = Game.System("Unread/DropsAgain", { queries: { doors: Doors } }, ({ queries }) => { drop(queries) })
      const drops = Game.Schedule(Drops)

      runtime.tick(drops)
      runtime.tick(idle)
      expect(times(runtime)).toEqual(["3 times"])

      // A restore replaces the world they were made in, and every local that could still hold one.
      const saved = runtime.snapshot()
      if (!saved.ok) throw new Error("the world was not saved")
      const checkpoint = runtime.checkpoint(drops)
      expect(runtime.restore(saved.value).ok).toBe(true)
      expect(unreadLints(runtime)).toEqual([])
      runtime.tick(drops)
      runtime.tick(idle)
      expect(times(runtime)).toEqual(["3 times"])

      // A rewind undoes the ticks after the mark, and the ones run in their place count.
      const mark = runtime.checkpoint(drops)
      runtime.tick(drops)
      runtime.tick(idle)
      expect(times(runtime)).toEqual(["6 times"])
      expect(runtime.rewind(mark).ok).toBe(true)
      expect(unreadLints(runtime)).toEqual([])
      runtime.tick(drops)
      runtime.tick(idle)
      expect(times(runtime)).toEqual(["3 times"])
      // A rejected rewind and a rejected restore change nothing.
      expect(runtime.rewind(checkpoint).ok).toBe(false)
      expect(runtime.restore({ nope: true }).ok).toBe(false)
      expect(times(runtime)).toEqual(["3 times"])
    })

    it("a Result read after the restore that forgot it takes nothing from the count", () => {
      const runtime = makeDebug()
      const kept: Array<Failed> = []
      const Keeps = Game.System("Unread/Keeps", { queries: { doors: Doors } }, ({ queries }) => {
        for (const { count, door } of queries.doors.each()) {
          for (let i = 0; i < count; i++) kept.push(door.setRaw(i, { _tag: "ajar" } as never))
        }
      })
      const keeps = Game.Schedule(Keeps)
      runtime.tick(keeps)
      const saved = runtime.snapshot()
      if (!saved.ok) throw new Error("the world was not saved")
      expect(runtime.restore(saved.value).ok).toBe(true)
      runtime.tick(keeps)
      runtime.tick(idle)
      expect(times(runtime)).toEqual(["3 times"])
      for (const result of kept.slice(0, 3)) expect(result.ok).toBe(false)
      expect(times(runtime)).toEqual(["3 times"])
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
              door.setRaw(i, { _tag: "ajar" } as never),
              queries.doors.setRaw(entities[i]!, "score", -1),
              queries.doors.setRaw(entities[i]!, "body", { hp: -3 })
            )
            const match = queries.doors.get(entities[i]!)
            if (!match.ok) continue
            results.push(
              queries.doors.updateRaw(match.value, "score", () => 1.5),
              // Successes are the same values in both.
              queries.doors.setRaw(entities[i]!, "score", 4)
            )
          }
        }
        for (const { count, door } of queries.changed.each()) {
          for (let i = 0; i < count; i++) results.push(door.setRaw(i, { _tag: "ajar" } as never))
        }
        results.push(resources.best.setRaw(-1), resources.best.updateRaw(() => 0.5), resources.best.setRaw(2))
      })
      expect(runtime.tick(Game.Schedule(Collect)).ok).toBe(true)
      return { results, world: runtime.inspect(Read) }
    }

    it("a watched failure equals the release failure for toEqual, toStrictEqual, JSON, a spread, structuredClone, and its keys", () => {
      const release = failures(false)
      const debug = failures(true)
      expect(debug.results.length).toBe(release.results.length)
      expect(debug.results.length).toBe(21)
      expect(debug.results).toEqual(release.results)
      expect(debug.results).toStrictEqual(release.results)
      expect(release.results).toStrictEqual(debug.results)
      expect(JSON.stringify(debug.results)).toBe(JSON.stringify(release.results))
      expect(debug.results.map((result) => ({ ...(result as object) }))).toStrictEqual(release.results.map((result) => ({ ...(result as object) })))
      expect(structuredClone(debug.results)).toStrictEqual(structuredClone(release.results))
      expect(debug.results.map((result) => Object.keys(result as object))).toEqual(release.results.map((result) => Object.keys(result as object)))
      expect(debug.results.map((result) => Object.entries(result as object))).toEqual(release.results.map((result) => Object.entries(result as object)))
      expect(debug.world).toEqual(release.world)
    })

    it("console.log and util.inspect print a watched failure as the release failure", () => {
      const release = failures(false).results
      const debug = failures(true).results
      expect(inspect(debug[0])).toBe("{ ok: false, error: { _tag: 'SchemaIssues', issues: [ [Object] ] } }")
      expect(inspect(debug[0])).toBe(inspect(release[0]))
      for (const options of [{}, { depth: 0 }, { depth: 6, compact: true, breakLength: Infinity }, { colors: true }]) {
        expect(inspect(debug, options)).toBe(inspect(release, options))
      }
      const printed = (results: ReadonlyArray<unknown>): string => {
        let text = ""
        new Console(new Writable({ write: (chunk, _encoding, done) => { text += String(chunk); done() } })).log("results", results, results[1])
        return text
      }
      expect(printed(debug)).toBe(printed(release))
      expect(printed(debug)).not.toContain("Getter")
    })

    it("a release runtime hands out plain failures and the shared success", () => {
      const { results } = failures(false)
      for (const result of results) {
        const ok = Object.getOwnPropertyDescriptor(result, "ok")!
        expect(ok.get).toBeUndefined()
        expect(Object.getOwnPropertySymbols(result)).toEqual([])
      }
    })

    it("run the same write functions: one entity state column prototype, and one setRaw of a resource", () => {
      // A call site that sees a debug runtime and then a release one (a test, a page with a session beside the game) stays on one shape and one function.
      const seen = (debug: boolean) => {
        const runtime = make(debug)
        const prototypes: { column?: unknown; staged?: unknown; setRaw?: unknown; updateRaw?: unknown } = {}
        const Look = Game.System("Unread/Look", { queries: { doors: Doors, changed: ChangedDoors }, resources: { best: Game.System.writeResource(Best) } }, ({ queries, resources }) => {
          for (const { door } of queries.doors.each()) prototypes.column = Object.getPrototypeOf(door)
          for (const { door } of queries.changed.each()) prototypes.staged = Object.getPrototypeOf(door)
          prototypes.setRaw = resources.best.setRaw
          prototypes.updateRaw = resources.best.updateRaw
        })
        expect(runtime.tick(Game.Schedule(Look)).ok).toBe(true)
        expect(typeof prototypes.column).toBe("object")
        expect(typeof prototypes.staged).toBe("object")
        expect(typeof prototypes.setRaw).toBe("function")
        return prototypes
      }
      const debug = seen(true)
      const release = seen(false)
      expect(debug.column).toBe(release.column)
      expect(debug.staged).toBe(release.column)
      expect(release.staged).toBe(release.column)
      expect(debug.setRaw).toBe(release.setRaw)
      expect(debug.updateRaw).toBe(release.updateRaw)
    })
  })
})
