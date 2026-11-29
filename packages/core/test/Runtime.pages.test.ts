import { describe, expect, it } from "vitest"
import type { QueryEntity } from "@typeonce/ritmo/Query"
import { Descriptor, HostClock, Result, Schema } from "@typeonce/ritmo"
import type * as Entity from "@typeonce/ritmo/Entity"

const Health = Descriptor.Component<number>()("Pages/Health")
const Position = Descriptor.Component<{ readonly x: number }>()("Pages/Position")
const Root = Schema.defineRoot("Pages")
const Game = Schema.bind(Schema.fragment({ components: { Health, Position } }), Root)

type Id = Entity.EntityId<typeof Game.schema, typeof Root>

const makeRuntime = () => Game.Runtime.make({ services: Game.Runtime.services() }).value

const Healths = Game.Query({ selection: { health: Game.Query.write(Health) } })
const Changed = Game.Query({ selection: { health: Game.Query.read(Health) }, filters: [Game.Query.changed(Health)] })

const spawner = (count: number, ids: Array<Id> = []) =>
  Game.System("Pages/Spawn", { commands: Game.System.commands(Game.System.spawns(Health)) }, ({ commands }) => {
    for (let index = 0; index < count; index++) ids.push(commands.spawn(Game.Command.spawn([Health, index])))
  })

const AllHealth = Game.Inspector("Pages/AllHealth", {
  queries: { all: Game.Query({ selection: { health: Game.Query.read(Health) } }) }
}, ({ queries }) => queries.all.each().map((entity) => queries.all.data.health.get(entity)))

/** What a `changed(Health)` reader sees on each run. */
const watcher = () => {
  const runs: Array<Array<number>> = []
  const system = Game.System("Pages/Watch", { queries: { changed: Changed } }, ({ queries }) => {
    runs.push(queries.changed.each().map((entity) => queries.changed.data.health.get(entity)))
  })
  return { system, runs }
}

