import assert from "node:assert/strict"
import { Descriptor, Schema } from "@typeonce/ritmo"
import { addComponent, addEntity, createWorld, query } from "bitecs"

const n = Number(process.argv[3] ?? 100000)
const frames = Number(process.argv[4] ?? 180)
const warmup = 60
type Vec = { x: number; y: number }
const position = (id: number): Vec => ({ x: id / 4, y: -id / 8 })
const velocity = (id: number): Vec => ({ x: (1 + id % 11) / 16, y: -(1 + id % 13) / 32 })
const check = (id: number, x: number, y: number, steps: number) => {
  const p = position(id)
  const v = velocity(id)
  assert.equal(x, p.x + steps * v.x)
  assert.equal(y, p.y + steps * v.y)
}

const ritmo = (mode: "ritmo-object" | "ritmo-struct" | "ritmo-number") => {
  const P = Descriptor.TransientComponent<Vec>()("Move/P")
  const V = Descriptor.TransientComponent<Vec>()("Move/V")
  const SP = Descriptor.TransientComponent({ x: 0, y: 0 })("Move/SP")
  const SV = Descriptor.TransientComponent({ x: 0, y: 0 })("Move/SV")
  const X = Descriptor.TransientComponent(0)("Move/X")
  const Y = Descriptor.TransientComponent(0)("Move/Y")
  const U = Descriptor.TransientComponent(0)("Move/U")
  const W = Descriptor.TransientComponent(0)("Move/W")
  const Game = Schema.bind(Schema.fragment({ components: { P, V, SP, SV, X, Y, U, W } }), Schema.defineRoot("Move"))
  const runtime = Game.Runtime.make({ services: Game.Runtime.services() }).value
  const Spawn = Game.System("Move/Spawn", {
    commands: Game.System.commands(Game.System.spawns(P, V, SP, SV, X, Y, U, W))
  }, ({ commands }) => {
    for (let id = 1; id <= n; id++) {
      const p = position(id)
      const v = velocity(id)
      if (mode === "ritmo-object") commands.spawn(Game.Command.spawn([P, p], [V, v]))
      else if (mode === "ritmo-struct") commands.spawn(Game.Command.spawn([SP, p], [SV, v]))
      else commands.spawn(Game.Command.spawn([X, p.x], [Y, p.y], [U, v.x], [W, v.y]))
    }
  })
  assert(runtime.tick(Game.Schedule(Spawn, Game.Schedule.applyDeferred())).ok)
  const ObjectMove = Game.System("Move/Object", {
    queries: { q: Game.Query({ selection: { p: Game.Query.write(P), v: Game.Query.read(V) } }) }
  }, ({ queries: { q } }) => {
    for (const { count, p, v } of q.each()) {
      for (let i = 0; i < count; i++) {
        const a = p[i]!
        const b = v[i]!
        p[i] = { x: a.x + b.x, y: a.y + b.y }
      }
    }
  })
  const StructMove = Game.System("Move/Struct", {
    queries: { q: Game.Query({ selection: { p: Game.Query.write(SP), v: Game.Query.read(SV) } }) }
  }, ({ queries: { q } }) => {
    for (const { count, p, v } of q.each()) {
      const { x: px, y: py } = p
      const { x: vx, y: vy } = v
      for (let i = 0; i < count; i++) {
        px[i]! += vx[i]!
        py[i]! += vy[i]!
      }
    }
  })
  const NumericMove = Game.System("Move/Number", {
    queries: { q: Game.Query({ selection: {
      x: Game.Query.write(X), y: Game.Query.write(Y), u: Game.Query.read(U), w: Game.Query.read(W)
    } }) }
  }, ({ queries: { q } }) => {
    for (const { count, x, y, u, w } of q.each()) {
      for (let i = 0; i < count; i++) {
        x[i]! += u[i]!
        y[i]! += w[i]!
      }
    }
  })
  const schedule = mode === "ritmo-object" ? Game.Schedule(ObjectMove)
    : mode === "ritmo-struct" ? Game.Schedule(StructMove)
    : Game.Schedule(NumericMove)
  let steps = 0
  const Inspect = Game.Inspector("Move/Inspect", {
    queries: {
      vectors: Game.Query({ selection: { p: Game.Query.read(P) } }),
      structs: Game.Query({ selection: { p: Game.Query.read(SP) } }),
      numbers: Game.Query({ selection: { x: Game.Query.read(X), y: Game.Query.read(Y) } })
    }
  }, ({ queries: { vectors, structs, numbers } }) => {
    let seen = 0
    for (const { count, entities, p } of vectors.each()) {
      for (let i = 0; i < count; i++) {
        const id = entities[i]!
        assert.equal(id, ++seen)
        const v = p[i]!
        check(id, v.x, v.y, steps)
      }
    }
    for (const { count, entities, p } of structs.each()) {
      for (let i = 0; i < count; i++) {
        const id = entities[i]!
        assert.equal(id, ++seen)
        check(id, p.x[i]!, p.y[i]!, steps)
      }
    }
    for (const { count, entities, x, y } of numbers.each()) {
      for (let i = 0; i < count; i++) {
        const id = entities[i]!
        assert.equal(id, ++seen)
        check(id, x[i]!, y[i]!, steps)
      }
    }
    assert.equal(seen, n)
  })
  return {
    step() { assert(runtime.tick(schedule).ok) },
    verify(count: number) { steps = count; runtime.inspect(Inspect) }
  }
}

