/**
 * Runtime benchmark cases.
 *
 * Cases use only the public API so they keep measuring the same user-visible
 * work while the storage and scheduling internals change underneath.
 *
 * Every case is sized so one `run()` takes roughly 0.1–20 ms on a laptop.
 * Scores are normalized by the `calibration` case in `harness.ts` (see
 * `scripts/bench.ts`).
 */
import { Checkpoint, Clock, Descriptor, Schema, Snapshot } from "@typeonce/ritmo"
import * as Codecs from "../test/codecs.ts"
import type * as Entity from "@typeonce/ritmo/Entity"
import type { ScheduleEntry } from "@typeonce/ritmo/Schedule"
import type { BenchCase } from "./harness.ts"
import { worldOf } from "../test/saved.ts"

const N = 10_000

// For a case that allocates an object per row: V8 decides per process whether to pretenure the literal, and
// the case runs at one of two speeds. With pretenuring off every process takes the same one.
const steadyAllocation = ["--no-allocation-site-pretenuring"] as const

// Validators exist so snapshots can be restored; the round-trip case measures them.
const vec = Codecs.struct({ x: Codecs.number, y: Codecs.number })

const Position = Descriptor.ConstructedComponent(vec)("Bench/Position")
const Velocity = Descriptor.ConstructedComponent(vec)("Bench/Velocity")
const Health = Descriptor.ConstructedComponent(Codecs.number)("Bench/Health")
const Static = Descriptor.Tag("Bench/Static")
const Player = Descriptor.Tag("Bench/Player")
const Hot = Descriptor.Tag("Bench/Hot")
const Marker = Descriptor.Tag("Bench/Marker")
const Sum = Descriptor.TransientResource<number>()("Bench/Sum")
const Ping = Descriptor.Event<number>()("Bench/Ping")
const { relation: ChildOf } = Descriptor.Hierarchy("Bench/ChildOf", "Bench/Children")

const Root = Schema.defineRoot("Bench")
const Game = Schema.bind(Schema.fragment({
  components: { Position, Velocity, Health, Static, Player, Hot, Marker },
  resources: { Sum },
  events: { Ping },
  relations: { ChildOf }
}), Root)

type Id = Entity.EntityId<typeof Root>

const makeRuntime = () => Game.Runtime.make({
  services: Game.Runtime.services(),
  resources: { Sum: 0 }
}).value

type BenchRuntime = ReturnType<typeof makeRuntime>

const spawnMovers = (count: number) => Game.System("Bench/SpawnMovers", {
  commands: Game.System.commands(Game.System.spawns(Position, Velocity, Health))
}, ({ commands }) => {
  for (let index = 0; index < count; index++) {
    commands.spawn(Game.Command.spawn(
      [Position, { x: index, y: index }],
      [Velocity, { x: 1, y: 1 }],
      [Health, 100]
    ))
  }
})

const spawnStatics = (count: number) => Game.System("Bench/SpawnStatics", {
  commands: Game.System.commands(Game.System.spawns(Position, Static))
}, ({ commands }) => {
  for (let index = 0; index < count; index++) {
    commands.spawn(Game.Command.spawn(
      [Position, { x: index, y: 0 }],
      [Static, {}]
    ))
  }
})

const populate = (runtime: BenchRuntime, movers: number, statics: number): void => {
  runtime.tick(Game.Schedule(
    spawnMovers(movers),
    spawnStatics(statics),
    Game.Schedule.applyDeferred()
  ))
}

const Movers = Game.Query({
  selection: {
    position: Game.Query.write(Position),
    velocity: Game.Query.read(Velocity)
  }
})

const ReadMovers = Game.Query({
  selection: {
    position: Game.Query.read(Position),
    velocity: Game.Query.read(Velocity)
  }
})

const spawn: BenchCase = {
  name: "spawn/10k-3c",
  description: "Spawn 10k entities with 3 components through commands + applyDeferred",
  setup: () => {
    const schedule = Game.Schedule(spawnMovers(N), Game.Schedule.applyDeferred())
    let runtime = makeRuntime()
    return {
      prepare: () => {
        runtime = makeRuntime()
      },
      run: () => runtime.tick(schedule)
    }
  }
}

const despawn: BenchCase = {
  name: "despawn/10k",
  description: "Despawn 10k entities through commands + applyDeferred",
  setup: () => {
    const DespawnAll = Game.System("Bench/DespawnAll", {
      queries: { movers: ReadMovers },
      commands: Game.System.commands(Game.System.despawns(Position))
    }, ({ queries, commands }) => {
      for (const { count, entities } of queries.movers.each()) {
        for (let i = 0; i < count; i++) commands.despawn(entities[i]!)
      }
    })
    const schedule = Game.Schedule(DespawnAll, Game.Schedule.applyDeferred())
    let runtime = makeRuntime()
    return {
      prepare: () => {
        runtime = makeRuntime()
        populate(runtime, N, 0)
      },
      run: () => runtime.tick(schedule)
    }
  }
}

const iterateRead: BenchCase = {
  name: "query/iterate-read-10k-of-20k",
  description: "Read 2 components on 10k matching entities in a 20k-entity world",
  critical: true,
  setup: () => {
    const runtime = makeRuntime()
    populate(runtime, N, N)
    const SumPositions = Game.System("Bench/SumPositions", {
      queries: { movers: ReadMovers },
      resources: { sum: Game.System.writeResource(Sum) }
    }, ({ queries, resources }) => {
      let total = 0
      for (const { count, position, velocity } of queries.movers.each()) {
        for (let i = 0; i < count; i++) {
          total += position[i]!.x + velocity[i]!.x
        }
      }
      resources.sum.set(total)
    })
    const schedule = Game.Schedule(SumPositions)
    return { run: () => runtime.tick(schedule) }
  }
}

