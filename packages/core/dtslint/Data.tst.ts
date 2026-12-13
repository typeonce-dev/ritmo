import { Descriptor, Result, Schema } from "@typeonce/ritmo"
import type { EntityId, EntityRef } from "@typeonce/ritmo/Entity"
import type { CheckedInspectorReturn } from "@typeonce/ritmo/Inspector"
import type {
  EntityStateBatchSlot,
  QueryBatch,
  QueryEntity,
  QueryMatch,
  ReadCell,
  ReadonlyColumn,
  StructReadColumns,
  StructWriteColumns,
  WritableColumn
} from "@typeonce/ritmo/Query"
import { describe, expect, it } from "tstyche"
import { z } from "zod"

// Numeric transient, SoA struct transient, SoA struct constructed, opaque transient, and EntityState descriptors.
const Health = Descriptor.TransientComponent(0)("Data/Health")
const Velocity = Descriptor.TransientComponent({ x: 0, y: 0 })("Data/Velocity")
const Position = Descriptor.ConstructedComponent({ x: z.number(), y: z.number() })("Data/Position")
const Meta = Descriptor.TransientComponent({ x: 0, label: "", active: false })("Data/Meta")
const Box = Descriptor.TransientComponent<{ x: number; y: number }>()("Data/Box")
const Score = Descriptor.ConstructedComponent(z.int().min(0))("Data/Score")
const Phase = Descriptor.EntityState("Data/Phase", {
  idle: {},
  moving: z.object({ speed: z.number() })
}, { transitions: { idle: ["moving"], moving: ["idle"] } })
const FreePhase = Descriptor.EntityState("Data/FreePhase", { a: {}, b: z.object({ n: z.number() }) })

const Root = Schema.defineRoot("Data")
const Game = Schema.bind(Schema.fragment({
  components: { Health, Velocity, Position, Meta, Box, Score, Phase, FreePhase }
}), Root)

const Movers = Game.Query({
  selection: {
    position: Game.Query.write(Position),
    velocity: Game.Query.read(Velocity),
    meta: Game.Query.optional(Meta),
    box: Game.Query.write(Box),
    score: Game.Query.write(Score),
    phase: Game.Query.write(Phase),
    freePhase: Game.Query.write(FreePhase)
  }
})
const Healths = Game.Query({
  selection: {
    health: Game.Query.read(Health),
    position: Game.Query.read(Position),
    score: Game.Query.read(Score)
  }
})

describe("numeric and SoA struct descriptors", () => {
  it("accepts TransientComponent(0) and rejects TransientComponent<number>() naming the fix", () => {
    expect(Health).type.toBe<Descriptor.TransientDescriptor<"component", "Data/Health", number>>()
    // @ts-expect-error pass 0 for a numeric transient component so Ritmo stores it in a typed Float64Array column: Descriptor.TransientComponent(0)(name)
    Descriptor.TransientComponent<number>()("Data/BadNumeric")
  })

  it("builds SoA struct descriptors for transient defaults and constructed field codecs", () => {
    expect(Velocity).type.toBe<
      Descriptor.StructDescriptor & Descriptor.TransientDescriptor<"component", "Data/Velocity", { readonly x: number; readonly y: number }>
    >()
    expect(Meta).type.toBe<
      Descriptor.StructDescriptor & Descriptor.TransientDescriptor<"component", "Data/Meta", { readonly x: number; readonly label: string; readonly active: boolean }>
    >()
    expect(Position).type.toBe<
      Descriptor.StructDescriptor & Descriptor.ConstructedDescriptor<"component", "Data/Position", { readonly x: number; readonly y: number }, { readonly x: number; readonly y: number }, Descriptor.SchemaIssues>
    >()
    expect<Descriptor.Descriptor.Value<typeof Position>>().type.toBe<{ readonly x: number; readonly y: number }>()
    expect<Descriptor.Descriptor.Raw<typeof Position>>().type.toBe<{ readonly x: number; readonly y: number }>()
  })

  it("rejects empty struct field records on both TransientComponent and ConstructedComponent", () => {
    // @ts-expect-error a struct component needs at least one field
    Descriptor.TransientComponent({})("Data/EmptyTransient")
    // @ts-expect-error a struct component needs at least one field
    Descriptor.ConstructedComponent({})("Data/EmptyConstructed")
  })
})

