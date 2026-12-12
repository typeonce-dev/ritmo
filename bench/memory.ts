// node --expose-gc --import tsx bench/memory.ts 1000000 180 ritmo-scaled-number 0
// Independent numeric fixture using movers.ts's positions, velocities and steps.
// Run one fresh process per population, mode and history depth. Forced GC and
// inspections perturb execution. Do not use these runs for timing comparisons.
//
// All memory fields are bytes. arrayBuffers is included in external. RSS and
// peakRssBytes cover the whole process (including loader workers and setup).
// heapUsed and external are main-isolate samples, not exact ownership totals.
// Subtract the empty sample to estimate incremental storage. The difference
// includes runtime and JIT caches. The direct control has no rollback history.
import assert from "node:assert/strict"
import { getHeapSpaceStatistics } from "node:v8"
import { Descriptor, Schema } from "@typeonce/ritmo"

const n = Number(process.argv[2] ?? 100_000)
const frames = Number(process.argv[3] ?? 180)
const mode = process.argv[4] ?? "ritmo-scaled-number"
const history = Number(process.argv[5] ?? 0)
const warmup = 60
assert(Number.isSafeInteger(n) && n > 0)
assert(Number.isSafeInteger(frames) && frames > 0)
assert(Number.isSafeInteger(history) && history >= 0)
assert(["ritmo-number", "ritmo-scaled-number", "ritmo-inline-number", "ritmo-transform-number", "direct"].includes(mode))
assert(mode !== "direct" || history === 0)
const collect = global.gc
assert(collect, "Start Node with --expose-gc")

const sample = () => {
  // A second pass lets V8 update external memory accounting for released stores.
  collect()
  collect()
  return {
    ...process.memoryUsage(),
    peakRssBytes: process.resourceUsage().maxRSS * 1024,
    usedBySpace: Object.fromEntries(getHeapSpaceStatistics().map(s => [s.space_name, s.space_used_size]))
  }
}

const check = (id: number, x: number, y: number, u: number, w: number, steps: number) => {
  assert.equal(u, (1 + id % 11) / 16)
  assert.equal(w, -(1 + id % 13) / 32)
  assert.equal(x, id / 4 + u * steps)
  assert.equal(y, -id / 8 + w * steps)
}

function direct() {
  const x = new Float64Array(n + 1)
  const y = new Float64Array(n + 1)
  const u = new Float64Array(n + 1)
  const w = new Float64Array(n + 1)
  for (let id = 1; id <= n; id++) {
    x[id] = id / 4
    y[id] = -id / 8
    u[id] = (1 + id % 11) / 16
    w[id] = -(1 + id % 13) / 32
  }
  return {
    step() {
      for (let id = 1; id <= n; id++) {
        x[id]! += u[id]!
        y[id]! += w[id]!
      }
    },
    verify(steps: number) {
      for (let id = 1; id <= n; id++) check(id, x[id]!, y[id]!, u[id]!, w[id]!, steps)
    }
  }
}

const add = (value: number, delta: number) => value + delta
function ritmo() {
  const X = Descriptor.TransientComponent<number>()("Memory/X")
  const Y = Descriptor.TransientComponent<number>()("Memory/Y")
  const U = Descriptor.TransientComponent<number>()("Memory/U")
  const W = Descriptor.TransientComponent<number>()("Memory/W")
  const Game = Schema.bind(Schema.fragment({ components: { X, Y, U, W } }), Schema.defineRoot("Memory"))
  const world = Game.Runtime.make({ services: Game.Runtime.services(), checkpoints: Math.max(history, 1) }).value
  const seed = Game.System("Memory/Seed", {
    commands: Game.System.commands(Game.System.spawns(X, Y, U, W))
  }, ({ commands }) => {
    for (let id = 1; id <= n; id++) {
      commands.spawn(Game.Command.spawn(
        [X, id / 4], [Y, -id / 8], [U, (1 + id % 11) / 16], [W, -(1 + id % 13) / 32]
      ))
    }
  })
  assert(world.tick(Game.Schedule(seed, Game.Schedule.applyDeferred())).ok)
  const move = Game.System("Memory/Move", {
    queries: { q: Game.Query({ selection: {
      x: Game.Query.write(X), y: Game.Query.write(Y), u: Game.Query.read(U), w: Game.Query.read(W)
    } }) }
  }, ({ queries: { q } }) => {
    if (mode === "ritmo-scaled-number") {
      q.transform("x", "u", { addScaledBy: 1 })
      q.transform("y", "w", { addScaledBy: 1 })
    } else if (mode === "ritmo-inline-number") {
      q.transform("x", "u", (x, u) => x + u)
      q.transform("y", "w", (y, w) => y + w)
    } else if (mode === "ritmo-transform-number") {
      q.transform("x", "u", add)
      q.transform("y", "w", add)
    } else {
      const { x, y, u, w } = q.data
      for (const e of q.each()) {
        x.set(e, x.get(e) + u.get(e))
        y.set(e, y.get(e) + w.get(e))
      }
    }
  })
  const schedule = Game.Schedule(move)
  let steps = 0
  const inspect = Game.Inspector("Memory/Inspect", {
    queries: { q: Game.Query({ selection: {
      x: Game.Query.read(X), y: Game.Query.read(Y), u: Game.Query.read(U), w: Game.Query.read(W)
    } }) }
  }, ({ queries: { q } }) => {
    let seen = 0
    const { x, y, u, w } = q.data
    for (const e of q.each()) {
      assert.equal(e.id, ++seen)
      check(e.id, x.get(e), y.get(e), u.get(e), w.get(e), steps)
    }
    assert.equal(seen, n)
  })
  return {
    step() {
      if (history) world.checkpoint(schedule)
      assert(world.tick(schedule).ok)
    },
    verify(count: number) {
      steps = count
      world.inspect(inspect)
    }
  }
}

const empty = sample()
const adapter = mode === "direct" ? direct() : ritmo()
// Verify *after* every collection, including the last one, so all four columns
// and the owning world must remain reachable throughout the measurement.
const at = (step: number) => {
  const memory = sample()
  adapter.verify(step)
  return { step, ...memory }
}
const setup = at(0)
adapter.step()
const firstWrite = at(1)
for (let i = 1; i < warmup; i++) adapter.step()
const warmed = at(warmup)
for (let i = 0; i < frames; i++) adapter.step()
const final = at(warmup + frames)
console.log(JSON.stringify({ node: process.version, n, mode, frames, history, empty, setup, firstWrite, warmed, final }))
