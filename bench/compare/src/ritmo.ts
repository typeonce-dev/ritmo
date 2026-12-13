import { Descriptor, Schema } from "@typeonce/ritmo"
import type { Library } from "./cases.ts"

// Ritmo runs every case as a game would: declared systems in a schedule, one
// `runtime.tick(...)` per operation, commands landing at `applyDeferred()`.
const A = Descriptor.TransientComponent(0)("Bench/A")
const B = Descriptor.TransientComponent(0)("Bench/B")
const C = Descriptor.TransientComponent(0)("Bench/C")
const D = Descriptor.TransientComponent(0)("Bench/D")
const E = Descriptor.TransientComponent(0)("Bench/E")
const Data = Descriptor.TransientComponent(0)("Bench/Data")

// frag_iter's 26 shapes: one tag each, plus Data
const Tags = {
  TagA: Descriptor.TransientComponent<{}>()("Bench/TagA"),
  TagB: Descriptor.TransientComponent<{}>()("Bench/TagB"),
  TagC: Descriptor.TransientComponent<{}>()("Bench/TagC"),
  TagD: Descriptor.TransientComponent<{}>()("Bench/TagD"),
  TagE: Descriptor.TransientComponent<{}>()("Bench/TagE"),
  TagF: Descriptor.TransientComponent<{}>()("Bench/TagF"),
  TagG: Descriptor.TransientComponent<{}>()("Bench/TagG"),
  TagH: Descriptor.TransientComponent<{}>()("Bench/TagH"),
  TagI: Descriptor.TransientComponent<{}>()("Bench/TagI"),
  TagJ: Descriptor.TransientComponent<{}>()("Bench/TagJ"),
  TagK: Descriptor.TransientComponent<{}>()("Bench/TagK"),
  TagL: Descriptor.TransientComponent<{}>()("Bench/TagL"),
  TagM: Descriptor.TransientComponent<{}>()("Bench/TagM"),
  TagN: Descriptor.TransientComponent<{}>()("Bench/TagN"),
  TagO: Descriptor.TransientComponent<{}>()("Bench/TagO"),
  TagP: Descriptor.TransientComponent<{}>()("Bench/TagP"),
  TagQ: Descriptor.TransientComponent<{}>()("Bench/TagQ"),
  TagR: Descriptor.TransientComponent<{}>()("Bench/TagR"),
  TagS: Descriptor.TransientComponent<{}>()("Bench/TagS"),
  TagT: Descriptor.TransientComponent<{}>()("Bench/TagT"),
  TagU: Descriptor.TransientComponent<{}>()("Bench/TagU"),
  TagV: Descriptor.TransientComponent<{}>()("Bench/TagV"),
  TagW: Descriptor.TransientComponent<{}>()("Bench/TagW"),
  TagX: Descriptor.TransientComponent<{}>()("Bench/TagX"),
  TagY: Descriptor.TransientComponent<{}>()("Bench/TagY"),
  TagZ: Descriptor.TransientComponent<{}>()("Bench/TagZ"),
}

const Position = Descriptor.TransientComponent({ x: 0, y: 0 })("Bench/Position")
const Velocity = Descriptor.TransientComponent({ x: 0, y: 0 })("Bench/Velocity")

const Root = Schema.defineRoot("Bench")
const Game = Schema.bind(Schema.fragment({ components: { A, B, C, D, E, Data, Position, Velocity, ...Tags } }), Root)

const runtime = () => {
  const made = Game.Runtime.make({ services: Game.Runtime.services() })
  if (!made.ok) throw new Error("runtime")
  return made.value
}

const ok = (ticked: { readonly ok: boolean }) => {
  if (!ticked.ok) throw new Error("tick failed")
}

const DoubleA = Game.System("Bench/DoubleA", {
  queries: { all: Game.Query({ selection: { value: Game.Query.write(A) } }) }
}, ({ queries }) => {
  for (const { count, value } of queries.all.each()) {
    for (let i = 0; i < count; i++) value[i]! *= 2
  }
})
const DoubleB = Game.System("Bench/DoubleB", {
  queries: { all: Game.Query({ selection: { value: Game.Query.write(B) } }) }
}, ({ queries }) => {
  for (const { count, value } of queries.all.each()) {
    for (let i = 0; i < count; i++) value[i]! *= 2
  }
})
const DoubleC = Game.System("Bench/DoubleC", {
  queries: { all: Game.Query({ selection: { value: Game.Query.write(C) } }) }
}, ({ queries }) => {
  for (const { count, value } of queries.all.each()) {
    for (let i = 0; i < count; i++) value[i]! *= 2
  }
})
const DoubleD = Game.System("Bench/DoubleD", {
  queries: { all: Game.Query({ selection: { value: Game.Query.write(D) } }) }
}, ({ queries }) => {
  for (const { count, value } of queries.all.each()) {
    for (let i = 0; i < count; i++) value[i]! *= 2
  }
})
const DoubleE = Game.System("Bench/DoubleE", {
  queries: { all: Game.Query({ selection: { value: Game.Query.write(E) } }) }
}, ({ queries }) => {
  for (const { count, value } of queries.all.each()) {
    for (let i = 0; i < count; i++) value[i]! *= 2
  }
})
const DoubleData = Game.System("Bench/DoubleData", {
  queries: { all: Game.Query({ selection: { value: Game.Query.write(Data) } }) }
}, ({ queries }) => {
  for (const { count, value } of queries.all.each()) {
    for (let i = 0; i < count; i++) value[i]! *= 2
  }
})

