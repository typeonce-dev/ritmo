import { Console } from "node:console"
import { Writable } from "node:stream"
import { inspect } from "node:util"
import { describe, expect, it } from "vitest"
import { Checkpoint, Command, Debug, Descriptor, HostClock, Inspector, Machine, Result, Schema, Snapshot, Query } from "@typeonce/ritmo"
import type { StandardSchema } from "@typeonce/ritmo/Descriptor"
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
/** A place a system can put a failed Result in: a debug runtime freezes what it stores. */
const Held = Descriptor.TransientResource<unknown>()("Unread/Held")
const Rejected = Descriptor.Event<unknown>()("Unread/Rejected")
const Root = Schema.defineRoot("Unread")
const Game = Schema.bind(Schema.fragment({ components: { Door, Score, Body }, resources: { Best, Held }, events: { Rejected } }), Root)
const Flow = Machine.make(Game, "Unread/Flow", { Playing: {}, Menu: {} })

const Doors = Game.Query({ selection: { door: Game.Query.write(Door), score: Game.Query.write(Score), body: Game.Query.write(Body) } })
/** A staged batch: a `changed` filter hands out copies written back at the end of the run. */
const ChangedDoors = Game.Query({
  selection: { door: Game.Query.write(Door), score: Game.Query.write(Score) },
  filters: [Query.changed(Score)]
})
const Read = Game.Inspector("Unread/Read", {
  queries: { doors: Game.Query({ selection: { door: Game.Query.read(Door), score: Game.Query.read(Score) } }) },
  resources: { best: Game.System.readResource(Best) }
}, ({ queries, resources }) => ({
  rows: Query.rows(queries.doors).map((row) => ({ door: row.values.door._tag, score: row.values.score })),
  best: resources.best.get()
}))

const Seed = Game.System("Unread/Seed", { commands: Command.allow(Command.spawns(Door, Score, Body)) }, ({ commands }) => {
  for (let i = 0; i < 3; i++) commands.spawn(Game.Command.spawn([Door, { _tag: "open" }], [Score, i], [Body, { hp: 1 }]))
})
const Idle = Game.System("Unread/Idle", {}, () => {})
const idle = Game.Schedule(Idle)

