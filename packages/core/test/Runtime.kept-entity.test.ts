import { describe, expect, it } from "vitest"
import type { QueryBatch, QueryEntity, QueryMatch } from "@typeonce/ritmo/Query"
import { Checkpoint, Command, Debug, Descriptor, HostClock, Inspector, Schema, Snapshot, Query } from "@typeonce/ritmo"
import * as Codecs from "./codecs.ts"
import { worldOf } from "./saved.ts"

const Position = Descriptor.TransientComponent<{ readonly x: number }>()("Kept/Position")
const Dead = Descriptor.Tag("Kept/Dead")
const Enemy = Descriptor.Tag("Kept/Enemy")
const Root = Schema.defineRoot("Kept")
const Game = Schema.bind(Schema.fragment({ components: { Position, Dead, Enemy } }), Root)

const make = (debug: boolean) => {
  const made = Game.Runtime.make({ services: Game.Runtime.services(), ...(debug ? { debug: Debug.enable({ hostClock: HostClock.test() }) } : {}) })
  if (!made.ok) throw new Error("runtime")
  return made.value
}

const spawn = Game.Schedule(
  Game.System("Kept/Spawn", { commands: Command.allow(Command.spawns(Position, Enemy)) }, ({ commands }) => {
    commands.spawn(Game.Command.spawn([Position, { x: 1 }], [Enemy, {}]))
    commands.spawn(Game.Command.spawn([Position, { x: 2 }], [Enemy, {}]))
  }),
  Game.Schedule.applyDeferred()
)

const Living = Game.Query({ selection: { position: Game.Query.read(Position) }, without: [Dead] })
const Enemies = Game.Query({ selection: { position: Game.Query.read(Position) }, with: [Enemy] })

/** Keeps the first living entity id in `local` and resolves it with `get(id)` on every later run. */
const homingId = (outcomes: Array<string>) => Game.System("Kept/HomingId", {
  queries: { living: Living },
  local: () => ({ target: undefined as QueryEntity<typeof Living> | undefined })
}, ({ queries, local }) => {
  if (local.target === undefined) {
    local.target = queries.living.each()[0]?.entities[0]
    return
  }
  const found = queries.living.get(local.target)
  outcomes.push(found.ok ? String(queries.living.read(found.value, "position").x) : found.error._tag)
})

/** Keeps the first living match and batch in `local` and tries to read them on the next run. */
const homingKept = (outcomes: Array<string>) => Game.System("Kept/HomingKept", {
  queries: { living: Living },
  local: () => ({
    batch: undefined as QueryBatch<typeof Living> | undefined,
    match: undefined as QueryMatch<typeof Living> | undefined
  })
}, ({ queries, local }) => {
  if (local.batch === undefined) {
    const first = queries.living.each()[0]
    local.batch = first
    if (first !== undefined) {
      const found = queries.living.get(first.entities[0]!)
      if (found.ok) local.match = found.value
    }
    return
  }
  for (const read of [
    () => String(local.batch!.position[0]!.x),
    () => String(queries.living.read(local.match!, "position").x)
  ]) {
    try {
      outcomes.push(read())
    } catch (error) {
      outcomes.push((error as Error).message)
    }
  }
})

const kill = Game.Schedule(
  Game.System("Kept/Kill", {
    queries: { all: Game.Query({ selection: { position: Game.Query.read(Position) } }) },
    commands: Command.allow(Command.inserts(Dead))
  }, ({ queries, commands }) => {
    const first = queries.all.each()[0]
    if (first !== undefined) commands.insert(first.entities[0]!, [Dead, {}])
  }),
  Game.Schedule.applyDeferred()
)

const staleBatch =
  "The data of Kept/Position was used after the run that handed it out: read queries.x.each() or queries.x.get(id) again in each run, or keep plain values from Query.rows(queries.x)"
const staleMatch =
  "The data of Kept/Position was used after the run that handed it out, or with a match of another query: resolve the entity with this query's get(id) in each run, or keep plain values from Query.rows(queries.x)"