const SwapAB = Game.System("Bench/SwapAB", {
  queries: { all: Game.Query({ selection: { left: Game.Query.write(A), right: Game.Query.write(B) } }) }
}, ({ queries }) => {
  for (const { count, left, right } of queries.all.each()) {
    for (let i = 0; i < count; i++) {
      const value = left[i]!
      left[i] = right[i]!
      right[i] = value
    }
  }
})
const SwapCD = Game.System("Bench/SwapCD", {
  queries: { all: Game.Query({ selection: { left: Game.Query.write(C), right: Game.Query.write(D) } }) }
}, ({ queries }) => {
  for (const { count, left, right } of queries.all.each()) {
    for (let i = 0; i < count; i++) {
      const value = left[i]!
      left[i] = right[i]!
      right[i] = value
    }
  }
})
const SwapCE = Game.System("Bench/SwapCE", {
  queries: { all: Game.Query({ selection: { left: Game.Query.write(C), right: Game.Query.write(E) } }) }
}, ({ queries }) => {
  for (const { count, left, right } of queries.all.each()) {
    for (let i = 0; i < count; i++) {
      const value = left[i]!
      left[i] = right[i]!
      right[i] = value
    }
  }
})

const SeedA = Game.System("Bench/SeedA", { commands: Game.System.commands(Game.System.spawns(A)) }, ({ commands }) => {
  for (let index = 0; index < 1000; index++) commands.spawn(Game.Command.spawn([A, 1]))
})

