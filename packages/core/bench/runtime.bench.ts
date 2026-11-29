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
import { Clock, Descriptor, Schema } from "@typeonce/ritmo"
import * as Codecs from "../test/codecs.ts"
import type * as Entity from "@typeonce/ritmo/Entity"
import type { ScheduleEntry } from "@typeonce/ritmo/Schedule"
import type { BenchCase } from "./harness.ts"
import { worldOf } from "../test/saved.ts"

const N = 10_000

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

type Id = Entity.EntityId<typeof Game.schema, typeof Root>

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
    }, ({ queries, commands }) =>
      {
        for (const entity of queries.movers.each()) {
          commands.despawn(entity)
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
      const { data } = queries.movers
      for (const entity of queries.movers.each()) {
        total += data.position.get(entity).x + data.velocity.get(entity).x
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
      const { data } = queries.all
      for (const entity of queries.all.each()) {
        total += data.position.get(entity).x + (data.velocity.get(entity)?.x ?? 0)
      }
      resources.sum.set(total)
    })
    const schedule = Game.Schedule(SumOptional)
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
  // Identical code settles on speeds up to about 70% apart here, and differently per CPU.
  timeTolerance: 1,
  setup: () => {
    const runtime = makeRuntime()
    populate(runtime, N, 0)
    const Move = Game.System("Bench/Move", { queries: { movers: Movers } }, ({ queries }) => {
      const { data } = queries.movers
      for (const entity of queries.movers.each()) {
        const velocity = data.velocity.get(entity)
        data.position.update(entity, (position) => ({ x: position.x + velocity.x, y: position.y + velocity.y }))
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
      const { data } = queries.healths
      for (const entity of queries.healths.each()) data.health.set(entity, data.health.get(entity) - 0.5)
    })
    const schedule = Game.Schedule(Decay)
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
      const { data } = queries.movers
      for (const entity of queries.movers.each()) {
        const position = data.position.get(entity)
        const velocity = data.velocity.get(entity)
        data.position.setRaw(entity, { x: position.x + velocity.x, y: position.y + velocity.y })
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
    const MovePlayer = Game.System("Bench/MovePlayer", { queries: { player: PlayerQuery } }, ({ queries }) =>
      {
        const player = queries.player.single()
        if (player.ok) {
          queries.player.data.position.update(player.value, (position) => ({ x: position.x + 1, y: position.y }))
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
    }, ({ queries, commands }) =>
      {
        let tagged = 0
        for (const entity of queries.movers.each()) {
          if (tagged++ >= 100) break
          commands.insert(entity.id, [Hot, {}])
        }
      })
    runtime.tick(Game.Schedule(TagHot, Game.Schedule.applyDeferred()))
    const Writer = Game.System("Bench/WriteHot", {
      queries: { hot: Game.Query({ selection: { position: Game.Query.write(Position) }, with: [Hot] }) }
    }, ({ queries }) => {
      const { data } = queries.hot
      for (const entity of queries.hot.each()) {
        data.position.update(entity, (position) => ({ x: position.x + 1, y: position.y }))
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
      const { data } = queries.changed
      for (const entity of queries.changed.each()) {
        total += data.position.get(entity).x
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

const churn: BenchCase = {
  name: "structural/insert-remove-1k",
  description: "Toggle a marker component on 1k of 10k entities per run",
  setup: () => {
    const runtime = makeRuntime()
    populate(runtime, N, 0)
    const TagHot = Game.System("Bench/TagChurn", {
      queries: { movers: ReadMovers },
      commands: Game.System.commands(Game.System.inserts(Hot))
    }, ({ queries, commands }) =>
      {
        let tagged = 0
        for (const entity of queries.movers.each()) {
          if (tagged++ >= 1_000) break
          commands.insert(entity.id, [Hot, {}])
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
      for (const entity of queries.unmarked.each()) {
        commands.insert(entity.id, [Marker, {}])
      }
      for (const entity of queries.marked.each()) {
        commands.remove(entity, Marker)
      }
    })
    const schedule = Game.Schedule(Toggle, Game.Schedule.applyDeferred())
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
    }, ({ queries, resources }) =>
      {
        let total = 0
        for (const id of ids) {
          const match = queries.movers.get(id)
          if (match.ok) total += queries.movers.data.position.get(match.value).x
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
        const restored = runtime.restore(JSON.parse(JSON.stringify(worldOf(runtime.snapshot()))))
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
        const { data } = queries.movers
        for (const entity of queries.movers.each()) {
          if ((data.position.get(entity).x + index) % 15 === 0) {
            data.position.update(entity, (position) => ({ x: position.x + 1, y: position.y }))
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
        let total = queries.changed.each().length
        if (index % 5 === 0) {
          const { data } = queries.statics
          for (const entity of queries.statics.each()) total += data.position.get(entity).x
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
      for (const entity of queries.bullets.each()) commands.despawn(entity)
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
      const { data } = queries.motions
      for (const entity of queries.motions.each()) {
        const motion = data.motion.get(entity)
        if (motion._tag === "ground") data.motion.transition(entity, { from: "ground", to: "air", data: { vy: 9 } })
        else if (motion.vy <= 0) data.motion.transition(entity, { from: "air", to: "ground" })
        else data.motion.update(entity, { state: "air", data: (air) => ({ vy: air.vy - 1 }) })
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
  const { data } = queries.movers
  for (const entity of queries.movers.each()) {
    const velocity = data.velocity.get(entity)
    data.position.update(entity, (position) => ({ x: position.x + velocity.x, y: position.y + velocity.y }))
  }
})

const checkpointTick: BenchCase = {
  name: "checkpoint/take-tick-10k",
  description: "Take a checkpoint, then integrate velocity into position on 10k entities (compare query/iterate-write-10k)",
  setup: () => {
    const runtime = makeRuntime()
    populate(runtime, N, 0)
    const schedule = Game.Schedule(moveAll)
    return {
      run: () => {
        runtime.checkpoint(schedule)
        runtime.tick(schedule)
      }
    }
  }
}

const rollback: BenchCase = {
  name: "checkpoint/rollback-8-of-5k",
  description: "Tick 8 times with a checkpoint each, rewind to the first, and tick the 8 again: 5k movers among 5k statics",
  critical: true,
  setup: () => {
    const runtime = makeRuntime()
    populate(runtime, N / 2, N / 2)
    const schedule = Game.Schedule(moveAll)
    const ahead = () => {
      const first = runtime.checkpoint(schedule)
      runtime.tick(schedule)
      for (let tick = 1; tick < 8; tick++) {
        runtime.checkpoint(schedule)
        runtime.tick(schedule)
      }
      return first
    }
    return {
      run: () => {
        if (!runtime.rewind(ahead()).ok) throw new Error("the first checkpoint must still be held")
        ahead()
      }
    }
  }
}

// ── Descriptor.NumericRecord ────────────────────────────────────────────
//
// The cases above keep the components they have always had, so each one
// measures the same game code from commit to commit. These repeat the ones
// whose cost depends on how a flat record of numbers is stored, with the
// components declared as `Descriptor.NumericRecord`: writes and rollback get
// cheaper, an optional read and `rows()` build an object per entity.

const NumPosition = Descriptor.NumericRecord("BenchNumeric/Position", ["x", "y"])
const NumVelocity = Descriptor.NumericRecord("BenchNumeric/Velocity", ["x", "y"])
const NumStatic = Descriptor.Tag("BenchNumeric/Static")
const NumSum = Descriptor.TransientResource<number>()("BenchNumeric/Sum")

const NumericRoot = Schema.defineRoot("BenchNumeric")
const Numeric = Schema.bind(Schema.fragment({
  components: { NumPosition, NumVelocity, NumStatic },
  resources: { NumSum }
}), NumericRoot)

const makeNumericRuntime = () => Numeric.Runtime.make({
  services: Numeric.Runtime.services(),
  resources: { NumSum: 0 }
}).value

const populateNumeric = (runtime: ReturnType<typeof makeNumericRuntime>, movers: number, statics: number): void => {
  const Spawn = Numeric.System("BenchNumeric/Spawn", {
    commands: Numeric.System.commands(Numeric.System.spawns(NumPosition, NumVelocity, NumStatic))
  }, ({ commands }) => {
    for (let index = 0; index < movers; index++) {
      commands.spawn(Numeric.Command.spawn([NumPosition, { x: index, y: index }], [NumVelocity, { x: 1, y: 1 }]))
    }
    for (let index = 0; index < statics; index++) {
      commands.spawn(Numeric.Command.spawn([NumPosition, { x: index, y: 0 }], [NumStatic, {}]))
    }
  })
  runtime.tick(Numeric.Schedule(Spawn, Numeric.Schedule.applyDeferred()))
}

const NumericMove = Numeric.System("BenchNumeric/Move", {
  queries: { movers: Numeric.Query({ selection: { position: Numeric.Query.write(NumPosition), velocity: Numeric.Query.read(NumVelocity) } }) }
}, ({ queries }) => {
  const { data } = queries.movers
  for (const entity of queries.movers.each()) {
    const velocity = data.velocity.get(entity)
    data.position.update(entity, (position) => ({ x: position.x + velocity.x, y: position.y + velocity.y }))
  }
})

const numericIterateRead: BenchCase = {
  name: "numeric/iterate-read-10k-of-20k",
  description: "Read 2 NumericRecord components on 10k matching entities in a 20k-entity world",
  critical: true,
  setup: () => {
    const runtime = makeNumericRuntime()
    populateNumeric(runtime, N, N)
    const SumPositions = Numeric.System("BenchNumeric/SumPositions", {
      queries: { movers: Numeric.Query({ selection: { position: Numeric.Query.read(NumPosition), velocity: Numeric.Query.read(NumVelocity) } }) },
      resources: { sum: Numeric.System.writeResource(NumSum) }
    }, ({ queries, resources }) => {
      let total = 0
      const { data } = queries.movers
      for (const entity of queries.movers.each()) {
        total += data.position.get(entity).x + data.velocity.get(entity).x
      }
      resources.sum.set(total)
    })
    const schedule = Numeric.Schedule(SumPositions)
    return { run: () => runtime.tick(schedule) }
  }
}

const numericIterateOptional: BenchCase = {
  name: "numeric/optional-read-20k",
  description: "Read a required and an optional NumericRecord component on 20k entities, half of which hold the optional one",
  setup: () => {
    const runtime = makeNumericRuntime()
    populateNumeric(runtime, N, N)
    const SumOptional = Numeric.System("BenchNumeric/SumOptional", {
      queries: { all: Numeric.Query({ selection: { position: Numeric.Query.read(NumPosition), velocity: Numeric.Query.optional(NumVelocity) } }) },
      resources: { sum: Numeric.System.writeResource(NumSum) }
    }, ({ queries, resources }) => {
      let total = 0
      const { data } = queries.all
      for (const entity of queries.all.each()) {
        total += data.position.get(entity).x + (data.velocity.get(entity)?.x ?? 0)
      }
      resources.sum.set(total)
    })
    const schedule = Numeric.Schedule(SumOptional)
    return { run: () => runtime.tick(schedule) }
  }
}

const numericRows: BenchCase = {
  name: "numeric/rows-10k",
  description: "Read 10k entities with NumericRecord components into plain rows (a required and an optional slot each)",
  setup: () => {
    const runtime = makeNumericRuntime()
    populateNumeric(runtime, N, N)
    const Rows = Numeric.System("BenchNumeric/Rows", {
      queries: { movers: Numeric.Query({ selection: { position: Numeric.Query.read(NumPosition), velocity: Numeric.Query.optional(NumVelocity) }, without: [NumStatic] }) },
      resources: { sum: Numeric.System.writeResource(NumSum) }
    }, ({ queries, resources }) => {
      let total = 0
      for (const row of queries.movers.rows()) total += row.values.position.x + (row.values.velocity?.x ?? 0)
      resources.sum.set(total)
    })
    const schedule = Numeric.Schedule(Rows)
    return { run: () => runtime.tick(schedule) }
  }
}

const numericIterateWrite: BenchCase = {
  name: "numeric/iterate-write-10k",
  description: "Integrate velocity into position on 10k entities, both NumericRecord components",
  critical: true,
  setup: () => {
    const runtime = makeNumericRuntime()
    populateNumeric(runtime, N, 0)
    const schedule = Numeric.Schedule(NumericMove)
    return { run: () => runtime.tick(schedule) }
  }
}

const numericRollback: BenchCase = {
  name: "numeric/rollback-8-of-5k",
  description: "Tick 8 times with a checkpoint each, rewind to the first, and tick the 8 again: 5k NumericRecord movers among 5k statics",
  critical: true,
  setup: () => {
    const runtime = makeNumericRuntime()
    populateNumeric(runtime, N / 2, N / 2)
    const schedule = Numeric.Schedule(NumericMove)
    const ahead = () => {
      const first = runtime.checkpoint(schedule)
      runtime.tick(schedule)
      for (let tick = 1; tick < 8; tick++) {
        runtime.checkpoint(schedule)
        runtime.tick(schedule)
      }
      return first
    }
    return {
      run: () => {
        if (!runtime.rewind(ahead()).ok) throw new Error("the first checkpoint must still be held")
        ahead()
      }
    }
  }
}

// Most games declare a NumericRecord with `meta` (units, ranges, hints). An
// option derives a new descriptor, which once lost the planar storage, so this
// repeats `numeric/iterate-write-10k` with both components carrying `meta`:
// its time and allocations should match that case's.
const MetaPosition = Descriptor.NumericRecord("BenchNumericMeta/Position", ["x", "y"], {
  meta: { x: { unit: "px", range: [-1e9, 1e9] }, y: { unit: "px", hint: "Down is positive." } }
})
const MetaVelocity = Descriptor.NumericRecord("BenchNumericMeta/Velocity", ["x", "y"], {
  meta: { x: { unit: "px/tick" }, y: { unit: "px/tick" } }
})
const NumericMeta = Schema.bind(Schema.fragment({ components: { MetaPosition, MetaVelocity } }), Schema.defineRoot("BenchNumericMeta"))

const numericMetaIterateWrite: BenchCase = {
  name: "numeric/iterate-write-meta-10k",
  description: "Integrate velocity into position on 10k entities, both NumericRecord components declared with meta",
  setup: () => {
    const runtime = NumericMeta.Runtime.make({ services: NumericMeta.Runtime.services() }).value
    const Spawn = NumericMeta.System("BenchNumericMeta/Spawn", {
      commands: NumericMeta.System.commands(NumericMeta.System.spawns(MetaPosition, MetaVelocity))
    }, ({ commands }) => {
      for (let index = 0; index < N; index++) {
        commands.spawn(NumericMeta.Command.spawn([MetaPosition, { x: index, y: index }], [MetaVelocity, { x: 1, y: 1 }]))
      }
    })
    runtime.tick(NumericMeta.Schedule(Spawn, NumericMeta.Schedule.applyDeferred()))
    const Move = NumericMeta.System("BenchNumericMeta/Move", {
      queries: { movers: NumericMeta.Query({ selection: { position: NumericMeta.Query.write(MetaPosition), velocity: NumericMeta.Query.read(MetaVelocity) } }) }
    }, ({ queries }) => {
      const { data } = queries.movers
      for (const entity of queries.movers.each()) {
        const velocity = data.velocity.get(entity)
        data.position.update(entity, (position) => ({ x: position.x + velocity.x, y: position.y + velocity.y }))
      }
    })
    const schedule = NumericMeta.Schedule(Move)
    return { run: () => runtime.tick(schedule) }
  }
}

// What a NumericRecord read costs when the value leaves the loop. Its `get()`
// builds a new object from the typed-array columns on every read; an ordinary
// component hands out the object it stores. A loop that only reads fields lets
// V8 drop that object (the cases above), but a game that keeps the value or
// passes it on (to a helper, a list, a view) pays for each one. These two read
// the same 10k positions and keep every value in an array the case holds, once
// stored as an ordinary component and once as a NumericRecord.
const keptOrdinary: Array<unknown> = []
const ordinaryReadKept: BenchCase = {
  name: "query/read-kept-10k-of-20k",
  description: "Read the position of 10k matching entities in a 20k-entity world and keep each value (an ordinary component hands out its stored object)",
  setup: () => {
    const runtime = makeRuntime()
    populate(runtime, N, N)
    const KeepPositions = Game.System("Bench/KeepPositions", { queries: { movers: ReadMovers } }, ({ queries }) => {
      keptOrdinary.length = 0
      const { data } = queries.movers
      for (const entity of queries.movers.each()) keptOrdinary.push(data.position.get(entity))
    })
    const schedule = Game.Schedule(KeepPositions)
    return { run: () => runtime.tick(schedule) }
  }
}

const keptNumeric: Array<unknown> = []
const numericReadKept: BenchCase = {
  name: "numeric/read-kept-10k-of-20k",
  description: "Read the position of 10k matching entities in a 20k-entity world and keep each value (a NumericRecord builds a new object per read)",
  setup: () => {
    const runtime = makeNumericRuntime()
    populateNumeric(runtime, N, N)
    const KeepPositions = Numeric.System("BenchNumeric/KeepPositions", {
      queries: { movers: Numeric.Query({ selection: { position: Numeric.Query.read(NumPosition), velocity: Numeric.Query.read(NumVelocity) } }) }
    }, ({ queries }) => {
      keptNumeric.length = 0
      const { data } = queries.movers
      for (const entity of queries.movers.each()) keptNumeric.push(data.position.get(entity))
    })
    const schedule = Numeric.Schedule(KeepPositions)
    return { run: () => runtime.tick(schedule) }
  }
}

export const cases: ReadonlyArray<BenchCase> = [
  clockAdvance,
  spawn,
  despawn,
  iterateRead,
  iterateOptional,
  rows,
  iterateWrite,
  numberWrite,
  setRaw,
  entityStates,
  machineUpdates,
  sparseSingle,
  changedFilter,
  churn,
  scheduleOverhead,
  longOrdered,
  lookupGet,
  events,
  hostEvents,
  hierarchy,
  snapshotRoundTrip,
  frame,
  checkpointTick,
  rollback,
  numericIterateRead,
  numericIterateOptional,
  numericRows,
  numericIterateWrite,
  numericRollback,
  numericMetaIterateWrite,
  ordinaryReadKept,
  numericReadKept
]