describe("query selections and CheckedSelection", () => {
  it("rejects reserved batch keys count and entities", () => {
    Game.Query({
      selection: {
        // @ts-expect-error \"count\" is reserved on query batches: choose another selection slot name
        count: Game.Query.read(Health)
      }
    })
    Game.Query({
      selection: {
        // @ts-expect-error \"entities\" is reserved on query batches: choose another selection slot name
        entities: Game.Query.read(Health)
      }
    })
  })
})

describe("columnar query batches and SoA struct columns", () => {
  it("exposes QueryBatch from each() and removes data and transform from QueryHandle", () => {
    Game.System("Data/Batches", { queries: { movers: Movers, healths: Healths } }, ({ queries }) => {
      expect(queries.movers.each()).type.toBe<ReadonlyArray<QueryBatch<typeof Game.schema, typeof Movers>>>()
      expect(queries.movers.count()).type.toBe<number>()
      expect(queries.movers).type.not.toHaveProperty("data")
      expect(queries.movers).type.not.toHaveProperty("transform")

      for (const batch of queries.movers.each()) {
        expect(batch.count).type.toBe<number>()
        expect(batch.entities).type.toBe<ReadonlyColumn<QueryEntity<typeof Game.schema, typeof Movers>>>()
        // SoA struct write vs read vs optional columns
        expect(batch.position).type.toBe<StructWriteColumns<{ readonly x: number; readonly y: number }>>()
        expect(batch.position.x).type.toBe<WritableColumn<number>>()
        expect(batch.velocity).type.toBe<StructReadColumns<{ readonly x: number; readonly y: number }>>()
        expect(batch.velocity.x).type.toBe<ReadonlyColumn<number>>()
        expect(batch.meta).type.toBe<StructReadColumns<{ readonly x: number; readonly label: string; readonly active: boolean }> | undefined>()
        // Non-struct write column
        expect(batch.box).type.toBe<WritableColumn<{ readonly x: number; readonly y: number }>>()
        // EntityState write slot
        expect(batch.phase).type.toBe<EntityStateBatchSlot<
          typeof Phase extends Descriptor.EntityStateDescriptor<any, infer S, any> ? S : never,
          typeof Phase extends Descriptor.EntityStateDescriptor<any, any, infer T> ? T : never
        >>()

        for (let i = 0; i < batch.count; i++) {
          batch.position.x[i] = batch.position.x[i]! + batch.velocity.x[i]!
          // @ts-expect-error Type 'string' is not assignable to type 'number'
          batch.position.x[i] = "bad"
          // @ts-expect-error Index signature in type 'ReadonlyColumn<number>' only permits reading
          batch.velocity.x[i] = 1
          // @ts-expect-error 'batch.meta' is possibly 'undefined'
          batch.meta.label[i]
          if (batch.meta !== undefined) {
            expect(batch.meta.label[i]!).type.toBe<string>()
            // @ts-expect-error Index signature in type 'ReadonlyColumn<string>' only permits reading
            batch.meta.label[i] = "nope"
          }
          batch.box[i] = { x: 1, y: 2 }
          // @ts-expect-error Cannot assign to 'x' because it is a read-only property
          batch.box[i]!.x = 1
          // @ts-expect-error Property 'y' is missing
          batch.box[i] = { x: 1 }
        }
      }

      for (const batch of queries.healths.each()) {
        expect(batch.health).type.toBe<ReadonlyColumn<number>>()
        expect(batch.position).type.toBe<StructReadColumns<{ readonly x: number; readonly y: number }>>()
        expect(batch).type.not.toHaveProperty("velocity")
        // @ts-expect-error Property 'velocity' does not exist
        void batch.velocity
        // @ts-expect-error Index signature in type 'ReadonlyColumn<number>' only permits reading
        batch.health[0] = 10
        // @ts-expect-error Index signature in type 'ReadonlyColumn<number>' only permits reading
        batch.position.x[0] = 10
      }
    })
  })

  it("validates setRaw on constructed write slots and rejects read-only, transient, or wrong-query targets", () => {
    Game.System("Data/SetRaw", { queries: { movers: Movers, healths: Healths } }, ({ queries }) => {
      for (const { count, entities } of queries.movers.each()) {
        for (let i = 0; i < count; i++) {
          const entity = entities[i]!
          expect(queries.movers.setRaw(entity, "position", { x: 1, y: 2 })).type.toBe<Result.Result<void, Descriptor.SchemaIssues>>()
          expect(queries.movers.setRaw(entity, "score", 10)).type.toBe<Result.Result<void, Descriptor.SchemaIssues>>()
          // @ts-expect-error Property 'y' is missing
          queries.movers.setRaw(entity, "position", { x: 1 })
          // @ts-expect-error Argument of type 'string' is not assignable to parameter of type 'number'
          queries.movers.setRaw(entity, "score", "10")
          // Transient write slot is not a constructed write slot
          // @ts-expect-error Argument of type '"box"' is not assignable to parameter of type 'ConstructedWriteSlotName<
          queries.movers.setRaw(entity, "box", { x: 1, y: 2 })
          // Read-only slot is not writable
          // @ts-expect-error Argument of type '"velocity"' is not assignable to parameter of type
          queries.movers.setRaw(entity, "velocity", { x: 1, y: 2 })
          // Unknown slot name
          // @ts-expect-error Argument of type '"missing"' is not assignable to parameter of type
          queries.movers.setRaw(entity, "missing", 1)
        }
      }
      // Query with only read slots has no constructed write slots (never).
      for (const { count, entities } of queries.healths.each()) {
        for (let i = 0; i < count; i++) {
          const healthEntity = entities[i]!
          // @ts-expect-error Argument of type '"score"' is not assignable to parameter of type 'never'
          queries.healths.setRaw(healthEntity, "score", 1)
          // Entity from another query that does not prove Movers' components cannot be passed to movers.setRaw.
          // @ts-expect-error Types of property '__proves' are incompatible
          queries.movers.setRaw(healthEntity, "position", { x: 1, y: 2 })
        }
      }
    })
  })

  it("exposes branded numeric QueryMatch from single(), singleOptional(), and get() and rejects each() entities or other queries' matches", () => {
    Game.System("Data/Matches", { queries: { movers: Movers, healths: Healths } }, ({ queries }) => {
      const single = queries.movers.single()
      if (single.ok) {
        const match = single.value
        expect(match).type.toBe<QueryMatch<typeof Game.schema, typeof Movers>>()
        expect(match).type.toBeAssignableTo<QueryEntity<typeof Game.schema, typeof Movers>>()
        expect(match).type.toBeAssignableTo<EntityId<typeof Game.schema, typeof Root>>()
        expect(match).type.not.toHaveProperty("id")
        expect(match).type.not.toHaveProperty("data")
        expect(queries.movers.read(match, "position")).type.toBe<{ readonly x: number; readonly y: number }>()
        expect(queries.movers.setRaw(match, "position", { x: 1, y: 2 })).type.toBe<Result.Result<void, Descriptor.SchemaIssues>>()
        expect(queries.movers.updateRaw(match, "position", (p) => ({ x: p.x + 1, y: p.y }))).type.toBe<Result.Result<void, Descriptor.SchemaIssues>>()
        expect(queries.movers.read(match, "velocity")).type.toBe<{ readonly x: number; readonly y: number }>()
        expect(queries.movers.read(match, "meta")).type.toBe<{ readonly x: number; readonly label: string; readonly active: boolean } | undefined>()
        expect(queries.movers.read(match, "box")).type.toBe<{ readonly x: number; readonly y: number }>()
        expect(queries.movers.write(match, "box", { x: 1, y: 2 })).type.toBe<void>()
        expect(queries.movers.update(match, "box", (b) => ({ x: b.x + 1, y: b.y }))).type.toBe<void>()
        expect(queries.movers.read(match, "phase")).type.toBe<{ readonly _tag: "idle" } | { readonly _tag: "moving"; readonly speed: number }>()
        expect(queries.movers.transition(match, "phase", { from: "idle", to: "moving", data: { speed: 5 } }).ok).type.toBe<boolean>()
        expect(queries.movers.update(match, "phase", { state: "moving", data: (m) => ({ ...m, speed: m.speed + 1 }) }).ok).type.toBe<boolean>()
        // Read-only slot cannot be written
        // @ts-expect-error Argument of type '"velocity"' is not assignable to parameter of type
        queries.movers.write(match, "velocity", { x: 0, y: 0 })
      }
      // Passing entities[i] from each() to read/write/update/transition/updateRaw does not compile.
      for (const { count, entities } of queries.movers.each()) {
        for (let i = 0; i < count; i++) {
          const entity = entities[i]!
          // @ts-expect-error is not assignable to parameter of type 'QueryMatch<
          queries.movers.read(entity, "position")
          // @ts-expect-error is not assignable to parameter of type 'QueryMatch<
          queries.movers.write(entity, "box", { x: 1, y: 2 })
          // @ts-expect-error is not assignable to parameter of type 'QueryMatch<
          queries.movers.update(entity, "box", (b) => b)
          // @ts-expect-error is not assignable to parameter of type 'QueryMatch<
          queries.movers.transition(entity, "phase", { from: "idle", to: "moving", data: { speed: 5 } })
          // @ts-expect-error is not assignable to parameter of type 'QueryMatch<
          queries.movers.updateRaw(entity, "position", (p) => ({ x: p.x, y: p.y }))
        }
      }
      // Passing a QueryMatch from query A to query B's read/write/update does not compile.
      const healthMatch = queries.healths.single()
      if (healthMatch.ok) {
        // @ts-expect-error Types of property '__proves' are incompatible
        queries.movers.read(healthMatch.value, "position")
        // @ts-expect-error Types of property '__proves' are incompatible
        queries.movers.write(healthMatch.value, "box", { x: 1, y: 2 })
        // @ts-expect-error Types of property '__proves' are incompatible
        queries.movers.update(healthMatch.value, "box", (b) => b)
      }
    })
    // Even two queries proving the exact same component reject each other's QueryMatch via queryMatchBrand.
    const ReadPosA = Game.Query({ selection: { pos: Game.Query.read(Position) } })
    const ReadPosB = Game.Query({ selection: { position: Game.Query.read(Position) } })
    Game.System("Data/CrossQueryBrand", { queries: { a: ReadPosA, b: ReadPosB } }, ({ queries }) => {
      const a = queries.a.single()
      if (a.ok) {
        // @ts-expect-error Types of property '[queryMatchBrand]' are incompatible
        queries.b.read(a.value, "position")
      }
    })
  })

  it("exposes EntityStateBatchSlot methods with transition graph enforcement", () => {
    Game.System("Data/EntityStateBatch", { queries: { movers: Movers } }, ({ queries }) => {
      for (const { count, phase, freePhase } of queries.movers.each()) {
        expect(phase.length).type.toBe<number>()
        for (let i = 0; i < count; i++) {
          expect(phase[i]!).type.toBe<{ readonly _tag: "idle" } | { readonly _tag: "moving"; readonly speed: number }>()
          expect(phase.get(i)).type.toBe<{ readonly _tag: "idle" } | { readonly _tag: "moving"; readonly speed: number }>()
          expect(phase.transition(i, { from: "idle", to: "moving", data: { speed: 5 } }).ok).type.toBe<boolean>()
          expect(phase.update(i, { state: "moving", data: (m) => ({ ...m, speed: m.speed + 1 }) }).ok).type.toBe<boolean>()
          expect(phase.setRaw(i, { _tag: "idle" })).type.toBe<Result.Result<void, Descriptor.SchemaIssues>>()
          // @ts-expect-error this entity state declares `transitions`: move it with transition(index, { from, to, data })
          phase.set(i, { _tag: "idle" })
          // Without transitions, set(index, value) is allowed
          expect(freePhase.set(i, { _tag: "b", n: 2 })).type.toBe<void>()
        }
      }
    })
  })

  it("entities are branded numeric EntityRefs carrying proofs to commands", () => {
    Game.System("Data/Commands", {
      queries: { movers: Movers },
      commands: Game.System.commands(Game.System.despawns(Position), Game.System.removes(Velocity))
    }, ({ queries, commands }) => {
      for (const { count, entities } of queries.movers.each()) {
        for (let i = 0; i < count; i++) {
          const entity = entities[i]!
          expect(entity).type.toBeAssignableTo<EntityId<typeof Game.schema, typeof Root>>()
          expect(entity).type.toBeAssignableTo<EntityRef<typeof Game.schema, typeof Root, typeof Position>>()
          expect(entity).type.not.toHaveProperty("id")
          commands.despawn(entity)
          commands.remove(entity, Velocity)
        }
      }
    })
    Game.System("Data/CommandsWrong", {
      queries: { healths: Healths },
      commands: Game.System.commands(Game.System.despawns(Velocity))
    }, ({ queries, commands }) => {
      for (const { count, entities } of queries.healths.each()) {
        for (let i = 0; i < count; i++) {
          // @ts-expect-error __fixCommands__
          commands.despawn(entities[i]!)
        }
      }
    })
  })
})

