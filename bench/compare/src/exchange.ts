// Finite, independently checked complement to the historical swap and
// doubling scores. Even steps alone cannot detect an omitted swap.
import assert from "node:assert/strict"
import { Descriptor, Schema } from "@typeonce/ritmo"

const [, , stack, mode, count = "4099", length = "1200"] = process.argv
const n = Number(count)
const frames = Number(length)
assert(Number.isSafeInteger(n) && n >= 32 && Number.isSafeInteger(frames) && frames > 0)
assert(mode === "swap" || mode === "equal" || mode === "advance")
const left = (id: number) => id / 2
const right = (id: number) => mode === "equal" ? left(id) : -id / 4
const active = (id: number) => id % 13 === 3
const advance = mode === "advance"
type Check = (id: number, a: number, b: number, selected: boolean) => void

function ritmo() {
  const A = Descriptor.TransientComponent(0)("Exchange/A")
  const B = Descriptor.TransientComponent(0)("Exchange/B")
  const Selected = Descriptor.Tag("Exchange/Selected")
  const Other = Descriptor.Tag("Exchange/Other")
  const G = Schema.bind(Schema.fragment({ components: { A, B, Selected, Other } }), Schema.defineRoot("Exchange"))
  const runtime = G.Runtime.make({ services: G.Runtime.services() }).value
  const Seed = G.System("Exchange/Seed", {
    commands: G.System.commands(G.System.spawns(A, B, Selected, Other))
  }, ({ commands }) => {
    for (let id = 1; id <= n; id++) {
      const draft = G.Command.spawn([A, left(id)], [B, right(id)])
      if (active(id)) {
        if (id % 2) commands.spawn(G.Command.extend(draft, [Selected, {}], [Other, {}]))
        else commands.spawn(G.Command.extend(draft, [Selected, {}]))
      } else if (id % 2) commands.spawn(G.Command.extend(draft, [Other, {}]))
      else commands.spawn(draft)
    }
  })
  assert(runtime.tick(G.Schedule(Seed, G.Schedule.applyDeferred())).ok)
  const Step = G.System("Exchange/Step", {
    queries: { selected: G.Query({ selection: { a: G.Query.write(A), b: G.Query.write(B), tag: G.Query.read(Selected) } }) }
  }, ({ queries: { selected } }) => {
    for (const { count, a, b } of selected.each()) {
      for (let i = 0; i < count; i++) {
        const x = a[i]!
        const y = b[i]!
        a[i] = advance ? x + y : y
        if (!advance) b[i] = x
      }
    }
  })
  const schedule = G.Schedule(Step)
  const Read = G.Inspector("Exchange/Read", {
    queries: { all: G.Query({ selection: { a: G.Query.read(A), b: G.Query.read(B), tag: G.Query.optional(Selected) } }) }
  }, ({ queries: { all } }) => all.rows())
  return {
    step() { assert(runtime.tick(schedule).ok) },
    verify(check: Check) {
      let id = 0
      for (const row of runtime.inspect(Read)) {
        assert.equal(row.id, ++id)
        check(id, row.values.a, row.values.b, row.values.tag !== undefined)
      }
    }
  }
}

async function arrays(direct: boolean) {
  const { createWorld, addEntity, addComponent, query } = await import("bitecs")
  const world = createWorld()
  const a = new Float64Array(n + 1)
  const b = new Float64Array(n + 1)
  const selected = new Uint8Array(n + 1)
  const other = {}
  const ids: number[] = []
  for (let id = 1; id <= n; id++) {
    if (!direct) {
      assert.equal(addEntity(world), id)
      addComponent(world, id, a)
      addComponent(world, id, b)
      if (active(id)) addComponent(world, id, selected)
      if (id % 2) addComponent(world, id, other)
    }
    if (active(id)) ids.push(id)
    selected[id] = Number(active(id))
    a[id] = left(id)
    b[id] = right(id)
  }
  const matches = Uint32Array.from(ids)
  return {
    step() {
      const group = direct ? matches : query(world, [a, b, selected])
      for (let i = 0; i < group.length; i++) {
        const id = group[i]!
        const x = a[id]!
        const y = b[id]!
        a[id] = advance ? x + y : y
        if (!advance) b[id] = x
      }
    },
    verify(check: Check) {
      const members = direct ? matches : query(world, [a, b, selected])
      assert.deepEqual(Array.from(members).sort((x, y) => x - y), ids)
      for (let id = 1; id <= n; id++) check(id, a[id]!, b[id]!, !!selected[id])
    }
  }
}

