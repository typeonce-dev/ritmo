import { describe, expect, it } from "vitest"
import { Descriptor, Entity, Schema } from "@typeonce/ritmo"
import * as Command from "@typeonce/ritmo/internal/modules/Command"
import type { EntityId } from "@typeonce/ritmo/internal/modules/Entity"
import * as Query from "@typeonce/ritmo/internal/modules/Query"
import * as Runtime from "@typeonce/ritmo/internal/modules/Runtime"
import * as Schedule from "@typeonce/ritmo/internal/modules/Schedule"
import * as System from "@typeonce/ritmo/internal/modules/System"
import { readResourceValue, unknownEntityId } from "./utils/fixtures.ts"

const Position = Descriptor.TransientComponent<{ x: number; y: number }>()("Position")
const Velocity = Descriptor.TransientComponent<{ x: number; y: number }>()("Velocity")
const Hidden = Descriptor.TransientComponent<{ hidden: true }>()("Hidden")
const Count = Descriptor.TransientResource<number>()("Count")
const LastX = Descriptor.TransientResource<number>()("LastX")
const LastError = Descriptor.TransientResource<string>()("LastError")
const HandleRoot = Schema.defineRoot("RuntimeQueryHandle")
const StoredHandle = Descriptor.TransientResource<Entity.Handle<typeof HandleRoot, typeof Position> | null>()("StoredHandle")
const FollowTarget = Descriptor.Event<{ target: Entity.Handle<typeof HandleRoot, typeof Position> }>()("FollowTarget")
const Followed = Descriptor.TransientComponent<{
  target: Entity.Handle<typeof HandleRoot, typeof Position> | null
}>()("Followed")

const HandleGame = Schema.bind(Schema.fragment({
  components: {
    Position,
    Velocity,
    Hidden,
    Followed
  },
  resources: {
    Count,
    LastX,
    LastError,
    StoredHandle
  },
  events: {
    FollowTarget
  }
}), HandleRoot)
const schema = HandleGame.schema

const makeRuntime = () =>
  Runtime.make({
    schema,
    services: Runtime.services(),
    resources: {
      Count: 0,
      LastX: -1,
      LastError: "",
      StoredHandle: null
    }
  }).value

