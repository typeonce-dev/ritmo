import { execFileSync } from "node:child_process"
import { performance } from "node:perf_hooks"
import { fileURLToPath } from "node:url"

const REPO = new URL("../..", import.meta.url).pathname.replace(/\/$/, "")
const SELF = fileURLToPath(import.meta.url)

const quantile = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p))]
const summarize = (samples) => {
  const s = [...samples].sort((a, b) => a - b)
  return {
    med: quantile(s, 0.5),
    p95: quantile(s, 0.95),
    p99: quantile(s, 0.99),
    max: s[s.length - 1],
    m240: samples.filter((ms) => ms > 1000 / 240).length,
    m144: samples.filter((ms) => ms > 1000 / 144).length,
    m120: samples.filter((ms) => ms > 1000 / 120).length,
    m60: samples.filter((ms) => ms > 1000 / 60).length
  }
}

const runWorker = async (kind, nArg) => {
  const n = Number(nArg)
  const { Descriptor, Schema } = await import(`${REPO}/packages/core/dist/index.js`)
  const Root = Schema.defineRoot("Scale")
  const t0 = performance.now()
  let stepFn
  const warm = n >= 2_000_000 ? 15 : 30
  const frames = n >= 3_000_000 ? 40 : 120

  if (kind === "numeric") {
    const X = Descriptor.TransientComponent(0)("Bench/X_1")
    const Y = Descriptor.TransientComponent(0)("Bench/Y_2")
    const VX = Descriptor.TransientComponent(0)("Bench/VX_3")
    const VY = Descriptor.TransientComponent(0)("Bench/VY_4")
    const Game = Schema.bind(Schema.fragment({ components: { X, Y, VX, VY } }), Root)
    const q = Game.Query({ selection: { x: Game.Query.write(X), y: Game.Query.write(Y), vx: Game.Query.read(VX), vy: Game.Query.read(VY) } })
    const Move = Game.System("Bench/Move_13", { queries: { q } }, ({ queries: { q: m } }) => {
      for (const { count, x, y, vx, vy } of m.each()) {
        for (let i = 0; i < count; i++) { x[i] += vx[i]; y[i] += vy[i] }
      }
    })
    let seeded = 0
    const Seed = Game.System("Bench/Seed_14", { commands: Game.System.commands(Game.System.spawns(X, Y, VX, VY)) }, ({ commands }) => {
      const end = Math.min(n, seeded + 50_000)
      for (let i = seeded; i < end; i++) commands.spawn(Game.Command.spawn([X, i & 1023], [Y, (i * 3) & 1023], [VX, 1], [VY, -1]))
      seeded = end
    })
    const rt = Game.Runtime.make({}).value
    const seedSched = Game.Schedule(Seed, Game.Schedule.applyDeferred())
    while (seeded < n) void rt.tick(seedSched)
    const sched = Game.Schedule(Move)
    stepFn = () => void rt.tick(sched)
  } else if (kind === "struct") {
    const Pos = Descriptor.TransientComponent({ x: 0, y: 0 })("Bench/Pos_5")
    const Vel = Descriptor.TransientComponent({ vx: 0, vy: 0 })("Bench/Vel_6")
    const Game = Schema.bind(Schema.fragment({ components: { Pos, Vel } }), Root)
    const q = Game.Query({ selection: { pos: Game.Query.write(Pos), vel: Game.Query.read(Vel) } })
    const Move = Game.System("Bench/Move_15", { queries: { q } }, ({ queries: { q: m } }) => {
      for (const { count, pos, vel } of m.each()) {
        const { x, y } = pos
        const { vx, vy } = vel
        for (let i = 0; i < count; i++) { x[i] += vx[i]; y[i] += vy[i] }
      }
    })
    let seeded = 0
    const Seed = Game.System("Bench/Seed_16", { commands: Game.System.commands(Game.System.spawns(Pos, Vel)) }, ({ commands }) => {
      const end = Math.min(n, seeded + 50_000)
      for (let i = seeded; i < end; i++) commands.spawn(Game.Command.spawn([Pos, { x: i & 1023, y: (i * 3) & 1023 }], [Vel, { vx: 1, vy: -1 }]))
      seeded = end
    })
    const rt = Game.Runtime.make({}).value
    const seedSched = Game.Schedule(Seed, Game.Schedule.applyDeferred())
    while (seeded < n) void rt.tick(seedSched)
    const sched = Game.Schedule(Move)
    stepFn = () => void rt.tick(sched)
  } else if (kind === "object") {
    const Pos = Descriptor.TransientComponent()("Bench/Pos_7")
    const Vel = Descriptor.TransientComponent()("Bench/Vel_8")
    const Game = Schema.bind(Schema.fragment({ components: { Pos, Vel } }), Root)
    const q = Game.Query({ selection: { pos: Game.Query.write(Pos), vel: Game.Query.read(Vel) } })
    const Move = Game.System("Bench/Move_17", { queries: { q } }, ({ queries: { q: m } }) => {
      for (const { count, pos, vel } of m.each()) {
        for (let i = 0; i < count; i++) {
          const p = pos[i], v = vel[i]
          pos[i] = { x: p.x + v.vx, y: p.y + v.vy }
        }
      }
    })
    let seeded = 0
    const Seed = Game.System("Bench/Seed_18", { commands: Game.System.commands(Game.System.spawns(Pos, Vel)) }, ({ commands }) => {
      const end = Math.min(n, seeded + 50_000)
      for (let i = seeded; i < end; i++) commands.spawn(Game.Command.spawn([Pos, { x: i & 1023, y: (i * 3) & 1023 }], [Vel, { vx: 1, vy: -1 }]))
      seeded = end
    })
    const rt = Game.Runtime.make({}).value
    const seedSched = Game.Schedule(Seed, Game.Schedule.applyDeferred())
    while (seeded < n) void rt.tick(seedSched)
    const sched = Game.Schedule(Move)
    stepFn = () => void rt.tick(sched)
  } else if (kind === "fragmented") {
    const Pos = Descriptor.TransientComponent({ x: 0, y: 0 })("Bench/Pos_9")
    const Vel = Descriptor.TransientComponent({ vx: 0, vy: 0 })("Bench/Vel_10")
    const tags = Array.from({ length: 26 }, (_, i) => Descriptor.Tag(`T${i}`))
    const comps = { Pos, Vel, ...Object.fromEntries(tags.map((t, i) => [`T${i}`, t])) }
    const Game = Schema.bind(Schema.fragment({ components: comps }), Root)
    const q = Game.Query({ selection: { pos: Game.Query.write(Pos), vel: Game.Query.read(Vel) } })
    const Move = Game.System("Bench/Move_19", { queries: { q } }, ({ queries: { q: m } }) => {
      for (const { count, pos, vel } of m.each()) {
        const { x, y } = pos
        const { vx, vy } = vel
        for (let i = 0; i < count; i++) { x[i] += vx[i]; y[i] += vy[i] }
      }
    })
    let seeded = 0
    const Seed = Game.System("Bench/Seed_20", { commands: Game.System.commands(Game.System.spawns(Pos, Vel, ...tags)) }, ({ commands }) => {
      const end = Math.min(n, seeded + 50_000)
      for (let i = seeded; i < end; i++) {
        commands.spawn(Game.Command.spawn([tags[i % 26], {}], [Pos, { x: i & 1023, y: (i * 3) & 1023 }], [Vel, { vx: 1, vy: -1 }]))
      }
      seeded = end
    })
    const rt = Game.Runtime.make({}).value
    const seedSched = Game.Schedule(Seed, Game.Schedule.applyDeferred())
    while (seeded < n) void rt.tick(seedSched)
    const sched = Game.Schedule(Move)
    stepFn = () => void rt.tick(sched)
  } else if (kind === "mixed") {
    // Numeric movement + 1% churn (spawn+despawn) + 1-tick checkpoint every frame
    const Pos = Descriptor.TransientComponent({ x: 0, y: 0 })("Bench/Pos_11")
    const Vel = Descriptor.TransientComponent({ vx: 0, vy: 0 })("Bench/Vel_12")
    const Game = Schema.bind(Schema.fragment({ components: { Pos, Vel } }), Root)
    const q = Game.Query({ selection: { pos: Game.Query.write(Pos), vel: Game.Query.read(Vel) } })
    let tick = 0
    const Move = Game.System("Bench/Move_21", {
      queries: { q },
      commands: Game.System.commands(Game.System.spawns(Pos, Vel), Game.System.despawns(Pos, Vel))
    }, ({ queries: { q: m }, commands }) => {
      tick++
      let dead = 0
      for (const { count, entities, pos, vel } of m.each()) {
        const { x, y } = pos
        const { vx, vy } = vel
        for (let i = 0; i < count; i++) {
          x[i] = (x[i] + vx[i]) % 1024
          y[i] = (y[i] + vy[i]) % 1024
          if ((entities[i] + tick) % 100 === 0) {
            commands.despawn(entities[i])
            dead++
          }
        }
      }
      for (let i = 0; i < dead; i++) commands.spawn(Game.Command.spawn([Pos, { x: i & 1023, y: 0 }], [Vel, { vx: 1, vy: 1 }]))
    })
    let seeded = 0
    const Seed = Game.System("Bench/Seed_22", { commands: Game.System.commands(Game.System.spawns(Pos, Vel)) }, ({ commands }) => {
      const end = Math.min(n, seeded + 50_000)
      for (let i = seeded; i < end; i++) commands.spawn(Game.Command.spawn([Pos, { x: i & 1023, y: (i * 3) & 1023 }], [Vel, { vx: 1, vy: 1 }]))
      seeded = end
    })
    const rt = Game.Runtime.make({ checkpoints: 1 }).value
    const seedSched = Game.Schedule(Seed, Game.Schedule.applyDeferred())
    while (seeded < n) void rt.tick(seedSched)
    const sched = Game.Schedule(Move, Game.Schedule.applyDeferred())
    stepFn = () => { rt.checkpoint(sched); void rt.tick(sched) }
  } else if (kind === "bitecs-1m") {
    const { addComponents, addEntity, createWorld, query } = await import(`${REPO}/bench/compare/node_modules/bitecs/dist/core/index.min.mjs`)
    const world = createWorld()
    const Pos = { x: new Float64Array(n + 16), y: new Float64Array(n + 16) }
    const Vel = { vx: new Float64Array(n + 16), vy: new Float64Array(n + 16) }
    for (let i = 0; i < n; i++) {
      const e = addEntity(world)
      addComponents(world, e, Pos, Vel)
      Pos.x[e] = i & 1023; Pos.y[e] = (i * 3) & 1023; Vel.vx[e] = 1; Vel.vy[e] = -1
    }
    stepFn = () => {
      const ents = query(world, [Pos, Vel])
      const { x, y } = Pos, { vx, vy } = Vel
      for (let i = 0; i < ents.length; i++) { const e = ents[i]; x[e] += vx[e]; y[e] += vy[e] }
    }
  } else if (kind === "wolf-1m") {
    const { ECS, types } = await import(`${REPO}/.bench/peers/node_modules/wolf-ecs/wolf-ecs.js`)
    const ecs = new ECS(n + 16)
    const Pos = ecs.defineComponent({ x: types.f64, y: types.f64 })
    const Vel = ecs.defineComponent({ vx: types.f64, vy: types.f64 })
    const q = ecs.createQuery(Pos, Vel)
    for (let i = 0; i < n; i++) {
      const id = ecs.createEntity()
      ecs.addComponent(id, Pos); ecs.addComponent(id, Vel)
      Pos.x[id] = i & 1023; Pos.y[id] = (i * 3) & 1023; Vel.vx[id] = 1; Vel.vy[id] = -1
    }
    stepFn = () => {
      const archs = q.archetypes
      const { x, y } = Pos, { vx, vy } = Vel
      for (let a = 0; a < archs.length; a++) {
        const ents = archs[a].entities
        for (let i = 0; i < ents.length; i++) { const e = ents[i]; x[e] += vx[e]; y[e] += vy[e] }
      }
    }
  }

  const seedMs = performance.now() - t0
  for (let w = 0; w < warm; w++) stepFn()
  const samples = []
  for (let f = 0; f < frames; f++) {
    const s0 = performance.now()
    stepFn()
    samples.push(performance.now() - s0)
  }
  const mem = process.memoryUsage()
  console.log(JSON.stringify({ kind, n, frames, seedMs, ...summarize(samples), heapMiB: mem.heapUsed / 1048576, rssMiB: mem.rss / 1048576 }))
}

