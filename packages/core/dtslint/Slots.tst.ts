import { Descriptor, Result, Schema } from "@typeonce/ritmo"
import * as Codecs from "../test/codecs.ts"
import type { SpawnedId } from "@typeonce/ritmo/Command"
import type { EntityId } from "@typeonce/ritmo/Entity"
import type { Query, QueryMatch, ReadonlyColumn } from "@typeonce/ritmo/Query"
import { describe, expect, it } from "tstyche"

const Position = Descriptor.TransientComponent<{ x: number; y: number }>()("Cells/Position")
const Tags = Descriptor.TransientComponent<{ readonly names: Array<string> }>()("Cells/Tags")
const Health = Descriptor.TransientComponent(0)("Cells/Health")
const Safe = Descriptor.ConstructedComponent(Codecs.safeVector)("Cells/Safe")
const Label = Descriptor.ConstructedComponent(Codecs.string)("Cells/Label")
const Frozen = Descriptor.Tag("Cells/Frozen")

const Root = Schema.defineRoot("Cells")
const Game = Schema.bind(Schema.fragment({ components: { Position, Tags, Health, Safe, Label, Frozen } }), Root)
const OtherRoot = Schema.defineRoot("Cells/Other")
const Other = Schema.bind(Schema.fragment({ components: { Health } }), OtherRoot)

describe("query slots", () => {
  it("read columns return deeply readonly values and cannot write", () => {
    Game.System("Cells/Read", {
      queries: { items: Game.Query({ selection: { position: Game.Query.read(Position), tags: Game.Query.read(Tags) } }) }
    }, ({ queries }) => {
      for (const { count, position, tags } of queries.items.each()) {
        for (let i = 0; i < count; i++) {
          expect(position[i]!).type.toBe<{ readonly x: number; readonly y: number }>()
          expect(tags[i]!).type.toBe<{ readonly names: ReadonlyArray<string> }>()
          // @ts-expect-error Index signature in type 'ReadonlyColumn<{ readonly x: number; readonly y: number; }>' only permits reading.
          position[i] = { x: 1, y: 2 }
          // @ts-expect-error Cannot assign to 'x' because it is a read-only property
          position[i]!.x = 1
          // @ts-expect-error Property 'push' does not exist on type 'readonly string[]'
          tags[i]!.names.push("a")
        }
      }
      const one = queries.items.single()
      if (one.ok) {
        expect(queries.items.read(one.value, "position")).type.toBe<{ readonly x: number; readonly y: number }>()
        // @ts-expect-error Argument of type '"position"' is not assignable to parameter of type 'never'
        queries.items.write(one.value, "position", { x: 1, y: 2 })
      }
    })
  })

  it("write columns and handle writes take the component's value; constructed ones also validate raw input", () => {
    Game.System("Cells/Write", {
      queries: {
        items: Game.Query({ selection: { health: Game.Query.write(Health), safe: Game.Query.write(Safe), label: Game.Query.write(Label) } })
      }
    }, ({ queries }) => {
      for (const { count, entities, health, safe } of queries.items.each()) {
        for (let i = 0; i < count; i++) {
          const entity = entities[i]!
          health[i] = 3
          // @ts-expect-error Type 'string' is not assignable to type 'number'
          health[i] = "3"
          expect(queries.items.setRaw(entity, "safe", { x: 1, y: 2 })).type.toBe<Result.Result<void, Descriptor.SchemaIssues>>()
          // A plain object is not a validated (branded) vector: go through setRaw.
          // @ts-expect-error Property '__publicBrand' is missing
          safe[i] = { x: 1, y: 2 }
          expect(queries.items.setRaw(entity, "label", "name")).type.toBe<Result.Result<void, Descriptor.SchemaIssues>>()
          // @ts-expect-error Argument of type 'number' is not assignable to parameter of type 'string'
          queries.items.setRaw(entity, "label", 1)
          // Non-constructed slot is rejected by setRaw.
          // @ts-expect-error Argument of type '"health"' is not assignable to parameter of type 'ConstructedWriteSlotName<
          queries.items.setRaw(entity, "health", 3)
        }
      }
      const one = queries.items.single()
      if (one.ok) {
        const match = one.value
        expect(queries.items.write(match, "health", 3)).type.toBe<void>()
        // @ts-expect-error Argument of type 'string' is not assignable to parameter of type 'number'
        queries.items.write(match, "health", "3")
        expect(queries.items.update(match, "health", (health) => health + 1)).type.toBe<void>()
        // @ts-expect-error Argument of type '"health"' is not assignable to parameter of type 'ConstructedWriteSlotName<
        queries.items.setRaw(match, "health", 3)
        expect(queries.items.setRaw(match, "safe", { x: 1, y: 2 })).type.toBe<Result.Result<void, Descriptor.SchemaIssues>>()
        // @ts-expect-error Property '__publicBrand' is missing
        queries.items.write(match, "safe", { x: 1, y: 2 })
        expect(queries.items.setRaw(match, "label", "name")).type.toBe<Result.Result<void, Descriptor.SchemaIssues>>()
        // @ts-expect-error Argument of type 'number' is not assignable to parameter of type 'string'
        queries.items.setRaw(match, "label", 1)
      }
    })
  })

  it("optional columns and reads may be undefined and must be narrowed", () => {
    Game.System("Cells/Optional", {
      queries: { items: Game.Query({ selection: { health: Game.Query.optional(Health) } }) }
    }, ({ queries }) => {
      for (const { count, health } of queries.items.each()) {
        expect(health).type.toBe<ReadonlyColumn<number> | undefined>()
        // @ts-expect-error 'health' is possibly 'undefined'
        health[0]
        if (health !== undefined) {
          for (let i = 0; i < count; i++) {
            expect(health[i]!).type.toBe<number>()
          }
        }
      }
      const one = queries.items.single()
      if (one.ok) {
        const current = queries.items.read(one.value, "health")
        expect(current).type.toBe<number | undefined>()
        // @ts-expect-error 'current' is possibly 'undefined'
        const _sum: number = current + 1
        // @ts-expect-error Argument of type '"health"' is not assignable to parameter of type 'never'
        queries.items.write(one.value, "health", 1)
      }
    })
  })

  it("relation columns read ids; optional ones read undefined while the entity lacks the relation", () => {
    const { relation: ChildOf } = Descriptor.Hierarchy("Cells/ChildOf", "Cells/Children")
    const Linked = Schema.bind(Schema.fragment({ components: { Health }, relations: { ChildOf } }), Root)
    Linked.System("Cells/OptionalRelation", {
      queries: {
        items: Linked.Query({ selection: { parent: Linked.Query.optionalRelation(ChildOf), children: Linked.Query.optionalRelated(ChildOf) } }),
        parented: Linked.Query({ selection: { parent: Linked.Query.readRelation(ChildOf), health: Linked.Query.read(Health) } })
      }
    }, ({ queries }) => {
      for (const { count, parent, children } of queries.items.each()) {
        expect(parent).type.toBe<ReadonlyColumn<EntityId<typeof Linked.schema, typeof Root> | undefined>>()
        expect(children).type.toBe<ReadonlyColumn<ReadonlyArray<EntityId<typeof Linked.schema, typeof Root>> | undefined>>()
        for (let i = 0; i < count; i++) {
          expect(parent[i]).type.toBe<EntityId<typeof Linked.schema, typeof Root> | undefined>()
        }
      }
      for (const { count, parent } of queries.parented.each()) {
        expect(parent).type.toBe<ReadonlyColumn<EntityId<typeof Linked.schema, typeof Root>>>()
        for (let i = 0; i < count; i++) {
          expect(parent[i]!).type.toBe<EntityId<typeof Linked.schema, typeof Root>>()
        }
      }
    })
  })

  it("filters add no slots, and slots must be declared", () => {
    const Items = Game.Query({ selection: { health: Game.Query.read(Health) }, with: [Frozen], without: [Position] })
    Game.System("Cells/Filters", {
      queries: { items: Items }
    }, ({ queries }) => {
      for (const batch of queries.items.each()) {
        expect(batch).type.not.toHaveProperty("frozen")
        expect(batch).type.not.toHaveProperty("position")
        expect(batch.entities[0]!).type.toBeAssignableTo<EntityId<typeof Game.schema, typeof Root>>()
      }
      expect(queries.items.single()).type.toBe<Result.Result<QueryMatch<typeof Game.schema, typeof Items>, Query.SingleError>>()
    })
  })

  it("queries only accept descriptors of their schema", () => {
    // @ts-expect-error Type '"Cells/Position"' is not assignable to type '"Cells/Health"'
    Other.Query.read(Position)
  })
})