const iterateOptional: BenchCase = {
  name: "query/optional-read-20k",
  description: "Read a required and an optional component on 20k entities, half of which hold the optional one",
  setup: () => {
    const runtime = makeRuntime()
    populate(runtime, N, N)
    const SumOptional = Game.System("Bench/SumOptional", {
      queries: { all: Game.Query({ selection: { position: Game.Query.read(Position), velocity: Game.Query.optional(Velocity) } }) },
      resources: { sum: Game.System.writeResource(Sum) }
    }, ({ queries, resources }) => {
      let total = 0
      for (const { count, position, velocity } of queries.all.each()) {
        if (velocity !== undefined) {
          for (let i = 0; i < count; i++) total += position[i]!.x + velocity[i]!.x
        } else {
          for (let i = 0; i < count; i++) total += position[i]!.x
        }
      }
      resources.sum.set(total)
    })
    const schedule = Game.Schedule(SumOptional)
    return { run: () => runtime.tick(schedule) }
  }
}

const eachByIdBench: BenchCase = {
  name: "query/each-by-id-10k",
  description: "Visit 10k entities interleaved across 4 archetypes in ascending id order with eachById (optional tag + write)",
  setup: () => {
    const runtime = makeRuntime()
    const SeedInterleaved = Game.System("Bench/SeedInterleaved", {
      commands: Game.System.commands(Game.System.spawns(Health, Hot, Marker))
    }, ({ commands }) => {
      for (let i = 0; i < N; i++) {
        let cmd = Game.Command.spawn([Health, i])
        if ((i & 1) !== 0) cmd = Game.Command.extend(cmd, [Hot, {}])
        if ((i & 2) !== 0) cmd = Game.Command.extend(cmd, [Marker, {}])
        commands.spawn(cmd)
      }
    })
    runtime.tick(Game.Schedule(SeedInterleaved, Game.Schedule.applyDeferred()))
    const StepOrdered = Game.System("Bench/StepOrdered", {
      queries: {
        units: Game.Query({
          selection: {
            health: Game.Query.write(Health),
            hot: Game.Query.optional(Hot)
          }
        })
      },
      resources: { sum: Game.System.writeResource(Sum) }
    }, ({ queries, resources }) => {
      let total = 0
      queries.units.eachById((batch, i) => {
        const next = batch.health[i]! + (batch.hot !== undefined ? 2 : 1)
        batch.health[i] = next
        total += next
      })
      resources.sum.set(total)
    })
    const schedule = Game.Schedule(StepOrdered)
    return { run: () => runtime.tick(schedule) }
  }
}

const rows: BenchCase = {
  name: "query/rows-10k",
  description: "Read 10k entities into plain rows (a required and an optional slot each), as a view layer does once a frame",
  setup: () => {
    const runtime = makeRuntime()
    populate(runtime, N, N)
    const Rows = Game.System("Bench/Rows", {
      queries: { movers: Game.Query({ selection: { position: Game.Query.read(Position), velocity: Game.Query.optional(Velocity) }, without: [Static] }) },
      resources: { sum: Game.System.writeResource(Sum) }
    }, ({ queries, resources }) => {
      let total = 0
      for (const row of queries.movers.rows()) total += row.values.position.x + (row.values.velocity?.x ?? 0)
      resources.sum.set(total)
    })
    const schedule = Game.Schedule(Rows)
    return { run: () => runtime.tick(schedule) }
  }
}

const iterateWrite: BenchCase = {
  name: "query/iterate-write-10k",
  description: "Integrate velocity into position on 10k entities",
  critical: true,
  // Without the flag a process settles on one of two speeds up to about 90% apart here, on identical code
  // (0.060 or 0.105 ms on an M1 with Node 22): the system writes a new `{ x, y }` per row, and V8 pretenures
  // that literal in some processes and not in others. How often depends on the checkout, so one side of a
  // comparison can stay on the slow speed in every process.
  v8Flags: steadyAllocation,
  setup: () => {
    const runtime = makeRuntime()
    populate(runtime, N, 0)
    const Move = Game.System("Bench/Move", { queries: { movers: Movers } }, ({ queries }) => {
      for (const { count, position, velocity } of queries.movers.each()) {
        for (let i = 0; i < count; i++) {
          const p = position[i]!
          const v = velocity[i]!
          position[i] = { x: p.x + v.x, y: p.y + v.y }
        }
      }
    })
    const schedule = Game.Schedule(Move)
    return { run: () => runtime.tick(schedule) }
  }
}

const numberWrite: BenchCase = {
  name: "query/number-write-10k",
  description: "Write a number component (Health) on 10k entities",
  // A process settles on one of two speeds about 35% apart here (0.056 or 0.075 ms on an M1), on identical code.
  timeTolerance: 0.5,
  setup: () => {
    const runtime = makeRuntime()
    populate(runtime, N, 0)
    const Decay = Game.System("Bench/Decay", {
      queries: { healths: Game.Query({ selection: { health: Game.Query.write(Health) } }) }
    }, ({ queries }) => {
      for (const { count, health } of queries.healths.each()) {
        for (let i = 0; i < count; i++) health[i] = health[i]! - 0.5
      }
    })
    const schedule = Game.Schedule(Decay)
    return { run: () => runtime.tick(schedule) }
  }
}

const transform: BenchCase = {
  name: "query/transform-100k",
  description: "Update one numeric column across 100k entities (full chunks and partial tail)",
  setup: () => {
    const runtime = makeRuntime()
    populate(runtime, 100_000, 0)
    const Decay = Game.System("Bench/Transform", {
      queries: { healths: Game.Query({ selection: { health: Game.Query.write(Health) } }) }
    }, ({ queries }) => {
      for (const { count, health } of queries.healths.each()) {
        for (let i = 0; i < count; i++) health[i] = health[i]! - 0.5
      }
    })
    const schedule = Game.Schedule(Decay)
    return { run: () => runtime.tick(schedule) }
  }
}