describe("CheckedInspectorReturn", () => {
  it("allows plain data, numeric ids, and QueryMatch, and rejects QueryBatch, ReadCell, and EntityStateBatchSlot", () => {
    const Counter = Descriptor.TransientResource<number>()("Data/Counter")
    const WithCounter = Schema.bind(Schema.fragment({ components: { Health, Position }, resources: { Counter } }), Schema.defineRoot("DataInspector"))
    const ReadHealths = WithCounter.Query({ selection: { health: WithCounter.Query.read(Health), position: WithCounter.Query.read(Position) } })
    expect(WithCounter.Inspector("Data/OkPlain", { queries: { h: ReadHealths } }, ({ queries }) => queries.h.count())).type.not.toRaiseError()
    expect(WithCounter.Inspector("Data/OkRows", { queries: { h: ReadHealths } }, ({ queries }) => queries.h.rows())).type.not.toRaiseError()
    expect(WithCounter.Inspector("Data/OkIds", { queries: { h: ReadHealths } }, ({ queries }) => queries.h.each()[0]?.entities[0])).type.not.toRaiseError()
    expect(WithCounter.Inspector("Data/OkMatch", { queries: { h: ReadHealths } }, ({ queries }) => queries.h.single())).type.not.toRaiseError()

    WithCounter.Inspector(
      "Data/BadBatches",
      { queries: { h: ReadHealths } },
      // @ts-expect-error return plain data (such as entity ids or queries.x.rows()) from Game.Inspector, never live query batches, matches, or cells
      ({ queries }) => queries.h.each()
    )
    WithCounter.Inspector(
      "Data/BadSingleBatch",
      { queries: { h: ReadHealths } },
      // @ts-expect-error return plain data (such as entity ids or queries.x.rows()) from Game.Inspector, never live query batches, matches, or cells
      ({ queries }) => ({ batch: queries.h.each()[0]! })
    )
    WithCounter.Inspector(
      "Data/BadCell",
      { resources: { counter: WithCounter.System.readResource(Counter) } },
      // @ts-expect-error return plain data (such as entity ids or queries.x.rows()) from Game.Inspector, never live query batches, matches, or cells
      ({ resources }) => resources.counter
    )

    type StateBatchSlot = EntityStateBatchSlot<{ readonly a: {} }, { readonly a: readonly [] }>
    expect<CheckedInspectorReturn<StateBatchSlot>>().type.toHaveProperty("__fixInspector__")
    expect<CheckedInspectorReturn<QueryBatch<typeof WithCounter.schema, typeof ReadHealths>>>().type.toHaveProperty("__fixInspector__")
    expect<CheckedInspectorReturn<QueryMatch<typeof WithCounter.schema, typeof ReadHealths>>>().type.toBe<unknown>()
    expect<CheckedInspectorReturn<ReadCell<number>>>().type.toHaveProperty("__fixInspector__")
    expect<CheckedInspectorReturn<number>>().type.toBe<unknown>()
  })
})
