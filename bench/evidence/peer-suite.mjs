import assert from "node:assert/strict"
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
    max: s[s.length - 1]
  }
}

// Deterministic checksum after `steps` iterations of x += vx, y += vy on n entities:
// initial: x = i % 1024, y = (i * 3) % 1024, vx = 1 + (i % 7), vy = -1 - (i % 5)
const expectedChecksum = (n, steps) => {
  let sum = 0
  for (let i = 0; i < n; i++) {
    const x = (i & 1023) + (1 + (i % 7)) * steps
    const y = ((i * 3) & 1023) + (-1 - (i % 5)) * steps
    sum += x + y
  }
  return sum
}

const runWorker = async (mode, arg1, arg2) => {
  if (mode === "move100k") {
    const lib = arg1
    const n = Number(arg2)
    const warm = 30
    const frames = 80
    const totalSteps = warm + frames
    const tSetup0 = performance.now()
    let stepFn
    let checksumFn

    if (lib === "ritmo-scalar" || lib === "ritmo-struct") {
      const { Descriptor, Schema } = await import(`${REPO}/packages/core/dist/index.js`)
      const Root = Schema.defineRoot("Bench")
      if (lib === "ritmo-scalar") {
        const X = Descriptor.TransientComponent(0)("Bench/X_1")
        const Y = Descriptor.TransientComponent(0)("Bench/Y_2")
        const VX = Descriptor.TransientComponent(0)("Bench/VX_3")
        const VY = Descriptor.TransientComponent(0)("Bench/VY_4")
        const Game = Schema.bind(Schema.fragment({ components: { X, Y, VX, VY } }), Root)
        const q = Game.Query({ selection: { x: Game.Query.write(X), y: Game.Query.write(Y), vx: Game.Query.read(VX), vy: Game.Query.read(VY) } })
        const Move = Game.System("Bench/Move_18", { queries: { q } }, ({ queries: { q: m } }) => {
          for (const { count, x, y, vx, vy } of m.each()) {
            for (let i = 0; i < count; i++) {
              x[i] += vx[i]
              y[i] += vy[i]
            }
          }
        })
        const Check = Game.Inspector("Check", { queries: { q: Game.Query({ selection: { x: Game.Query.read(X), y: Game.Query.read(Y) } }) } }, ({ queries }) => {
          let sum = 0
          for (const { count, x, y } of queries.q.each()) {
            for (let i = 0; i < count; i++) sum += x[i] + y[i]
          }
          return sum
        })
        const Seed = Game.System("Bench/Seed_19", { commands: Game.System.commands(Game.System.spawns(X, Y, VX, VY)) }, ({ commands }) => {
          for (let i = 0; i < n; i++) {
            commands.spawn(Game.Command.spawn([X, i & 1023], [Y, (i * 3) & 1023], [VX, 1 + (i % 7)], [VY, -1 - (i % 5)]))
          }
        })
        const rt = Game.Runtime.make({}).value
        void rt.tick(Game.Schedule(Seed, Game.Schedule.applyDeferred()))
        const sched = Game.Schedule(Move)
        stepFn = () => void rt.tick(sched)
        checksumFn = () => rt.inspect(Check)
      } else {
        const Pos = Descriptor.TransientComponent({ x: 0, y: 0 })("Bench/Pos_5")
        const Vel = Descriptor.TransientComponent({ vx: 0, vy: 0 })("Bench/Vel_6")
        const Game = Schema.bind(Schema.fragment({ components: { Pos, Vel } }), Root)
        const q = Game.Query({ selection: { pos: Game.Query.write(Pos), vel: Game.Query.read(Vel) } })
        const Move = Game.System("Bench/Move_20", { queries: { q } }, ({ queries: { q: m } }) => {
          for (const { count, pos, vel } of m.each()) {
            const { x, y } = pos
            const { vx, vy } = vel
            for (let i = 0; i < count; i++) {
              x[i] += vx[i]
              y[i] += vy[i]
            }
          }
        })
        const Check = Game.Inspector("Check", { queries: { q: Game.Query({ selection: { pos: Game.Query.read(Pos) } }) } }, ({ queries }) => {
          let sum = 0
          for (const { count, pos } of queries.q.each()) {
            const { x, y } = pos
            for (let i = 0; i < count; i++) sum += x[i] + y[i]
          }
          return sum
        })
        const Seed = Game.System("Bench/Seed_21", { commands: Game.System.commands(Game.System.spawns(Pos, Vel)) }, ({ commands }) => {
          for (let i = 0; i < n; i++) {
            commands.spawn(Game.Command.spawn([Pos, { x: i & 1023, y: (i * 3) & 1023 }], [Vel, { vx: 1 + (i % 7), vy: -1 - (i % 5) }]))
          }
        })
        const rt = Game.Runtime.make({}).value
        void rt.tick(Game.Schedule(Seed, Game.Schedule.applyDeferred()))
        const sched = Game.Schedule(Move)
        stepFn = () => void rt.tick(sched)
        checksumFn = () => rt.inspect(Check)
      }
    } else if (lib === "bitecs") {
      const { addComponents, addEntity, createWorld, query } = await import(`${REPO}/bench/compare/node_modules/bitecs/dist/core/index.min.mjs`)
      const world = createWorld()
      const Position = { x: new Float64Array(n + 16), y: new Float64Array(n + 16) }
      const Velocity = { vx: new Float64Array(n + 16), vy: new Float64Array(n + 16) }
      for (let i = 0; i < n; i++) {
        const eid = addEntity(world)
        addComponents(world, eid, Position, Velocity)
        Position.x[eid] = i & 1023
        Position.y[eid] = (i * 3) & 1023
        Velocity.vx[eid] = 1 + (i % 7)
        Velocity.vy[eid] = -1 - (i % 5)
      }
      stepFn = () => {
        const ents = query(world, [Position, Velocity])
        const { x, y } = Position
        const { vx, vy } = Velocity
        for (let i = 0; i < ents.length; i++) {
          const e = ents[i]
          x[e] += vx[e]
          y[e] += vy[e]
        }
      }
      checksumFn = () => {
        let sum = 0
        const ents = query(world, [Position, Velocity])
        for (let i = 0; i < ents.length; i++) {
          const e = ents[i]
          sum += Position.x[e] + Position.y[e]
        }
        return sum
      }
    } else if (lib === "wolf-ecs") {
      const { ECS, types } = await import(`${REPO}/.bench/peers/node_modules/wolf-ecs/wolf-ecs.js`)
      const ecs = new ECS(n + 16)
      const Pos = ecs.defineComponent({ x: types.f64, y: types.f64 })
      const Vel = ecs.defineComponent({ vx: types.f64, vy: types.f64 })
      const q = ecs.createQuery(Pos, Vel)
      for (let i = 0; i < n; i++) {
        const id = ecs.createEntity()
        ecs.addComponent(id, Pos)
        ecs.addComponent(id, Vel)
        Pos.x[id] = i & 1023
        Pos.y[id] = (i * 3) & 1023
        Vel.vx[id] = 1 + (i % 7)
        Vel.vy[id] = -1 - (i % 5)
      }
      stepFn = () => {
        const archs = q.archetypes
        const { x, y } = Pos
        const { vx, vy } = Vel
        for (let a = 0; a < archs.length; a++) {
          const ents = archs[a].entities
          for (let i = 0; i < ents.length; i++) {
            const e = ents[i]
            x[e] += vx[e]
            y[e] += vy[e]
          }
        }
      }
      checksumFn = () => {
        let sum = 0
        for (const arch of q.archetypes) {
          for (const e of arch.entities) sum += Pos.x[e] + Pos.y[e]
        }
        return sum
      }
    } else if (lib === "piecs") {
      const { World, createEntitySystem } = await import(`${REPO}/.bench/peers/node_modules/piecs/dist/index.mjs`)
      const world = new World()
      const Pos = { id: world.createComponentId(), x: new Float64Array(n + 16), y: new Float64Array(n + 16) }
      const Vel = { id: world.createComponentId(), vx: new Float64Array(n + 16), vy: new Float64Array(n + 16) }
      const sys = createEntitySystem(
        (entities) => {
          const { x, y } = Pos
          const { vx, vy } = Vel
          for (let i = 0; i < entities.length; i++) {
            const e = entities[i]
            x[e] += vx[e]
            y[e] += vy[e]
          }
        },
        (q) => q.every(Pos, Vel)
      )
      world.registerSystem(sys).initialize()
      const prefab = world.prefabricate([Pos, Vel])
      for (let i = 0; i < n; i++) {
        const e = world.createEntity(prefab)
        Pos.x[e] = i & 1023
        Pos.y[e] = (i * 3) & 1023
        Vel.vx[e] = 1 + (i % 7)
        Vel.vy[e] = -1 - (i % 5)
      }
      stepFn = () => world.update()
      checksumFn = () => {
        let sum = 0
        for (let i = 0; i < n; i++) sum += Pos.x[i] + Pos.y[i]
        return sum
      }
    } else if (lib === "koota") {
      const { createWorld, trait } = await import(`${REPO}/bench/compare/node_modules/koota/dist/index.js`)
      const world = createWorld()
      const Position = trait({ x: 0, y: 0 })
      const Velocity = trait({ vx: 0, vy: 0 })
      for (let i = 0; i < n; i++) {
        world.spawn(Position({ x: i & 1023, y: (i * 3) & 1023 }), Velocity({ vx: 1 + (i % 7), vy: -1 - (i % 5) }))
      }
      stepFn = () => {
        world.query(Position, Velocity).updateEach(([p, v]) => {
          p.x += v.vx
          p.y += v.vy
        })
      }
      checksumFn = () => {
        let sum = 0
        world.query(Position).readEach(([p]) => { sum += p.x + p.y })
        return sum
      }
    } else if (lib === "miniplex") {
      const { World } = await import(`${REPO}/bench/compare/node_modules/miniplex/dist/miniplex.esm.js`)
      const world = new World()
      for (let i = 0; i < n; i++) {
        world.add({ x: i & 1023, y: (i * 3) & 1023, vx: 1 + (i % 7), vy: -1 - (i % 5) })
      }
      const movers = world.with("x", "y", "vx", "vy")
      stepFn = () => {
        for (const e of movers) {
          e.x += e.vx
          e.y += e.vy
        }
      }
      checksumFn = () => {
        let sum = 0
        for (const e of movers) sum += e.x + e.y
        return sum
      }
    } else if (lib === "becsy") {
      const { System, Type, World } = await import(`${REPO}/.bench/peers/node_modules/@lastolivegames/becsy/lib/index.js`)
      class Pos {}
      Pos.schema = { x: Type.float64, y: Type.float64 }
      class Vel {}
      Vel.schema = { vx: Type.float64, vy: Type.float64 }
      let lastSum = 0
      let doCheck = false
      class MoveAndCheck extends System {
        constructor() {
          super()
          this.movers = this.query((q) => q.current.with(Pos).write.and.with(Vel))
        }
        execute() {
          if (doCheck) {
            let sum = 0
            for (const e of this.movers.current) {
              const p = e.read(Pos)
              sum += p.x + p.y
            }
            lastSum = sum
            return
          }
          for (const e of this.movers.current) {
            const p = e.write(Pos)
            const v = e.read(Vel)
            p.x += v.vx
            p.y += v.vy
          }
        }
      }
      const world = await World.create({ maxEntities: n + 16, defs: [Pos, Vel, MoveAndCheck] })
      world.build((sys) => {
        for (let i = 0; i < n; i++) {
          sys.createEntity(Pos, { x: i & 1023, y: (i * 3) & 1023 }, Vel, { vx: 1 + (i % 7), vy: -1 - (i % 5) })
        }
      })
      stepFn = () => { doCheck = false; return world.execute() }
      checksumFn = async () => { doCheck = true; await world.execute(); return lastSum }
    } else if (lib === "direct-soa-bare") {
      const x = new Float64Array(n), y = new Float64Array(n), vx = new Float64Array(n), vy = new Float64Array(n)
      for (let i = 0; i < n; i++) { x[i] = i & 1023; y[i] = (i * 3) & 1023; vx[i] = 1 + (i % 7); vy[i] = -1 - (i % 5) }
      stepFn = () => { for (let i = 0; i < n; i++) { x[i] += vx[i]; y[i] += vy[i] } }
      checksumFn = () => { let s = 0; for (let i = 0; i < n; i++) s += x[i] + y[i]; return s }
    } else if (lib === "direct-soa-undo") {
      const x = new Float64Array(n), y = new Float64Array(n), vx = new Float64Array(n), vy = new Float64Array(n)
      const bx = new Float64Array(n), by = new Float64Array(n)
      for (let i = 0; i < n; i++) { x[i] = i & 1023; y[i] = (i * 3) & 1023; vx[i] = 1 + (i % 7); vy[i] = -1 - (i % 5) }
      stepFn = () => { bx.set(x); by.set(y); for (let i = 0; i < n; i++) { x[i] += vx[i]; y[i] += vy[i] } }
      checksumFn = () => { let s = 0; for (let i = 0; i < n; i++) s += x[i] + y[i]; return s }
    } else if (lib === "direct-aoo") {
      const arr = new Array(n)
      for (let i = 0; i < n; i++) arr[i] = { x: i & 1023, y: (i * 3) & 1023, vx: 1 + (i % 7), vy: -1 - (i % 5) }
      stepFn = () => { for (let i = 0; i < n; i++) { const e = arr[i]; e.x += e.vx; e.y += e.vy } }
      checksumFn = () => { let s = 0; for (let i = 0; i < n; i++) s += arr[i].x + arr[i].y; return s }
    } else {
      throw new Error(`unknown lib ${lib}`)
    }

    const setupMs = performance.now() - tSetup0
    for (let w = 0; w < warm; w++) await stepFn()
    const samples = []
    for (let f = 0; f < frames; f++) {
      const t0 = performance.now()
      await stepFn()
      samples.push(performance.now() - t0)
    }
    const got = await checksumFn()
    const exp = expectedChecksum(n, totalSteps)
    assert.equal(got, exp, `${lib} checksum mismatch: ${got} !== ${exp}`)
    const mem = process.memoryUsage()
    console.log(JSON.stringify({ lib, n, setupMs, ...summarize(samples), heapMiB: mem.heapUsed / 1048576, rssMiB: mem.rss / 1048576 }))
    return
  }

  if (mode === "regorder") {
    const order = arg1 // "A" or "B"
    const { Descriptor, Schema } = await import(`${REPO}/packages/core/dist/index.js`)
    const X = Descriptor.TransientComponent(0)("Bench/X_7")
    const Y = Descriptor.TransientComponent(0)("Bench/Y_8")
    const U = Descriptor.TransientComponent(0)("Bench/U_9")
    const W = Descriptor.TransientComponent(0)("Bench/W_10")
    const Spare = Descriptor.TransientComponent(0)("Bench/Spare_11")
    const P = Descriptor.TransientComponent(0)("Bench/P_12")
    const V = Descriptor.TransientComponent(0)("Bench/V_13")
    const Root = Schema.defineRoot("RegOrder")
    const components = order === "A"
      ? { X, Y, U, W, Spare, P, V }
      : { X, U, W, Spare, Y, P, V }
    const Game = Schema.bind(Schema.fragment({ components }), Root)
    const n = 100_000
    const q = Game.Query({ selection: { x: Game.Query.write(X), y: Game.Query.write(Y), u: Game.Query.read(U), w: Game.Query.read(W) } })
    const Move = Game.System("Bench/Move_22", { queries: { q } }, ({ queries: { q: m } }) => {
      for (const { count, x, y, u, w } of m.each()) {
        for (let i = 0; i < count; i++) { x[i] += u[i]; y[i] += w[i] }
      }
    })
    const Seed = Game.System("Bench/Seed_23", { commands: Game.System.commands(Game.System.spawns(X, Y, U, W)) }, ({ commands }) => {
      for (let i = 0; i < n; i++) commands.spawn(Game.Command.spawn([X, i & 1023], [Y, (i * 3) & 1023], [U, 1 + (i % 7)], [W, -1 - (i % 5)]))
    })
    const rt = Game.Runtime.make({}).value
    void rt.tick(Game.Schedule(Seed, Game.Schedule.applyDeferred()))
    const sched = Game.Schedule(Move)
    for (let w = 0; w < 30; w++) void rt.tick(sched)
    const samples = []
    for (let f = 0; f < 80; f++) {
      const t0 = performance.now()
      void rt.tick(sched)
      samples.push(performance.now() - t0)
    }
    console.log(JSON.stringify({ order, ...summarize(samples) }))
    return
  }

  if (mode === "objtail") {
    const kind = arg1 // "ritmo-obj" | "ritmo-struct" | "direct-obj"
    const n = 100_000
    const warm = 60
    const frames = 360 // 6 trials * 360 = 2160 steps!
    let stepFn
    if (kind === "ritmo-obj") {
      const { Descriptor, Schema } = await import(`${REPO}/packages/core/dist/index.js`)
      // Boxed object component (non-struct: uses type-only TransientComponent<{x,y}>()!)
      const Pos = Descriptor.TransientComponent()("Bench/Pos_14")
      const Vel = Descriptor.TransientComponent()("Bench/Vel_15")
      const Root = Schema.defineRoot("ObjTail")
      const Game = Schema.bind(Schema.fragment({ components: { Pos, Vel } }), Root)
      const q = Game.Query({ selection: { pos: Game.Query.write(Pos), vel: Game.Query.read(Vel) } })
      const Move = Game.System("Bench/Move_24", { queries: { q } }, ({ queries: { q: m } }) => {
        for (const { count, pos, vel } of m.each()) {
          for (let i = 0; i < count; i++) {
            const p = pos[i], v = vel[i]
            pos[i] = { x: p.x + v.vx, y: p.y + v.vy }
          }
        }
      })
      const Seed = Game.System("Bench/Seed_25", { commands: Game.System.commands(Game.System.spawns(Pos, Vel)) }, ({ commands }) => {
        for (let i = 0; i < n; i++) commands.spawn(Game.Command.spawn([Pos, { x: i & 1023, y: (i * 3) & 1023 }], [Vel, { vx: 1, vy: -1 }]))
      })
      const rt = Game.Runtime.make({}).value
      void rt.tick(Game.Schedule(Seed, Game.Schedule.applyDeferred()))
      const sched = Game.Schedule(Move)
      stepFn = () => void rt.tick(sched)
    } else if (kind === "ritmo-struct") {
      const { Descriptor, Schema } = await import(`${REPO}/packages/core/dist/index.js`)
      const Pos = Descriptor.TransientComponent({ x: 0, y: 0 })("Bench/Pos_16")
      const Vel = Descriptor.TransientComponent({ vx: 0, vy: 0 })("Bench/Vel_17")
      const Root = Schema.defineRoot("ObjTailStruct")
      const Game = Schema.bind(Schema.fragment({ components: { Pos, Vel } }), Root)
      const q = Game.Query({ selection: { pos: Game.Query.write(Pos), vel: Game.Query.read(Vel) } })
      const Move = Game.System("Bench/Move_26", { queries: { q } }, ({ queries: { q: m } }) => {
        for (const { count, pos, vel } of m.each()) {
          const { x, y } = pos
          const { vx, vy } = vel
          for (let i = 0; i < count; i++) { x[i] += vx[i]; y[i] += vy[i] }
        }
      })
      const Seed = Game.System("Bench/Seed_27", { commands: Game.System.commands(Game.System.spawns(Pos, Vel)) }, ({ commands }) => {
        for (let i = 0; i < n; i++) commands.spawn(Game.Command.spawn([Pos, { x: i & 1023, y: (i * 3) & 1023 }], [Vel, { vx: 1, vy: -1 }]))
      })
      const rt = Game.Runtime.make({}).value
      void rt.tick(Game.Schedule(Seed, Game.Schedule.applyDeferred()))
      const sched = Game.Schedule(Move)
      stepFn = () => void rt.tick(sched)
    } else {
      const pos = new Array(n), vel = new Array(n)
      for (let i = 0; i < n; i++) { pos[i] = { x: i & 1023, y: (i * 3) & 1023 }; vel[i] = { vx: 1, vy: -1 } }
      stepFn = () => {
        for (let i = 0; i < n; i++) {
          const p = pos[i], v = vel[i]
          pos[i] = { x: p.x + v.vx, y: p.y + v.vy }
        }
      }
    }
    for (let w = 0; w < warm; w++) stepFn()
    const samples = []
    for (let f = 0; f < frames; f++) {
      const t0 = performance.now()
      stepFn()
      samples.push(performance.now() - t0)
    }
    const missed120 = samples.filter((ms) => ms > 1000 / 120).length
    const missed60 = samples.filter((ms) => ms > 1000 / 60).length
    const mem = process.memoryUsage()
    console.log(JSON.stringify({ kind, frames, ...summarize(samples), missed120, missed60, heapMiB: mem.heapUsed / 1048576, rssMiB: mem.rss / 1048576 }))
    return
  }
}