const inlineTransforms: BenchCase = {
  name: "query/inline-transforms-100k",
  description: "Update two numeric columns with a shared rate across 100k entities",
  setup: () => {
    const X = Descriptor.TransientComponent(0)("Inline/X")
    const Y = Descriptor.TransientComponent(0)("Inline/Y")
    const Rate = Descriptor.TransientComponent(0)("Inline/Rate")
    const G = Schema.bind(Schema.fragment({ components: { X, Y, Rate } }), Schema.defineRoot("Inline"))
    const runtime = G.Runtime.make({ services: G.Runtime.services() }).value
    const Seed = G.System("Inline/Seed", {
      commands: G.System.commands(G.System.spawns(X, Y, Rate))
    }, ({ commands }) => {
      for (let i = 0; i < 100_000; i++) commands.spawn(G.Command.spawn([X, i], [Y, -i], [Rate, 1 + i % 7]))
    })
    const seed = runtime.tick(G.Schedule(Seed, G.Schedule.applyDeferred()))
    if (!seed.ok) throw new Error("Failed to seed inline benchmark")
    const Move = G.System("Inline/Move", {
      queries: { movers: G.Query({ selection: { x: G.Query.write(X), y: G.Query.write(Y), rate: G.Query.read(Rate) } }) }
    }, ({ queries: { movers } }) => {
      for (const { count, x, y, rate } of movers.each()) {
        for (let i = 0; i < count; i++) {
          const r = rate[i]!
          x[i] = x[i]! + r
          y[i] = y[i]! - r
        }
      }
    })
    const schedule = G.Schedule(Move)
    return { run: () => runtime.tick(schedule) }
  }
}

const integrate: BenchCase = {
  name: "query/scaled-add-100k",
  description: "Apply a scaled numeric update to 100k independent entities",
  setup: () => {
    const runtime = makeRuntime()
    populate(runtime, 100_000, 0)
    const Decay = Game.System("Bench/Scaled", {
      queries: { healths: Game.Query({ selection: { health: Game.Query.write(Health) } }) }
    }, ({ queries }) => {
      for (const { count, health } of queries.healths.each()) {
        for (let i = 0; i < count; i++) health[i] = health[i]! + health[i]! * -0.000001
      }
    })
    const schedule = Game.Schedule(Decay)
    return { run: () => runtime.tick(schedule) }
  }
}

const structMove: BenchCase = {
  name: "query/struct-move-100k",
  description: "Integrate SoA struct velocity into SoA struct position across 100k entities",
  critical: true,
  setup: () => {
    const Pos = Descriptor.TransientComponent({ x: 0, y: 0 })("StructBench/Pos")
    const Vel = Descriptor.TransientComponent({ x: 0, y: 0 })("StructBench/Vel")
    const G = Schema.bind(Schema.fragment({ components: { Pos, Vel } }), Schema.defineRoot("StructBench"))
    const runtime = G.Runtime.make({ services: G.Runtime.services() }).value
    const Seed = G.System("StructBench/Seed", {
      commands: G.System.commands(G.System.spawns(Pos, Vel))
    }, ({ commands }) => {
      for (let i = 0; i < 100_000; i++) {
        commands.spawn(G.Command.spawn([Pos, { x: i, y: -i }], [Vel, { x: 1 + (i & 7), y: -1 - (i & 3) }]))
      }
    })
    if (!runtime.tick(G.Schedule(Seed, G.Schedule.applyDeferred())).ok) throw new Error("Failed to seed struct benchmark")
    const Move = G.System("StructBench/Move", {
      queries: { movers: G.Query({ selection: { pos: G.Query.write(Pos), vel: G.Query.read(Vel) } }) }
    }, ({ queries }) => {
      for (const { count, pos, vel } of queries.movers.each()) {
        const px = pos.x, py = pos.y, vx = vel.x, vy = vel.y
        for (let i = 0; i < count; i++) {
          px[i] = px[i]! + vx[i]!
          py[i] = py[i]! + vy[i]!
        }
      }
    })
    const schedule = G.Schedule(Move)
    return { run: () => runtime.tick(schedule) }
  }
}

const setRaw: BenchCase = {
  name: "query/set-raw-10k",
  description: "Write position through its schema (setRaw) on 10k entities",
  setup: () => {
    const runtime = makeRuntime()
    populate(runtime, N, 0)
    const Move = Game.System("Bench/MoveRaw", { queries: { movers: Movers } }, ({ queries }) => {
      for (const { count, entities, position, velocity } of queries.movers.each()) {
        for (let i = 0; i < count; i++) {
          const p = position[i]!
          const v = velocity[i]!
          queries.movers.setRaw(entities[i]!, "position", { x: p.x + v.x, y: p.y + v.y })
        }
      }
    })
    const schedule = Game.Schedule(Move)
    return { run: () => runtime.tick(schedule) }
  }
}

const sparseSingle: BenchCase = {
  name: "query/single-in-20k-x1000",
  description: "Resolve a single player entity among 20k entities, 1000 schedule runs",
  setup: () => {
    const runtime = makeRuntime()
    populate(runtime, N, N)
    const SpawnPlayer = Game.System("Bench/SpawnPlayer", {
      commands: Game.System.commands(Game.System.spawns(Position, Player))
    }, ({ commands }) => {
      commands.spawn(Game.Command.spawn([Position, { x: 0, y: 0 }], [Player, {}]))
    })
    runtime.tick(Game.Schedule(SpawnPlayer, Game.Schedule.applyDeferred()))
    const PlayerQuery = Game.Query({
      selection: { position: Game.Query.write(Position) },
      with: [Player]
    })
    const MovePlayer = Game.System("Bench/MovePlayer", { queries: { player: PlayerQuery } }, ({ queries }) => {
      const player = queries.player.single()
      if (player.ok) {
        queries.player.update(player.value, "position", (position) => ({ x: position.x + 1, y: position.y }))
      }
    })
    const schedule = Game.Schedule(MovePlayer)
    return {
      run: () => {
        for (let index = 0; index < 1000; index++) {
          runtime.tick(schedule)
        }
      }
    }
  }
}

