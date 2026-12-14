import { Checkpoint, Command, Descriptor, Inspector, Schema } from "@typeonce/ritmo"

const Actor = Descriptor.TransientComponent({ x: 0, v: 0 })("Game/Actor")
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
  const out: number[][] = []
  for (const { count, entities, actor } of actors.each()) {
    const { x, v } = actor
    for (let i = 0; i < count; i++) {
      out.push([entities[i]!, x[i]!, v[i]!])
    }
  }
  return out
})

const Score = Game.Inspector("Game/Score", {
  resources: { progress: Game.System.readResource(Progress) }
}, ({ resources }) => resources.progress.get().score)

export function make(kind: "catch" | "crowd" | "arena", n: number, seed: number) {
  const draft = (id: number) =>
    Game.Command.spawn([Actor, { x: (id * 37 + seed) % 1024, v: 1 + id % 7 }])

  const setup = Game.System("Game/Setup", {
    commands: Command.allow(Command.spawns(Actor))
  }, ({ commands }) => {
    for (let id = 1; id <= n; id++) commands.spawn(draft(id))
  })

  const move = Game.System("Game/Move", {
    services: { input: Game.System.consumeService(Input) },
    resources: { progress: Game.System.writeResource(Progress) },
    queries: { actors: Game.Query({ selection: { actor: Game.Query.write(Actor) } }) },
    commands: Command.allow(Command.spawns(Actor), Command.despawns(Actor))
  }, ({ queries: { actors }, commands, resources, services }) => {
    let { tick, score, nextId } = resources.progress.get()
    tick++
    const input = services.input.snapshot()
    const drift = kind === "crowd" ? input : 0
    const digest = kind === "arena" && tick % 30 === 0
    let removed = 0
    for (const { count, entities, actor } of actors.each()) {
      const { x: xs, v: vs } = actor
      for (let i = 0; i < count; i++) {
        const entity = entities[i]!
        let x = xs[i]!
        let v = vs[i]!
        if (kind === "arena" && (entity + input + tick) % 31 === 0) v = 8 - v
        x = (x + v + drift) % 1024
        if (kind === "crowd" && (entity + tick) % 16 === 0) {
          score += x
          commands.despawn(entity)
          removed++
          continue
        }
        if (kind === "catch" && Math.abs(x - 32 * input) <= 15) {
          score++
          v = 8 - v
        }
        if (digest) score += entity * x + v
        xs[i] = x
        vs[i] = v
      }
    }
    for (let i = 0; i < removed; i++) commands.spawn(draft(nextId++))
    resources.progress.set({ tick, score, nextId })
  })

  let currentInput = 0
  const runtime = Game.Runtime.make({
    resources: { Progress: { tick: 0, score: 0, nextId: n + 1 } },
    services: Game.Runtime.services(Game.Runtime.service(Input, { snapshot: () => currentInput }))
  }).value
  const checkpoints = kind === "arena" ? Checkpoint.make(runtime, { window: 1 }) : undefined
  const simulate = Game.Schedule(move, Game.Schedule.applyDeferred())
  let point: Checkpoint.Checkpoint<typeof Root> | undefined
  if (!runtime.tick(Game.Schedule(setup, Game.Schedule.applyDeferred())).ok) {
    throw new Error("Setup failed")
  }

  return {
    step(input: number): void {
      if (checkpoints !== undefined) point = checkpoints.take(simulate)
      currentInput = input
      if (!runtime.tick(simulate).ok) throw new Error("Step failed")
    },
    rows: (): number[][] => Inspector.run(runtime, Rows),
    score: (): number => Inspector.run(runtime, Score),
    rewind(): void {
      if (!point || !checkpoints || !checkpoints.rewind(point).ok) throw new Error("No valid rollback point")
      point = undefined
    }
  }
}