const [, , mode, arg1, arg2] = process.argv
if (mode === "worker") {
  await runWorker(arg1, arg2, process.argv[5])
} else {
  const runChild = (m, a1, a2 = "") => {
    const out = execFileSync(process.execPath, ["--max-old-space-size=4096", SELF, "worker", m, a1, String(a2)], { encoding: "utf8" }).trim()
    return JSON.parse(out.split("\n").at(-1))
  }

  console.log("=== 1. 100k MOVERS: ALL 7 ECS LIBRARIES + 3 DIRECT CONTROLS (6 paired trials, fresh processes) ===")
  const libs = ["ritmo-scalar", "ritmo-struct", "bitecs", "wolf-ecs", "piecs", "koota", "miniplex", "becsy", "direct-soa-bare", "direct-soa-undo", "direct-aoo"]
  const byLib = Object.fromEntries(libs.map((l) => [l, []]))
  for (let t = 0; t < 6; t++) {
    const order = t % 2 === 0 ? libs : [...libs].reverse()
    for (const lib of order) {
      byLib[lib].push(runChild("move100k", lib, 100_000))
    }
  }
  const medOf = (xs) => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor((s.length - 1) * 0.5)] }
  const rows = libs.map((lib) => {
    const rs = byLib[lib]
    return {
      lib,
      med: medOf(rs.map((r) => r.med)),
      p95: medOf(rs.map((r) => r.p95)),
      max: Math.max(...rs.map((r) => r.max)),
      setup: medOf(rs.map((r) => r.setupMs)),
      heap: medOf(rs.map((r) => r.heapMiB)),
      rss: Math.max(...rs.map((r) => r.rssMiB))
    }
  })
  const fastestPeer = Math.min(...rows.filter((r) => !r.lib.startsWith("ritmo") && !r.lib.startsWith("direct")).map((r) => r.med))
  const bareDirect = rows.find((r) => r.lib === "direct-soa-bare").med
  console.log("library           | med ms | p95 ms | max ms | setup ms | vs peer | vs bare | heap MiB | rss MiB")
  for (const r of rows) {
    console.log(
      `${r.lib.padEnd(17)} | ${r.med.toFixed(3).padStart(6)} | ${r.p95.toFixed(3).padStart(6)} | ${r.max.toFixed(3).padStart(6)} | ${r.setup.toFixed(1).padStart(8)} | ${(r.med / fastestPeer).toFixed(2).padStart(6)}x | ${(r.med / bareDirect).toFixed(2).padStart(6)}x | ${r.heap.toFixed(1).padStart(8)} | ${r.rss.toFixed(1).padStart(7)}`
    )
  }

  console.log("\n=== 2. SECTION 7B: COMPONENT REGISTRATION ORDER INVARIANCE (6 paired trials, 100k movers) ===")
  const regA = [], regB = []
  for (let t = 0; t < 6; t++) {
    if (t % 2 === 0) { regA.push(runChild("regorder", "A")); regB.push(runChild("regorder", "B")) }
    else { regB.push(runChild("regorder", "B")); regA.push(runChild("regorder", "A")) }
  }
  const ratios = regA.map((a, i) => regB[i].med / a.med)
  console.log(`Order A ({X,Y,U,W,Spare,P,V}): med=${medOf(regA.map((r) => r.med)).toFixed(3)}ms  p95=${medOf(regA.map((r) => r.p95)).toFixed(3)}ms`)
  console.log(`Order B ({X,U,W,Spare,Y,P,V}): med=${medOf(regB.map((r) => r.med)).toFixed(3)}ms  p95=${medOf(regB.map((r) => r.p95)).toFixed(3)}ms`)
  console.log(`Paired B/A ratio: median=${medOf(ratios).toFixed(3)}x (range ${Math.min(...ratios).toFixed(3)}x .. ${Math.max(...ratios).toFixed(3)}x)`)

  console.log("\n=== 3. SECTION 7C: OBJECT REPLACEMENT TAIL LATENCY (6 trials x 360 = 2,160 steps, 100k entities) ===")
  for (const kind of ["ritmo-struct", "ritmo-obj", "direct-obj"]) {
    const rs = []
    for (let t = 0; t < 6; t++) rs.push(runChild("objtail", kind))
    const m120 = rs.reduce((s, r) => s + r.missed120, 0)
    const m60 = rs.reduce((s, r) => s + r.missed60, 0)
    console.log(
      `${kind.padEnd(13)} | med=${medOf(rs.map((r) => r.med)).toFixed(3)}ms | p95=${medOf(rs.map((r) => r.p95)).toFixed(3)}ms | p99=${medOf(rs.map((r) => r.p99)).toFixed(3)}ms | worst=${Math.max(...rs.map((r) => r.max)).toFixed(3)}ms | >120Hz: ${m120}/2160 | >60Hz: ${m60}/2160 | rss=${Math.max(...rs.map((r) => r.rssMiB)).toFixed(0)}MiB`
    )
  }
}