const changedFilter: BenchCase = {
  name: "query/changed-100-of-10k-x20",
  description: "Write 100 of 10k positions and read the changed set from another system, 20 runs",
  setup: () => {
    const runtime = makeRuntime()
    populate(runtime, N, 0)
    const TagHot = Game.System("Bench/TagHot", {
      queries: { movers: ReadMovers },
      commands: Game.System.commands(Game.System.inserts(Hot))
    }, ({ queries, commands }) => {
      let left = 100
      for (const { count, entities } of queries.movers.each()) {
        const take = count < left ? count : left
        for (let i = 0; i < take; i++) commands.insert(entities[i]!, [Hot, {}])
        left -= take
        if (left === 0) break
      }
    })
    runtime.tick(Game.Schedule(TagHot, Game.Schedule.applyDeferred()))
    const Writer = Game.System("Bench/WriteHot", {
      queries: { hot: Game.Query({ selection: { position: Game.Query.write(Position) }, with: [Hot] }) }
    }, ({ queries }) => {
      for (const { count, position } of queries.hot.each()) {
        for (let i = 0; i < count; i++) {
          const p = position[i]!
          position[i] = { x: p.x + 1, y: p.y }
        }
      }
    })
    const Reader = Game.System("Bench/ReadChanged", {
      queries: {
        changed: Game.Query({
          selection: { position: Game.Query.read(Position) },
          filters: [Game.Query.changed(Position)]
        })
      },
      resources: { sum: Game.System.writeResource(Sum) }
    }, ({ queries, resources }) => {
      let total = 0
      for (const { count, position } of queries.changed.each()) {
        for (let i = 0; i < count; i++) total += position[i]!.x
      }
      resources.sum.set(total)
    })
    const schedule = Game.Schedule(Writer, Reader)
    return {
      run: () => {
        for (let index = 0; index < 20; index++) runtime.tick(schedule)
      }
    }
  }
}

const changedWriteLookup: BenchCase = {
  name: "query/changed-write-lookup-500-of-10k-x20",
  description: "Write two held columns of a 500-row changed batch, reading another row through a second query per row, 20 runs",
  setup: () => {
    const runtime = makeRuntime()
    populate(runtime, N, 0)
    const Hurt = Game.System("Bench/Hurt", {
      queries: { all: Game.Query({ selection: { health: Game.Query.write(Health) } }) }
    }, ({ queries }) => {
      let left = 500
      for (const { count, health } of queries.all.each()) {
        const take = count < left ? count : left
        for (let i = 0; i < take; i++) health[i] = health[i]! - 1
        left -= take
        if (left === 0) break
      }
    })
    // The changed filter matches 500 of a chunk's 4096 rows, so the batch is staged: its columns are copies, written
    // back when another call reads the same component and at commit. Both write columns are taken out once and kept.
    const Recoil = Game.System("Bench/Recoil", {
      queries: {
        hurt: Game.Query({
          selection: { health: Game.Query.read(Health), position: Game.Query.write(Position), velocity: Game.Query.write(Velocity) },
          filters: [Game.Query.changed(Health)]
        }),
        movers: ReadMovers
      }
    }, ({ queries }) => {
      for (const { count, entities, health, position, velocity } of queries.hurt.each()) {
        for (let i = 0; i < count; i++) {
          const found = queries.movers.get(entities[i === 0 ? count - 1 : i - 1]!)
          if (!found.ok) continue
          const near = queries.movers.read(found.value, "position")
          const p = position[i]!
          position[i] = { x: (p.x + near.x) / 2, y: p.y }
          velocity[i] = { x: health[i]! > 0 ? 1 : 0, y: 1 }
        }
      }
    })
    const schedule = Game.Schedule(Hurt, Recoil)
    return {
      run: () => {
        for (let index = 0; index < 20; index++) runtime.tick(schedule)
      }
    }
  }
}

const changedWriteRepeatEach: BenchCase = {
  name: "query/changed-write-repeat-each-500-of-10k-x100",
  description: "Call each() 100 times in one run on a 500-row changed batch, reading its write column and assigning one row per call",
  setup: () => {
    const runtime = makeRuntime()
    populate(runtime, N, 0)
    const Hurt = Game.System("Bench/Hurt", {
      queries: { all: Game.Query({ selection: { health: Game.Query.write(Health) } }) }
    }, ({ queries }) => {
      let left = 500
      for (const { count, health } of queries.all.each()) {
        const take = count < left ? count : left
        for (let i = 0; i < take; i++) health[i] = health[i]! - 1
        left -= take
        if (left === 0) break
      }
    })
    // A solver that makes passes over the rows it has to handle, asking the query for them at every pass. The batch
    // is staged (500 of a chunk's 4096 rows), so a pass must cost no more than the first, however many came before.
    // It writes numbers only: a case that makes an object per row can settle on two speeds (see `v8Flags`).
    const Settle = Game.System("Bench/Settle", {
      queries: {
        hurt: Game.Query({ selection: { health: Game.Query.write(Health) }, filters: [Game.Query.changed(Health)] })
      },
      resources: { sum: Game.System.writeResource(Sum) }
    }, ({ queries, resources }) => {
      let total = 0
      for (let pass = 0; pass < 100; pass++) {
        for (const { count, health } of queries.hurt.each()) {
          for (let i = 0; i < count; i++) total += health[i]!
          const at = pass % count
          health[at] = health[at]! + 1
        }
      }
      resources.sum.set(total)
    })
    const schedule = Game.Schedule(Hurt, Settle)
    return {
      run: () => {
        runtime.tick(schedule)
      }
    }
  }
}

