import { Descriptor, Result, Entity, Schema } from "@typeonce/ritmo"
import * as Public from "@typeonce/ritmo"
import type { EntityId } from "@typeonce/ritmo/Entity"
import * as QueryTypes from "@typeonce/ritmo/Query"
import * as Relation from "@typeonce/ritmo/Relation"
import type * as SchemaTypes from "@typeonce/ritmo/Schema"
import { describe, expect, it } from "tstyche"

const Position = Descriptor.TransientComponent<{ x: number; y: number }>()("Position")
const Time = Descriptor.TransientResource<number>()("Time")
const Phase = Descriptor.TransientResource<"Running" | "Paused">()("Phase")
const TickEvent = Descriptor.Event<{ dt: number }>()("TickEvent")
const Velocity = Descriptor.TransientComponent<{ dx: number; dy: number }>()("Velocity")
const { relation: ChildOf } = Descriptor.Hierarchy("ChildOf", "Children")
const { relation: Targeting } = Descriptor.Relation("Targeting", "TargetedBy")

const Root = Schema.defineRoot("Schema")

describe("Schema", () => {
  it("does not export top-level runtime authoring namespaces from the public barrel", () => {
    // @ts-expect-error Property 'System' does not exist on type
    Public.System
    // @ts-expect-error Property 'Schedule' does not exist on type
    Public.Schedule
    // @ts-expect-error Property 'Runtime' does not exist on type
    Public.Runtime
    // @ts-expect-error Property 'Query' does not exist on type
    Public.Query
    // @ts-expect-error Property 'Command' does not exist on type
    Public.Command
    // @ts-expect-error Property 'StateMachine' does not exist on type
    Public.StateMachine
  })

  it("preserves exact fragment registries", () => {
    const fragment = Schema.fragment({
      components: {
        Position
      },
      resources: {
        DeltaTime: Time,
        CurrentPhase: Phase
      },
      events: {
        Tick: TickEvent
      }
    })

    expect(fragment).type.toBe<Schema.SchemaDefinition<
      { readonly Position: typeof Position },
      { readonly DeltaTime: typeof Time; readonly CurrentPhase: typeof Phase },
      { readonly Tick: typeof TickEvent }
    >>()
  })

  it("bind merges fragment registries into one final schema", () => {
    const left = Schema.fragment({
      components: {
        Position
      },
      resources: {
        DeltaTime: Time
      }
    })

    const right = Schema.fragment({
      events: {
        Tick: TickEvent
      },
      resources: {
        CurrentPhase: Phase
      }
    })

    const Game = Schema.bind(left, right, Root)
    const schema = Game.schema

    expect(schema).type.toBe<Schema.SchemaDefinition<
      { readonly Position: typeof Position },
      { readonly DeltaTime: typeof Time } & { readonly CurrentPhase: typeof Phase },
      { readonly Tick: typeof TickEvent }
    >>()
  })

  it("rejects a descriptor in the registry of another kind, naming where it belongs", () => {
    const Hit = Descriptor.Event<number>()("Schema/RegistryHit")
    Schema.fragment({
      components: {
        Position,
        // @ts-expect-error Time is a resource, not a component: move it to resources: { ... }
        Time
      }
    })
    Schema.fragment({
      resources: {
        Time,
        // @ts-expect-error Position is a component, not a resource: move it to components: { ... }
        Position
      }
    })
    Schema.fragment({
      // @ts-expect-error Hit is an event, not a component: move it to events: { ... }
      components: { Hit },
      events: {
        // @ts-expect-error Phase is a resource, not an event: move it to resources: { ... }
        Phase
      }
    })
    expect(Schema.fragment({ components: { Position }, resources: { Time }, events: { Hit } })).type.not.toRaiseError()
  })

  it("rejects duplicate schema keys", () => {
    const left = Schema.fragment({
      resources: {
        DeltaTime: Time
      }
    })

    const right = Schema.fragment({
      resources: {
        DeltaTime: Descriptor.TransientResource<number>()("OtherTime")
      }
    })

    // @ts-expect-error __schemaConflicts__: "resources key \"DeltaTime\""
    Schema.bind(left, right, Root)
  })

  it("bind closes the schema over systems, schedules, and runtimes", () => {
    const schema = Schema.fragment({
      components: {
        Position
      },
      resources: {
        DeltaTime: Time,
        CurrentPhase: Phase
      }
    })
    const Game = Schema.bind(schema, Root)

    const MoveSystem = Game.System(
      "Move",
      {
        queries: {
          moving: Game.Query({
            selection: {
              position: Game.Query.write(Position)
            }
          })
        },
        resources: {
          time: Game.System.readResource(Time)
        }
      },
      ({ queries, resources }) =>
        {
          resources.time.get()
          for (const { count, position } of queries.moving.each()) {
            for (let i = 0; i < count; i++) void position[i]
          }
        }
    )

    const update = Game.Schedule(MoveSystem)

    const runtime = Game.Runtime.make({
      services: Game.Runtime.services(),
      resources: {
        DeltaTime: 1 / 60,
        CurrentPhase: "Running"
      }
    }).value

    expect(update).type.toBeAssignableTo<SchemaTypes.Schema.BoundSchedule<typeof schema, typeof Root>>()
    runtime.tick(update)
  })

  it("supports explicit optional component access without widening entity proofs", () => {
    const schema = Schema.fragment({
      components: {
        Position,
        Velocity
      }
    })
    const Game = Schema.bind(schema, Root)

    const ObserveSystem = Game.System(
      "ObserveOptional",
      {
        queries: {
          moving: Game.Query({
            selection: {
              position: Game.Query.read(Position),
              velocity: Game.Query.optional(Velocity)
            }
          })
        }
      },
      ({ queries }) =>
        {
          for (const { count, velocity } of queries.moving.each()) {
            expect(velocity).type.toBe<QueryTypes.ReadonlyColumn<QueryTypes.ReadonlyValue<{ dx: number; dy: number }>> | undefined>()

            // @ts-expect-error 'velocity' is possibly 'undefined'
            velocity[0]

            if (velocity !== undefined) {
              for (let i = 0; i < count; i++) {
                expect(velocity[i]!).type.toBe<QueryTypes.ReadonlyValue<{ dx: number; dy: number }>>()
              }
            }
          }
        }
    )

    const runtime = Game.Runtime.make({
      services: Game.Runtime.services()
    }).value

    expect(Game.Schedule(ObserveSystem)).type.toBeAssignableTo<SchemaTypes.Schema.BoundSchedule<typeof schema, typeof Root>>()
  })

  it("supports a zero-or-one singleton read without widening successful matches", () => {
    const schema = Schema.fragment({
      components: {
        Position,
        Velocity
      }
    })
    const Game = Schema.bind(schema, Root)
    const MovingQuery = Game.Query({
      selection: {
        position: Game.Query.write(Position),
        velocity: Game.Query.read(Velocity)
      }
    })

    const ObserveSystem = Game.System(
      "ObserveSingleOptional",
      {
        queries: {
          moving: MovingQuery
        }
      },
      ({ queries }) =>
        {
          const result = queries.moving.singleOptional()
          expect(result).type.toBe<Result.Result<
            QueryTypes.QueryMatch<typeof schema, typeof MovingQuery> | undefined,
            QueryTypes.Query.MultipleEntitiesError
          >>()

          if (!result.ok || !result.value) {
            return
          }

          expect(queries.moving.read(result.value, "position")).type.toBe<QueryTypes.ReadonlyValue<{ x: number; y: number }>>()
          queries.moving.write(result.value, "position", { x: 0, y: 0 })
          expect(queries.moving.read(result.value, "velocity")).type.toBe<QueryTypes.ReadonlyValue<{ dx: number; dy: number }>>()
        }
    )

    const runtime = Game.Runtime.make({
      services: Game.Runtime.services()
    }).value

    expect(Game.Schedule(ObserveSystem)).type.toBeAssignableTo<SchemaTypes.Schema.BoundSchedule<typeof schema, typeof Root>>()
  })

  it("rejects non-component descriptors in query selection and structural filters", () => {
    const schema = Schema.fragment({
      components: {
        Position
      },
      resources: {
        DeltaTime: Time
      }
    })
    const Game = Schema.bind(schema, Root)

    // @ts-expect-error Type '"resource"' is not assignable to type '"component"'.
    Game.Query.read(Time)
    // @ts-expect-error Type '"resource"' is not assignable to type '"component"'.
    Game.Query.optional(Time)
    Game.Query({
      selection: {
        position: Game.Query.read(Position)
      },
      with: [
        // @ts-expect-error Type '"resource"' is not assignable to type '"component"'.
        Time
      ]
    })
    Game.Query({
      selection: {
        position: Game.Query.read(Position)
      },
      without: [
        // @ts-expect-error Type '"resource"' is not assignable to type '"component"'.
        Time
      ]
    })
  })

  it("supports explicit lifecycle query filters and lifecycle readers", () => {
    const schema = Schema.fragment({
      components: {
        Position,
        Velocity
      },
      resources: {
        DeltaTime: Time
      }
    })
    const Game = Schema.bind(schema, Root)

    const ObserveLifecycleSystem = Game.System(
      "ObserveLifecycle",
      {
        queries: {
          moved: Game.Query({
            selection: {
              position: Game.Query.read(Position),
              velocity: Game.Query.optional(Velocity)
            },
            filters: [Game.Query.changed(Position)] as const
          })
        },
        removed: {
          positions: Game.System.readRemoved(Position)
        },
        despawned: {
          entities: Game.System.readDespawned()
        }
      },
      ({ queries, removed, despawned }) =>
        {
          for (const { count, velocity } of queries.moved.each()) {
            expect(velocity).type.toBe<QueryTypes.ReadonlyColumn<QueryTypes.ReadonlyValue<{ dx: number; dy: number }>> | undefined>()
            if (velocity !== undefined) {
              for (let i = 0; i < count; i++) {
                expect(velocity[i]!).type.toBe<QueryTypes.ReadonlyValue<{ dx: number; dy: number }>>()
              }
            }
          }

          expect(removed.positions.all()).type.toBe<ReadonlyArray<EntityId<typeof schema, typeof Root>>>()
          expect(despawned.entities.all()).type.toBe<ReadonlyArray<EntityId<typeof schema, typeof Root>>>()
          expect(removed.positions.lagged()).type.toBe<boolean>()
          expect(despawned.entities.lagged()).type.toBe<boolean>()
        }
    )

    const runtime = Game.Runtime.make({
      services: Game.Runtime.services()
    }).value

    const schedule = Game.Schedule(ObserveLifecycleSystem)

    expect(schedule).type.toBeAssignableTo<SchemaTypes.Schema.BoundSchedule<typeof schema, typeof Root>>()
  })

  it("rejects non-component descriptors in lifecycle query APIs", () => {
    const schema = Schema.fragment({
      components: {
        Position
      },
      resources: {
        DeltaTime: Time
      }
    })
    const Game = Schema.bind(schema, Root)

    // @ts-expect-error Type '"resource"' is not assignable to type '"component"'.
    Game.Query.added(Time)
    // @ts-expect-error Type '"resource"' is not assignable to type '"component"'.
    Game.Query.changed(Time)
    // @ts-expect-error Type '"resource"' is not assignable to type '"component"'.
    Game.System.readRemoved(Time)
  })

  it("rejects cross-schema systems and schedules on the bound path", () => {
    const GameA = Schema.bind(Schema.fragment({
      components: {
        Position
      },
      resources: {
        DeltaTime: Time
      }
    }), Root)
    const schemaA = GameA.schema

    const RootB = Schema.defineRoot("Schema/B")
    const GameB = Schema.bind(Schema.fragment({
      components: {
        Velocity
      }
    }), RootB)
    const schemaB = GameB.schema

    const SystemA = GameA.System(
      "A",
      {
        queries: {
          moving: GameA.Query({
            selection: {
              position: GameA.Query.read(Position)
            }
          })
        }
      },
      () => {}
    )

    const SystemB = GameB.System(
      "B",
      {
        queries: {
          moving: GameB.Query({
            selection: {
              velocity: GameB.Query.read(Velocity)
            }
          })
        }
      },
      () => {}
    )

    type GameBSystem = Parameters<typeof GameB.Schedule>[number]
    // @ts-expect-error Type 'BoundSystem<SchemaDefinition<{ readonly Position: TransientDescriptor<"component", "Position", { x: number; y
    const _invalidSystem: GameBSystem = SystemA

    const runtimeA = GameA.Runtime.make({
      services: GameA.Runtime.services(),
      resources: {
        DeltaTime: 1 / 60
      }
    }).value

    const scheduleB = GameB.Schedule(SystemB)

    // @ts-expect-error Property 'Position' is missing in type '{ readonly Velocity: Descriptor.TransientDescriptor<"component", "Velocity", {
    runtimeA.tick(scheduleB)

    const scheduleA = GameA.Schedule(SystemA)
    type GameAScheduleEntry = Parameters<typeof GameA.Schedule>[number]

    scheduleA

    // @ts-expect-error Type 'BoundSystem<SchemaDefinition<{ readonly Velocity: TransientDescriptor<"component", "Velocity", { dx: number; dy
    const _invalidSystemForA: GameAScheduleEntry = SystemB
  })

  it("supports explicit relation query access and hierarchy-only lookup helpers", () => {
    const schema = Schema.fragment({
      components: {
        Position
      },
      relations: {
        ChildOf,
        Targeting
      }
    })
    const Game = Schema.bind(schema, Root)
    const entityId = 1 as Entity.EntityId<typeof schema, typeof Root>

    const query = Game.Query({
      selection: {
        parent: Game.Query.readRelation(ChildOf),
        children: Game.Query.optionalRelated(ChildOf),
        target: Game.Query.optionalRelation(Targeting)
      },
      withRelations: [ChildOf]
    })

    expect(query).type.toBeAssignableTo<QueryTypes.QuerySpec<{
      readonly parent: Relation.RelationReadAccess<typeof ChildOf, typeof schema, typeof Root>
      readonly children: Relation.OptionalRelatedReadAccess<typeof ChildOf, typeof schema, typeof Root>
      readonly target: Relation.OptionalRelationReadAccess<typeof Targeting, typeof schema, typeof Root>
    }, readonly [], readonly [], readonly [], readonly [typeof ChildOf], readonly [], readonly [], readonly [], typeof Root>>()

    const ObserveSystem = Game.System(
      "ObserveRelations",
      {
        queries: { nodes: query },
        relationFailures: {
          targeting: Game.System.readRelationFailures(Targeting),
          childOf: Game.System.readRelationFailures(ChildOf)
        },
        commands: Game.System.commands(Game.System.relates(Targeting, ChildOf))
      },
      ({ queries, lookup, commands, relationFailures }) =>
        {
          lookup.related(entityId, ChildOf)
          lookup.ancestors(entityId, ChildOf)
          queries.nodes.children(entityId, ChildOf)
          queries.nodes.descendants(entityId, ChildOf, { order: "depth" })
          lookup.related(entityId, Targeting)
          relationFailures.targeting.all()
          commands.relate(entityId, Targeting, entityId)
          commands.unrelate(entityId, Targeting)
          commands.reorderChildren(entityId, ChildOf, [entityId])

          expect(relationFailures.targeting.all()).type.toBeAssignableTo<ReadonlyArray<Relation.Relation.MutationFailure<
            typeof Targeting,
            typeof schema,
            typeof Root
          >>>()
          expect(relationFailures.childOf.all()).type.toBeAssignableTo<ReadonlyArray<Relation.Relation.MutationFailure<
            typeof ChildOf,
            typeof schema,
            typeof Root
          >>>()
          expect(queries.nodes.children(entityId, ChildOf)).type.toBeAssignableTo<Result.Result<
            ReadonlyArray<QueryTypes.QueryMatch<typeof schema, typeof query>>,
            Relation.Relation.MissingEntityError
          >>()
          expect(queries.nodes.descendants(entityId, ChildOf, { order: "breadth" })).type.toBeAssignableTo<Result.Result<
            ReadonlyArray<QueryTypes.QueryMatch<typeof schema, typeof query>>,
            Relation.Relation.MissingEntityError
          >>()

          // @ts-expect-error Type '"Targeting"' is not assignable to type '"ChildOf"'.
          commands.reorderChildren(entityId, Targeting, [entityId])
          // @ts-expect-error Type 'RelatedDefinition<"Children", "ChildOf", "hierarchy", PairBrand<"ChildOf", "Children", "hierarchy">>'
          commands.reorderChildren(entityId, ChildOf.related, [entityId])
          // @ts-expect-error Type 'TransientDescriptor<"component", "Position", { x: number; y: number; }>' is missing the following properties
          Game.Query.readRelation(Position)
          // @ts-expect-error Type 'TransientDescriptor<"component", "Position", { x: number; y: number; }>' is missing the following properties
          Game.Query.readRelated(Position)
          // @ts-expect-error Type '"Targeting"' is not assignable to type '"ChildOf"'.
          lookup.ancestors(entityId, Targeting)
          // @ts-expect-error Property 'parent' does not exist
          lookup.parent(entityId, ChildOf)
          // @ts-expect-error Type '"Targeting"' is not assignable to type '"ChildOf"'.
          queries.nodes.children(entityId, Targeting)
          // @ts-expect-error Type '"Targeting"' is not assignable to type '"ChildOf"'.
          queries.nodes.descendants(entityId, Targeting)
          // @ts-expect-error Type 'TransientDescriptor<"component", "Position", { x: number; y: number; }>' is missing the following properties
          Game.System.readRelationFailures(Position)
        }
    )
  })

  it("rejects undeclared query result fields across every query-handle surface", () => {
    const Root = Schema.defineRoot("ExactQueryRoot")
    const Tagged = Descriptor.TransientComponent<{ readonly kind: "tagged" }>()("Tagged")

    const Game = Schema.bind(Schema.fragment({
      components: {
        Position,
        Velocity,
        Tagged
      },
      relations: {
        ChildOf
      }
    }), Root)
    const schema = Game.schema
    const entityId = 1 as Entity.EntityId<typeof schema, typeof Root>

    const CameraTargetQuery = Game.Query({
      selection: {
        position: Game.Query.read(Position),
        tagged: Game.Query.read(Tagged)
      }
    })

    const ObserveSystem = Game.System(
      "ObserveExactQueryMatches",
      {
        queries: {
          player: CameraTargetQuery
        }
      },
      ({ queries }) =>
        {
          for (const batch of queries.player.each()) {
            void batch.position[0]
            // @ts-expect-error Property 'velocity' does not exist on type
            void batch.velocity
          }

          const single = queries.player.single()
          if (single.ok) {
            queries.player.read(single.value, "position")
            // @ts-expect-error Argument of type '"velocity"' is not assignable to parameter of type '"position" | "tagged"'
            queries.player.read(single.value, "velocity")
          }

          const singleOptional = queries.player.singleOptional()
          if (singleOptional.ok && singleOptional.value) {
            queries.player.read(singleOptional.value, "position")
            // @ts-expect-error Argument of type '"velocity"' is not assignable to parameter of type '"position" | "tagged"'
            queries.player.read(singleOptional.value, "velocity")

            const handle = Game.Entity.handle(singleOptional.value, Position)
            const fromHandle = queries.player.get(handle)
            if (fromHandle.ok) {
              queries.player.read(fromHandle.value, "position")
              // @ts-expect-error Argument of type '"velocity"' is not assignable to parameter of type '"position" | "tagged"'
              queries.player.read(fromHandle.value, "velocity")
            }
          }

          const direct = queries.player.get(entityId)
          if (direct.ok) {
            queries.player.read(direct.value, "position")
            // @ts-expect-error Argument of type '"velocity"' is not assignable to parameter of type '"position" | "tagged"'
            queries.player.read(direct.value, "velocity")
          }

          const children = queries.player.children(entityId, ChildOf)
          if (children.ok) {
            for (const child of children.value) {
              queries.player.read(child, "position")
              // @ts-expect-error Argument of type '"velocity"' is not assignable to parameter of type '"position" | "tagged"'
              queries.player.read(child, "velocity")
            }
          }

          const descendants = queries.player.descendants(entityId, ChildOf, { order: "depth" })
          if (descendants.ok) {
            for (const descendant of descendants.value) {
              queries.player.read(descendant, "position")
              // @ts-expect-error Argument of type '"velocity"' is not assignable to parameter of type '"position" | "tagged"'
              queries.player.read(descendant, "velocity")
            }
          }
        }
    )

    expect(ObserveSystem).type.toBeAssignableTo<SchemaTypes.Schema.BoundSystem<typeof schema, typeof Root, any>>()
  })

  it("supports durable handles with explicit roots, resolved through declared queries", () => {
    const Root = Schema.defineRoot("HandleRoot")
    const Target = Descriptor.TransientComponent<{
      target: Entity.Handle<typeof Root, typeof Position> | null
    }>()("Target")

    const Game = Schema.bind(Schema.fragment({
      components: {
        Position,
        Target
      }
    }), Root)
    const schema = Game.schema

    const PositionQuery = Game.Query({ selection: { position: Game.Query.read(Position) } })
    const TargetQuery = Game.Query({ selection: { target: Game.Query.read(Target), position: Game.Query.read(Position) } })
    const WithQuery = Game.Query({ selection: { target: Game.Query.read(Target) }, with: [Position] as const })
    const WrongQuery = Game.Query({ selection: { target: Game.Query.read(Target) } })
    const OptionalOnlyQuery = Game.Query({ selection: { target: Game.Query.read(Target), position: Game.Query.optional(Position) } })
    const LifecycleOnlyQuery = Game.Query({ selection: { target: Game.Query.read(Target) }, filters: [Game.Query.changed(Position)] as const })

    const ObserveSystem = Game.System(
      "ObserveHandles",
      {
        queries: {
          targets: TargetQuery,
          positions: PositionQuery,
          withPosition: WithQuery,
          wrong: WrongQuery,
          optionalOnly: OptionalOnlyQuery,
          lifecycleOnly: LifecycleOnlyQuery
        }
      },
      ({ queries }) =>
        {
          for (const { count, entities, target } of queries.targets.each()) {
            for (let i = 0; i < count; i++) {
              const entity = entities[i]!
              const current = target[i]!.target
              if (!current) {
                continue
              }

              // One get takes an id or a handle.
              expect(queries.positions.get(entity)).type.toBe<Result.Result<QueryTypes.QueryMatch<typeof schema, typeof PositionQuery>, QueryTypes.Query.LookupError>>()
              expect(queries.positions.get(current)).type.toBe<Result.Result<QueryTypes.QueryMatch<typeof schema, typeof PositionQuery>, QueryTypes.Query.LookupError>>()
              queries.withPosition.get(current)

              const unqualified = Game.Entity.handle(entity)
              expect(unqualified).type.toBe<Entity.Handle<typeof Root>>()
              const qualified = Game.Entity.handle(entity, Position)
              expect(qualified).type.toBe<Entity.Handle<typeof Root, typeof Position>>()
              const resolved = queries.positions.get(entity)
              if (resolved.ok) {
                expect(Game.Entity.handle(resolved.value)).type.toBe<Entity.Handle<typeof Root>>()
                expect(Game.Entity.handle(resolved.value, Position)).type.toBe<Entity.Handle<typeof Root, typeof Position>>()
              }
              // A handle without an intent resolves through any declared query.
              queries.wrong.get(unqualified)

              // @ts-expect-error this query does not prove the handle's intent component: select it, or add it to with
              queries.wrong.get(current)
              // @ts-expect-error this query does not prove the handle's intent component: select it, or add it to with
              queries.optionalOnly.get(current)
              // A query with a changed filter has no lookups: they would fail whenever nothing changed.
              // @ts-expect-error lookups need a query without added/changed filters: declare a second query for resolving entities
              queries.lifecycleOnly.get(current)
            }
          }
        }
    )

    expect(ObserveSystem).type.toBeAssignableTo<SchemaTypes.Schema.BoundSystem<typeof schema, typeof Root, any>>()
  })

  it("cannot write through a query the system did not declare", () => {
    const Hp = Descriptor.TransientComponent(0)("UndeclaredWrite/Hp")
    const Game = Schema.bind(Schema.fragment({ components: { Hp } }), Root)
    const entityId = 1 as Entity.EntityId<typeof Game.schema, typeof Root>
    Game.System("UndeclaredWrite/Probe", {
      queries: { readers: Game.Query({ selection: { hp: Game.Query.read(Hp) } }) }
    }, ({ queries, lookup }) => {
      const read = queries.readers.get(entityId)
      if (read.ok) {
        // @ts-expect-error Argument of type '"hp"' is not assignable to parameter of type 'never'
        queries.readers.write(read.value, "hp", 0)
      }
      // @ts-expect-error Property 'get' does not exist on type 'LookupApi
      lookup.get(entityId, Game.Query({ selection: { hp: Game.Query.write(Hp) } }))
    })
  })
})