describe("Runtime query and lookup", () => {
  it("single returns NoEntities when no entity matches", () => {
    const observe = System.System(
      "RuntimeQuery/SingleNoEntities",
      {
        schema,
        queries: {
          positions: Query.Query({
            selection: {
              position: Query.read(Position)
            }
          })
        },
        resources: {
          lastError: System.writeResource(LastError)
        }
      },
      ({ queries, resources }) =>
        {
          const result = queries.positions.single()
          resources.lastError.set(result.ok ? "" : result.error._tag)
        }
    )

    const runtime = makeRuntime()
    runtime.tick(Schedule.Schedule(observe))

    expect(readResourceValue(runtime, schema, LastError)).toBe("NoEntities")
  })

  it("single returns MultipleEntities when multiple entities match", () => {
    const spawn = System.System(
      "RuntimeQuery/SpawnMultiple",
      {
        schema,
        commands: Command.commands(Command.spawns(Position))
      },
      ({ commands }) =>
        {
          commands.spawn(HandleGame.Command.spawn([Position, { x: 1, y: 1 }] as const))
          commands.spawn(HandleGame.Command.spawn([Position, { x: 2, y: 2 }] as const))
        }
    )

    const observe = System.System(
      "RuntimeQuery/ObserveMultiple",
      {
        schema,
        queries: {
          positions: Query.Query({
            selection: {
              position: Query.read(Position)
            }
          })
        },
        resources: {
          lastError: System.writeResource(LastError)
        }
      },
      ({ queries, resources }) =>
        {
          const result = queries.positions.single()
          resources.lastError.set(result.ok ? "" : result.error._tag)
        }
    )

    const runtime = makeRuntime()
    runtime.tick(
      Schedule.Schedule(spawn, Schedule.applyDeferred()),
      Schedule.Schedule(observe)
    )

    expect(readResourceValue(runtime, schema, LastError)).toBe("MultipleEntities")
  })

  it("singleOptional returns undefined when no entity matches", () => {
    const observe = System.System(
      "RuntimeQuery/SingleOptionalNoEntities",
      {
        schema,
        queries: {
          positions: Query.Query({
            selection: {
              position: Query.read(Position)
            }
          })
        },
        resources: {
          lastX: System.writeResource(LastX),
          lastError: System.writeResource(LastError)
        }
      },
      ({ queries, resources }) =>
        {
          const result = queries.positions.singleOptional()
          resources.lastError.set(result.ok ? "" : result.error._tag)
          resources.lastX.set(result.ok && result.value ? queries.positions.read(result.value, "position").x : -1)
        }
    )

    const runtime = makeRuntime()
    runtime.tick(Schedule.Schedule(observe))

    expect(readResourceValue(runtime, schema, LastError)).toBe("")
    expect(readResourceValue(runtime, schema, LastX)).toBe(-1)
  })

  it("singleOptional returns the match when exactly one entity matches", () => {
    const spawn = System.System(
      "RuntimeQuery/SpawnOneForSingleOptional",
      {
        schema,
        commands: Command.commands(Command.spawns(Position))
      },
      ({ commands }) =>
        {
          commands.spawn(HandleGame.Command.spawn([Position, { x: 7, y: 3 }] as const))
        }
    )

    const observe = System.System(
      "RuntimeQuery/SingleOptionalOneEntity",
      {
        schema,
        queries: {
          positions: Query.Query({
            selection: {
              position: Query.write(Position)
            }
          })
        },
        resources: {
          lastX: System.writeResource(LastX),
          lastError: System.writeResource(LastError)
        }
      },
      ({ queries, resources }) =>
        {
          const result = queries.positions.singleOptional()
          resources.lastError.set(result.ok ? "" : result.error._tag)
          if (!result.ok || !result.value) {
            resources.lastX.set(-1)
            return
          }

          queries.positions.update(result.value, "position", (position) => ({
            ...position,
            x: position.x + 1
          }))
          resources.lastX.set(queries.positions.read(result.value, "position").x)
        }
    )

    const runtime = makeRuntime()
    runtime.tick(
      Schedule.Schedule(spawn, Schedule.applyDeferred()),
      Schedule.Schedule(observe)
    )

    expect(readResourceValue(runtime, schema, LastError)).toBe("")
    expect(readResourceValue(runtime, schema, LastX)).toBe(8)
  })

  it("singleOptional returns MultipleEntities when multiple entities match", () => {
    const spawn = System.System(
      "RuntimeQuery/SpawnMultipleForSingleOptional",
      {
        schema,
        commands: Command.commands(Command.spawns(Position))
      },
      ({ commands }) =>
        {
          commands.spawn(HandleGame.Command.spawn([Position, { x: 1, y: 1 }] as const))
          commands.spawn(HandleGame.Command.spawn([Position, { x: 2, y: 2 }] as const))
        }
    )

    const observe = System.System(
      "RuntimeQuery/SingleOptionalMultipleEntities",
      {
        schema,
        queries: {
          positions: Query.Query({
            selection: {
              position: Query.read(Position)
            }
          })
        },
        resources: {
          lastError: System.writeResource(LastError)
        }
      },
      ({ queries, resources }) =>
        {
          const result = queries.positions.singleOptional()
          resources.lastError.set(result.ok ? "" : result.error._tag)
        }
    )

    const runtime = makeRuntime()
    runtime.tick(
      Schedule.Schedule(spawn, Schedule.applyDeferred()),
      Schedule.Schedule(observe)
    )

    expect(readResourceValue(runtime, schema, LastError)).toBe("MultipleEntities")
  })

  it("query get returns MissingEntity and QueryMismatch for the expected cases", () => {
    let existingId: EntityId<typeof schema> | undefined

    const spawn = System.System(
      "RuntimeQuery/SpawnOneForLookup",
      {
        schema,
        commands: Command.commands(Command.spawns(Position))
      },
      ({ commands }) =>
        {
          existingId = commands.spawn(HandleGame.Command.spawn(
            [Position, { x: 1, y: 1 }] as const
          ))
        }
    )

    const observe = System.System(
      "RuntimeQuery/ObserveLookupFailures",
      {
        schema,
        queries: {
          positions: Query.Query({
            selection: {
              position: Query.read(Position)
            }
          }),
          velocities: Query.Query({
            selection: {
              velocity: Query.read(Velocity)
            }
          })
        },
        resources: {
          lastError: System.writeResource(LastError)
        }
      },
      ({ queries, resources }) =>
        {
          if (!existingId) {
            resources.lastError.set("MissingSetup")
            return
          }
          const missing = queries.positions.get(unknownEntityId<typeof schema>(9999))
          const mismatch = queries.velocities.get(existingId)
          resources.lastError.set(`${missing.ok ? "ok" : missing.error._tag}/${mismatch.ok ? "ok" : mismatch.error._tag}`)
        }
    )

    const runtime = makeRuntime()
    runtime.tick(
      Schedule.Schedule(spawn, Schedule.applyDeferred()),
      Schedule.Schedule(observe)
    )

    expect(readResourceValue(runtime, schema, LastError)).toBe("MissingEntity/QueryMismatch")
  })

  it("with and without filters refine matching entities", () => {
    const spawn = System.System(
      "RuntimeQuery/SpawnFiltered",
      {
        schema,
        commands: Command.commands(Command.spawns(Position, Hidden))
      },
      ({ commands }) =>
        {
          commands.spawn(HandleGame.Command.spawn(
            [Position, { x: 1, y: 1 }] as const
          ))
          commands.spawn(HandleGame.Command.spawn(
            [Position, { x: 2, y: 2 }] as const,
            [Hidden, { hidden: true }] as const
          ))
        }
    )

    const observe = System.System(
      "RuntimeQuery/ObserveFilters",
      {
        schema,
        queries: {
          visible: Query.Query({
            selection: {
              position: Query.read(Position)
            },
            with: [Position] as const,
            without: [Hidden] as const
          })
        },
        resources: {
          count: System.writeResource(Count)
        }
      },
      ({ queries, resources }) =>
        {
          resources.count.set(queries.visible.count())
        }
    )

    const runtime = makeRuntime()
    runtime.tick(
      Schedule.Schedule(spawn, Schedule.applyDeferred()),
      Schedule.Schedule(observe)
    )

    expect(readResourceValue(runtime, schema, Count)).toBe(1)
  })

  it("query get does not fail when only optional components are missing", () => {
    let existingId: EntityId<typeof schema> | undefined

    const spawn = System.System(
      "RuntimeQuery/SpawnLookupOptional",
      {
        schema,
        commands: Command.commands(Command.spawns(Position))
      },
      ({ commands }) =>
        {
          existingId = commands.spawn(HandleGame.Command.spawn(
            [Position, { x: 3, y: 7 }] as const
          ))
        }
    )

    const observe = System.System(
      "RuntimeQuery/ObserveLookupOptional",
      {
        schema,
        queries: {
          positioned: Query.Query({
            selection: {
              position: Query.read(Position),
              velocity: Query.optional(Velocity)
            }
          })
        },
        resources: {
          lastX: System.writeResource(LastX),
          lastError: System.writeResource(LastError)
        }
      },
      ({ queries, resources }) =>
        {
          if (!existingId) {
            resources.lastError.set("MissingSetup")
            return
          }

          const result = queries.positioned.get(existingId)

          if (!result.ok) {
            resources.lastError.set(result.error._tag)
            return
          }

          resources.lastError.set(queries.positioned.read(result.value, "velocity") !== undefined ? "Present" : "Missing")
          resources.lastX.set(queries.positioned.read(result.value, "position").x)
        }
    )

    const runtime = makeRuntime()
    runtime.tick(
      Schedule.Schedule(spawn, Schedule.applyDeferred()),
      Schedule.Schedule(observe)
    )

    expect(readResourceValue(runtime, schema, LastError)).toBe("Missing")
    expect(readResourceValue(runtime, schema, LastX)).toBe(3)
  })

  it("get resolves durable handles explicitly and reports stale handles safely", () => {
    const Game = HandleGame
    let currentHandle: Entity.Handle<typeof HandleRoot, typeof Position> | null = null

    const spawn = Game.System(
      "RuntimeQuery/SpawnHandle",
      { commands: Game.System.commands(Game.System.spawns(Position)) },
      ({ commands }) =>
        {
          const target = commands.spawn(Game.Command.spawn([Position, { x: 5, y: 9 }] as const))
          currentHandle = Game.Entity.handle(target, Position)
        }
    )

    const observe = Game.System(
      "RuntimeQuery/ObserveHandle",
      {
        queries: {
          positions: Game.Query({
            selection: {
              position: Game.Query.read(Position)
            }
          })
        },
        resources: {
          lastX: Game.System.writeResource(LastX),
          lastError: Game.System.writeResource(LastError)
        }
      },
      ({ queries, resources }) =>
        {
          if (!currentHandle) {
            resources.lastError.set("MissingSetup")
            return
          }

          const result = queries.positions.get(currentHandle)

          if (!result.ok) {
            resources.lastError.set(result.error._tag)
            return
          }

          resources.lastX.set(queries.positions.read(result.value, "position").x)
          resources.lastError.set("")
        }
    )

    const destroy = Game.System(
      "RuntimeQuery/DestroyHandleTarget",
      {
        queries: {
          positions: Game.Query({
            selection: {
              position: Game.Query.read(Position)
            }
          })
        },
        commands: Game.System.commands(Game.System.despawns(Position))
      },
      ({ queries, commands }) =>
        {
          if (!currentHandle) {
            return
          }
          const result = queries.positions.get(currentHandle)
          if (result.ok) {
            commands.despawn(result.value)
          }
        }
    )

    const runtime = Game.Runtime.make({
      services: Game.Runtime.services(),
      resources: {
        Count: 0,
        LastX: -1,
        LastError: "",
        StoredHandle: null
      }
    }).value

    runtime.tick(
      Game.Schedule(spawn, Game.Schedule.applyDeferred()),
      Game.Schedule(observe)
    )

    expect(readResourceValue(runtime, schema, LastX)).toBe(5)
    expect(readResourceValue(runtime, schema, LastError)).toBe("")

    runtime.tick(
      Game.Schedule(destroy, Game.Schedule.applyDeferred()),
      Game.Schedule(observe)
    )

    expect(readResourceValue(runtime, schema, LastError)).toBe("MissingEntity")
  })

  it("resolves handles stored in resources and events with the same explicit failure semantics", () => {
    const Game = HandleGame
    let spawnedTarget: Entity.EntityId<typeof schema, typeof HandleRoot> | undefined

    const spawn = Game.System(
      "RuntimeQuery/SpawnStoredHandle",
      {
        resources: {
          storedHandle: Game.System.writeResource(StoredHandle)
        },
        events: {
          followTarget: Game.System.writeEvent(FollowTarget)
        },
        commands: Game.System.commands(Game.System.spawns(Position))
      },
      ({ resources, events, commands }) =>
        {
          spawnedTarget = commands.spawn(Game.Command.spawn([Position, { x: 12, y: 8 }] as const))
          const handle = Game.Entity.handle(spawnedTarget, Position)
          resources.storedHandle.set(handle)
          events.followTarget.emit({ target: handle })
        }
    )

    const observe = Game.System(
      "RuntimeQuery/ObserveStoredHandle",
      {
        queries: {
          positions: Game.Query({
            selection: {
              position: Game.Query.read(Position)
            }
          })
        },
        resources: {
          storedHandle: Game.System.readResource(StoredHandle),
          lastX: Game.System.writeResource(LastX),
          lastError: Game.System.writeResource(LastError)
        },
        events: {
          followTarget: Game.System.readEvent(FollowTarget)
        }
      },
      ({ queries, resources, events }) =>
        {
          const resourceHandle = resources.storedHandle.get()
          const eventHandle = events.followTarget.all().at(0)?.target

          if (!resourceHandle || !eventHandle) {
            resources.lastError.set("MissingSetup")
            return
          }

          const resourceResult = queries.positions.get(resourceHandle)
          const eventResult = queries.positions.get(eventHandle)

          if (!resourceResult.ok || !eventResult.ok) {
            resources.lastError.set(`${resourceResult.ok ? "ok" : resourceResult.error._tag}/${eventResult.ok ? "ok" : eventResult.error._tag}`)
            return
          }

          resources.lastX.set(queries.positions.read(resourceResult.value, "position").x + queries.positions.read(eventResult.value, "position").x)
          resources.lastError.set("")
        }
    )

    const destroy = Game.System(
      "RuntimeQuery/DestroyStoredHandleTarget",
      {
        queries: {
          positions: Game.Query({
            selection: {
              position: Game.Query.read(Position)
            }
          })
        },
        commands: Game.System.commands(Game.System.despawns(Position))
      },
      ({ queries, commands }) =>
        {
          if (spawnedTarget) {
            const target = queries.positions.get(spawnedTarget)
            if (target.ok) {
              commands.despawn(target.value)
            }
          }
        }
    )

    const emitStored = Game.System(
      "RuntimeQuery/EmitStoredHandleAgain",
      {
        resources: {
          storedHandle: Game.System.readResource(StoredHandle)
        },
        events: {
          followTarget: Game.System.writeEvent(FollowTarget)
        }
      },
      ({ resources, events }) =>
        {
          const handle = resources.storedHandle.get()
          if (handle) {
            events.followTarget.emit({ target: handle })
          }
        }
    )

    const runtime = Game.Runtime.make({
      services: Game.Runtime.services(),
      resources: {
        Count: 0,
        LastX: -1,
        LastError: "",
        StoredHandle: null
      }
    }).value

    runtime.tick(
      Game.Schedule(spawn, Game.Schedule.applyDeferred(), observe)
    )

    expect(readResourceValue(runtime, schema, LastX)).toBe(24)
    expect(readResourceValue(runtime, schema, LastError)).toBe("")

    runtime.tick(
      Game.Schedule(destroy, Game.Schedule.applyDeferred()),
      Game.Schedule(emitStored, observe)
    )

    expect(readResourceValue(runtime, schema, LastError)).toBe("MissingEntity/MissingEntity")
  })
})

