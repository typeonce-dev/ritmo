// Production-bundle control. Each query gets its own closure, recreated
// each tick. Integer inputs make the independent closed form exact.
import { Descriptor, Schema } from "@typeonce/ritmo"

const X = Descriptor.TransientComponent<number>()("Inline/X")
const Y = Descriptor.TransientComponent<number>()("Inline/Y")
const Rate = Descriptor.TransientComponent<number>()("Inline/Rate")
const G = Schema.bind(Schema.fragment({ components: { X, Y, Rate } }), Schema.defineRoot("Inline"))

export function run(n: number, frames: number) {
  const start = performance.now()
  const runtime = G.Runtime.make({ services: G.Runtime.services() }).value
  const Seed = G.System("Inline/Seed", {
    commands: G.System.commands(G.System.spawns(X, Y, Rate))
  }, ({ commands }) => {
    for (let id = 1; id <= n; id++) commands.spawn(G.Command.spawn([X, id], [Y, -id], [Rate, 1 + id % 7]))
  })
  if (!runtime.tick(G.Schedule(Seed, G.Schedule.applyDeferred())).ok) throw new Error("Seed failed")
  let step = 0
  const Move = G.System("Inline/Move", {
    queries: {
      horizontal: G.Query({ selection: { x: G.Query.write(X), u: G.Query.read(Rate) } }),
      vertical: G.Query({ selection: { y: G.Query.write(Y), v: G.Query.read(Rate) } })
    }
  }, ({ queries: { horizontal, vertical } }) => {
    const dt = 1 + step % 2
    horizontal.transform("x", "u", (x, u) => x + dt * u)
    vertical.transform("y", "v", (y, v) => y - dt * v)
  })
  const frame = G.Schedule(Move)
  const Verify = G.Inspector("Inline/Verify", {
    queries: { all: G.Query({ selection: { x: G.Query.read(X), y: G.Query.read(Y) } }) }
  }, ({ queries: { all } }) => {
    const { x, y } = all.data
    let id = 0
    for (const entity of all.each()) {
      id++
      const expected = id + (step + Math.floor(step / 2)) * (1 + id % 7)
      if (entity.id !== id || x.get(entity) !== expected || y.get(entity) !== -expected) {
        throw new Error(`Wrong mover at row ${id}, step ${step}`)
      }
    }
    if (id !== n) throw new Error("Missing movers")
  })
  const setupMs = performance.now() - start
  runtime.inspect(Verify)
  const samples = []
  while (step < frames + 60) {
    const before = performance.now()
    const result = runtime.tick(frame)
    const elapsed = performance.now() - before
    if (!result.ok) throw new Error("Move failed")
    if (step >= 60) samples.push(elapsed)
    step++
    if (step === 60 || step === frames + 60) runtime.inspect(Verify)
  }
  return { n, frames, setupMs, samples }
}