const churn: BenchCase = {
  name: "structural/insert-remove-1k",
  description: "Toggle a marker component on 1k of 10k entities per run",
  setup: () => {
    const runtime = makeRuntime()
    populate(runtime, N, 0)
    const TagHot = Game.System("Bench/TagChurn", {
      queries: { movers: ReadMovers },
      commands: Game.System.commands(Game.System.inserts(Hot))
    }, ({ queries, commands }) => {
      let left = 1_000
      for (const { count, entities } of queries.movers.each()) {
        const take = count < left ? count : left
        for (let i = 0; i < take; i++) commands.insert(entities[i]!, [Hot, {}])
        left -= take
        if (left === 0) break
      }
    })
    runtime.tick(Game.Schedule(TagHot, Game.Schedule.applyDeferred()))
    const Toggle = Game.System("Bench/ToggleMarker", {
      queries: {
        unmarked: Game.Query({ selection: { hot: Game.Query.read(Hot) }, without: [Marker] }),
        marked: Game.Query({ selection: { hot: Game.Query.read(Hot), marker: Game.Query.read(Marker) } })
      },
      commands: Game.System.commands(Game.System.inserts(Marker), Game.System.removes(Marker))
    }, ({ queries, commands }) => {
      for (const { count, entities } of queries.unmarked.each()) {
        for (let i = 0; i < count; i++) commands.insert(entities[i]!, [Marker, {}])
      }
      for (const { count, entities } of queries.marked.each()) {
        for (let i = 0; i < count; i++) commands.remove(entities[i]!, Marker)
      }
    })
    const schedule = Game.Schedule(Toggle, Game.Schedule.applyDeferred())
    return { run: () => runtime.tick(schedule) }
  }
}

const rotateBlock: BenchCase = {
  name: "structural/rotate-256",
  description: "Replace a block of 256 live actors and read the ordered result after the flush",
  setup: () => {
    const runtime = makeRuntime()
    populate(runtime, 256, 0)
    const Cycle = Game.System("Bench/Rotate", {
      queries: { movers: ReadMovers },
      commands: Game.System.commands(Game.System.spawns(Position, Velocity), Game.System.despawns(Position))
    }, ({ queries, commands }) => {
      for (const { count, entities } of queries.movers.each()) {
        for (let i = 0; i < count; i++) {
          const id = entities[i]!
          commands.despawn(id)
          commands.spawn(Game.Command.spawn([Position, { x: id, y: 0 }], [Velocity, { x: 1, y: 1 }]))
        }
      }
    })
    const Verify = Game.System("Bench/Rotated", { queries: { movers: ReadMovers } }, ({ queries }) => {
      const batches = queries.movers.each()
      let total = 0
      let firstId = -1
      let firstX = 0
      let lastId = -1
      for (const { count, entities, position } of batches) {
        if (count === 0) continue
        if (firstId < 0) {
          firstId = entities[0]!
          firstX = position[0]!.x
        }
        lastId = entities[count - 1]!
        total += count
      }
      if (total !== 256 || lastId !== firstId + 255 || firstX !== firstId - 256) {
        throw new Error("Replacement block lost its order or addressed the wrong occupant")
      }
    })
    const schedule = Game.Schedule(Cycle, Game.Schedule.applyDeferred(), Verify)
    return { run: () => runtime.tick(schedule) }
  }
}

const scheduleOverhead: BenchCase = {
  name: "schedule/100-systems-x10",
  description: "Run a schedule of 100 small systems (one resource read each) 10 times",
  setup: () => {
    const runtime = makeRuntime()
    const systems = Array.from({ length: 100 }, (_, index) =>
      Game.System(`Bench/Tiny${index}`, { resources: { sum: Game.System.readResource(Sum) } }, ({ resources }) =>
        {
          if (resources.sum.get() < 0) throw new Error("unreachable")
        }))
    const schedule = Game.Schedule(...systems)
    return {
      run: () => {
        for (let index = 0; index < 10; index++) {
          runtime.tick(schedule)
        }
      }
    }
  }
}

const longOrdered: BenchCase = {
  name: "schedule/150-systems-thistick-x10",
  description: "tryTick a 150-system schedule (12 groups of 10 command writers, each followed by applyDeferred(), and 30 thisTick query and event readers) 10 times: the runtime order check plus the run",
  critical: true,
  setup: () => {
    const runtime = makeRuntime()
    const entries: Array<ScheduleEntry> = []
    for (let group = 0; group < 12; group++) {
      for (let slot = 0; slot < 10; slot++) {
        // Only the first group changes what the readers match; the check still weighs every writer.
        entries.push(group === 0
          ? Game.System(`Bench/Long${group}_${slot}`, { commands: Game.System.commands(Game.System.inserts(Hot), Game.System.removes(Hot)) }, () => {})
          : Game.System(`Bench/Long${group}_${slot}`, { commands: Game.System.commands(Game.System.inserts(Static), Game.System.removes(Static)) }, () => {}))
      }
      entries.push(Game.Schedule.applyDeferred())
      for (let reader = 0; reader < 2; reader++) {
        entries.push(Game.System(`Bench/LongRead${group}_${reader}`, {
          queries: { hot: Game.System.thisTick(Game.Query({ selection: { position: Game.Query.read(Position) }, with: [Hot] })) }
        }, ({ queries }) => {
          if (queries.hot.each().length < 0) throw new Error("unreachable")
        }))
      }
      if (group % 2 === 0) {
        entries.push(Game.System(`Bench/LongPing${group}`, { events: { ping: Game.System.thisTick(Game.System.readEvent(Ping)) } }, ({ events }) => {
          if (events.ping.all().length < 0) throw new Error("unreachable")
        }))
      }
    }
    const schedule = Game.Schedule(...entries)
    return {
      run: () => {
        for (let index = 0; index < 10; index++) {
          const result = runtime.tryTick(schedule)
          if (!result.ok) throw new Error(JSON.stringify(result.error))
        }
      }
    }
  }
}