async function koota() {
  const { createWorld, trait } = await import("koota")
  const world = createWorld()
  const A = trait({ x: 0 })
  const B = trait({ y: 0 })
  const Selected = trait()
  const Other = trait()
  const ids = new Map<number, number>()
  for (let id = 1; id <= n; id++) {
    const e = world.spawn(A({ x: left(id) }), B({ y: right(id) }))
    if (active(id)) e.add(Selected)
    if (id % 2) e.add(Other)
    ids.set(e.id(), id)
  }
  return {
    step() {
      world.query(A, B, Selected).useStores(([a, b], entities) => {
        for (const e of entities) {
          const id = e.id()
          const x = a.x[id]!
          const y = b.y[id]!
          a.x[id] = advance ? x + y : y
          if (!advance) b.y[id] = x
        }
      })
    },
    verify(check: Check) {
      world.query(A, B).useStores(([a, b], entities) => {
        for (const e of entities) check(ids.get(e.id())!, a.x[e.id()]!, b.y[e.id()]!, e.has(Selected))
      })
    }
  }
}

async function miniplex() {
  const { World } = await import("miniplex")
  const world = new World<{ id: number; a: number; b: number; selected?: boolean; other?: boolean }>()
  for (let id = 1; id <= n; id++) {
    world.add({ id, a: left(id), b: right(id), ...active(id) && { selected: true }, ...id % 2 && { other: true } })
  }
  const group = world.with("a", "b", "selected")
  return {
    step() {
      for (const e of group) {
        const x = e.a
        e.a = advance ? x + e.b : e.b
        if (!advance) e.b = x
      }
    },
    verify(check: Check) {
      for (const e of world) check(e.id, e.a, e.b, !!e.selected)
    }
  }
}

const start = performance.now()
assert(stack === "ritmo" || stack === "direct" || stack === "bitecs" || stack === "koota" || stack === "miniplex")
const adapter = stack === "ritmo" ? ritmo() : stack === "koota" ? await koota()
  : stack === "miniplex" ? await miniplex() : await arrays(stack === "direct")
const setupMs = performance.now() - start
const verify = (steps: number) => {
  const seen = new Set<number>()
  adapter.verify((id, a, b, selected) => {
    assert(Number.isInteger(id) && id > 0 && id <= n && !seen.has(id))
    seen.add(id)
    assert.equal(selected, active(id))
    const swapped = !advance && selected && steps % 2 === 1
    assert.equal(a, advance && selected ? left(id) + steps * right(id) : swapped ? right(id) : left(id))
    assert.equal(b, swapped ? left(id) : right(id))
    assert(Number.isFinite(a) && Number.isFinite(b))
  })
  assert.equal(seen.size, n)
}
verify(0)
for (let i = 1; i <= 120; i++) {
  adapter.step()
  if (i === 1 || i === 119 || i === 120) verify(i)
}
const samples = []
for (let i = 1; i <= frames; i++) {
  const before = performance.now()
  adapter.step()
  samples.push(performance.now() - before)
  if (i === 1 || i === frames - 1 || i === frames) verify(i + 120)
}
console.log(JSON.stringify({ stack, mode, n, frames, setupMs, samples, memory: process.memoryUsage() }))