export const ritmo: Library = {
  packed_5: () => {
    const world = runtime()
    const Seed = Game.System("Bench/Seed", { commands: Game.System.commands(Game.System.spawns(A, B, C, D, E)) }, ({ commands }) => {
      for (let index = 0; index < 1000; index++) commands.spawn(Game.Command.spawn([A, 1], [B, 1], [C, 1], [D, 1], [E, 1]))
    })
    ok(world.tick(Game.Schedule(Seed, Game.Schedule.applyDeferred())))
    const schedule = Game.Schedule(DoubleA, DoubleB, DoubleC, DoubleD, DoubleE)
    return { run: () => ok(world.tick(schedule)) }
  },
  simple_iter: () => {
    const world = runtime()
    const Seed = Game.System("Bench/Seed", { commands: Game.System.commands(Game.System.spawns(A, B, C, D, E)) }, ({ commands }) => {
      for (let index = 0; index < 1000; index++) {
        commands.spawn(Game.Command.spawn([A, 1], [B, 1]))
        commands.spawn(Game.Command.spawn([A, 1], [B, 1], [C, 1]))
        commands.spawn(Game.Command.spawn([A, 1], [B, 1], [C, 1], [D, 1]))
        commands.spawn(Game.Command.spawn([A, 1], [B, 1], [C, 1], [E, 1]))
      }
    })
    ok(world.tick(Game.Schedule(Seed, Game.Schedule.applyDeferred())))
    const schedule = Game.Schedule(SwapAB, SwapCD, SwapCE)
    return { run: () => ok(world.tick(schedule)) }
  },
  frag_iter: () => {
    const world = runtime()
    const Seed = Game.System("Bench/Seed", { commands: Game.System.commands(Game.System.spawns(Data, ...Object.values(Tags))) }, ({ commands }) => {
      for (let index = 0; index < 100; index++) {
        commands.spawn(Game.Command.spawn([Tags.TagA, {}], [Data, 1]))
        commands.spawn(Game.Command.spawn([Tags.TagB, {}], [Data, 1]))
        commands.spawn(Game.Command.spawn([Tags.TagC, {}], [Data, 1]))
        commands.spawn(Game.Command.spawn([Tags.TagD, {}], [Data, 1]))
        commands.spawn(Game.Command.spawn([Tags.TagE, {}], [Data, 1]))
        commands.spawn(Game.Command.spawn([Tags.TagF, {}], [Data, 1]))
        commands.spawn(Game.Command.spawn([Tags.TagG, {}], [Data, 1]))
        commands.spawn(Game.Command.spawn([Tags.TagH, {}], [Data, 1]))
        commands.spawn(Game.Command.spawn([Tags.TagI, {}], [Data, 1]))
        commands.spawn(Game.Command.spawn([Tags.TagJ, {}], [Data, 1]))
        commands.spawn(Game.Command.spawn([Tags.TagK, {}], [Data, 1]))
        commands.spawn(Game.Command.spawn([Tags.TagL, {}], [Data, 1]))
        commands.spawn(Game.Command.spawn([Tags.TagM, {}], [Data, 1]))
        commands.spawn(Game.Command.spawn([Tags.TagN, {}], [Data, 1]))
        commands.spawn(Game.Command.spawn([Tags.TagO, {}], [Data, 1]))
        commands.spawn(Game.Command.spawn([Tags.TagP, {}], [Data, 1]))
        commands.spawn(Game.Command.spawn([Tags.TagQ, {}], [Data, 1]))
        commands.spawn(Game.Command.spawn([Tags.TagR, {}], [Data, 1]))
        commands.spawn(Game.Command.spawn([Tags.TagS, {}], [Data, 1]))
        commands.spawn(Game.Command.spawn([Tags.TagT, {}], [Data, 1]))
        commands.spawn(Game.Command.spawn([Tags.TagU, {}], [Data, 1]))
        commands.spawn(Game.Command.spawn([Tags.TagV, {}], [Data, 1]))
        commands.spawn(Game.Command.spawn([Tags.TagW, {}], [Data, 1]))
        commands.spawn(Game.Command.spawn([Tags.TagX, {}], [Data, 1]))
        commands.spawn(Game.Command.spawn([Tags.TagY, {}], [Data, 1]))
        commands.spawn(Game.Command.spawn([Tags.TagZ, {}], [Data, 1]))
      }
    })
    ok(world.tick(Game.Schedule(Seed, Game.Schedule.applyDeferred())))
    const schedule = Game.Schedule(DoubleData)
    return { run: () => ok(world.tick(schedule)) }
  },
  entity_cycle: () => {
    const world = runtime()
    ok(world.tick(Game.Schedule(SeedA, Game.Schedule.applyDeferred())))
    const Spawn = Game.System("Bench/SpawnB", {
      queries: { sources: Game.Query({ selection: { a: Game.Query.read(A) } }) },
      commands: Game.System.commands(Game.System.spawns(B))
    }, ({ queries, commands }) => {
      for (const { count } of queries.sources.each()) {
        for (let i = 0; i < count; i++) commands.spawn(Game.Command.spawn([B, 1]))
      }
    })
    const Despawn = Game.System("Bench/DespawnB", {
      queries: { spawned: Game.Query({ selection: { b: Game.Query.read(B) } }) },
      commands: Game.System.commands(Game.System.despawns(B))
    }, ({ queries, commands }) => {
      for (const { count, entities } of queries.spawned.each()) {
        for (let i = 0; i < count; i++) commands.despawn(entities[i]!)
      }
    })
    const schedule = Game.Schedule(Spawn, Game.Schedule.applyDeferred(), Despawn, Game.Schedule.applyDeferred())
    return { run: () => ok(world.tick(schedule)) }
  },
  add_remove: () => {
    const world = runtime()
    ok(world.tick(Game.Schedule(SeedA, Game.Schedule.applyDeferred())))
    const Add = Game.System("Bench/AddB", {
      queries: { sources: Game.Query({ selection: { a: Game.Query.read(A) } }) },
      commands: Game.System.commands(Game.System.inserts(B))
    }, ({ queries, commands }) => {
      for (const { count, entities } of queries.sources.each()) {
        for (let i = 0; i < count; i++) commands.insert(entities[i]!, [B, 1])
      }
    })
    const Remove = Game.System("Bench/RemoveB", {
      queries: { withB: Game.Query({ selection: { b: Game.Query.read(B) } }) },
      commands: Game.System.commands(Game.System.removes(B))
    }, ({ queries, commands }) => {
      for (const { count, entities } of queries.withB.each()) {
        for (let i = 0; i < count; i++) commands.remove(entities[i]!, B)
      }
    })
    const schedule = Game.Schedule(Add, Game.Schedule.applyDeferred(), Remove, Game.Schedule.applyDeferred())
    return { run: () => ok(world.tick(schedule)) }
  },
  move: () => {
    const world = runtime()
    const Seed = Game.System("Bench/Seed", { commands: Game.System.commands(Game.System.spawns(Position, Velocity)) }, ({ commands }) => {
      for (let index = 0; index < 100_000; index++) commands.spawn(Game.Command.spawn([Position, { x: 0, y: 0 }], [Velocity, { x: 1, y: 2 }]))
    })
    ok(world.tick(Game.Schedule(Seed, Game.Schedule.applyDeferred())))
    const Move = Game.System("Bench/Move", {
      queries: { all: Game.Query({ selection: { position: Game.Query.write(Position), velocity: Game.Query.read(Velocity) } }) }
    }, ({ queries }) => {
      for (const { count, position, velocity } of queries.all.each()) {
        const { x: px, y: py } = position
        const { x: vx, y: vy } = velocity
        for (let i = 0; i < count; i++) {
          px[i]! += vx[i]!
          py[i]! += vy[i]!
        }
      }
    })
    const schedule = Game.Schedule(Move)
    return { run: () => ok(world.tick(schedule)) }
  }
}