const lookupGet: BenchCase = {
  name: "lookup/get-10k",
  description: "Resolve 10k stored entity ids through a declared 2-component query's get",
  setup: () => {
    const runtime = makeRuntime()
    const ids: Array<Id> = []
    const SpawnTracked = Game.System("Bench/SpawnTracked", {
      commands: Game.System.commands(Game.System.spawns(Position, Velocity))
    }, ({ commands }) => {
      for (let index = 0; index < N; index++) {
        ids.push(commands.spawn(Game.Command.spawn([Position, { x: index, y: 0 }], [Velocity, { x: 1, y: 0 }])))
      }
    })
    runtime.tick(Game.Schedule(SpawnTracked, Game.Schedule.applyDeferred()))
    const Resolve = Game.System("Bench/Resolve", {
      queries: { movers: ReadMovers },
      resources: { sum: Game.System.writeResource(Sum) }
    }, ({ queries, resources }) => {
      let total = 0
      for (const id of ids) {
        const match = queries.movers.get(id)
        if (match.ok) total += queries.movers.read(match.value, "position").x
      }
      resources.sum.set(total)
    })
    const schedule = Game.Schedule(Resolve)
    return { run: () => runtime.tick(schedule) }
  }
}

const events: BenchCase = {
  name: "events/emit-read-10k",
  description: "Emit 10k events, advance the event buffer, read them back",
  setup: () => {
    const runtime = makeRuntime()
    const Emit = Game.System("Bench/Emit", { events: { ping: Game.System.writeEvent(Ping) } }, ({ events }) =>
      {
        for (let index = 0; index < N; index++) events.ping.emit(index)
      })
    const Read = Game.System("Bench/Read", {
      events: { ping: Game.System.readEvent(Ping) },
      resources: { sum: Game.System.writeResource(Sum) }
    }, ({ events, resources }) => {
      let total = 0
      for (const value of events.ping.all()) total += value
      resources.sum.set(total)
    })
    const schedule = Game.Schedule(Emit, Read)
    return { run: () => runtime.tick(schedule) }
  }
}

const hostEvents: BenchCase = {
  name: "events/host-reader-10k",
  description: "Emit 10k events, then take them from a host reader (runtime.events)",
  setup: () => {
    const runtime = makeRuntime()
    const Emit = Game.System("Bench/HostEmit", { events: { ping: Game.System.writeEvent(Ping) } }, ({ events }) =>
      {
        for (let index = 0; index < N; index++) events.ping.emit(index)
      })
    const pings = runtime.events(Ping)
    const schedule = Game.Schedule(Emit)
    let total = 0
    return {
      run: () => {
        if (!runtime.tick(schedule).ok) throw new Error("the emit tick failed")
        for (const record of pings.take()) total += record.value
        if (total < 0) throw new Error("unreachable")
      }
    }
  }
}

const hierarchy: BenchCase = {
  name: "relations/descendants-100x100",
  description: "Traverse descendants of 100 roots with 100 children each",
  setup: () => {
    const runtime = makeRuntime()
    const roots: Array<Id> = []
    const SpawnRoots = Game.System("Bench/SpawnRoots", {
      commands: Game.System.commands(Game.System.spawns(Position))
    }, ({ commands }) => {
      for (let index = 0; index < 100; index++) {
        roots.push(commands.spawn(Game.Command.spawn([Position, { x: index, y: 0 }])))
      }
    })
    const SpawnChildren = Game.System("Bench/SpawnChildren", {
      commands: Game.System.commands(Game.System.spawns(Health), Game.System.relates(ChildOf))
    }, ({ commands }) => {
      for (const root of roots) {
        for (let index = 0; index < 100; index++) {
          commands.spawn(Game.Command.relate(Game.Command.spawn([Health, index]), ChildOf, root))
        }
      }
    })
    runtime.tick(Game.Schedule(
      SpawnRoots,
      Game.Schedule.applyDeferred(),
      SpawnChildren,
      Game.Schedule.applyDeferred()
    ))
    const Traverse = Game.System("Bench/Traverse", { resources: { sum: Game.System.writeResource(Sum) } }, ({ lookup, resources }) =>
      {
        let total = 0
        for (const root of roots) {
          const descendants = lookup.descendants(root, ChildOf)
          if (descendants.ok) total += descendants.value.length
        }
        resources.sum.set(total)
      })
    const schedule = Game.Schedule(Traverse)
    return { run: () => runtime.tick(schedule) }
  }
}

const snapshotChecksum: BenchCase = {
  name: "snapshot/checksum-10k",
  description: "Encode and canonically hash 10k entities after a numeric update",
  setup: () => {
    const runtime = makeRuntime()
    populate(runtime, N, 0)
    const Change = Game.System("Bench/ChangeHealth", {
      queries: { actors: Game.Query({ selection: { health: Game.Query.write(Health) } }) }
    }, ({ queries }) => {
      for (const { count, health } of queries.actors.each()) {
        for (let i = 0; i < count; i++) health[i] = health[i]! - 0.25
      }
    })
    const frame = Game.Schedule(Change)
    return {
      prepare: () => runtime.tick(frame),
      run: () => {
        if (!Snapshot.checksum(runtime).ok) throw new Error("Failed to checksum benchmark world")
      }
    }
  }
}

const snapshotRoundTrip: BenchCase = {
  name: "snapshot/json-roundtrip-10k",
  description: "Snapshot 10k entities, JSON stringify/parse, and restore",
  setup: () => {
    const runtime = makeRuntime()
    populate(runtime, N, 0)
    // A frame between runs, as between a game's loads.
    const frame = Game.Schedule(Game.Schedule.applyDeferred())
    return {
      prepare: () => runtime.tick(frame),
      run: () => {
        const restored = Snapshot.restore(runtime, JSON.parse(JSON.stringify(worldOf(Snapshot.save(runtime)))))
        if (!restored.ok) throw new Error("snapshot round-trip failed")
      }
    }
  }
}

