import { type Checkpoint, Descriptor, Schema } from "@typeonce/ritmo"

const Actor = Descriptor.TransientComponent<{ x: number, v: number }>()("Game/Actor")
const Progress = Descriptor.TransientResource<{
  tick: number
  score: number
  nextId: number
}>()("Game/Progress")
const Input = Descriptor.Service<{ snapshot(): number }>()("Game/Input")
const Root = Schema.defineRoot("Game")
const Game = Schema.bind(Schema.fragment({
  components: { Actor },
  resources: { Progress }
}), Root)

const Rows = Game.Inspector("Game/Rows", {
  queries: { actors: Game.Query({ selection: { actor: Game.Query.read(Actor) } }) }
}, ({ queries: { actors } }) => {
  const { actor } = actors.data
  return actors.each().map(entity => {
    const { x, v } = actor.get(entity)
    return [entity.id, x, v]
  })
})

const Score = Game.Inspector("Game/Score", {
  resources: { progress: Game.System.readResource(Progress) }
}, ({ resources }) => resources.progress.get().score)

export function make(kind: "catch" | "crowd" | "arena", n: number, seed: number) {
  const draft = (id: number) =>
    Game.Command.spawn([Actor, { x: (id * 37 + seed) % 1024, v: 1 + id % 7 }])

  const setup = Game.System("Game/Setup", {
    commands: Game.System.commands(Game.System.spawns(Actor))
  }, ({ commands }) => {
    for (let id = 1; id <= n; id++) commands.spawn(draft(id))
  })

  const move = Game.System("Game/Move", {
    services: { input: Game.System.consumeService(Input) },
    resources: { progress: Game.System.writeResource(Progress) },
    queries: { actors: Game.Query({ selection: { actor: Game.Query.write(Actor) } }) },
    commands: Game.System.commands(Game.System.spawns(Actor), Game.System.despawns(Actor))
  }, ({ queries: { actors }, commands, resources, services }) => {
    let { tick, score, nextId } = resources.progress.get()
    tick++
    const input = services.input.snapshot()
    const drift = kind === "crowd" ? input : 0
    const digest = kind === "arena" && tick % 30 === 0
    const { actor } = actors.data
    let removed = 0
    for (const entity of actors.each()) {
      const { id } = entity
      let { x, v } = actor.get(entity)
      if (kind === "arena" && (id + input + tick) % 31 === 0) v = 8 - v
      x = (x + v + drift) % 1024
      if (kind === "crowd" && (id + tick) % 16 === 0) {
        score += x
        commands.despawn(entity)
        removed++
        continue
      }
      if (kind === "catch" && Math.abs(x - 32 * input) <= 15) {
        score++
        v = 8 - v
      }
      if (digest) score += id * x + v
      actor.set(entity, { x, v })
    }
    for (let i = 0; i < removed; i++) commands.spawn(draft(nextId++))
    resources.progress.set({ tick, score, nextId })
  })

  let currentInput = 0
  const runtime = Game.Runtime.make({
    resources: { Progress: { tick: 0, score: 0, nextId: n + 1 } },
    services: Game.Runtime.services(Game.Runtime.service(Input, { snapshot: () => currentInput })),
    checkpoints: 1
  }).value
  const simulate = Game.Schedule(move, Game.Schedule.applyDeferred())
  let point: Checkpoint.Checkpoint<typeof Root> | undefined
  if (!runtime.tick(Game.Schedule(setup, Game.Schedule.applyDeferred())).ok) {
    throw new Error("Setup failed")
  }

  return {
    step(input: number): void {
      if (kind === "arena") point = runtime.checkpoint(simulate)
      currentInput = input
      if (!runtime.tick(simulate).ok) throw new Error("Step failed")
    },
    rows: (): number[][] => runtime.inspect(Rows),
    score: (): number => runtime.inspect(Score),
    rewind(): void {
      if (!point || !runtime.rewind(point).ok) throw new Error("No valid rollback point")
      point = undefined
    }
  }
}
