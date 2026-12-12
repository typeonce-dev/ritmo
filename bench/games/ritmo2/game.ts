import { type Checkpoint, Descriptor, Schema } from "@typeonce/ritmo"

const Actor = Descriptor.TransientComponent({ id: 0, x: 0, v: 0 })("Games/Actor")
const Round = Descriptor.TransientResource<{ tick: number, score: number, nextId: number }>()("Games/Round")
const Input = Descriptor.Service<{ snapshot: () => number }>()("Games/Input")
const Root = Schema.defineRoot("Games")
const Game = Schema.bind(Schema.fragment({
  components: { Actor },
  resources: { Round }
}), Root)

const Rows = Game.Inspector("Games/Rows", {
  queries: { actors: Game.Query({ selection: { actor: Game.Query.read(Actor) } }) }
}, ({ queries: { actors } }) => {
  const out: number[][] = []
  for (const { count, actor } of actors.each()) {
    const ids = actor.id
    const xs = actor.x
    const vs = actor.v
    for (let i = 0; i < count; i++) {
      out.push([ids[i]!, xs[i]!, vs[i]!])
    }
  }
  return out
})

const Score = Game.Inspector("Games/Score", {
  resources: { round: Game.System.readResource(Round) }
}, ({ resources }) => resources.round.get().score)

export function make(kind: "catch" | "crowd" | "arena", n: number, seed: number) {
  function actor(id: number) {
    return Game.Command.spawn([Actor, { id, x: (id * 37 + seed) % 1024, v: 1 + id % 7 }])
  }

  const Setup = Game.System("Games/Setup", {
    commands: Game.System.commands(Game.System.spawns(Actor))
  }, ({ commands }) => {
    for (let id = 1; id <= n; id++) commands.spawn(actor(id))
  })

  const Advance = Game.System("Games/Advance", {
    queries: { actors: Game.Query({ selection: { actor: Game.Query.write(Actor) } }) },
    resources: { round: Game.System.writeResource(Round) },
    services: { input: Game.System.service(Input) },
    commands: Game.System.commands(Game.System.spawns(Actor), Game.System.despawns(Actor))
  }, ({ queries: { actors }, resources, services, commands }) => {
    const input = services.input.snapshot()
    let { tick, score, nextId } = resources.round.get()
    tick++
    let removed = 0
    // Ritmo iterates in spawn order, which matches our monotonic actor IDs.
    for (const { count, entities, actor } of actors.each()) {
      const ids = actor.id
      const xs = actor.x
      const vs = actor.v
      for (let i = 0; i < count; i++) {
        const id = ids[i]!
        let x = xs[i]!
        let v = vs[i]!
        if (kind === "arena" && (id + input + tick) % 31 === 0) v = 8 - v
        x = (x + v + (kind === "crowd" ? input : 0)) % 1024
        if (kind === "catch" && Math.abs(x - 32 * input) <= 15) {
          score++
          v = 8 - v
        }
        if (kind === "arena" && tick % 30 === 0) score += id * x + v
        if (kind === "crowd" && (id + tick) % 16 === 0) {
          score += x
          commands.despawn(entities[i]!)
          removed++
        } else {
          xs[i] = x
          vs[i] = v
        }
      }
    }
    for (let i = 0; i < removed; i++) commands.spawn(actor(nextId++))
    resources.round.set({ tick, score, nextId })
  })

  let currentInput = 0
  const result = Game.Runtime.make({
    services: Game.Runtime.services(Game.Runtime.service(Input, { snapshot: () => currentInput })),
    resources: { Round: { tick: 0, score: 0, nextId: n + 1 } },
    checkpoints: 1
  })
  const runtime = result.value
  const setup = runtime.tick(Game.Schedule(Setup, Game.Schedule.applyDeferred()))
  if (!setup.ok) throw setup.error
  const simulate = Game.Schedule(Advance, Game.Schedule.applyDeferred())
  let point: Checkpoint.Checkpoint<typeof Root> | undefined

  return {
    step(input: number) {
      if (kind === "arena") point = runtime.checkpoint(simulate)
      currentInput = input
      const advanced = runtime.tick(simulate)
      if (!advanced.ok) throw advanced.error
    },
    rows: () => runtime.inspect(Rows),
    score: () => runtime.inspect(Score),
    rewind() {
      if (!point) return
      const restored = runtime.rewind(point)
      if (!restored.ok) throw restored.error
      point = undefined
    }
  }
}