describe("commands", () => {
  it("spawn returns a typed id and insert checks each entry against its descriptor", () => {
    Game.System("Cells/Commands", {
      commands: Game.System.commands(
        Game.System.spawns(Health),
        Game.System.inserts(Health, Position),
        Game.System.removes(Health),
        Game.System.despawns(Health)
      )
    }, ({ commands }) => {
      const id = commands.spawn(Game.Command.spawn([Health, 1]))
      expect(id).type.toBe<SpawnedId<typeof Game.schema, typeof Root, "Cells/Health">>()
      expect(id).type.toBeAssignableTo<EntityId<typeof Game.schema, typeof Root>>()
      expect(commands.insert).type.toBeCallableWith(id, [Health, 2], [Position, { x: 0, y: 0 }])
      expect(commands.insert).type.not.toBeCallableWith(id, [Health, "2"])
      expect(commands.insert).type.not.toBeCallableWith(id, [Position, 2])
      expect(commands.remove).type.toBeCallableWith(id, Health)
      expect(commands.despawn).type.not.toBeCallableWith(1)
    })
  })
})

describe("writes take what reads return", () => {
  it("writes a value read from another column or cell back without a copy", () => {
    const Bag = Descriptor.TransientComponent<{ items: Array<number> }>()("Cells/Bag")
    const Hit = Descriptor.Event<{ amount: number }>()("Cells/Hit")
    const Game = Schema.bind(Schema.fragment({ components: { Bag }, events: { Hit } }), Root)
    const Bags = Game.Query({ selection: { bag: Game.Query.write(Bag) } })
    Game.System("Cells/Copy", {
      queries: { bags: Bags },
      events: { read: Game.System.readEvent(Hit), write: Game.System.writeEvent(Hit) },
      commands: Game.System.commands(Game.System.spawns(Bag))
    }, ({ queries, events, commands }) => {
      const [batch] = queries.bags.each()
      if (batch !== undefined && batch.count >= 2) {
        const read = batch.bag[0]!
        expect(read).type.toBe<{ readonly items: ReadonlyArray<number> }>()
        batch.bag[1] = read
        commands.spawn(Game.Command.spawn([Bag, read]))
        // @ts-expect-error Type 'string' is not assignable to type 'number'
        batch.bag[1] = { items: ["a"] }
      }
      const single = queries.bags.single()
      if (single.ok) {
        const read = queries.bags.read(single.value, "bag")
        queries.bags.write(single.value, "bag", read)
        queries.bags.update(single.value, "bag", (current) => current)
        // @ts-expect-error Type 'string' is not assignable to type 'number'
        queries.bags.write(single.value, "bag", { items: ["a"] })
      }
      for (const hit of events.read.all()) events.write.emit(hit)
    })
  })
})
