import { Descriptor, Schema } from "@typeonce/ritmo"

const Pos = Descriptor.TransientComponent({ x: 0, y: 0 })("CE/Pos")
const Vel = Descriptor.TransientComponent({ vx: 0, vy: 0 })("CE/Vel")
const Tag = Descriptor.Tag("CE/Active")
const Meta = Descriptor.TransientResource<{ tick: number; score: number }>()("CE/Meta")

const Root = Schema.defineRoot("CrossEngine")
const Game = Schema.bind(Schema.fragment({ components: { Pos, Vel, Tag }, resources: { Meta } }), Root)

const Movers = Game.Query({ selection: { pos: Game.Query.write(Pos), vel: Game.Query.read(Vel) } })
const ReadPos = Game.Query({ selection: { pos: Game.Query.read(Pos) } })

export function runCrossEngineCheck() {
  // 1. 600-tick deterministic replay + checkpoint/rewind + churn + snapshot/restore check
  const nDet = 512
  const Setup = Game.System("CE/Setup", {
    commands: Game.System.commands(Game.System.spawns(Pos, Vel, Tag))
  }, ({ commands }) => {
    for (let i = 1; i <= nDet; i++) {
      commands.spawn(Game.Command.spawn(
        [Pos, { x: (i * 37 + 13) % 1024, y: (i * 19 + 7) % 1024 }],
        [Vel, { vx: 1 + (i % 7), vy: -1 - (i % 5) }],
        [Tag, {}]
      ))
    }
  })

  const Step = Game.System("CE/Step", {
    queries: { movers: Movers },
    resources: { meta: Game.System.writeResource(Meta) },
    commands: Game.System.commands(Game.System.spawns(Pos, Vel, Tag), Game.System.despawns(Pos, Vel, Tag))
  }, ({ queries: { movers }, resources: { meta }, commands }) => {
    let { tick, score } = meta.get()
    tick++
    let removed = 0
    for (const { count, entities, pos, vel } of movers.each()) {
      const { x, y } = pos
      const { vx, vy } = vel
      for (let i = 0; i < count; i++) {
        const id = entities[i]!
        const nx = (x[i]! + vx[i]!) % 1024
        const ny = (y[i]! + vy[i]! + 1024) % 1024
        x[i] = nx
        y[i] = ny
        if ((id + tick) % 64 === 0) {
          score += nx + ny
          commands.despawn(id)
          removed++
        }
      }
    }
    for (let i = 0; i < removed; i++) {
      commands.spawn(Game.Command.spawn(
        [Pos, { x: (tick * 17 + i * 31) % 1024, y: (tick * 13 + i * 7) % 1024 }],
        [Vel, { vx: 1 + (i % 7), vy: -1 - (i % 5) }],
        [Tag, {}]
      ))
    }
    meta.set({ tick, score })
  })

  const Digest = Game.Inspector("CE/Digest", {
    queries: { all: ReadPos },
    resources: { meta: Game.System.readResource(Meta) }
  }, ({ queries: { all }, resources: { meta } }) => {
    let h = 2166136261 >>> 0
    let countTotal = 0
    for (const { count, entities, pos } of all.each()) {
      const { x, y } = pos
      for (let i = 0; i < count; i++) {
        h = Math.imul(h ^ (entities[i]! | 0), 16777619) >>> 0
        h = Math.imul(h ^ (x[i]! | 0), 16777619) >>> 0
        h = Math.imul(h ^ (y[i]! | 0), 16777619) >>> 0
        countTotal++
      }
    }
    const m = meta.get()
    return { hash: h, countTotal, tick: m.tick, score: m.score }
  })

  const rt = Game.Runtime.make({ services: Game.Runtime.services(), resources: { Meta: { tick: 0, score: 0 } }, checkpoints: 2 }).value
  void rt.tick(Game.Schedule(Setup, Game.Schedule.applyDeferred()))
  const sched = Game.Schedule(Step, Game.Schedule.applyDeferred())
  let rewindMatches = 0
  for (let t = 0; t < 600; t++) {
    if (t % 75 === 0) {
      const cp = rt.checkpoint(sched)
      const before = rt.inspect(Digest)
      void rt.tick(sched)
      const rw = rt.rewind(cp)
      if (!rw.ok) throw new Error("rewind failed")
      const after = rt.inspect(Digest)
      if (before.hash !== after.hash || before.score !== after.score || before.tick !== after.tick) {
        throw new Error("rewind mismatch")
      }
      rewindMatches++
    }
    void rt.tick(sched)
  }
  const det = rt.inspect(Digest)

  // 2. Minified 100k movers benchmark
  const n = 100_000
  const Move100k = Game.System("CE/Move100k", { queries: { movers: Movers } }, ({ queries: { movers } }) => {
    for (const { count, pos, vel } of movers.each()) {
      const { x, y } = pos
      const { vx, vy } = vel
      for (let i = 0; i < count; i++) {
        x[i]! += vx[i]!
        y[i]! += vy[i]!
      }
    }
  })
  const Seed100k = Game.System("CE/Seed100k", { commands: Game.System.commands(Game.System.spawns(Pos, Vel)) }, ({ commands }) => {
    for (let i = 0; i < n; i++) {
      commands.spawn(Game.Command.spawn([Pos, { x: i & 1023, y: (i * 3) & 1023 }], [Vel, { vx: 1 + (i % 7), vy: -1 - (i % 5) }]))
    }
  })
  const rt2 = Game.Runtime.make({ services: Game.Runtime.services(), resources: { Meta: { tick: 0, score: 0 } } }).value
  void rt2.tick(Game.Schedule(Seed100k, Game.Schedule.applyDeferred()))
  const moveSched = Game.Schedule(Move100k)
  for (let w = 0; w < 30; w++) void rt2.tick(moveSched)
  const times: Array<number> = []
  for (let f = 0; f < 80; f++) {
    const t0 = performance.now()
    void rt2.tick(moveSched)
    times.push(performance.now() - t0)
  }
  times.sort((a, b) => a - b)
  const final100k = rt2.inspect(Digest)
  return {
    det,
    rewindMatches,
    move100kHash: final100k.hash,
    medMs: times[Math.floor((times.length - 1) * 0.5)]!,
    p95Ms: times[Math.floor((times.length - 1) * 0.95)]!
  }
}