const controls = (mode: string) => {
  const world = createWorld()
  const x = new Float64Array(n + 1)
  const y = new Float64Array(n + 1)
  const u = new Float64Array(n + 1)
  const w = new Float64Array(n + 1)
  const positions: Vec[] = []
  const velocities: Vec[] = []
  const objects = mode === "bitecs-object"
  const components = objects ? [positions, velocities] : [x, y, u, w]
  for (let id = 1; id <= n; id++) {
    if (mode !== "direct") {
      assert.equal(addEntity(world), id)
      for (const component of components) addComponent(world, id, component)
    }
    const p = position(id)
    const v = velocity(id)
    if (objects) {
      positions[id] = p
      velocities[id] = v
    } else {
      x[id] = p.x
      y[id] = p.y
      u[id] = v.x
      w[id] = v.y
    }
  }
  return {
    step() {
      if (mode === "direct") {
        for (let id = 1; id <= n; id++) {
          x[id]! += u[id]!
          y[id]! += w[id]!
        }
        return
      }
      const ids = query(world, components)
      if (objects) {
        for (let i = 0; i < ids.length; i++) {
          const id = ids[i]!
          const p = positions[id]!
          const v = velocities[id]!
          positions[id] = { x: p.x + v.x, y: p.y + v.y }
        }
      } else {
        for (let i = 0; i < ids.length; i++) {
          const id = ids[i]!
          x[id]! += u[id]!
          y[id]! += w[id]!
        }
      }
    },
    verify(count: number) {
      for (let id = 1; id <= n; id++) {
        if (objects) check(id, positions[id]!.x, positions[id]!.y, count)
        else check(id, x[id]!, y[id]!, count)
      }
    }
  }
}

