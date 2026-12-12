// Use the same file in a frozen base checkout and the candidate.
// Each line is a complete observable boundary, including reader outputs.
import assert from "node:assert/strict"
import { Descriptor, HostClock, Result, Schema } from "@typeonce/ritmo"
import { z } from "zod"

const X = Descriptor.ConstructedComponent(z.number())("Trace/X")
const Hot = Descriptor.ConstructedComponent(z.number())("Trace/Hot")
const Pulse = Descriptor.Event<number>()("Trace/Pulse")
const Game = Schema.bind(Schema.fragment({ components: { X, Hot }, events: { Pulse } }), Schema.defineRoot("Trace"))
const signature = Game.Query({ selection: { x: Game.Query.read(X), hot: Game.Query.optional(Hot) } })
const inspect = Game.Inspector("Trace/Rows", { queries: { all: signature } }, ({ queries }) => queries.all.rows())
const trace = (program: number[], debug: boolean) => {
  const runtime = Game.Runtime.make({
    services: Game.Runtime.services(), checkpoints: 4,
    ...(debug ? { debug: { hostClock: HostClock.test() } } : {})
  }).value
  let bits = 0
  let op = 0
  let observations: unknown[] = []
  const Write = Game.System("Trace/Write", {
    queries: { live: Game.Query({ selection: { x: Game.Query.write(X), hot: Game.Query.optional(Hot) } }) },
    events: { pulse: Game.System.writeEvent(Pulse) },
    commands: Game.System.commands(Game.System.spawns(X), Game.System.despawns(X), Game.System.inserts(Hot), Game.System.removes(Hot))
  }, ({ queries, events, commands }) => {
    events.pulse.emit(bits)
    const { x, hot } = queries.live.data
    const live = queries.live.each()
    const e = live[bits % Math.max(1, live.length)]
    if (e === undefined || op === 0) {
      for (let i = 0; i <= bits % 7; i++) commands.spawn(Game.Command.spawn([X, i + bits / 16]))
    } else if (op === 1) {
      commands.despawn(e)
    } else if (op === 2) {
      if (hot.has(e)) commands.remove(e, Hot)
      else commands.insert(e.id, [Hot, bits])
    } else {
      const before = x.get(e)
      x.set(e, before + 1)
      if (op === 3) x.set(e, before)
      if (op === 4) return Result.failure("cancel" as const)
      if (op === 5) throw new Error("synthetic defect")
      if (op === 6) for (const other of live) x.update(other, (v) => v + 0.5)
    }
  })
  const reader = (name: string) => Game.System(name, {
    queries: {
      edited: Game.Query({
        selection: { x: Game.Query.read(X), hot: Game.Query.optional(Hot) },
        filters: [Game.Query.anyOf(Game.Query.changed(X), Game.Query.added(Hot))]
      })
    },
    events: { pulses: Game.System.readEvent(Pulse) }
  }, ({ queries, events }) => {
    observations.push([name, queries.edited.rows(), events.pulses.all()])
  })
  const fast = reader("Trace/Fast")
  const slow = reader("Trace/Slow")
  const write = Game.Schedule(Game.Schedule(Write), Game.Schedule.applyDeferred())
  const fastRead = Game.Schedule(fast)
  const slowRead = Game.Schedule(slow)
  const together = Game.Schedule(write, fast, slow)
  for (const word of program) {
    bits = word >>> 5
    op = word % 11
    observations = []
    const mark = runtime.checkpoint(together)
    try {
      observations.push(runtime.tick(write))
    } catch (error) {
      if (op !== 5 || !(error instanceof Error) || error.message !== "synthetic defect") throw error
      observations.push(error.message)
    }
    assert(runtime.tick(fastRead).ok)
    if (bits % 3 === 0) assert(runtime.tryTick(slowRead).ok)
    if (op === 8) {
      assert(runtime.rewind(mark).ok)
      assert(runtime.tick(slowRead).ok)
    }
    const saved = runtime.snapshot()
    assert(saved.ok)
    if (op === 9) assert(runtime.restore(JSON.parse(JSON.stringify(saved.value))).ok)
    const checksum = runtime.checksum()
    assert(checksum.ok)
    console.log(JSON.stringify([word, observations, runtime.inspect(inspect), saved.value, checksum]))
  }
}

const program = z.array(z.int().nonnegative()).parse(JSON.parse(process.argv[2]!))
trace(program, process.argv[3] === "debug")