/**
 * One game-like frame: 50 systems over 5k entities of mixed shapes, with
 * per-frame spawns and despawns, events, change filters, and resource writes.
 */
const frame: BenchCase = {
  name: "frame/50-systems-5k",
  description: "A game-like frame: 50 systems, 5k entities, 100 spawns and despawns per frame",
  critical: true,
  setup: () => {
    const runtime = makeRuntime()
    populate(runtime, 2_500, 2_500)
    const Movers2 = Movers
    const movement = Array.from({ length: 15 }, (_, index) =>
      Game.System(`Frame/Move${index}`, { queries: { movers: Movers2 } }, ({ queries }) => {
        for (const { count, position } of queries.movers.each()) {
          for (let i = 0; i < count; i++) {
            const p = position[i]!
            if ((p.x + index) % 15 === 0) {
              position[i] = { x: p.x + 1, y: p.y }
            }
          }
        }
      }))
    const readers = Array.from({ length: 15 }, (_, index) =>
      Game.System(`Frame/Read${index}`, {
        queries: {
          statics: Game.Query({ selection: { position: Game.Query.read(Position) }, with: [Static] }),
          changed: Game.Query({ selection: { position: Game.Query.read(Position) }, filters: [Game.Query.changed(Position)] })
        },
        resources: { sum: Game.System.writeResource(Sum) }
      }, ({ queries, resources }) => {
        let total = queries.changed.count()
        if (index % 5 === 0) {
          for (const { count, position } of queries.statics.each()) {
            for (let i = 0; i < count; i++) total += position[i]!.x
          }
        }
        resources.sum.set(total)
      }))
    const eventWriters = Array.from({ length: 5 }, (_, index) =>
      Game.System(`Frame/Emit${index}`, { events: { ping: Game.System.writeEvent(Ping) } }, ({ events }) => {
        for (let count = 0; count < 20; count++) events.ping.emit(count + index)
      }))
    const eventReaders = Array.from({ length: 5 }, (_, index) =>
      Game.System(`Frame/Listen${index}`, {
        events: { ping: Game.System.readEvent(Ping) },
        resources: { sum: Game.System.writeResource(Sum) }
      }, ({ events, resources }) => {
        let total = index
        for (const value of events.ping.all()) total += value
        resources.sum.set(total)
      }))
    const Bullets = Game.Query({ selection: { health: Game.Query.read(Health) }, without: [Velocity] })
    const SpawnBullets = Game.System("Frame/SpawnBullets", {
      commands: Game.System.commands(Game.System.spawns(Position, Health))
    }, ({ commands }) => {
      for (let count = 0; count < 100; count++) {
        commands.spawn(Game.Command.spawn([Position, { x: count, y: 0 }], [Health, 1]))
      }
    })
    const DespawnBullets = Game.System("Frame/DespawnBullets", {
      queries: { bullets: Bullets },
      commands: Game.System.commands(Game.System.despawns(Health))
    }, ({ queries, commands }) => {
      for (const { count, entities } of queries.bullets.each()) {
        for (let i = 0; i < count; i++) commands.despawn(entities[i]!)
      }
    })
    const Cleanup = Game.System("Frame/Cleanup", {
      despawned: { entities: Game.System.readDespawned() },
      resources: { sum: Game.System.writeResource(Sum) }
    }, ({ despawned, resources }) => {
      resources.sum.set(despawned.entities.all().length)
    })
    const Hud = Game.System("Frame/Hud", { resources: { sum: Game.System.readResource(Sum) } }, ({ resources }) => {
      if (resources.sum.get() < -1) throw new Error("unreachable")
    })
    const schedule = Game.Schedule(
      DespawnBullets,
      SpawnBullets,
      ...movement,
      ...eventWriters,
      Game.Schedule.applyDeferred(),
      ...eventReaders,
      ...readers,
      Cleanup,
      Hud
    )
    return { run: () => runtime.tick(schedule) }
  }
}

const clockAdvance: BenchCase = {
  name: "clock/advance-1000",
  description: "Advance the validated simulation clock through 1000 fixed steps",
  setup: () => {
    const step = Clock.hz(60)
    const Time = Clock.resource("ClockBench/Time", step)
    const Game = Schema.bind(Schema.fragment({ resources: { Time } }), Root)
    const made = Game.Runtime.make({ services: Game.Runtime.services(), resources: { Time: Clock.start(step) } })
    if (!made.ok) throw new Error("initial clock is valid")
    const update = Game.Schedule(Clock.system(Game, { name: "ClockBench/Advance", resource: Time }))
    return { run: () => { for (let index = 0; index < 1000; index++) made.value.tick(update) } }
  }
}

// A separate schema, so adding the state leaves every other case's world unchanged.
const Motion = Descriptor.EntityState("Bench/Motion", {
  ground: {},
  air: Codecs.struct({ vy: Codecs.number })
}, { transitions: { ground: ["air"], air: ["ground"] } })
const StateRoot = Schema.defineRoot("Bench/State")
const StateGame = Schema.bind(Schema.fragment({ components: { Motion } }), StateRoot)