describe("a kept id, batch, or match past its run", () => {
  it("reports QueryMismatch once a kept id leaves the query through without (debug and release)", () => {
    for (const debug of [true, false]) {
      const runtime = make(debug)
      const outcomes: Array<string> = []
      const system = Game.Schedule(homingId(outcomes))
      runtime.tick(spawn)
      runtime.tick(system)
      runtime.tick(system)
      runtime.tick(kill)
      runtime.tick(system)

      expect(outcomes).toEqual(["1", "QueryMismatch"])
    }
  })

  it("throws staleRun when a kept batch or match is read in a later run (debug and release)", () => {
    for (const debug of [true, false]) {
      const runtime = make(debug)
      const outcomes: Array<string> = []
      const system = Game.Schedule(homingKept(outcomes))
      runtime.tick(spawn)
      runtime.tick(system)
      runtime.tick(kill)
      runtime.tick(system)

      expect(outcomes).toEqual([staleBatch, staleMatch])
    }
  })

  it("reports QueryMismatch once a kept id leaves through with", () => {
    const runtime = make(true)
    const outcomes: Array<string> = []
    const Track = Game.System("Kept/Track", {
      queries: { enemies: Enemies },
      local: () => ({ target: undefined as QueryEntity<typeof Enemies> | undefined })
    }, ({ queries, local }) => {
      if (local.target === undefined) {
        local.target = queries.enemies.each()[0]?.entities[0]
        return
      }
      const found = queries.enemies.get(local.target)
      outcomes.push(found.ok ? String(queries.enemies.read(found.value, "position").x) : found.error._tag)
    })
    const Calm = Game.System("Kept/Calm", {
      queries: { enemies: Enemies },
      commands: Command.allow(Command.removes(Enemy))
    }, ({ queries, commands }) => {
      const first = queries.enemies.each()[0]
      if (first !== undefined) commands.remove(first.entities[0]!, Enemy)
    })
    runtime.tick(spawn)
    runtime.tick(Game.Schedule(Track))
    runtime.tick(Game.Schedule(Calm, Game.Schedule.applyDeferred()))
    runtime.tick(Game.Schedule(Track))

    expect(outcomes).toEqual(["QueryMismatch"])
  })

  it("reports MissingEntity for a despawned kept id", () => {
    const runtime = make(true)
    const outcomes: Array<string> = []
    const system = Game.Schedule(homingId(outcomes))
    runtime.tick(spawn)
    runtime.tick(system)
    runtime.tick(Game.Schedule(
      Game.System("Kept/Despawn", {
        queries: { all: Game.Query({ selection: { position: Game.Query.read(Position) } }) },
        commands: Command.allow(Command.despawns(Position))
      }, ({ queries, commands }) => {
        const first = queries.all.each()[0]
        if (first !== undefined) commands.despawn(first.entities[0]!)
      }),
      Game.Schedule.applyDeferred()
    ))
    runtime.tick(system)

    expect(outcomes).toEqual(["MissingEntity"])
  })

  it("resolves an entity from one query against another query in the same run", () => {
    const runtime = make(true)
    runtime.tick(spawn)
    runtime.tick(kill)
    const Cross = Game.Inspector("Kept/Cross", { queries: { living: Living, enemies: Enemies } }, ({ queries }) => {
      const xs: Array<number | string> = []
      for (const { count, entities } of queries.enemies.each()) {
        for (let i = 0; i < count; i++) {
          const found = queries.living.get(entities[i]!)
          xs.push(found.ok ? queries.living.read(found.value, "position").x : found.error._tag)
        }
      }
      return xs
    })

    expect(Inspector.run(runtime, Cross)).toEqual(["QueryMismatch", 2])
  })
})

