import { describe, expect, it } from "vitest"
import { Debug, Descriptor, HostClock, Result, Schema } from "@typeonce/ritmo"
import type * as Entity from "@typeonce/ritmo/Entity"

const Health = Descriptor.TransientComponent(0)("Pages/Health")
const Position = Descriptor.TransientComponent<{ readonly x: number }>()("Pages/Position")
const Root = Schema.defineRoot("Pages")
const Game = Schema.bind(Schema.fragment({ components: { Health, Position } }), Root)

type Id = Entity.EntityId<typeof Root>

const makeRuntime = () => Game.Runtime.make({ services: Game.Runtime.services() }).value

const Healths = Game.Query({ selection: { health: Game.Query.write(Health) } })
const Changed = Game.Query({ selection: { health: Game.Query.read(Health) }, filters: [Game.Query.changed(Health)] })

const spawner = (count: number, ids: Array<Id> = []) =>
  Game.System("Pages/Spawn", { commands: Game.System.commands(Game.System.spawns(Health)) }, ({ commands }) => {
    for (let index = 0; index < count; index++) ids.push(commands.spawn(Game.Command.spawn([Health, index])))
  })

const AllHealth = Game.Inspector("Pages/AllHealth", {
  queries: { all: Game.Query({ selection: { health: Game.Query.read(Health) } }) }
}, ({ queries }) => {
  const out: Array<number> = []
  for (const batch of queries.all.each()) {
    const { health } = batch
    for (let i = 0; i < batch.count; i++) out.push(health[i]!)
  }
  return out
})

/** What a `changed(Health)` reader sees on each run. */
const watcher = () => {
  const runs: Array<Array<number>> = []
  const system = Game.System("Pages/Watch", { queries: { changed: Changed } }, ({ queries }) => {
    const out: Array<number> = []
    for (const batch of queries.changed.each()) {
      const { health } = batch
      for (let i = 0; i < batch.count; i++) out.push(health[i]!)
    }
    runs.push(out)
  })
  return { system, runs }
}

