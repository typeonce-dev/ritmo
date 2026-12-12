import { type Checkpoint, Descriptor, type Result, Schema } from "@typeonce/ritmo"

const Actor = Descriptor.TransientComponent({ x: 0, v: 0 })("Game/Actor")
const Round = Descriptor.TransientResource<{
  tick: number
  score: number
  nextId: number
}>()("Game/Round")
const Input = Descriptor.Service<{ snapshot: () => number }>()("Game/Input")
const Root = Schema.defineRoot("Game")
const Game = Schema.bind(Schema.fragment({
  components: { Actor },
  resources: { Round },
}), Root)

const rows = Game.Inspector("Game/Rows", {
  queries: { actors: Game.Query({ selection: { body: Game.Query.read(Actor) } }) }
}, ({ queries: { actors } }) => {
  const result: number[][] = []
  for (const { count, entities, body } of actors.each()) {
    const xs = body.x
    const vs = body.v
    for (let i = 0; i < count; i++) {
      result.push([Number(entities[i]!), xs[i]!, vs[i]!])
    }
  }
  return result
})

const score = Game.Inspector("Game/Score", {
  resources: { round: Game.System.readResource(Round) }
}, ({ resources }) => resources.round.get().score)

function unwrap<T, E>(result: Result.Result<T, E>): T {
  if (!result.ok) throw new Error("Game runtime failed", { cause: result.error })
  return result.value
}

export function make(kind: "catch" | "crowd" | "arena", n: number, seed: number) {
  function actor(id: number) {
    return Game.Command.spawn([Actor, { x: (id * 37 + seed) % 1024, v: 1 + id % 7 }])
  }

  const setup = Game.System("Game/Setup", {
    commands: Game.System.commands(Game.System.spawns(Actor))
  }, ({ commands }) => {
    for (let id = 1; id <= n; id++) commands.spawn(actor(id))
  })

  const update = Game.System("Game/Update", {
    queries: { actors: Game.Query({ selection: { body: Game.Query.write(Actor) } }) },
    resources: { round: Game.System.writeResource(Round) },
    services: { input: Game.System.service(Input) },
    commands: Game.System.commands(Game.System.spawns(Actor), Game.System.despawns(Actor))
  }, ({ queries: { actors }, resources, services, commands }) => {
    const tick = resources.round.get().tick + 1
    let { score, nextId } = resources.round.get()
    const input = services.input.snapshot()
    const digest = kind === "arena" && tick % 30 === 0
    const offset = kind === "crowd" ? input : 0
    let removed = 0
    for (const { count, entities, body } of actors.each()) {
      const xs = body.x
      const vs = body.v
      for (let i = 0; i < count; i++) {
        const entity = entities[i]!
        const id = Number(entity)
        let x = xs[i]!
        let v = vs[i]!
        if (kind === "arena" && (id + input + tick) % 31 === 0) v = 8 - v
        x = (x + v + offset) % 1024
        if (kind === "catch" && Math.abs(x - 32 * input) <= 15) {
          score++
          v = 8 - v
        }
        xs[i] = x
        vs[i] = v
        if (digest) score += id * x + v
        if (kind === "crowd" && (id + tick) % 16 === 0) {
          commands.despawn(entity)
          removed++
          score += x
        }
      }
    }
    for (let i = 0; i < removed; i++) commands.spawn(actor(nextId++))
    resources.round.set({ tick, score, nextId })
  })

  const simulate = Game.Schedule(update, Game.Schedule.applyDeferred())
  let currentInput = 0
  const runtime = unwrap(Game.Runtime.make({
    services: Game.Runtime.services(Game.Runtime.service(Input, { snapshot: () => currentInput })),
    resources: { Round: { tick: 0, score: 0, nextId: n + 1 } },
    checkpoints: 1
  }))
  unwrap(runtime.tick(Game.Schedule(setup, Game.Schedule.applyDeferred())))
  let point: Checkpoint.Checkpoint<typeof Root> | undefined
  return {
    step(input: number): void {
      if (kind === "arena") point = runtime.checkpoint(simulate)
      currentInput = input
      unwrap(runtime.tick(simulate))
    },
    rows: (): number[][] => runtime.inspect(rows),
    score: (): number => runtime.inspect(score),
    rewind(): void {
      if (!point) throw new Error("No rollback point")
      unwrap(runtime.rewind(point))
      point = undefined
    }
  }
}