describe("component storage in pages", () => {
  it("rolls back a failed system's writes across every page it touched", () => {
    const runtime = makeRuntime()
    // 600 entities span three pages.
    runtime.tick(Game.Schedule(spawner(600), Game.Schedule.applyDeferred()))
    const Fail = Game.System("Pages/Fail", { queries: { all: Healths } }, ({ queries }) => {
      const { data } = queries.all
      for (const entity of queries.all.each()) data.health.set(entity, -1)
      return Result.failure("Rejected" as const)
    })
    const failed = runtime.tick(Game.Schedule(Fail))
    expect(failed.ok).toBe(false)
    expect(runtime.inspect(AllHealth)).toEqual(Array.from({ length: 600 }, (_, index) => index))
  })

  it("rolls back a failed system's object writes across every page it touched", () => {
    const runtime = makeRuntime()
    const Spawn = Game.System("Pages/SpawnPositions", { commands: Game.System.commands(Game.System.spawns(Position)) }, ({ commands }) => {
      for (let index = 0; index < 600; index++) commands.spawn(Game.Command.spawn([Position, { x: index }]))
    })
    const Positions = Game.Query({ selection: { position: Game.Query.write(Position) } })
    const Fail = Game.System("Pages/FailPositions", { queries: { all: Positions } }, ({ queries }) => {
      const { data } = queries.all
      for (const entity of queries.all.each()) data.position.set(entity, { x: -1 })
      return Result.failure("Rejected" as const)
    })
    const Xs = Game.Inspector("Pages/Xs", {
      queries: { all: Game.Query({ selection: { position: Game.Query.read(Position) } }) }
    }, ({ queries }) => queries.all.each().map((entity) => queries.all.data.position.get(entity).x))
    runtime.tick(Game.Schedule(Spawn, Game.Schedule.applyDeferred()))
    expect(runtime.tick(Game.Schedule(Fail)).ok).toBe(false)
    expect(runtime.inspect(Xs)).toEqual(Array.from({ length: 600 }, (_, index) => index))
  })

  it("counts a write as a change only when the value differs", () => {
    const runtime = makeRuntime()
    const watch = watcher()
    runtime.tick(Game.Schedule(spawner(3), Game.Schedule.applyDeferred(), watch.system))
    // Writes 0 → 0 (equal), 1 → 10, 2 → NaN; then NaN → NaN, which is equal too.
    const Write = Game.System("Pages/Write", { queries: { all: Healths } }, ({ queries }) => {
      const { data } = queries.all
      for (const entity of queries.all.each()) {
        const health = data.health.get(entity)
        data.health.set(entity, health === 1 ? 10 : health === 2 || Number.isNaN(health) ? Number.NaN : health)
      }
    })
    runtime.tick(Game.Schedule(Write, watch.system))
    runtime.tick(Game.Schedule(Write, watch.system))
    expect(watch.runs).toEqual([[0, 1, 2], [10, Number.NaN], []])
  })

  it("compares NumericRecord by field value and Component objects by reference identically in debug and release", () => {
    const Coords = Descriptor.NumericRecord("Pages/Coords", ["x", "y"])
    const Label = Descriptor.Component<{ readonly name: string }>()("Pages/Label")
    const LocalRoot = Schema.defineRoot("PagesBoxed")
    const LocalGame = Schema.bind(Schema.fragment({ components: { Coords, Position, Label } }), LocalRoot)
    const run = (debug: boolean) => {
      const runtime = LocalGame.Runtime.make({
        services: LocalGame.Runtime.services(),
        ...(debug ? { debug: { hostClock: HostClock.test() } } : {})
      }).value
      const seenCoords: Array<number> = []
      const seenPos: Array<number> = []
      const seenLabel: Array<number> = []
      const Spawn = LocalGame.System("Pages/SpawnPosition", { commands: LocalGame.System.commands(LocalGame.System.spawns(Coords, Position, Label)) }, ({ commands }) => {
        commands.spawn(LocalGame.Command.spawn([Coords, { x: 1, y: 2 }], [Position, { x: 1 }], [Label, { name: "a" }]))
      })
      const RewriteSame = LocalGame.System("Pages/RewriteSame", {
        queries: { all: LocalGame.Query({ selection: { coords: LocalGame.Query.write(Coords), position: LocalGame.Query.write(Position), label: LocalGame.Query.write(Label) } }) }
      }, ({ queries }) => {
        const { data } = queries.all
        for (const entity of queries.all.each()) {
          data.coords.set(entity, data.coords.get(entity))
          data.position.set(entity, data.position.get(entity))
          data.label.set(entity, data.label.get(entity))
        }
      })
      const RewriteEqualObject = LocalGame.System("Pages/RewriteEqualObject", {
        queries: { all: LocalGame.Query({ selection: { coords: LocalGame.Query.write(Coords), position: LocalGame.Query.write(Position), label: LocalGame.Query.write(Label) } }) }
      }, ({ queries }) => {
        const { data } = queries.all
        for (const entity of queries.all.each()) {
          // NumericRecord compares by field value; Component objects compare by reference.
          const c = data.coords.get(entity)
          data.coords.set(entity, { x: c.x, y: c.y })
          data.position.set(entity, { x: data.position.get(entity).x })
          data.label.set(entity, { name: data.label.get(entity).name })
        }
      })
      const MoveAll = LocalGame.System("Pages/MovePos", {
        queries: { all: LocalGame.Query({ selection: { coords: LocalGame.Query.write(Coords), position: LocalGame.Query.write(Position) } }) }
      }, ({ queries }) => {
        const { data } = queries.all
        for (const entity of queries.all.each()) {
          const c = data.coords.get(entity)
          data.coords.set(entity, { x: c.x + 1, y: c.y })
          data.position.set(entity, { x: data.position.get(entity).x + 1 })
        }
      })
      const Watch = LocalGame.System("Pages/WatchPosition", {
        queries: {
          changedCoords: LocalGame.Query({ selection: { coords: LocalGame.Query.read(Coords) }, filters: [LocalGame.Query.changed(Coords)] }),
          changedPos: LocalGame.Query({ selection: { position: LocalGame.Query.read(Position) }, filters: [LocalGame.Query.changed(Position)] }),
          changedLabel: LocalGame.Query({ selection: { label: LocalGame.Query.read(Label) }, filters: [LocalGame.Query.changed(Label)] })
        }
      }, ({ queries }) => {
        seenCoords.push(queries.changedCoords.each().length)
        seenPos.push(queries.changedPos.each().length)
        seenLabel.push(queries.changedLabel.each().length)
      })
      runtime.tick(LocalGame.Schedule(Spawn, LocalGame.Schedule.applyDeferred(), Watch))
      runtime.tick(LocalGame.Schedule(RewriteSame, Watch))
      runtime.tick(LocalGame.Schedule(RewriteEqualObject, Watch))
      runtime.tick(LocalGame.Schedule(MoveAll, Watch))
      return { seenCoords, seenPos, seenLabel }
    }
    const release = run(false)
    const debug = run(true)
    expect(release).toEqual(debug)
    expect(release.seenCoords).toEqual([1, 0, 0, 1])
    expect(release.seenPos).toEqual([1, 0, 1, 1])
    expect(release.seenLabel).toEqual([1, 0, 1, 0])
  })

  it("serves entities spawned into a page that emptied out", () => {
    const runtime = makeRuntime()
    const ids: Array<Id> = []
    const Clear = Game.System("Pages/Clear", {
      queries: { all: Healths },
      commands: Game.System.commands(Game.System.despawns(Health))
    }, ({ queries, commands }) => {
      for (const entity of queries.all.each()) commands.despawn(entity)
    })
    runtime.tick(Game.Schedule(spawner(3, ids), Game.Schedule.applyDeferred()))
    runtime.tick(Game.Schedule(Clear, Game.Schedule.applyDeferred()))
    // The next ids land on the same page, which let go of its storage.
    runtime.tick(Game.Schedule(spawner(2, ids), Game.Schedule.applyDeferred()))
    const Double = Game.System("Pages/Double", { queries: { all: Healths } }, ({ queries }) => {
      const { data } = queries.all
      for (const entity of queries.all.each()) data.health.set(entity, data.health.get(entity) * 2 + 1)
    })
    runtime.tick(Game.Schedule(Double))
    expect(ids[3]! >> 8).toBe(ids[0]! >> 8)
    expect(runtime.inspect(AllHealth)).toEqual([1, 3])
  })

  it("serves a page emptied and filled again by one marker, and rolls back a failed write to it", () => {
    const runtime = makeRuntime()
    const Swap = Game.System("Pages/Swap", {
      queries: { all: Healths },
      commands: Game.System.commands(Game.System.removes(Health), Game.System.inserts(Health))
    }, ({ queries, commands }) => {
      const entities = queries.all.each()
      // Every holder loses Health, then gets it back, in one applyDeferred: the page empties in between.
      for (const entity of entities) commands.remove(entity, Health)
      for (const entity of entities) commands.insert(entity, [Health, queries.all.data.health.get(entity) + 10])
    })
    const Fail = Game.System("Pages/FailAfterSwap", { queries: { all: Healths } }, ({ queries }) => {
      for (const entity of queries.all.each()) queries.all.data.health.set(entity, -1)
      return Result.failure("Rejected" as const)
    })
    const watch = watcher()
    runtime.tick(Game.Schedule(spawner(3), Game.Schedule.applyDeferred(), watch.system))
    runtime.tick(Game.Schedule(Swap, Game.Schedule.applyDeferred(), watch.system))
    expect(runtime.tick(Game.Schedule(Fail)).ok).toBe(false)
    expect(runtime.inspect(AllHealth)).toEqual([10, 11, 12])
    expect(watch.runs).toEqual([[0, 1, 2], [10, 11, 12]])
  })
})