const entityStates: BenchCase = {
  name: "entity-state/update-transition-10k",
  description: "On 10k entity states, update an airborne speed each tick and move between ground and air when it runs out",
  setup: () => {
    const runtime = StateGame.Runtime.make({ services: StateGame.Runtime.services() }).value
    const Spawn = StateGame.System("Bench/SpawnMotion", {
      commands: StateGame.System.commands(StateGame.System.spawns(Motion))
    }, ({ commands }) => {
      for (let index = 0; index < N; index++) {
        commands.spawn(StateGame.Command.spawn([Motion, index % 4 === 0 ? { _tag: "ground" } : { _tag: "air", vy: index % 10 }]))
      }
    })
    runtime.tick(StateGame.Schedule(Spawn, StateGame.Schedule.applyDeferred()))
    const Fall = StateGame.System("Bench/Fall", {
      queries: { motions: StateGame.Query({ selection: { motion: StateGame.Query.write(Motion) } }) }
    }, ({ queries }) => {
      for (const { count, motion } of queries.motions.each()) {
        for (let i = 0; i < count; i++) {
          const cur = motion[i]!
          if (cur._tag === "ground") motion.transition(i, { from: "ground", to: "air", data: { vy: 9 } })
          else if (cur.vy <= 0) motion.transition(i, { from: "air", to: "ground" })
          else motion.update(i, { state: "air", data: (air) => ({ vy: air.vy - 1 }) })
        }
      }
    })
    const schedule = StateGame.Schedule(Fall)
    return { run: () => runtime.tick(schedule) }
  }
}

const MachineRoot = Schema.defineRoot("Bench/Machine")
// A separate schema, so adding the machine leaves every other case's world unchanged.
const MachineGame = Schema.bind(Schema.fragment({}), MachineRoot)
const Dialogue = MachineGame.StateMachine("Bench/Dialogue", {
  Closed: {},
  Open: Codecs.struct({ page: Codecs.integer, typed: Codecs.integer })
})

const machineUpdates: BenchCase = {
  name: "machine/update-10k",
  description: "Update the current state's fields of a game-wide machine 10k times in one system run",
  setup: () => {
    const runtime = MachineGame.Runtime.make({
      services: MachineGame.Runtime.services(),
      machines: MachineGame.Runtime.machines(MachineGame.Runtime.machine(Dialogue, { _tag: "Open", page: 0, typed: 0 }))
    }).value
    const Type = MachineGame.System("Bench/TypeDialogue", { machines: { dialogue: MachineGame.System.updateMachine(Dialogue) } }, ({ machines }) => {
      for (let index = 0; index < N; index++) {
        machines.dialogue.update({ state: "Open", data: (open) => ({ ...open, typed: open.typed + 1 }) })
      }
    })
    const schedule = MachineGame.Schedule(Type)
    return { run: () => runtime.tick(schedule) }
  }
}

const moveAll = Game.System("Bench/MoveAll", { queries: { movers: Movers } }, ({ queries }) => {
  for (const { count, position, velocity } of queries.movers.each()) {
    for (let i = 0; i < count; i++) {
      const p = position[i]!
      const v = velocity[i]!
      position[i] = { x: p.x + v.x, y: p.y + v.y }
    }
  }
})

const checkpointNumeric: BenchCase = {
  name: "checkpoint/numeric-10k",
  description: "Retain a checkpoint before a dense numeric update, including the partial final chunk",
  setup: () => {
    const runtime = makeRuntime()
    const checkpoints = Checkpoint.make(runtime)
    populate(runtime, N, 0)
    const Decay = Game.System("Bench/CheckpointNumeric", {
      queries: { healths: Game.Query({ selection: { health: Game.Query.write(Health) } }) }
    }, ({ queries }) => {
      for (const { count, health } of queries.healths.each()) {
        for (let i = 0; i < count; i++) health[i] = health[i]! + health[i]! * -0.000001
      }
    })
    const schedule = Game.Schedule(Decay)
    return {
      run: () => {
        checkpoints.take(schedule)
        return runtime.tick(schedule)
      }
    }
  }
}

const checkpointTick: BenchCase = {
  name: "checkpoint/take-tick-10k",
  description: "Take a checkpoint, then integrate velocity into position on 10k entities (compare query/iterate-write-10k)",
  setup: () => {
    const runtime = makeRuntime()
    const checkpoints = Checkpoint.make(runtime)
    populate(runtime, N, 0)
    const schedule = Game.Schedule(moveAll)
    return {
      run: () => {
        checkpoints.take(schedule)
        runtime.tick(schedule)
      }
    }
  }
}

const rollback: BenchCase = {
  name: "checkpoint/rollback-8-of-5k",
  description: "Tick 8 times with a checkpoint each, rewind to the first, and tick the 8 again: 5k movers among 5k statics",
  critical: true,
  // Two speeds without the flag, for the reason `query/iterate-write-10k` gives: on the CI runner two trees read
  // +27% and +39% apart without it and 0.78 against 0.79 ms with it.
  v8Flags: steadyAllocation,
  setup: () => {
    const runtime = makeRuntime()
    const checkpoints = Checkpoint.make(runtime)
    populate(runtime, N / 2, N / 2)
    const schedule = Game.Schedule(moveAll)
    const ahead = () => {
      const first = checkpoints.take(schedule)
      runtime.tick(schedule)
      for (let tick = 1; tick < 8; tick++) {
        checkpoints.take(schedule)
        runtime.tick(schedule)
      }
      return first
    }
    return {
      run: () => {
        if (!checkpoints.rewind(ahead()).ok) throw new Error("the first checkpoint must still be held")
        ahead()
      }
    }
  }
}

export const cases: ReadonlyArray<BenchCase> = [
  clockAdvance,
  spawn,
  despawn,
  iterateRead,
  iterateOptional,
  eachByIdBench,
  rows,
  iterateWrite,
  numberWrite,
  transform,
  inlineTransforms,
  integrate,
  structMove,
  setRaw,
  entityStates,
  machineUpdates,
  sparseSingle,
  changedFilter,
  changedWriteLookup,
  changedWriteRepeatEach,
  churn,
  rotateBlock,
  scheduleOverhead,
  longOrdered,
  lookupGet,
  events,
  hostEvents,
  hierarchy,
  snapshotChecksum,
  snapshotRoundTrip,
  frame,
  checkpointNumeric,
  checkpointTick,
  rollback
]
