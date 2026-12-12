// See evidence/CONTINUATION.md for the isolated, pinned optional dependencies.
import assert from "node:assert/strict"
const [mode, size = "100000"] = process.argv.slice(2)
const [name, layout] = mode.split("-")
const n = Number(size)
assert(Number.isSafeInteger(n) && n > 0)
assert(["object", "number"].includes(layout))
const objects = layout === "object"
const position = id => ({ x: id / 4, y: -id / 8 })
const velocity = id => ({ x: (1 + id % 11) / 16, y: -(1 + id % 13) / 32 })
const check = (id, x, y, steps) => {
  assert(id >= 1 && id <= n)
  const p = position(id)
  const v = velocity(id)
  assert.equal(x, p.x + steps * v.x)
  assert.equal(y, p.y + steps * v.y)
}
const root = new URL("../.bench/peers/node_modules/", import.meta.url)
const stores = (P, V, create) => {
  const ids = new Uint32Array(n + 1)
  for (let id = 1; id <= n; id++) {
    const e = create()
    assert.equal(ids[e], 0)
    ids[e] = id
    const p = position(id)
    const v = velocity(id)
    if (objects) {
      P[e] = p
      V[e] = v
    } else {
      P.x[e] = p.x
      P.y[e] = p.y
      V.x[e] = v.x
      V.y[e] = v.y
    }
  }
  return {
    update: objects ? entities => {
      for (let i = entities.length - 1; i >= 0; i--) {
        const e = entities[i]
        const p = P[e]
        const v = V[e]
        P[e] = { x: p.x + v.x, y: p.y + v.y }
      }
    } : entities => {
      const { x, y } = P
      const { x: u, y: v } = V
      for (let i = entities.length - 1; i >= 0; i--) {
        const e = entities[i]
        x[e] += u[e]
        y[e] += v[e]
      }
    },
    verify(steps) {
      for (let e = 0; e <= n; e++) {
        if (ids[e]) check(ids[e], objects ? P[e].x : P.x[e], objects ? P[e].y : P.y[e], steps)
      }
    }
  }
}
const wolf = async () => {
  const { ECS, types } = await import(new URL("wolf-ecs/wolf-ecs.js", root))
  return () => {
    const world = new ECS(n + 1)
    const component = () => world.defineComponent(objects ? types.any : { x: types.f64, y: types.f64 })
    const P = component()
    const V = component()
    const query = world.createQuery(P, V)
    const { update, verify } = stores(P, V, () => {
      const id = world.createEntity()
      world.addComponent(id, P)
      world.addComponent(id, V)
      return id
    })
    return {
      step() {
        for (let i = 0; i < query.a.length; i++) update(query.a[i].e)
      },
      verify
    }
  }
}
const piecs = async () => {
  const { World, createEntitySystem } = await import(new URL("piecs/dist/index.mjs", root))
  return () => {
    const world = new World()
    const P = world.createComponentId()
    const V = world.createComponentId()
    const archetype = world.prefabricate([P, V])
    const component = () => objects ? [] : { x: new Float64Array(n + 1), y: new Float64Array(n + 1) }
    const { update, verify } = stores(component(), component(), () => world.createEntity(archetype))
    world.registerSystem(createEntitySystem(update, q => q.every(P, V)))
    world.initialize()
    return { step: () => world.update(), verify }
  }
}
const becsy = async () => {
  const { World, System, Type } = await import(new URL("@lastolivegames/becsy/lib/perf.js", root))
  return async () => {
    const schema = () => objects ? { value: Type.object } : { x: Type.float64, y: Type.float64 }
    class P { static schema = schema() }
    class V { static schema = schema() }
    class Move extends System {
      movers = this.query(q => q.current.with(P).write.with(V).read)
      execute() {
        if (objects) {
          for (const e of this.movers.current) {
            const p = e.write(P)
            const v = e.read(V).value
            p.value = { x: p.value.x + v.x, y: p.value.y + v.y }
          }
        } else {
          for (const e of this.movers.current) {
            const p = e.write(P)
            const v = e.read(V)
            p.x += v.x
            p.y += v.y
          }
        }
      }
    }
    const world = await World.create({ defs: [P, V, Move], maxEntities: n + 8, maxShapeChangesPerFrame: 4*n + 32 })
    const entities = []
    world.build(system => {
      for (let id = 1; id <= n; id++) {
        const p = position(id)
        const v = velocity(id)
        entities.push(system.createEntity(P, objects ? { value: p } : p, V, objects ? { value: v } : v).hold())
      }
    })
    return {
      step: () => world.execute(),
      verify(steps) {
        world.build(() => {
          for (let i = 0; i < entities.length; i++) {
            const p = entities[i].read(P)
            check(i + 1, objects ? p.value.x : p.x, objects ? p.value.y : p.y, steps)
          }
        })
      }
    }
  }
}
const create = await ({ wolf, piecs, becsy })[name]()
const start = performance.now()
const adapter = await create()
const setupMs = performance.now() - start
const samples = []
adapter.verify(0)
for (let i = 0; i < 60; i++) await adapter.step()
adapter.verify(60)
for (let i = 0; i < 180; i++) {
  const before = performance.now()
  const pending = adapter.step()
  if (pending !== undefined) await pending
  samples.push(performance.now() - before)
}
adapter.verify(240)
console.log(JSON.stringify({ mode, n, setupMs, samples, memory: process.memoryUsage() }))
