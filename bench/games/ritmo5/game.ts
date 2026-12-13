import { Descriptor, Schema, type Checkpoint } from "@typeonce/ritmo"

const Actor = Descriptor.TransientComponent({ x: 0, v: 0 })("Game/Actor")
const Round = Descriptor.TransientResource<{
  tick: number
  score: number
  nextId: number
}>()("Game/Round")
const Input = Descriptor.Service<{ snapshot(): number }>()("Game/Input")
const Root = Schema.defineRoot("Game")
const Game = Schema.bind(Schema.fragment({
  components: { Actor },
  resources: { Round }
}), Root)

const Rows = Game.Inspector("Game/Rows", {
  queries: { actors: Game.Query({ selection: { actor: Game.Query.read(Actor) } }) }
}, ({ queries }) => {
  const rows: number[][] = []
  for (const { count, entities, actor } of queries.actors.each()) {
    const xs = actor.x
    const vs = actor.v
    for (let i = 0; i < count; i++) {
      rows.push([entities[i]!, xs[i]!, vs[i]!])
    }
  }
  return rows
})

const Score = Game.Inspector("Game/Score", {
  resources: { round: Game.System.readResource(Round) }
}, ({ resources }) => resources.round.get().score)

export function make(kind: "catch" | "crowd" | "arena", n: number, seed: number) {
  const draft = (id: number) => Game.Command.spawn([Actor, {
    x: (id * 37 + seed) % 1024,
    v: 1 + id % 7
  }])

  const Start = Game.System("Game/Start", {
    commands: Game.System.commands(Game.System.spawns(Actor))
  }, ({ commands }) => {
    for (let id = 1; id <= n; id++) commands.spawn(draft(id))
  })

  const Move = Game.System("Game/Move", {
    queries: { actors: Game.Query({ selection: { actor: Game.Query.write(Actor) } }) },
    resources: { round: Game.System.writeResource(Round) },
    services: { input: Game.System.service(Input) },
    commands: Game.System.commands(Game.System.despawns(Actor), Game.System.spawns(Actor))
  }, ({ queries, resources, services, commands }) => {
    let { tick, score, nextId } = resources.round.get()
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
        } else if (kind === "arena" && tick % 30 === 0) {
          score += entity * x + v
        } else if (kind === "crowd" && (entity + tick) % 16 === 0) {
          score += x
          commands.despawn(entity)
          removed++
          continue
        }
        xs[i] = x
        vs[i] = v
      }
    }
    for (let i = 0; i < removed; i++) commands.spawn(draft(nextId++))
    resources.round.set({ tick, score, nextId })
  })

  let input = 0
  const runtime = Game.Runtime.make({
    services: Game.Runtime.services(Game.Runtime.service(Input, { snapshot: () => input })),
    resources: { Round: { tick: 0, score: 0, nextId: n + 1 } },
    checkpoints: 1
  }).value
  if (!runtime.tick(Game.Schedule(Start, Game.Schedule.applyDeferred())).ok) throw new Error("Tick failed")
  const simulate = Game.Schedule(Move, Game.Schedule.applyDeferred())
  let point: Checkpoint.Checkpoint<typeof Root> | undefined

  return {
    step(value: number): void {
      if (kind === "arena") point = runtime.checkpoint(simulate)
      input = value
      if (!runtime.tick(simulate).ok) throw new Error("Tick failed")
    },
    rows(): number[][] {
      return runtime.inspect(Rows)
    },
    score(): number {
      return runtime.inspect(Score)
    },
    rewind(): void {
      if (!point) return
      const result = runtime.rewind(point)
      if (!result.ok) throw new Error(result.error._tag)
      point = undefined
    }
  }
}