const Root = Schema.defineRoot("Optional")

describe("optional slots", () => {
  it("tell an absent component from a held component whose value is undefined", () => {
    const Note = Descriptor.TransientComponent<string | undefined>()("Optional/Note")
    const Name = Descriptor.TransientComponent<string>()("Optional/Name")
    const Local = Schema.bind(Schema.fragment({ components: { Note, Name } }), Root)
    const spawn = Local.System("Optional/Spawn", { commands: Local.System.commands(Local.System.spawns(Note, Name)) }, ({ commands }) => {
      commands.spawn(Local.Command.spawn([Name, "blank"], [Note, undefined]))
      commands.spawn(Local.Command.spawn([Name, "none"]))
    })
    const Read = Local.Inspector("Optional/Read", {
      queries: { named: Local.Query({ selection: { name: Local.Query.read(Name), note: Local.Query.optional(Note) } }) }
    }, ({ queries }) => {
      const out: Array<readonly [string, boolean, string | undefined]> = []
      for (const batch of queries.named.each()) {
        const { name, note } = batch
        for (let i = 0; i < batch.count; i++) out.push([name[i]!, note !== undefined, note?.[i]] as const)
      }
      return out.sort()
    })
    const runtime = Local.Runtime.make({ services: Local.Runtime.services() }).value
    runtime.tick(Local.Schedule(spawn, Local.Schedule.applyDeferred()))
    expect(runtime.inspect(Read)).toEqual([["blank", true, undefined], ["none", false, undefined]])
  })

  it("follow the entity gaining and losing the component while it keeps matching", () => {
    const Hp = Descriptor.TransientComponent(0)("Optional/Hp")
    const Name = Descriptor.TransientComponent<string>()("Optional/Name")
    const Local = Schema.bind(Schema.fragment({ components: { Hp, Name } }), Root)
    const Named = Local.Query({ selection: { name: Local.Query.read(Name), hp: Local.Query.optional(Hp) } })
    const spawn = Local.System("Optional/Spawn", { commands: Local.System.commands(Local.System.spawns(Name)) }, ({ commands }) => {
      commands.spawn(Local.Command.spawn([Name, "hero"]))
    })
    const toggle = Local.System("Optional/Toggle", {
      queries: { named: Named },
      commands: Local.System.commands(Local.System.inserts(Hp), Local.System.removes(Hp))
    }, ({ queries, commands }) => {
      for (const batch of queries.named.each()) {
        const { entities, hp } = batch
        for (let i = 0; i < batch.count; i++) {
          if (hp === undefined) commands.insert(entities[i]!, [Hp, 5])
          else commands.remove(entities[i]!, Hp)
        }
      }
    })
    const Read = Local.Inspector("Optional/Read", { queries: { named: Named } }, ({ queries }) => {
      const out: Array<number | undefined> = []
      for (const batch of queries.named.each()) {
        const { hp } = batch
        for (let i = 0; i < batch.count; i++) out.push(hp?.[i])
      }
      return out
    })
    const runtime = Local.Runtime.make({ services: Local.Runtime.services() }).value
    runtime.tick(Local.Schedule(spawn, Local.Schedule.applyDeferred()))
    const step = Local.Schedule(toggle, Local.Schedule.applyDeferred())
    expect(runtime.inspect(Read)).toEqual([undefined])
    runtime.tick(step)
    expect(runtime.inspect(Read)).toEqual([5])
    runtime.tick(step)
    expect(runtime.inspect(Read)).toEqual([undefined])
  })

  it("fail when read after the run that handed them out, held or not", () => {
    const Hp = Descriptor.TransientComponent(0)("Optional/Hp")
    const Name = Descriptor.TransientComponent<string>()("Optional/Name")
    const Local = Schema.bind(Schema.fragment({ components: { Hp, Name } }), Root)
    const spawn = Local.System("Optional/Spawn", { commands: Local.System.commands(Local.System.spawns(Hp, Name)) }, ({ commands }) => {
      commands.spawn(Local.Command.spawn([Name, "none"]))
    })
    const Keep = Local.Inspector("Optional/Keep", {
      queries: { named: Local.Query({ selection: { name: Local.Query.read(Name), hp: Local.Query.optional(Hp) } }) }
    }, ({ queries }) => queries.named.each().map((batch) => () => batch.hp?.[0]))
    const runtime = Local.Runtime.make({ services: Local.Runtime.services() }).value
    runtime.tick(Local.Schedule(spawn, Local.Schedule.applyDeferred()))
    const reads = runtime.inspect(Keep)
    expect(() => reads[0]!()).toThrow("The data of Optional/Hp was used after the run")
  })
})