// Keep peer imports out of the other processes. Koota installs methods on
// numbers, which should not affect compilation in any other adapter.
const koota = async (objects: boolean) => {
  const { createWorld, trait } = await import("koota")
  const world = createWorld()
  const ids = new Uint32Array(n + 1)
  if (objects) {
    const P = trait(() => ({ x: 0, y: 0 }))
    const V = trait(() => ({ x: 0, y: 0 }))
    for (let i = 1; i <= n; i++) ids[world.spawn(P(position(i)), V(velocity(i))).id()] = i
    return {
      step() {
        world.query(P, V).useStores(([positions, velocities], entities) => {
          for (const entity of entities) {
            const i = entity.id()
            const a = positions[i]!
            const b = velocities[i]!
            positions[i] = { x: a.x + b.x, y: a.y + b.y }
          }
        })
      },
      verify(count: number) {
        world.query(P, V).useStores(([positions], entities) => {
          assert.equal(entities.length, n)
          const seen = new Set<number>()
          for (const entity of entities) {
            const i = entity.id()
            seen.add(i)
            check(ids[i]!, positions[i]!.x, positions[i]!.y, count)
          }
          assert.equal(seen.size, n)
        })
      }
    }
  }
  const P = trait({ x: 0, y: 0 })
  const V = trait({ x: 0, y: 0 })
  for (let i = 1; i <= n; i++) ids[world.spawn(P(position(i)), V(velocity(i))).id()] = i
  return {
    step() {
      world.query(P, V).useStores(([p, v], entities) => {
        const x = p.x
        const y = p.y
        const u = v.x
        const w = v.y
        for (const entity of entities) {
          const id = entity.id()
          x[id]! += u[id]!
          y[id]! += w[id]!
        }
      })
    },
    verify(count: number) {
      world.query(P, V).useStores(([p], entities) => {
        assert.equal(entities.length, n)
        const seen = new Set<number>()
        for (const entity of entities) {
          const i = entity.id()
          seen.add(i)
          check(ids[i]!, p.x[i]!, p.y[i]!, count)
        }
        assert.equal(seen.size, n)
      })
    }
  }
}

const miniplex = async (objects: boolean) => {
  const { World } = await import("miniplex")
  if (objects) {
    const world = new World<{ id: number; p: Vec; v: Vec }>()
    for (let id = 1; id <= n; id++) world.add({ id, p: position(id), v: velocity(id) })
    const group = world.with("p", "v")
    return {
      step() {
        for (const actor of group) {
          const a = actor.p
          const b = actor.v
          actor.p = { x: a.x + b.x, y: a.y + b.y }
        }
      },
      verify(count: number) {
        const seen = new Set<number>()
        for (const actor of group) {
          seen.add(actor.id)
          check(actor.id, actor.p.x, actor.p.y, count)
        }
        assert.equal(seen.size, n)
      }
    }
  }
  const world = new World<{ id: number; x: number; y: number; u: number; w: number }>()
  for (let id = 1; id <= n; id++) {
    const p = position(id)
    const v = velocity(id)
    world.add({ id, x: p.x, y: p.y, u: v.x, w: v.y })
  }
  const group = world.with("x", "y", "u", "w")
  return {
    step() {
      for (const actor of group) {
        actor.x += actor.u
        actor.y += actor.w
      }
    },
    verify(count: number) {
      const seen = new Set<number>()
      for (const actor of group) {
        seen.add(actor.id)
        check(actor.id, actor.x, actor.y, count)
      }
      assert.equal(seen.size, n)
    }
  }
}

const mode = process.argv[2]!
assert(["ritmo-object", "ritmo-struct", "ritmo-number", "bitecs-object", "bitecs-number", "koota-object", "koota-number", "miniplex-object", "miniplex-number", "direct"].includes(mode))
const start = performance.now()
const objects = mode.endsWith("-object")
const adapter = mode === "ritmo-object" || mode === "ritmo-struct" || mode === "ritmo-number" ? ritmo(mode)
  : mode.startsWith("koota") ? await koota(objects)
  : mode.startsWith("miniplex") ? await miniplex(objects)
  : controls(mode)
const setupMs = performance.now() - start
adapter.verify(0)
for (let i = 0; i < warmup; i++) adapter.step()
adapter.verify(warmup)
const samples = []
for (let i = 0; i < frames; i++) {
  const before = performance.now()
  adapter.step()
  samples.push(performance.now() - before)
}
adapter.verify(frames + warmup)
console.log(JSON.stringify({ mode, n, warmup, setupMs, samples, memory: process.memoryUsage() }))
