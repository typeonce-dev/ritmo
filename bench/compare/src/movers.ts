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

const add = (value: number, delta: number) => value + delta
const ritmo = (objects: boolean, mode: string) => {
  const P = Descriptor.TransientComponent<Vec>()("Move/P")
  const V = Descriptor.TransientComponent<Vec>()("Move/V")
  const X = Descriptor.TransientComponent<number>()("Move/X")
  const Y = Descriptor.TransientComponent<number>()("Move/Y")
  const U = Descriptor.TransientComponent<number>()("Move/U")
  const W = Descriptor.TransientComponent<number>()("Move/W")
  const Game = Schema.bind(Schema.fragment({ components: { P, V, X, Y, U, W } }), Schema.defineRoot("Move"))
  const runtime = Game.Runtime.make({ services: Game.Runtime.services() }).value
  const Spawn = Game.System("Move/Spawn", {
    commands: Game.System.commands(Game.System.spawns(P, V, X, Y, U, W))
  }, ({ commands }) => {
    for (let id = 1; id <= n; id++) {
      const p = position(id)
      const v = velocity(id)
      if (objects) commands.spawn(Game.Command.spawn([P, p], [V, v]))
      else commands.spawn(Game.Command.spawn([X, p.x], [Y, p.y], [U, v.x], [W, v.y]))
    }
  })
  assert(runtime.tick(Game.Schedule(Spawn, Game.Schedule.applyDeferred())).ok)
  const ObjectMove = Game.System("Move/Object", {
    queries: { q: Game.Query({ selection: { p: Game.Query.write(P), v: Game.Query.read(V) } }) }
  }, ({ queries: { q } }) => {
    if (mode === "ritmo-transform-object") return q.transform("p", "v", (p, v) => ({ x: p.x + v.x, y: p.y + v.y }))
    const { p, v } = q.data
    for (const e of q.each()) {
      const a = p.get(e)
      const b = v.get(e)
      p.set(e, { x: a.x + b.x, y: a.y + b.y })
    }
  })
  const NumericMove = Game.System("Move/Number", {
    queries: { q: Game.Query({ selection: {
      x: Game.Query.write(X), y: Game.Query.write(Y), u: Game.Query.read(U), w: Game.Query.read(W)
    } }) }
  }, ({ queries: { q } }) => {
    if (mode === "ritmo-scaled-number") {
      q.transform("x", "u", { addScaledBy: 1 })
      q.transform("y", "w", { addScaledBy: 1 })
      return
    }
    if (mode === "ritmo-inline-number") {
      q.transform("x", "u", (x, u) => x + u)
      q.transform("y", "w", (y, w) => y + w)
      return
    }
    if (mode === "ritmo-transform-number") {
      q.transform("x", "u", add)
      q.transform("y", "w", add)
      return
    }
    const { x, y, u, w } = q.data
    for (const e of q.each()) {
      x.set(e, x.get(e) + u.get(e))
      y.set(e, y.get(e) + w.get(e))
    }
  })
  const schedule = objects ? Game.Schedule(ObjectMove) : Game.Schedule(NumericMove)
  let steps = 0
  const Inspect = Game.Inspector("Move/Inspect", {
    queries: {
      vectors: Game.Query({ selection: { p: Game.Query.read(P) } }),
      numbers: Game.Query({ selection: { x: Game.Query.read(X), y: Game.Query.read(Y) } })
    }
  }, ({ queries: { vectors, numbers } }) => {
    let seen = 0
    for (const e of vectors.each()) {
      assert.equal(e.id, ++seen)
      const p = vectors.data.p.get(e)
      check(e.id, p.x, p.y, steps)
    }
    for (const e of numbers.each()) {
      assert.equal(e.id, ++seen)
      check(e.id, numbers.data.x.get(e), numbers.data.y.get(e), steps)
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
assert(["ritmo-inline-number", "ritmo-scaled-number", "ritmo-transform-number", "ritmo-transform-object", "ritmo-object", "ritmo-number", "bitecs-object", "bitecs-number", "koota-object", "koota-number", "miniplex-object", "miniplex-number", "direct"].includes(mode))
const start = performance.now()
const objects = mode.endsWith("-object")
const adapter = mode.startsWith("ritmo") ? ritmo(objects, mode)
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