if (process.argv[2] === "worker") {
  await runWorker(process.argv[3], process.argv[4])
} else {
  const plan = [
    ["numeric", 500_000], ["numeric", 1_000_000], ["numeric", 1_500_000], ["numeric", 2_000_000], ["numeric", 2_250_000], ["numeric", 3_000_000], ["numeric", 5_000_000],
    ["bitecs-1m", 1_000_000], ["wolf-1m", 1_000_000], ["bitecs-1m", 2_000_000], ["wolf-1m", 2_000_000],
    ["struct", 500_000], ["struct", 1_000_000], ["struct", 2_000_000],
    ["object", 10_000], ["object", 50_000], ["object", 100_000], ["object", 250_000],
    ["fragmented", 26_000], ["fragmented", 104_000], ["fragmented", 520_000], ["fragmented", 1_040_000],
    ["mixed", 10_000], ["mixed", 50_000], ["mixed", 100_000], ["mixed", 250_000]
  ]
  console.log("workload     |        n | seed ms |  med ms |  p95 ms |  max ms | 240Hz | 144Hz | 120Hz |  60Hz | heap |  rss")
  for (const [kind, n] of plan) {
    const out = execFileSync(process.execPath, ["--max-old-space-size=4096", SELF, "worker", kind, String(n)], { encoding: "utf8" }).trim()
    const r = JSON.parse(out.split("\n").at(-1))
    const ok = (miss) => miss === 0 ? "PASS" : `${miss}/${r.frames}`
    console.log(
      `${r.kind.padEnd(12)} | ${String(r.n).padStart(8)} | ${r.seedMs.toFixed(0).padStart(7)} | ${r.med.toFixed(3).padStart(7)} | ${r.p95.toFixed(3).padStart(7)} | ${r.max.toFixed(3).padStart(7)} | ${ok(r.m240).padStart(5)} | ${ok(r.m144).padStart(5)} | ${ok(r.m120).padStart(5)} | ${ok(r.m60).padStart(5)} | ${r.heapMiB.toFixed(0).padStart(4)} | ${r.rssMiB.toFixed(0).padStart(4)}`
    )
  }
}
