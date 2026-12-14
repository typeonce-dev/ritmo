import { describe, expect, it } from "vitest"
import { Command, Descriptor, EntityScope, Inspector, Schema, Snapshot } from "@typeonce/ritmo"
import * as Codecs from "./codecs.ts"
import { worldOf } from "./saved.ts"

const Name = Descriptor.ConstructedComponent(Codecs.string)("SnapshotScopes/Name")
const { relation: ChildOf } = Descriptor.Hierarchy("SnapshotScopes/ChildOf", "SnapshotScopes/Children")
const Root = Schema.defineRoot("SnapshotScopes")
const Game = Schema.bind(Schema.fragment({ components: { Name }, relations: { ChildOf } }), Root)
const Level = EntityScope.make(Game, "SnapshotScopes/Level")
const Menu = EntityScope.make(Game, "SnapshotScopes/Menu")

const makeRuntime = () => Game.Runtime.make({ services: Game.Runtime.services() }).value
type Runtime = ReturnType<typeof makeRuntime>

const Names = Game.Inspector("SnapshotScopes/Names", {
  queries: { named: Game.Query({ selection: { name: Game.Query.read(Name) } }) }
}, ({ queries }) => {
  const out: Array<string> = []
  for (const batch of queries.named.each()) {
    for (let i = 0; i < batch.count; i++) out.push(batch.name[i]!)
  }
  return out.sort()
})

const despawn = (runtime: Runtime, scope: typeof Level | typeof Menu) =>
  runtime.tick(Game.Schedule(Game.System("SnapshotScopes/Despawn", { commands: Command.allow(Command.despawnsScope(Level), Command.despawnsScope(Menu)) }, ({ commands }) => {
    commands.despawnScope(scope)
  }), Game.Schedule.applyDeferred()))

const roundTrip = (runtime: Runtime): Runtime => {
  const restored = makeRuntime()
  const result = Snapshot.restore(restored, JSON.parse(JSON.stringify(worldOf(Snapshot.save(runtime)))))
  if (!result.ok) throw new Error(JSON.stringify(result.error))
  return restored
}

describe("snapshots keep entity scopes", () => {
  it("despawns a restored scope's entities", () => {
    const runtime = makeRuntime()
    runtime.tick(Game.Schedule(Game.System("SnapshotScopes/Spawn", { commands: Command.allow(Command.spawns(Name)) }, ({ commands }) => {
      commands.spawnIn(Level, Game.Command.spawn([Name, "wall"]))
    }), Game.Schedule.applyDeferred()))
    expect(Inspector.run(runtime, Names)).toEqual(["wall"])

    const restored = roundTrip(runtime)
    expect(Inspector.run(restored, Names)).toEqual(["wall"])
    despawn(restored, Level)
    expect(Inspector.run(restored, Names)).toEqual([])
  })

  it("keeps several scopes apart, and unscoped entities and scoped children as they were", () => {
    const runtime = makeRuntime()
    runtime.tick(Game.Schedule(Game.System("SnapshotScopes/SpawnMany", { commands: Command.allow(Command.spawns(Name), Command.relates(ChildOf)) }, ({ commands }) => {
      const level = commands.spawnIn(Level, Game.Command.spawn([Name, "level"]))
      // A child of a scoped entity, in another scope: despawned with its parent (hierarchy) or its own scope.
      commands.spawnIn(Menu, Game.Command.relate(Game.Command.spawn([Name, "level child in menu"]), ChildOf, level))
      commands.spawnIn(Menu, Game.Command.spawn([Name, "button"]))
      commands.spawn(Game.Command.spawn([Name, "free"]))
    }), Game.Schedule.applyDeferred()))

    const restored = roundTrip(runtime)
    expect(worldOf(Snapshot.save(restored)).scopes).toEqual(worldOf(Snapshot.save(runtime)).scopes)
    despawn(restored, Menu)
    expect(Inspector.run(restored, Names)).toEqual(["free", "level"])
    despawn(restored, Level)
    expect(Inspector.run(restored, Names)).toEqual(["free"])
  })

  it("rejects scope members that are not saved entities, or are in two scopes", () => {
    const runtime = makeRuntime()
    runtime.tick(Game.Schedule(Game.System("SnapshotScopes/SpawnOne", { commands: Command.allow(Command.spawns(Name)) }, ({ commands }) => {
      commands.spawnIn(Level, Game.Command.spawn([Name, "wall"]))
    }), Game.Schedule.applyDeferred()))
    const saved = worldOf(Snapshot.save(runtime))
    const id = saved.entities[0]!.id
    const target = makeRuntime()
    expect(Snapshot.restore(target, { ...saved, scopes: { [Level.name]: [id + 100] } })).toEqual({
      ok: false,
      error: { _tag: "InvalidScope", name: Level.name, entityId: id + 100 }
    })
    expect(Snapshot.restore(target, { ...saved, scopes: { [Level.name]: [id], [Menu.name]: [id] } })).toEqual({
      ok: false,
      error: { _tag: "InvalidScope", name: Menu.name, entityId: id }
    })
  })

  it("rejects a scope name this game does not define", () => {
    const runtime = makeRuntime()
    runtime.tick(Game.Schedule(Game.System("SnapshotScopes/SpawnUnknown", { commands: Command.allow(Command.spawns(Name)) }, ({ commands }) => {
      commands.spawnIn(Level, Game.Command.spawn([Name, "wall"]))
    }), Game.Schedule.applyDeferred()))
    const saved = worldOf(Snapshot.save(runtime))
    const id = saved.entities[0]!.id
    const target = makeRuntime()
    expect(Snapshot.restore(target, { ...saved, scopes: { "SnapshotScopes/Levl": [id] } })).toEqual({
      ok: false,
      error: { _tag: "UnknownScope", name: "SnapshotScopes/Levl" }
    })
    // Nothing changed: the target still restores the real save.
    expect(Snapshot.restore(target, saved)).toEqual({ ok: true, value: undefined })
    expect(Inspector.run(target, Names)).toEqual(["wall"])
  })
})