const make = (debug = true) => {
  const made = Game.Runtime.make({
    services: Game.Runtime.services(),
    resources: { Best: 0, Held: undefined },
    machines: Game.Runtime.machines(Game.Runtime.machine(Flow, { _tag: "Playing" })),
    ...(debug ? { debug: Debug.enable({ hostClock: HostClock.test() }) } : {})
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

    it("Result.all of several: it stops at the first failure, and has taken every one of them", () => {
      for (const form of ["array", "record"] as const) {
        const runtime = makeDebug()
        let failed = 0
        const All = Game.System(`Unread/All/${form}`, { queries: { doors: Doors }, resources: { best: Game.System.writeResource(Best) } }, ({ queries, resources }) => {
          for (const { count, entities } of queries.doors.each()) {
            for (let i = 0; i < count; i++) {
              const score = queries.doors.setRaw(entities[i]!, "score", -1)
              const body = queries.doors.setRaw(entities[i]!, "body", { hp: -3 })
              const best = resources.best.setRaw(-1)
              const written = form === "array" ? Result.all([score, body, best]) : Result.all({ score, body, best })
              if (!written.ok) failed += 1
            }
          }
        })
        runtime.tick(Game.Schedule(All))
        runtime.tick(idle)
        expect(failed).toBe(3)
        expect(unreadLints(runtime)).toEqual([])
      }
    })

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
        // The run's three are in local, unread until the system's next run.
        expect(unreadLints(runtime)).toEqual([])
      }
      runtime.debug.checkIgnoredFailures()
      expect(unreadLints(runtime)).toEqual([])
      expect(seen).toEqual(new Array(9).fill(false))
      // The system stops running with three still in local: it completes no later run, so they are never listed.
      for (let frame = 0; frame < 3; frame++) runtime.tick(idle)
      expect(unreadLints(runtime)).toEqual([])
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
      expect(Inspector.run(runtime, Read)).toEqual({ rows: new Array(3).fill({ door: "closed", score: 8 }), best: 4 })
    })
  })

  describe("is reported while nothing has read it", () => {
    it("one warning per system and component or resource, with a count, what was not written, and the first issue of one of them", () => {
      const runtime = makeDebug()
      runtime.tick(Game.Schedule(rejecting("Unread/Raw", () => {})))
      // Not yet: the system has not run again, and no later tick has ended.
      expect(unreadLints(runtime)).toEqual([])
      runtime.debug.checkIgnoredFailures()
      expect(unreadLints(runtime)).toEqual([])
      runtime.tick(idle)
      const lints = unreadLints(runtime)
      expect(lints.map(({ severity, code, subject }) => ({ severity, code, subject }))).toEqual(
        new Array(4).fill({ severity: "warning", code: "schema-failure-unread", subject: "Unread/Raw" })
      )
      expect(lints.map((lint) => lint.message)).toEqual([
        "Unread/Raw passed setRaw or updateRaw a value that the schema of Unread/Door rejects (3 times), so Unread/Door was not written, and nothing has read the failed Result; the first issue of one of them: _tag: Expected \"open\" | \"closed\" | \"locked\"",
        expect.stringMatching(/^Unread\/Raw passed setRaw or updateRaw a value that the schema of Unread\/Score rejects \(6 times\), so Unread\/Score was not written, and nothing has read the failed Result; the first issue of one of them: Too small: expected number to be >=0$/),
        // The issue of a field carries its path.
        expect.stringMatching(/^Unread\/Raw passed setRaw or updateRaw a value that the schema of Unread\/Body rejects \(6 times\), so Unread\/Body was not written, and nothing has read the failed Result; the first issue of one of them: hp: Too small: expected number to be >=0$/),
        expect.stringMatching(/^Unread\/Raw passed setRaw or updateRaw a value that the schema of Unread\/Best rejects \(2 times\), so Unread\/Best was not written, and nothing has read the failed Result; the first issue of one of them: Too small/)
      ])
      // Nothing was written.
      expect(Inspector.run(runtime, Read)).toEqual({ rows: [0, 1, 2].map((score) => ({ door: "open", score })), best: 0 })
      const lint = runtime.debug.describe().lints.find((found) => found.code === "schema-failure-unread")!
      expect(lint.fix).toBe(
        "read ok of the Result that setRaw or updateRaw returns in Unread/Raw, and handle the failure: const written = queries.x.setRaw(...); if (!written.ok) return written fails the system with the schema's issues, or skip the input or write a fallback value there. Only a read of ok or error counts: \"error\" in written does not. A Result the system reads in its next run is kept in its local state"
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

    it("read by one caller and dropped by another: only the dropped ones count, with the issue of one of them", () => {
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
        expect.stringMatching(/rejects \(2 times\).*; the first issue of one of them: Too small: expected number to be >=0$/)
      ])
    })

    it("a look that reads neither ok nor error is not seen: \"error\" in result, \"ok\" in result, Object.hasOwn", () => {
      // Seeing these takes a Proxy, which structuredClone refuses to copy. The limit is deliberate: read ok.
      const looks: ReadonlyArray<(result: Failed) => unknown> = [
        (result) => "error" in result,
        (result) => "ok" in result,
        (result) => Object.hasOwn(result, "error"),
        (result) => Object.keys(result),
        (result) => Object.getOwnPropertyDescriptor(result, "ok"),
        // These print ok and error as getters, and run neither.
        (result) => inspect(result, { customInspect: false }),
        (result) => { quiet.dir(result) }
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

  describe("is listed once the code that holds it had its chance to read it", () => {
    /** Keeps each run's three failed Results in `local`, and reads them at the start of its next run. */
    const keeper = (name: string, seen: Array<boolean> = []) => Game.System(name, {
      queries: { doors: Doors },
      local: () => ({ kept: [] as Array<Failed> })
    }, ({ queries, local }) => {
      for (const result of local.kept) seen.push(result.ok)
      local.kept.length = 0
      for (const { count, entities } of queries.doors.each()) {
        for (let i = 0; i < count; i++) local.kept.push(queries.doors.setRaw(entities[i]!, "score", -1))
      }
    })
    /** Makes three failed Results a run, hands each to `made`, and reads none; then calls `inside`. It declares no `local` state. */
    const dropper = (name: string, made: (result: Failed) => void = () => {}, inside: () => unknown = () => {}) =>
      Game.System(name, { queries: { doors: Doors } }, ({ queries }) => {
        for (const { count, entities } of queries.doors.each()) {
          for (let i = 0; i < count; i++) made(queries.doors.setRaw(entities[i]!, "score", -1))
        }
        const outcome = inside()
        return outcome === "fail" ? Result.failure("no") : undefined
      })
    /** The same, for a system that declares `local` state and keeps nothing in it. */
    const localDropper = (name: string, inside: () => unknown = () => {}) =>
      Game.System(name, { queries: { doors: Doors }, local: () => ({ runs: 0 }) }, ({ queries, local }) => {
        local.runs += 1
        for (const { count, entities } of queries.doors.each()) {
          for (let i = 0; i < count; i++) queries.doors.setRaw(entities[i]!, "score", -1)
        }
        return inside() === "fail" ? Result.failure("no") : undefined
      })

    it("kept in local and read in the next run, with another schedule ticked in between", () => {
      const runtime = makeDebug()
      const seen: Array<boolean> = []
      const update = Game.Schedule(keeper("Listed/Keep", seen))
      // A game ticks its update and its render schedules as separate ticks.
      const render = Game.Schedule(Idle)
      const listed: Array<number> = []
      for (let loop = 0; loop < 4; loop++) {
        runtime.tick(update)
        runtime.tick(render)
        listed.push(unreadLints(runtime).length)
      }
      expect(listed).toEqual([0, 0, 0, 0])
      expect(seen).toEqual(new Array(9).fill(false))
    })

    it("kept in local by a system that runs every third frame", () => {
      const runtime = makeDebug()
      const slow = Game.Schedule(keeper("Listed/Slow"))
      const listed: Array<number> = []
      for (let frame = 0; frame < 9; frame++) {
        if (frame % 3 === 0) runtime.tick(slow)
        runtime.tick(idle)
        listed.push(unreadLints(runtime).length)
      }
      expect(listed).toEqual(new Array(9).fill(0))
    })

    it("dropped by a system without local that runs once: listed when the next tick has ended, not before", () => {
      const runtime = makeDebug()
      runtime.tick(Game.Schedule(dropper("Listed/Once")))
      expect(unreadLints(runtime)).toEqual([])
      runtime.tick(idle)
      expect(times(runtime)).toEqual(["3 times"])
    })

    it("made in the run after one that failed and was rolled back: not listed before the next tick has ended", () => {
      // The failed run completed nothing, so the next run has its index: the count kept the failed run's frame, and
      // the next run's Result was listed while that run was still going.
      const runtime = makeDebug()
      let fails = true
      const kept: Array<Failed> = []
      const inside: Array<number> = []
      const Load = Game.System("Listed/AfterFailed", { queries: { doors: Doors } }, ({ queries }) => {
        for (const { count, entities } of queries.doors.each()) {
          for (let i = 0; i < count; i++) {
            const written = queries.doors.setRaw(entities[i]!, "score", -1)
            if (fails) {
              if (!written.ok) return written
            } else {
              kept.push(written)
              inside.push(unreadLints(runtime).length)
            }
          }
        }
        return undefined
      })
      const load = Game.Schedule(Load)
      expect(runtime.tick(load).ok).toBe(false)
      runtime.tick(idle)
      runtime.tick(idle)
      expect(unreadLints(runtime)).toEqual([])
      fails = false
      expect(runtime.tick(load).ok).toBe(true)
      expect(inside).toEqual([0, 0, 0])
      expect(unreadLints(runtime)).toEqual([])
      // The system has no local, so the three are listed once a later tick has ended, and a read takes them off.
      runtime.tick(idle)
      expect(times(runtime)).toEqual(["3 times"])
      expect(kept.map(reads)).toEqual([false, false, false])
      expect(unreadLints(runtime)).toEqual([])
    })

    it("dropped by a system with local that runs once: not listed, since it completes no later run", () => {
      const runtime = makeDebug()
      const once = Game.Schedule(localDropper("Listed/OnceLocal"))
      runtime.tick(once)
      for (let frame = 0; frame < 3; frame++) runtime.tick(idle)
      // The limit of the rule: the Results are unread, and nothing lists them.
      expect(unreadLints(runtime)).toEqual([])
      // Its next run is the later one: the first run's three are listed, and this run's are not.
      runtime.tick(once)
      expect(times(runtime)).toEqual(["3 times"])
      runtime.tick(idle)
      expect(times(runtime)).toEqual(["3 times"])
    })

    it("two systems sharing a subject are counted apart, each by its own runs", () => {
      const runtime = makeDebug()
      const Keep = keeper("Listed/KeepShared")
      const Drop = dropper("Listed/DropShared")
      const subjects = () => unreadLints(runtime).map((lint) => [lint.subject, /\((\d+ times|once)\)/.exec(lint.message)?.[1]])
      runtime.tick(Game.Schedule(Keep, Drop))
      expect(subjects()).toEqual([])
      // The dropper has no local and a tick has ended; the keeper holds its three for its next run.
      runtime.tick(idle)
      expect(subjects()).toEqual([["Listed/DropShared", "3 times"]])
      runtime.tick(Game.Schedule(Keep))
      runtime.tick(idle)
      expect(subjects()).toEqual([["Listed/DropShared", "3 times"]])
    })

    it("a system that runs twice in one tick: the second run is the later one", () => {
      const keeping = makeDebug()
      const seen: Array<boolean> = []
      const keep = Game.Schedule(keeper("Listed/KeepTwice", seen))
      keeping.tick(keep, keep)
      expect(unreadLints(keeping)).toEqual([])
      expect(seen).toEqual([false, false, false])

      // A dropped Result of the first run is listed as soon as the second has completed, for a system with local and for one without.
      for (const drops of [Game.Schedule(localDropper("Listed/DropTwiceLocal")), Game.Schedule(dropper("Listed/DropTwice"))]) {
        const runtime = makeDebug()
        runtime.tick(drops, drops)
        expect(times(runtime)).toEqual(["3 times"])
        runtime.tick(drops, drops)
        expect(times(runtime)).toEqual(["9 times"])
      }
    })

    it("a run that failed is not a later run", () => {
      const runtime = makeDebug()
      let outcome: "ok" | "fail" = "ok"
      const drops = Game.Schedule(localDropper("Listed/FailsBetween", () => outcome))
      expect(runtime.tick(drops).ok).toBe(true)
      outcome = "fail"
      // The second run made three more and failed: they are dropped with it, and the first run's wait for a run that completes.
      expect(runtime.tick(drops).ok).toBe(false)
      expect(unreadLints(runtime)).toEqual([])
      runtime.tick(idle)
      expect(unreadLints(runtime)).toEqual([])
      outcome = "ok"
      expect(runtime.tick(drops).ok).toBe(true)
      expect(times(runtime)).toEqual(["3 times"])
      expect(runtime.tick(drops).ok).toBe(true)
      expect(times(runtime)).toEqual(["6 times"])
    })

    it("a system without local whose next run failed: the tick that ended lists its first run's", () => {
      const runtime = makeDebug()
      let outcome: "ok" | "fail" = "ok"
      const drops = Game.Schedule(dropper("Listed/FailsBetweenPlain", () => {}, () => outcome))
      expect(runtime.tick(drops).ok).toBe(true)
      outcome = "fail"
      expect(runtime.tick(drops).ok).toBe(false)
      expect(times(runtime)).toEqual(["3 times"])
    })

    it("describe() from a system of the next tick: that tick has not ended, so nothing is listed yet", () => {
      const runtime = makeDebug()
      const inside: Array<unknown> = []
      const Peek = Game.System("Listed/Peek", {}, () => { inside.push(times(runtime)) })
      runtime.tick(Game.Schedule(dropper("Listed/BeforePeek")))
      runtime.tick(Game.Schedule(Peek))
      expect(inside).toEqual([[]])
      expect(times(runtime)).toEqual(["3 times"])
    })

    it("describe() between the steps of a stepped frame: the frame has not ended, so nothing is listed yet", () => {
      const runtime = makeDebug()
      runtime.tick(Game.Schedule(dropper("Listed/BeforeSteps")))
      const frame = runtime.debug.beginFrame(Game.Schedule(Idle, Game.Schedule.applyDeferred()))
      if (!frame.ok) throw new Error("the frame did not begin")
      expect(unreadLints(runtime)).toEqual([])
      expect(frame.value.next()).toMatchObject({ ok: true, value: { ended: false } })
      expect(unreadLints(runtime)).toEqual([])
      expect(frame.value.next()).toMatchObject({ ok: true, value: { ended: true } })
      expect(times(runtime)).toEqual(["3 times"])
    })

    it("describe() from inside the system's own later run lists the runs before the last completed one, and a read there leaves the others as they were", () => {
      for (const withLocal of [false, true]) {
        const runtime = makeDebug()
        const results: Array<Failed> = []
        const inside: Array<unknown> = []
        let look = false
        const peek = () => {
          if (!look) return
          inside.push(times(runtime))
          // One of the second run's three is read: the first run's three stay listed, and none of the others is.
          void results[3]!.ok
          inside.push(times(runtime))
        }
        const Gen = withLocal
          ? Game.System("Listed/GenLocal", { queries: { doors: Doors }, local: () => ({}) }, ({ queries }) => {
              for (const { count, entities } of queries.doors.each()) {
                for (let i = 0; i < count; i++) results.push(queries.doors.setRaw(entities[i]!, "score", -1))
              }
              peek()
            })
          : dropper("Listed/Gen", (result) => { results.push(result) }, peek)
        const gen = Game.Schedule(Gen)
        runtime.tick(gen)
        runtime.tick(gen)
        look = true
        // Three runs: the first is before a completed later run, the second is not (the third is still running).
        runtime.tick(gen)
        expect(inside).toEqual([["3 times"], ["3 times"]])
        expect(times(runtime)).toEqual(["5 times"])
      }
    })
  })

  describe("names the issue of a Result that is still unread", () => {
    it("of the dropped one, not of one made before it and handled after it", () => {
      const runtime = makeDebug()
      const Two = Game.System("Issue/Two", { queries: { doors: Doors } }, ({ queries }) => {
        for (const { count, entities } of queries.doors.each()) {
          for (let i = 0; i < count; i++) {
            const first = queries.doors.setRaw(entities[i]!, "score", -1) // handled below
            queries.doors.setRaw(entities[i]!, "score", 1.5) // dropped
            if (!first.ok) continue
          }
        }
      })
      runtime.tick(Game.Schedule(Two))
      runtime.tick(idle)
      expect(unreadLints(runtime).map((lint) => lint.message)).toEqual([
        "Issue/Two passed setRaw or updateRaw a value that the schema of Unread/Score rejects (3 times), so Unread/Score was not written, and nothing has read the failed Result; the first issue of one of them: Invalid input: expected int, received number"
      ])
    })

    it("of the dropped one, when one made after it was handled", () => {
      const runtime = makeDebug()
      const Then = Game.System("Issue/Then", { resources: { best: Game.System.writeResource(Best) } }, ({ resources }) => {
        resources.best.setRaw(0.5) // dropped
        const second = resources.best.setRaw(-1)
        if (!second.ok) return
      })
      runtime.tick(Game.Schedule(Then))
      runtime.tick(idle)
      expect(unreadLints(runtime).map((lint) => lint.message)).toEqual([
        expect.stringMatching(/rejects \(once\).*; its first issue: Invalid input: expected int, received number$/)
      ])
    })

    it("of the one unread Result, when there is one", () => {
      const runtime = makeDebug()
      const One = Game.System("Issue/One", { resources: { best: Game.System.writeResource(Best) } }, ({ resources }) => {
        if (!resources.best.setRaw(0.5).ok) resources.best.setRaw(-1)
      })
      runtime.tick(Game.Schedule(One))
      runtime.tick(idle)
      expect(unreadLints(runtime).map((lint) => lint.message)).toEqual([
        expect.stringMatching(/rejects \(once\), so Unread\/Best was not written, and nothing has read the failed Result; its first issue: Too small: expected number to be >=0$/)
      ])
    })

    it("of a run before, while the last run's Results are not listed yet", () => {
      const runtime = makeDebug()
      // Each run keeps one Result per entity (a negative) for its next run, and drops one (a fraction).
      const Both = Game.System("Issue/Both", {
        queries: { doors: Doors },
        local: () => ({ kept: [] as Array<Failed> })
      }, ({ queries, local }) => {
        for (const result of local.kept) if (!result.ok) continue
        local.kept.length = 0
        for (const { count, entities } of queries.doors.each()) {
          for (let i = 0; i < count; i++) {
            local.kept.push(queries.doors.setRaw(entities[i]!, "score", -1))
            queries.doors.setRaw(entities[i]!, "score", 1.5)
          }
        }
      })
      const both = Game.Schedule(Both)
      for (let frame = 0; frame < 3; frame++) runtime.tick(both)
      // The last run's six (three kept, three dropped) are not listed, so neither of their issues is shown: the issue is of a dropped one of a run before.
      expect(unreadLints(runtime).map((lint) => lint.message)).toEqual([
        expect.stringMatching(/rejects \(6 times\).*; the first issue of one of them: Invalid input: expected int, received number$/)
      ])
    })

    it("of the dropped one, between two that were handled as they were made", () => {
      const runtime = makeDebug()
      const Between = Game.System("Issue/Between", { resources: { best: Game.System.writeResource(Best) } }, ({ resources }) => {
        if (!resources.best.setRaw(0.5).ok) { /* handled */ }
        resources.best.setRaw(-1) // dropped
        if (!resources.best.setRaw(1.5).ok) { /* handled */ }
      })
      runtime.tick(Game.Schedule(Between))
      runtime.tick(idle)
      expect(unreadLints(runtime).map((lint) => lint.message)).toEqual([
        expect.stringMatching(/rejects \(once\).*; its first issue: Too small: expected number to be >=0$/)
      ])
    })

    it("of a run before whose first Result was dropped and whose last was handled", () => {
      const runtime = makeDebug()
      // It declares local state, so its last run's Results are not listed: the issue shown is of a run before.
      const Each = Game.System("Issue/Each", { resources: { best: Game.System.writeResource(Best) }, local: () => ({}) }, ({ resources }) => {
        resources.best.setRaw(0.5) // dropped
        if (!resources.best.setRaw(-1).ok) { /* handled */ }
      })
      const each = Game.Schedule(Each)
      for (let frame = 0; frame < 3; frame++) runtime.tick(each)
      expect(unreadLints(runtime).map((lint) => lint.message)).toEqual([
        expect.stringMatching(/rejects \(2 times\).*; the first issue of one of them: Invalid input: expected int, received number$/)
      ])
    })

    it("of the last run's dropped one, once the one remembered of the run before was read", () => {
      const runtime = makeDebug()
      const held: Array<Failed> = []
      let run = 0
      const Later = Game.System("Issue/Later", { resources: { best: Game.System.writeResource(Best) } }, ({ resources }) => {
        run += 1
        if (run === 1) {
          held.push(resources.best.setRaw(-1)) // read by the test, after the second run
          return
        }
        resources.best.setRaw(0.5) // dropped
        if (!resources.best.setRaw(-2).ok) { /* handled */ }
      })
      const later = Game.Schedule(Later)
      runtime.tick(later)
      runtime.tick(later)
      runtime.tick(idle)
      expect(times(runtime)).toEqual(["2 times"])
      expect(held[0]!.ok).toBe(false)
      expect(unreadLints(runtime).map((lint) => lint.message)).toEqual([
        expect.stringMatching(/rejects \(once\).*; its first issue: Invalid input: expected int, received number$/)
      ])
    })

    it("and leaves the issue out when the runtime remembers none of an unread Result", () => {
      const runtime = makeDebug()
      const kept: Array<Failed> = []
      const Around = Game.System("Issue/Around", { resources: { best: Game.System.writeResource(Best) } }, ({ resources }) => {
        kept.push(resources.best.setRaw(-1))
        resources.best.setRaw(0.5) // dropped
        kept.push(resources.best.setRaw(-2))
      })
      runtime.tick(Game.Schedule(Around))
      runtime.tick(idle)
      expect(times(runtime)).toEqual(["3 times"])
      // The first and the last of the run are the two remembered: once both are read, the dropped one is counted without an issue.
      for (const result of kept) expect(result.ok).toBe(false)
      expect(unreadLints(runtime).map((lint) => lint.message)).toEqual([
        "Issue/Around passed setRaw or updateRaw a value that the schema of Unread/Best rejects (once), so Unread/Best was not written, and nothing has read the failed Result"
      ])
    })
  })

  describe("counts a Result handed to the world as read", () => {
    it("stored in a resource or sent as an event: a debug runtime freezes what it stores, which reads it", () => {
      for (const where of ["resource", "event"] as const) {
        const runtime = makeDebug()
        const Hand = Game.System(`Stored/${where}`, {
          queries: { doors: Doors },
          resources: { held: Game.System.writeResource(Held) },
          events: { rejected: Game.System.writeEvent(Rejected) }
        }, ({ queries, resources, events }) => {
          for (const { count, entities } of queries.doors.each()) {
            for (let i = 0; i < count; i++) {
              const written = queries.doors.setRaw(entities[i]!, "score", -1)
              if (where === "resource") resources.held.set(written)
              else events.rejected.emit(written)
            }
          }
        })
        runtime.tick(Game.Schedule(Hand))
        runtime.tick(idle)
        // The limit: nothing looked at these, and they are not listed.
        expect(unreadLints(runtime)).toEqual([])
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
      const transitions = Machine.transitions(
        Machine.onExit(Game, Flow, "Playing", [Leaving]),
        Machine.onTransition(Game, Flow, ["Playing", "Menu"], [Busy])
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
      const transitions = Machine.transitions(Machine.onExit(Game, Flow, "Playing", [Leaving]))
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
      const saved = Snapshot.save(runtime)
      if (!saved.ok) throw new Error("the world was not saved")
      const checkpoints = Checkpoint.make(runtime)
      const checkpoint = checkpoints.take(drops)
      expect(Snapshot.restore(runtime, saved.value).ok).toBe(true)
      expect(unreadLints(runtime)).toEqual([])
      runtime.tick(drops)
      runtime.tick(idle)
      expect(times(runtime)).toEqual(["3 times"])

      // A rewind undoes the ticks after the mark, and the ones run in their place count.
      const mark = checkpoints.take(drops)
      runtime.tick(drops)
      runtime.tick(idle)
      expect(times(runtime)).toEqual(["6 times"])
      expect(checkpoints.rewind(mark).ok).toBe(true)
      expect(unreadLints(runtime)).toEqual([])
      runtime.tick(drops)
      runtime.tick(idle)
      expect(times(runtime)).toEqual(["3 times"])
      // A rejected rewind and a rejected restore change nothing.
      expect(checkpoints.rewind(checkpoint).ok).toBe(false)
      expect(Snapshot.restore(runtime, { nope: true }).ok).toBe(false)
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
      const saved = Snapshot.save(runtime)
      if (!saved.ok) throw new Error("the world was not saved")
      expect(Snapshot.restore(runtime, saved.value).ok).toBe(true)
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
      return { results, world: Inspector.run(runtime, Read) }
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

describe("a rejected raw write of a schema that validates asynchronously", () => {
  // Ritmo validates synchronously: a raw write the schema answers with a promise is rejected. This one does for 5 and more, so a runtime can be made with a smaller value.
  const later: StandardSchema<number, number> = {
    "~standard": {
      version: 1,
      vendor: "test",
      validate: (raw) => (raw as number) >= 5 ? Promise.resolve({ value: raw as number }) : { value: raw as number }
    }
  }
  const laterKey: StandardSchema<{ readonly key: number }, { readonly key: number }> = {
    "~standard": { version: 1, vendor: "test", validate: (raw) => Promise.resolve({ value: raw as { readonly key: number } }) }
  }
  const Slow = Descriptor.ConstructedComponent(later)("Async/Slow")
  const Gate = Descriptor.EntityState("Async/Gate", { open: {}, locked: laterKey })
  const SlowBest = Descriptor.ConstructedResource(later)("Async/Best")
  const AsyncRoot = Schema.defineRoot("Async")
  const Later = Schema.bind(Schema.fragment({ components: { Slow, Gate }, resources: { SlowBest } }), AsyncRoot)
  const Gates = Later.Query({ selection: { slow: Later.Query.write(Slow), gate: Later.Query.write(Gate) } })
  const Seed = Later.System("Async/Seed", { commands: Command.allow(Command.spawns(Slow, Gate)) }, ({ commands }) => {
    for (let i = 0; i < 2; i++) commands.spawn(Later.Command.spawn([Slow, i], [Gate, { _tag: "open" }]))
  })
  const run = (debug: boolean) => {
    const made = Later.Runtime.make({
      services: Later.Runtime.services(),
      resources: { SlowBest: 0 },
      ...(debug ? { debug: Debug.enable({ hostClock: HostClock.test() }) } : {})
    })
    if (!made.ok) throw new Error("the runtime was not made")
    const runtime = made.value
    expect(runtime.tick(Later.Schedule(Seed, Later.Schedule.applyDeferred())).ok).toBe(true)
    const results: Array<unknown> = []
    const Raw = Later.System("Async/Raw", { queries: { gates: Gates }, resources: { best: Later.System.writeResource(SlowBest) } }, ({ queries, resources }) => {
      for (const { count, gate, entities } of queries.gates.each()) {
        for (let i = 0; i < count; i++) {
          results.push(queries.gates.setRaw(entities[i]!, "slow", 7), gate.setRaw(i, { _tag: "locked", key: 1 }))
          const match = queries.gates.get(entities[i]!)
          if (match.ok) results.push(queries.gates.updateRaw(match.value, "slow", () => 8))
        }
      }
      results.push(resources.best.setRaw(7), resources.best.updateRaw(() => 8))
    })
    expect(runtime.tick(Later.Schedule(Raw)).ok).toBe(true)
    expect(runtime.tick(Later.Schedule(Later.System("Async/Idle", {}, () => {}))).ok).toBe(true)
    return { runtime, results }
  }

  it("is watched for a query's setRaw and updateRaw, an entity state slot's setRaw, and a resource's setRaw and updateRaw", () => {
    const { runtime, results } = run(true)
    if (!("debug" in runtime) || runtime.debug === undefined) throw new Error("a debug runtime has a handle")
    expect(results.length).toBe(8)
    const lints = runtime.debug.describe().lints.filter((lint) => lint.code === "schema-failure-unread").map((lint) => lint.message)
    expect(lints).toEqual([
      expect.stringMatching(/^Async\/Raw passed setRaw or updateRaw a value that the schema of Async\/Slow rejects \(4 times\).*; the first issue of one of them: Asynchronous validation is not supported/),
      expect.stringMatching(/^Async\/Raw passed setRaw or updateRaw a value that the schema of Async\/Gate rejects \(2 times\).*; the first issue of one of them: Asynchronous validation is not supported/),
      expect.stringMatching(/^Async\/Raw passed setRaw or updateRaw a value that the schema of Async\/Best rejects \(2 times\).*; the first issue of one of them: Asynchronous validation is not supported/)
    ])
    // Each of the eight is a watched failure: reading them empties the list.
    for (const result of results) expect((result as Failed).ok).toBe(false)
    expect(runtime.debug.describe().lints.filter((lint) => lint.code === "schema-failure-unread")).toEqual([])
  })

  it("is the failure a release runtime returns", () => {
    expect(run(true).results).toStrictEqual(run(false).results)
  })
})