describe("a kept batch or match whose entity id is reused after restore or rewind", () => {
  // Saved worlds and rewinds give ids out again: a kept batch or match must never reach the new entity's slot.
  const Health = Descriptor.ConstructedComponent(Codecs.number)("Kept/Health")
  const Saved = Schema.bind(Schema.fragment({ components: { Health } }), Root)
  const makeSaved = (debug: boolean) => {
    const made = Saved.Runtime.make({ services: Saved.Runtime.services(), ...(debug ? { debug: Debug.enable({ hostClock: HostClock.test() }) } : {}) })
    if (!made.ok) throw new Error("runtime")
    return made.value
  }
  const spawnWith = (health: number) => Saved.Schedule(
    Saved.System(`Kept/SpawnHealth${health}`, { commands: Command.allow(Command.spawns(Health)) }, ({ commands }) => {
      commands.spawn(Saved.Command.spawn([Health, health]))
    }),
    Saved.Schedule.applyDeferred()
  )
  const Healths = Saved.Query({ selection: { health: Saved.Query.write(Health) } })
  /** Keeps the first batch and match in a closure (a restore rebuilds `local`), then tries to read and heal on every run. */
  const healer = (outcomes: Array<string>) => {
    let batch: QueryBatch<typeof Healths> | undefined
    let match: QueryMatch<typeof Healths> | undefined
    return Saved.System("Kept/Healer", { queries: { healths: Healths } }, ({ queries }) => {
      if (batch === undefined) {
        const first = queries.healths.each()[0]
        if (first === undefined) return
        batch = first
        const found = queries.healths.get(first.entities[0]!)
        if (found.ok) match = found.value
        outcomes.push(String(batch.health[0]!))
        batch.health[0] = 1000
        return
      }
      try {
        outcomes.push(String(batch.health[0]!))
        batch.health[0] = 1000
      } catch (error) {
        outcomes.push((error as Error).message.split(":")[0]!)
      }
      try {
        outcomes.push(String(queries.healths.read(match!, "health")))
        queries.healths.write(match!, "health", 1000)
      } catch (error) {
        outcomes.push((error as Error).message.split(":")[0]!)
      }
    })
  }
  const AllHealth = Saved.Inspector("Kept/AllHealth", { queries: { healths: Saved.Query({ selection: { health: Saved.Query.read(Health) } }) } }, ({ queries }) =>
    Query.rows(queries.healths).map((row) => [row.id, row.values.health] as const))

  it("throws staleRun once a restore gives its id to another entity", () => {
    const other = makeSaved(false)
    other.tick(spawnWith(77))
    const save = JSON.parse(JSON.stringify(worldOf(Snapshot.save(other))))
    const runtime = makeSaved(true)
    const outcomes: Array<string> = []
    const system = Saved.Schedule(healer(outcomes))
    runtime.tick(spawnWith(5))
    runtime.tick(system)
    expect(Snapshot.restore(runtime, save).ok).toBe(true)
    runtime.tick(system)

    expect(outcomes).toEqual([
      "5",
      "The data of Kept/Health was used after the run that handed it out",
      "The data of Kept/Health was used after the run that handed it out, or with a match of another query"
    ])
    expect(Inspector.run(runtime, AllHealth)).toEqual([[1, 77]])
  })

  it("throws staleRun once a rewind takes it back and a spawn gets its id again", () => {
    const runtime = makeSaved(true)
    const outcomes: Array<string> = []
    const system = Saved.Schedule(healer(outcomes))
    const checkpoints = Checkpoint.make(runtime, { window: 4 })
    const checkpoint = checkpoints.take(system)
    runtime.tick(spawnWith(5))
    runtime.tick(system)
    expect(checkpoints.rewind(checkpoint).ok).toBe(true)
    runtime.tick(spawnWith(77))
    runtime.tick(system)

    expect(outcomes).toEqual([
      "5",
      "The data of Kept/Health was used after the run that handed it out",
      "The data of Kept/Health was used after the run that handed it out, or with a match of another query"
    ])
    expect(Inspector.run(runtime, AllHealth)).toEqual([[1, 77]])
  })
})
