import { Descriptor, Schema, type Checkpoint } from "@typeonce/ritmo"

const Actor = Descriptor.TransientComponent({ x: 0, v: 0 })("Games/Actor")
const State = Descriptor.TransientResource<{
  tick: number
  score: number
  nextId: number
}>()("Games/State")
const Input = Descriptor.Service<{ snapshot: () => number }>()("Games/Input")
const Root = Schema.defineRoot("Games")
const Game = Schema.bind(Schema.fragment({
  components: { Actor },
  resources: { State }
}), Root)

const Rows = Game.Inspector("Games/Rows", {
  queries: { actors: Game.Query({ selection: { actor: Game.Query.read(Actor) } }) }
}, ({ queries }) => {
  const rows: number[][] = []
  for (const { count, entities, actor } of queries.actors.each()) {
    const { x, v } = actor
    for (let i = 0; i < count; i++) {
      rows.push([entities[i]!, x[i]!, v[i]!])
    }
  }
  return rows
})

const Score = Game.Inspector("Games/Score", {
  resources: { state: Game.System.readResource(State) }
}, ({ resources }) => resources.state.get().score)

export function make(kind: "catch" | "crowd" | "arena", n: number, seed: number) {
  // Only actors are spawned, so their game IDs coincide with runtime IDs.
  const draft = (id: number) => Game.Command.spawn([Actor, {
    x: (id * 37 + seed) % 1024,
    v: 1 + id % 7
  }])

  const Start = Game.System("Games/Start", {
    commands: Game.System.commands(Game.System.spawns(Actor))
  }, ({ commands }) => {
    for (let id = 1; id <= n; id++) commands.spawn(draft(id))
  })

  const Move = Game.System("Games/Move", {
    queries: { actors: Game.Query({ selection: { actor: Game.Query.write(Actor) } }) },
    resources: { state: Game.System.writeResource(State) },
    services: { input: Game.System.consumeService(Input) },
    commands: Game.System.commands(Game.System.spawns(Actor), Game.System.despawns(Actor))
  }, ({ queries, resources, services, commands }) => {
    let { tick, score, nextId } = resources.state.get()
    tick++
    const input = services.input.snapshot()
    let removed = 0
    for (const { count, entities, actor } of queries.actors.each()) {
      const xs = actor.x
      const vs = actor.v
      for (let i = 0; i < count; i++) {
        const entity = entities[i]!
        let x = xs[i]!
        let v = vs[i]!
        if (kind === "arena" && (entity + input + tick) % 31 === 0) v = 8 - v
        x = (x + v + (kind === "crowd" ? input : 0)) % 1024
        if (kind === "catch" && Math.abs(x - 32 * input) <= 15) {
          score++
          v = 8 - v
        }
        if (kind === "arena" && tick % 30 === 0) score += entity * x + v
        xs[i] = x
        vs[i] = v
        if (kind === "crowd" && (entity + tick) % 16 === 0) {
          score += x
          commands.despawn(entity)
          removed++
        }
      }
    }
    for (let i = 0; i < removed; i++) commands.spawn(draft(nextId++))
    resources.state.set({ tick, score, nextId })
  })

  let currentInput = 0
  const runtime = Game.Runtime.make({
    services: Game.Runtime.services(Game.Runtime.service(Input, { snapshot: () => currentInput })),
    resources: { State: { tick: 0, score: 0, nextId: n + 1 } },
    checkpoints: 1
  }).value
  if (!runtime.tick(Game.Schedule(Start, Game.Schedule.applyDeferred())).ok) throw new Error("Tick failed")
  const simulate = Game.Schedule(Move, Game.Schedule.applyDeferred())
  let previous: Checkpoint.Checkpoint<typeof Root> | undefined
  return {
    step(input: number) {
      if (kind === "arena") previous = runtime.checkpoint(simulate)
      currentInput = input
      if (!runtime.tick(simulate).ok) throw new Error("Tick failed")
    },
    rows: () => runtime.inspect(Rows),
    score: () => runtime.inspect(Score),
    rewind() {
      if (!previous || !runtime.rewind(previous).ok) throw new Error("No rollback point")
      previous = undefined
    }
  }
}