describe("data and entities from an earlier run", () => {
  it("a kept slot throws when used in a later run, naming the fix", () => {
    const runtime = makeRuntime()
    runtime.tick(Game.Schedule(spawner(1), Game.Schedule.applyDeferred()))
    const outcomes: Array<string> = []
    const Other = Game.Query({ selection: { position: Game.Query.read(Position) } })
    let kept: { readonly get: (entity: never) => number } | undefined
    const Aim = Game.System("Pages/Aim", {
      queries: { all: Healths, other: Other },
      local: () => ({ runs: 0 })
    }, ({ queries, local }) => {
      local.runs += 1
      const entity = queries.all.each()[0]!
      if (local.runs === 1) kept = queries.all.data.health as never
      try {
        outcomes.push(String(kept!.get(entity as never)))
      } catch (error) {
        outcomes.push((error as Error).message)
      }
    })
    runtime.tick(Game.Schedule(Aim))
    runtime.tick(Game.Schedule(Aim))
    expect(outcomes).toEqual([
      "0",
      "The data of Pages/Health was used after the run that handed it out: read queries.x.data again in each run, or keep plain values from queries.x.rows()"
    ])
  })

  it("a kept entity follows its entity in later runs", () => {
    const runtime = makeRuntime()
    runtime.tick(Game.Schedule(spawner(1), Game.Schedule.applyDeferred()))
    const values: Array<number> = []
    let kept: QueryEntity<typeof Game.schema, typeof Healths> | undefined
    const Follow = Game.System("Pages/KeptEntity", { queries: { all: Healths } }, ({ queries }) => {
      const { data } = queries.all
      kept ??= queries.all.each()[0]!
      values.push(data.health.get(kept))
      data.health.set(kept, data.health.get(kept) + 1)
    })
    runtime.tick(Game.Schedule(Follow))
    runtime.tick(Game.Schedule(Follow))
    expect(values).toEqual([0, 1])
  })

  it("slots an inspector returned throw after it, and the entity it returned stays one", () => {
    const runtime = makeRuntime()
    runtime.tick(Game.Schedule(spawner(1), Game.Schedule.applyDeferred()))
    const Leak = Game.Inspector("Pages/Leak", {
      queries: { all: Game.Query({ selection: { health: Game.Query.read(Health) } }) }
    }, ({ queries }) => ({ entity: queries.all.each()[0]!, data: queries.all.data }) as unknown as {
      readonly entity: { readonly id: number }
      readonly data: { readonly health: { readonly get: (e: { readonly id: number }) => number } }
    })
    const leaked = runtime.inspect(Leak)
    expect(leaked.entity.id).toBeTypeOf("number")
    expect(() => leaked.data.health.get(leaked.entity)).toThrow("The data of Pages/Health was used after the run")
  })

  it("is still valid when the same system resolves it again", () => {
    const runtime = makeRuntime()
    const ids: Array<Id> = []
    runtime.tick(Game.Schedule(spawner(1, ids), Game.Schedule.applyDeferred()))
    const values: Array<number> = []
    const Follow = Game.System("Pages/Follow", {
      queries: { all: Healths },
      local: () => ({ target: undefined as Id | undefined })
    }, ({ queries, local }) => {
      local.target ??= ids[0]
      const found = queries.all.get(local.target!)
      if (found.ok) {
        values.push(queries.all.data.health.get(found.value))
        queries.all.data.health.set(found.value, queries.all.data.health.get(found.value) + 1)
      }
    })
    runtime.tick(Game.Schedule(Follow))
    runtime.tick(Game.Schedule(Follow))
    expect(values).toEqual([0, 1])
  })
})

describe("runtime.inspect", () => {
  it("throws while a schedule is running", () => {
    const runtime = makeRuntime()
    let message = ""
    const Nested = Game.System("Pages/Nested", {}, () => {
      try {
        runtime.inspect(AllHealth)
      } catch (error) {
        message = (error as Error).message
      }
    })
    runtime.tick(Game.Schedule(Nested))
    expect(message).toBe("runtime.inspect(Pages/AllHealth) was called while a schedule is running: read the world from a system, or inspect between ticks")
  })
})