describe("component storage in pages", () => {
  it("counts a write as a change only when the value differs", () => {
    const runtime = makeRuntime()
    const watch = watcher()
    runtime.tick(Game.Schedule(spawner(3), Game.Schedule.applyDeferred(), watch.system))
    // Writes 0 → 0 (equal), 1 → 10, 2 → NaN; then NaN → NaN, which is equal too.
    const Write = Game.System("Pages/Write", { queries: { all: Healths } }, ({ queries }) => {
      for (const batch of queries.all.each()) {
        const { health } = batch
        for (let i = 0; i < batch.count; i++) {
          const current = health[i]!
          health[i] = current === 1 ? 10 : current === 2 || Number.isNaN(current) ? Number.NaN : current
        }
      }
    })
    runtime.tick(Game.Schedule(Write, watch.system))
    runtime.tick(Game.Schedule(Write, watch.system))
    expect(watch.runs).toEqual([[0, 1, 2], [10, Number.NaN], []])
  })

  it("counts an object value as changed only when a different object is written, identically in debug and release", () => {
    const Label = Descriptor.TransientComponent<{ readonly name: string }>()("Pages/Label")
    const LocalRoot = Schema.defineRoot("PagesBoxed")
    const LocalGame = Schema.bind(Schema.fragment({ components: { Position, Label } }), LocalRoot)
    const run = (debug: boolean) => {
      const runtime = LocalGame.Runtime.make({
        services: LocalGame.Runtime.services(),
        ...(debug ? { debug: Debug.enable({ hostClock: HostClock.test() }) } : {})
      }).value
      const seenPos: Array<number> = []
      const seenLabel: Array<number> = []
      const Spawn = LocalGame.System("Pages/SpawnPosition", { commands: LocalGame.System.commands(LocalGame.System.spawns(Position, Label)) }, ({ commands }) => {
        commands.spawn(LocalGame.Command.spawn([Position, { x: 1 }], [Label, { name: "a" }]))
      })
      const RewriteSame = LocalGame.System("Pages/RewriteSame", {
        queries: { all: LocalGame.Query({ selection: { position: LocalGame.Query.write(Position), label: LocalGame.Query.write(Label) } }) }
      }, ({ queries }) => {
        for (const batch of queries.all.each()) {
          const { position, label } = batch
          for (let i = 0; i < batch.count; i++) {
            position[i] = position[i]!
            label[i] = label[i]!
          }
        }
      })
      const RewriteEqualObject = LocalGame.System("Pages/RewriteEqualObject", {
        queries: { all: LocalGame.Query({ selection: { position: LocalGame.Query.write(Position), label: LocalGame.Query.write(Label) } }) }
      }, ({ queries }) => {
        for (const batch of queries.all.each()) {
          const { position, label } = batch
          for (let i = 0; i < batch.count; i++) {
            // Writing back the value read is not a change; an equal new object is.
            position[i] = { x: position[i]!.x }
            label[i] = { name: label[i]!.name }
          }
        }
      })
      const MoveAll = LocalGame.System("Pages/MovePos", {
        queries: { all: LocalGame.Query({ selection: { position: LocalGame.Query.write(Position) } }) }
      }, ({ queries }) => {
        for (const batch of queries.all.each()) {
          const { position } = batch
          for (let i = 0; i < batch.count; i++) {
            position[i] = { x: position[i]!.x + 1 }
          }
        }
      })
      const Watch = LocalGame.System("Pages/WatchPosition", {
        queries: {
          changedPos: LocalGame.Query({ selection: { position: LocalGame.Query.read(Position) }, filters: [LocalGame.Query.changed(Position)] }),
          changedLabel: LocalGame.Query({ selection: { label: LocalGame.Query.read(Label) }, filters: [LocalGame.Query.changed(Label)] })
        }
      }, ({ queries }) => {
        seenPos.push(queries.changedPos.count())
        seenLabel.push(queries.changedLabel.count())
      })
      runtime.tick(LocalGame.Schedule(Spawn, LocalGame.Schedule.applyDeferred(), Watch))
      runtime.tick(LocalGame.Schedule(RewriteSame, Watch))
      runtime.tick(LocalGame.Schedule(RewriteEqualObject, Watch))
      runtime.tick(LocalGame.Schedule(MoveAll, Watch))
      return { seenPos, seenLabel }
    }
    const release = run(false)
    const debug = run(true)
    expect(release).toEqual(debug)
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
      for (const batch of queries.all.each()) {
        for (let i = 0; i < batch.count; i++) commands.despawn(batch.entities[i]!)
      }
    })
    runtime.tick(Game.Schedule(spawner(3, ids), Game.Schedule.applyDeferred()))
    runtime.tick(Game.Schedule(Clear, Game.Schedule.applyDeferred()))
    // The next ids land on the same page, which let go of its storage.
    runtime.tick(Game.Schedule(spawner(2, ids), Game.Schedule.applyDeferred()))
    const Double = Game.System("Pages/Double", { queries: { all: Healths } }, ({ queries }) => {
      for (const batch of queries.all.each()) {
        const { health } = batch
        for (let i = 0; i < batch.count; i++) health[i] = health[i]! * 2 + 1
      }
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
      const batches = queries.all.each()
      // Every holder loses Health, then gets it back, in one applyDeferred: the page empties in between.
      for (const batch of batches) {
        const { entities, health } = batch
        for (let i = 0; i < batch.count; i++) commands.remove(entities[i]!, Health)
        for (let i = 0; i < batch.count; i++) commands.insert(entities[i]!, [Health, health[i]! + 10])
      }
    })
    const Fail = Game.System("Pages/FailAfterSwap", { queries: { all: Healths } }, ({ queries }) => {
      for (const batch of queries.all.each()) {
        const { health } = batch
        for (let i = 0; i < batch.count; i++) health[i] = -1
      }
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
    let kept: (() => number) | undefined
    const Aim = Game.System("Pages/Aim", {
      queries: { all: Healths, other: Other },
      local: () => ({ runs: 0 })
    }, ({ queries, local }) => {
      local.runs += 1
      if (local.runs === 1) {
        const single = queries.all.single()
        if (single.ok) kept = () => queries.all.read(single.value, "health")
      }
      try {
        outcomes.push(String(kept!()))
      } catch (error) {
        outcomes.push((error as Error).message)
      }
    })
    runtime.tick(Game.Schedule(Aim))
    runtime.tick(Game.Schedule(Aim))
    expect(outcomes).toEqual([
      "0",
      "The data of Pages/Health was used after the run that handed it out, or with a match of another query: resolve the entity with this query's get(id) in each run, or keep plain values from queries.x.rows()"
    ])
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
        values.push(queries.all.read(found.value, "health"))
        queries.all.write(found.value, "health", queries.all.read(found.value, "health") + 1)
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
