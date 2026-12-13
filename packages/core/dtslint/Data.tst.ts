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

// A number or a string in one enum, and schemas a library would hand over with these types.
enum MixedEnum {
  One = 1,
  None = "none"
}
declare const numberOrText: Descriptor.StandardSchema<number | string, number | string>
declare const numberOrBigint: Descriptor.StandardSchema<number, number | bigint> & { readonly "~encode": Descriptor.StandardSchema<number | bigint, number> }
declare const numberOrEmptyObject: Descriptor.StandardSchema<number | {}, number | {}>
declare const anySchema: Descriptor.StandardSchema<any, any>
declare const anyCodec: Descriptor.StandardSchema<any, any> & { readonly "~encode": Descriptor.StandardSchema<any, any> }
declare const annotatedAny: Descriptor.Codec<any, any>
declare const emptyObject: Descriptor.StandardSchema<{}, {}>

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

  it("rejects a struct field default that takes a number and something else, naming the fix", () => {
    // A number default is stored in a Float64Array column: undefined written to it reads back NaN, and null reads back 0.
    // @ts-expect-error hp takes a number and something else, but a number field is stored in a Float64Array column, which holds only numbers: type it number, with a number that means absent (such as -1), or declare the component with Descriptor.TransientComponent<Value>()(name)
    Descriptor.TransientComponent({ hp: 0 as number | undefined, ok: 0 })("Data/Undefined")
    // @ts-expect-error n takes a number and something else
    Descriptor.TransientComponent({ n: 0 as number | null })("Data/Null")
    // Each such field gets its own message.
    // @ts-expect-error takes a number and something else, but a number field is stored in a Float64Array column
    Descriptor.TransientComponent({ hp: 0 as number | undefined, n: 0 as number | null })("Data/Both")
    // @ts-expect-error mixed takes a number and something else
    Descriptor.TransientComponent({ mixed: 0 as number | string })("Data/Mixed")
    // @ts-expect-error kind takes a number and something else
    Descriptor.TransientComponent({ kind: 1 as 1 | 2 | undefined })("Data/Literals")
    // @ts-expect-error data takes a number and something else
    Descriptor.TransientComponent({ data: 0 as unknown })("Data/Unknown")
    const typed: { readonly target: number | undefined } = { target: 0 }
    // @ts-expect-error target takes a number and something else
    Descriptor.TransientComponent(typed)("Data/Typed")
    // The type does not say which of a field's values is the default, so a default that is absent is rejected too.
    // @ts-expect-error target takes a number and something else
    Descriptor.TransientComponent({ target: undefined as number | undefined })("Data/Absent")
  })

  it("keeps number fields, and fields of other types that can be absent", () => {
    const speed: number = 3
    const Numbers = Descriptor.TransientComponent({ speed, kind: 1 as 1 | 2, x: 0, y: 1.5 })("Data/Numbers")
    expect<Descriptor.Descriptor.Value<typeof Numbers>>().type.toBe<{ readonly speed: number; readonly kind: number; readonly x: number; readonly y: number }>()
    const Loose = Descriptor.TransientComponent({
      name: undefined as string | undefined,
      sprite: null as { readonly id: string } | null,
      tags: [] as ReadonlyArray<string>,
      flag: false as boolean | undefined
    })("Data/Loose")
    expect<Descriptor.Descriptor.Value<typeof Loose>>().type.toBe<{
      readonly name: string | undefined
      readonly sprite: { readonly id: string } | null
      readonly tags: ReadonlyArray<string>
      readonly flag: boolean | undefined
    }>()
    // The two fixes the message names.
    expect(Descriptor.TransientComponent({ target: -1 })("Data/Sentinel")).type.toBe<
      Descriptor.StructDescriptor & Descriptor.TransientDescriptor<"component", "Data/Sentinel", { readonly target: number }>
    >()
    expect(Descriptor.TransientComponent<{ readonly target: number | undefined }>()("Data/Object")).type.toBe<
      Descriptor.TransientDescriptor<"component", "Data/Object", { readonly target: number | undefined }>
    >()
  })

  it("rejects a schema that takes a number and a string, object, or array, naming the fix", () => {
    // Nothing at runtime tells this schema from z.int(): it refuses "", {}, null, undefined, true, and false.
    // In a Float64Array column, "ab" written to it reads back NaN.
    // @ts-expect-error this schema takes a number and a string, object, or array, and it may get a Float64Array column, which holds only numbers: give it numbers alone (z.number().nullable() if it can be absent), or make it a field of one object schema: Descriptor.ConstructedComponent(objectSchema)(name)
    Descriptor.ConstructedComponent(z.union([z.int(), z.string().min(2)]))("Data/IdOrName")
    // Rejected by its type alone: no probe can prove a schema of this type takes no refined string or object.
    // @ts-expect-error this schema takes a number and a string, object, or array
    Descriptor.ConstructedComponent(z.union([z.number(), z.string()]))
    // @ts-expect-error this schema takes a number and a string, object, or array
    Descriptor.ConstructedComponent(z.union([z.literal(1), z.literal(2), z.literal("none")]))
    // @ts-expect-error this schema takes a number and a string, object, or array
    Descriptor.ConstructedComponent(z.json())
    // @ts-expect-error this schema takes a number and a string, object, or array
    Descriptor.ConstructedComponent(z.union([z.number(), z.object({ hp: z.number() })]))
    // @ts-expect-error this schema takes a number and a string, object, or array
    Descriptor.ConstructedComponent(z.union([z.number(), z.array(z.number())]))
    // @ts-expect-error this schema takes a number and a string, object, or array
    Descriptor.ConstructedComponent(z.enum(MixedEnum))
    // null beside the number does not excuse the string.
    // @ts-expect-error this schema takes a number and a string, object, or array
    Descriptor.ConstructedComponent(z.union([z.number(), z.string(), z.null()]))
    // @ts-expect-error this schema takes a number and a string, object, or array
    Descriptor.ConstructedComponent(numberOrText)
    // Every other kind beside a number is the same: a bigint, and {}, which a string fits.
    // @ts-expect-error this schema takes a number and a string, object, or array
    Descriptor.ConstructedComponent(numberOrBigint)
    // @ts-expect-error this schema takes a number and a string, object, or array
    Descriptor.ConstructedComponent(numberOrEmptyObject)
  })

  it("rejects a field schema that takes a number and a string, object, or array, naming the fix", () => {
    // @ts-expect-error hp takes a number and a string, object, or array, and it may get a Float64Array column, which holds only numbers: give it numbers alone (z.number().nullable() if it can be absent), or give the component one schema of the whole object: Descriptor.ConstructedComponent(objectSchema)(name)
    Descriptor.ConstructedComponent({ hp: z.union([z.int(), z.string().min(2)]), at: z.number() })("Data/FieldUnion")
    // @ts-expect-error hp takes a number and a string, object, or array
    Descriptor.ConstructedComponent({ hp: z.union([z.number(), z.string()]) })
    // @ts-expect-error hp takes a number and a string, object, or array
    Descriptor.ConstructedComponent({ hp: z.union([z.literal(1), z.literal(2), z.literal("none")]) })
    // @ts-expect-error data takes a number and a string, object, or array
    Descriptor.ConstructedComponent({ data: z.json() })
    // @ts-expect-error hp takes a number and a string, object, or array
    Descriptor.ConstructedComponent({ hp: z.union([z.number(), z.object({ hp: z.number() })]) })
    // @ts-expect-error hp takes a number and a string, object, or array
    Descriptor.ConstructedComponent({ hp: z.union([z.number(), z.array(z.number())]) })
    // @ts-expect-error kind takes a number and a string, object, or array
    Descriptor.ConstructedComponent({ kind: z.enum(MixedEnum) })
    // @ts-expect-error hp takes a number and a string, object, or array
    Descriptor.ConstructedComponent({ hp: z.union([z.number(), z.string(), z.null()]) })
    // @ts-expect-error hp takes a number and a string, object, or array
    Descriptor.ConstructedComponent({ hp: numberOrText })
    // @ts-expect-error hp takes a number and a string, object, or array
    Descriptor.ConstructedComponent({ hp: numberOrBigint })
    // @ts-expect-error hp takes a number and a string, object, or array
    Descriptor.ConstructedComponent({ hp: numberOrEmptyObject })
    // Each such field gets its own message, in one error.
    // @ts-expect-error owner takes a number and a string, object, or array
    Descriptor.ConstructedComponent({ owner: z.union([z.int(), z.string()]), at: z.number(), kind: z.any() })
    // @ts-expect-error kind decodes to any
    Descriptor.ConstructedComponent({ owner: z.union([z.int(), z.string()]), at: z.number(), kind: z.any() })
    // A field its own schema check rejects keeps that message.
    // @ts-expect-error this schema decodes to unknown
    Descriptor.ConstructedComponent({ data: z.custom((value) => value !== 1) })
  })

  it("rejects a schema that decodes to any, naming the fix", () => {
    // z.any() refined to an integer or a name is the same schema as the union above, with a type that says nothing.
    // @ts-expect-error this schema decodes to any (z.any()), which may be a number or a string, and it may get a Float64Array column, which holds only numbers: give it a typed schema of the saved shape refined by its check, such as z.int().min(0).refine(check)
    Descriptor.ConstructedComponent(z.any().refine((value) => Number.isInteger(value) || (typeof value === "string" && value.length >= 2)))("Data/Any")
    // @ts-expect-error this schema decodes to any
    Descriptor.ConstructedComponent(z.any())
    // @ts-expect-error this schema decodes to any
    Descriptor.ConstructedComponent(anySchema)
    // @ts-expect-error hp decodes to any (z.any()), which may be a number or a string, and it may get a Float64Array column, which holds only numbers: give it a typed schema of the saved shape refined by its check, such as z.int().min(0).refine(check)
    Descriptor.ConstructedComponent({ hp: z.any(), at: z.number() })("Data/AnyField")
    // @ts-expect-error hp decodes to any
    Descriptor.ConstructedComponent({ hp: anySchema })
    // A schema with its "~encode", both typed any.
    // @ts-expect-error this schema decodes to any
    Descriptor.ConstructedComponent(anyCodec)
    // @ts-expect-error hp decodes to any
    Descriptor.ConstructedComponent({ hp: anyCodec })
    // Codec<any, any> itself is what the compiler prints for an argument no overload takes, so it carries no message:
    // a schema a game annotates with it compiles, like a cast.
    expect(Descriptor.ConstructedComponent(annotatedAny)("Data/AnnotatedAny").name).type.toBe<"Data/AnnotatedAny">()
    expect(Descriptor.ConstructedComponent({ hp: annotatedAny })("Data/AnnotatedAnyField").name).type.toBe<"Data/AnnotatedAnyField">()
    // The fix: the typed schema, refined by the same check.
    expect(Descriptor.ConstructedComponent(z.int().min(0).refine((value) => value % 2 === 0))("Data/Even").name).type.toBe<"Data/Even">()
    // A resource and a state's data are not columns: they keep z.any().
    expect(Descriptor.ConstructedResource(z.any())("Data/AnyResource").name).type.toBe<"Data/AnyResource">()
  })

  it("takes a number schema that also takes null, undefined, or a boolean", () => {
    // Ritmo tries each of the four at runtime, so the schema itself says which column it gets.
    const Nullable = Descriptor.ConstructedComponent(z.number().nullable())("Data/Nullable")
    expect<Descriptor.Descriptor.Value<typeof Nullable>>().type.toBe<number | null>()
    const Optional = Descriptor.ConstructedComponent(z.number().optional())("Data/Optional")
    expect<Descriptor.Descriptor.Value<typeof Optional>>().type.toBe<number | undefined>()
    const Nullish = Descriptor.ConstructedComponent(z.number().nullish())("Data/Nullish")
    expect<Descriptor.Descriptor.Value<typeof Nullish>>().type.toBe<number | null | undefined>()
    const OrUndefined = Descriptor.ConstructedComponent(z.union([z.number(), z.undefined()]))("Data/OrUndefined")
    expect<Descriptor.Descriptor.Value<typeof OrUndefined>>().type.toBe<number | undefined>()
    const OrBoolean = Descriptor.ConstructedComponent(z.union([z.number(), z.boolean()]))("Data/OrBoolean")
    expect<Descriptor.Descriptor.Value<typeof OrBoolean>>().type.toBe<number | boolean>()
    const OrTrue = Descriptor.ConstructedComponent(z.union([z.number(), z.literal(true)]))("Data/OrTrue")
    expect<Descriptor.Descriptor.Value<typeof OrTrue>>().type.toBe<number | true>()
    const OrFalse = Descriptor.ConstructedComponent(z.union([z.number(), z.literal(false)]))("Data/OrFalse")
    expect<Descriptor.Descriptor.Value<typeof OrFalse>>().type.toBe<number | false>()
    const Literals = Descriptor.ConstructedComponent(z.union([z.literal(1), z.literal(2), z.null()]))("Data/LiteralsOrNull")
    expect<Descriptor.Descriptor.Value<typeof Literals>>().type.toBe<1 | 2 | null>()
    const Custom = Descriptor.ConstructedComponent(z.custom<number | null>(() => true))("Data/CustomNullable")
    expect<Descriptor.Descriptor.Value<typeof Custom>>().type.toBe<number | null>()
    const Every = Descriptor.ConstructedComponent(z.union([z.number(), z.boolean(), z.null(), z.undefined()]))("Data/EveryOther")
    expect<Descriptor.Descriptor.Value<typeof Every>>().type.toBe<number | boolean | null | undefined>()
    // The same shapes as fields.
    const Fields = Descriptor.ConstructedComponent({
      nullable: z.number().nullable(),
      optional: z.number().optional(),
      nullish: z.number().nullish(),
      orUndefined: z.union([z.number(), z.undefined()]),
      orBoolean: z.union([z.number(), z.boolean()]),
      orTrue: z.union([z.number(), z.literal(true)]),
      orFalse: z.union([z.number(), z.literal(false)]),
      literals: z.union([z.literal(1), z.literal(2), z.null()]),
      custom: z.custom<number | null>(() => true),
      every: z.union([z.number(), z.boolean(), z.null(), z.undefined()])
    })("Data/NullableFields")
    expect<Descriptor.Descriptor.Value<typeof Fields>>().type.toBe<{
      readonly nullable: number | null
      readonly optional: number | undefined
      readonly nullish: number | null | undefined
      readonly orUndefined: number | undefined
      readonly orBoolean: number | boolean
      readonly orTrue: number | true
      readonly orFalse: number | false
      readonly literals: 1 | 2 | null
      readonly custom: number | null
      readonly every: number | boolean | null | undefined
    }>()
    // What the lint rule `ritmo/no-infinity-in-simulation-data` tells a game to write: a field typed number | null.
    const Dash = Descriptor.ConstructedComponent({ remaining: z.number(), since: z.number().nullable() })("Data/Dash")
    expect<Descriptor.Descriptor.Value<typeof Dash>>().type.toBe<{ readonly remaining: number; readonly since: number | null }>()
  })

  it("keeps number schemas, schemas of other types, and one object schema that holds a number or something else", () => {
    const Numbers = Descriptor.ConstructedComponent({ x: z.number(), kind: z.union([z.literal(1), z.literal(2)]), level: z.int().min(0) })("Data/SavedNumbers")
    expect<Descriptor.Descriptor.Value<typeof Numbers>>().type.toBe<{ readonly x: number; readonly kind: 1 | 2; readonly level: number }>()
    const Loose = Descriptor.ConstructedComponent({
      name: z.string().optional(),
      flag: z.boolean().nullable(),
      tags: z.array(z.string()),
      size: z.object({ width: z.number().optional() })
    })("Data/SavedLoose")
    expect<Descriptor.Descriptor.Value<typeof Loose>>().type.toBe<{
      readonly name: string | undefined
      readonly flag: boolean | null
      readonly tags: Array<string>
      readonly size: { width?: number | undefined }
    }>()
    // An object type that a number would also fit is not a number: an empty object (typed {} by Valibot and Effect), and one with only optional fields.
    expect(Descriptor.ConstructedComponent(z.object({}))("Data/Empty").name).type.toBe<"Data/Empty">()
    expect(Descriptor.ConstructedComponent(emptyObject)("Data/EmptyObject").name).type.toBe<"Data/EmptyObject">()
    expect(Descriptor.ConstructedComponent({ marker: emptyObject })("Data/EmptyObjectField").name).type.toBe<"Data/EmptyObjectField">()
    expect(Descriptor.ConstructedComponent(z.object({ vx: z.number().optional() }))("Data/AllOptional").name).type.toBe<"Data/AllOptional">()
    expect(Descriptor.ConstructedComponent({ at: z.object({ vx: z.number().optional() }) })("Data/AllOptionalField").name).type.toBe<"Data/AllOptionalField">()
    // The fix the messages name for a number or something else: one object schema.
    const IdOrName = Descriptor.ConstructedComponent(z.object({ value: z.union([z.int(), z.string().min(2)]) }))("Data/IdOrNameObject")
    expect<Descriptor.Descriptor.Value<typeof IdOrName>>().type.toBe<{ value: string | number }>()
    const Kind = Descriptor.ConstructedComponent(z.object({ kind: z.union([z.literal(1), z.literal(2), z.literal("none")]), at: z.number() }))("Data/KindObject")
    expect<Descriptor.Descriptor.Value<typeof Kind>>().type.toBe<{ kind: 1 | 2 | "none"; at: number }>()
    // A resource and a state's data are not columns: they keep every schema.
    expect(Descriptor.ConstructedResource(z.union([z.int(), z.string().min(2)]))("Data/MixedResource").name).type.toBe<"Data/MixedResource">()
    expect(Descriptor.EntityState("Data/Hit", { idle: {}, hit: z.object({ by: z.union([z.int(), z.string().min(2)]) }) }).name).type.toBe<"Data/Hit">()
  })

  it("names the fix for a first argument that is neither 0 nor field defaults", () => {
    // @ts-expect-error the name goes in the second call: Descriptor.TransientComponent(0)(name), Descriptor.TransientComponent({ x: 0, y: 0 })(name), or Descriptor.TransientComponent<Value>()(name)
    Descriptor.TransientComponent("Data/NameFirst")
    // @ts-expect-error pass 0 for a numeric column, an object of field defaults for a struct, or a type argument and no value: Descriptor.TransientComponent<Value>()(name)
    Descriptor.TransientComponent(true)("Data/Boolean")
    // @ts-expect-error pass 0 for a numeric column, an object of field defaults for a struct, or a type argument and no value
    Descriptor.TransientComponent([0, 0])("Data/Tuple")
    expect(Descriptor.TransientComponent).type.toBeCallableWith(0)
    expect(Descriptor.TransientComponent).type.toBeCallableWith({ x: 0 })
    expect(Descriptor.TransientComponent<string>()("Data/Text").name).type.toBe<"Data/Text">()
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

  it("rejects a write slot on a Tag, naming the fix, and keeps reading and requiring one", () => {
    const Marker = Descriptor.Tag("Data/Marker")
    const Host = Descriptor.TransientComponent<object>()("Data/Host")
    const Anything = Descriptor.TransientComponent<{}>()("Data/Anything")
    const Bag = Descriptor.TransientComponent<Readonly<Record<string, number>>>()("Data/Bag")
    const Empty = Descriptor.ConstructedComponent(z.object({}))("Data/Empty")
    const Tagged = Schema.bind(Schema.fragment({ components: { Marker, Health, Host, Anything, Bag, Empty } }), Schema.defineRoot("DataTagged"))

    // A tag has no data: every runtime shares one column of `{}` for all tags.
    // @ts-expect-error Data/Marker is a tag, with no data to write: select it with Game.Query.read(Data/Marker), or list it in `with` to only require it
    Tagged.Query.write(Marker)
    // @ts-expect-error Data/Marker is a tag, with no data to write
    Tagged.Query({ selection: { marker: Tagged.Query.write(Marker) } })

    expect(Tagged.Query.read(Marker)).type.toBe<import("@typeonce/ritmo/Query").ReadAccess<typeof Marker>>()
    expect(Tagged.Query({ selection: { health: Tagged.Query.write(Health) }, with: [Marker] })).type.not.toRaiseError()
    expect(Tagged.Query({ selection: { marker: Tagged.Query.optional(Marker) } })).type.not.toRaiseError()
    // Components with data stay writable, whatever their value: a host object, any value at all, a record, an empty object schema.
    const Marked = Tagged.Query({
      selection: {
        marker: Tagged.Query.read(Marker),
        health: Tagged.Query.write(Health),
        host: Tagged.Query.write(Host),
        anything: Tagged.Query.write(Anything),
        bag: Tagged.Query.write(Bag),
        empty: Tagged.Query.write(Empty)
      }
    })
    Tagged.System("Data/Tagged", { queries: { marked: Marked } }, ({ queries }) => {
      for (const { count, marker, host, anything, bag } of queries.marked.each()) {
        expect(marker).type.toBe<ReadonlyColumn<{}>>()
        for (let i = 0; i < count; i++) {
          // @ts-expect-error Index signature in type 'ReadonlyColumn<{}>' only permits reading
          marker[i] = {}
          host[i] = {}
          anything[i] = "text"
          bag[i] = { a: 1 }
        }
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
          // @ts-expect-error this entity is not proven to match this query: pass entities[i] of this query's each(), or resolve the entity with queries.x.get(id) and pass the match that returns
          queries.movers.setRaw(healthEntity, "position", { x: 1, y: 2 })
          // A plain id is not proven either.
          const id: number = healthEntity
          // @ts-expect-error this entity is not proven to match this query
          queries.movers.setRaw(id, "position", { x: 1, y: 2 })
          // The fix the message names.
          const resolved = queries.movers.get(healthEntity)
          if (resolved.ok) queries.movers.setRaw(resolved.value, "position", { x: 1, y: 2 })
        }
      }
    })
    // setRaw writes by id, so it takes any entity proven to hold what this query selects: one of a wider query too.
    const Scores = Game.Query({ selection: { score: Game.Query.write(Score) } })
    Game.System("Data/SetRawWider", { queries: { movers: Movers, scores: Scores } }, ({ queries }) => {
      for (const { count, entities } of queries.movers.each()) {
        for (let i = 0; i < count; i++) {
          expect(queries.scores.setRaw(entities[i]!, "score", 1)).type.toBe<Result.Result<void, Descriptor.SchemaIssues>>()
        }
      }
      const mover = queries.movers.single()
      if (mover.ok) queries.scores.setRaw(mover.value, "score", 1)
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
          // @ts-expect-error pass a match this query handed out (get(id), single(), singleOptional(), children(...), descendants(...)): inside each(), read and write the batch's columns by index instead
          queries.movers.read(entity, "position")
          // @ts-expect-error pass a match this query handed out (get(id), single(), singleOptional(), children(...), descendants(...)): inside each(), read and write the batch's columns by index instead
          queries.movers.write(entity, "box", { x: 1, y: 2 })
          // @ts-expect-error pass a match this query handed out (get(id), single(), singleOptional(), children(...), descendants(...)): inside each(), read and write the batch's columns by index instead
          queries.movers.update(entity, "box", (b) => b)
          // @ts-expect-error pass a match this query handed out (get(id), single(), singleOptional(), children(...), descendants(...)): inside each(), read and write the batch's columns by index instead
          queries.movers.transition(entity, "phase", { from: "idle", to: "moving", data: { speed: 5 } })
          // @ts-expect-error pass a match this query handed out (get(id), single(), singleOptional(), children(...), descendants(...)): inside each(), read and write the batch's columns by index instead
          queries.movers.updateRaw(entity, "position", (p) => ({ x: p.x, y: p.y }))
        }
      }
      // Passing a QueryMatch from query A to query B's read/write/update does not compile.
      const healthMatch = queries.healths.single()
      if (healthMatch.ok) {
        // @ts-expect-error this match came from another query: resolve the entity through this query first, with queries.x.get(match), and pass the match that returns
        queries.movers.read(healthMatch.value, "position")
        // @ts-expect-error this match came from another query: resolve the entity through this query first, with queries.x.get(match), and pass the match that returns
        queries.movers.write(healthMatch.value, "box", { x: 1, y: 2 })
        // @ts-expect-error this match came from another query: resolve the entity through this query first, with queries.x.get(match), and pass the match that returns
        queries.movers.update(healthMatch.value, "box", (b) => b)
      }
    })
    // Even two queries proving the exact same component reject each other's QueryMatch via queryMatchBrand.
    const ReadPosA = Game.Query({ selection: { pos: Game.Query.read(Position) } })
    const ReadPosB = Game.Query({ selection: { position: Game.Query.read(Position) } })
    Game.System("Data/CrossQueryBrand", { queries: { a: ReadPosA, b: ReadPosB } }, ({ queries }) => {
      const a = queries.a.single()
      if (a.ok) {
        // @ts-expect-error this match came from another query: resolve the entity through this query first, with queries.x.get(match), and pass the match that returns
        queries.b.read(a.value, "position")
      }
    })
  })

  it("accepts a match only in the query that handed it out, wider and narrower queries included", () => {
    const ChildOf = Descriptor.Hierarchy("Data/ChildOf", "Data/Children")
    const Tree = Schema.bind(Schema.fragment({
      components: { Velocity, Position, Phase },
      relations: { ChildOf: ChildOf.relation }
    }), Schema.defineRoot("DataTree"))
    const Wide = Tree.Query({ selection: { position: Tree.Query.write(Position), velocity: Tree.Query.read(Velocity), phase: Tree.Query.write(Phase) } })
    const Narrow = Tree.Query({ selection: { position: Tree.Query.write(Position) } })
    const Same = Tree.Query({ selection: { position: Tree.Query.write(Position) } })
    // A helper a game writes names the query whose matches it takes.
    const nudge = (match: QueryMatch<typeof Tree.schema, typeof Narrow>): void => void match

    Tree.System("Data/MatchSources", {
      queries: { wide: Wide, narrow: Narrow },
      commands: Tree.System.commands(Tree.System.despawns(Position), Tree.System.removes(Velocity))
    }, ({ queries, commands, lookup }) => {
      const single = queries.wide.single()
      if (!single.ok) return
      // Every source of a match: single, singleOptional, get, children, descendants.
      queries.wide.write(single.value, "position", { x: 1, y: 2 })
      const optional = queries.wide.singleOptional()
      if (optional.ok && optional.value !== undefined) queries.wide.update(optional.value, "position", (p) => ({ x: p.x + 1, y: p.y }))
      const children = queries.narrow.children(single.value, ChildOf.relation)
      if (children.ok) for (const child of children.value) queries.narrow.write(child, "position", { x: 0, y: 0 })
      const descendants = queries.narrow.descendants(single.value, ChildOf.relation)
      if (descendants.ok) for (const child of descendants.value) queries.narrow.updateRaw(child, "position", (p) => p)
      // The fix the message names: resolve the wide query's match through the narrow query.
      const resolved = queries.narrow.get(single.value)
      if (resolved.ok) {
        expect(queries.narrow.read(resolved.value, "position")).type.toBe<{ readonly x: number; readonly y: number }>()
        expect(nudge).type.toBeCallableWith(resolved.value)
      }
      // A match is still an entity: commands, lookup, and handles take it.
      commands.remove(single.value, Velocity)
      commands.despawn(single.value)
      lookup.related(single.value, ChildOf.relation)
      Tree.Entity.handle(single.value)
      // One of two matches of one query.
      const other = queries.wide.single()
      if (other.ok) queries.wide.read(single.value === other.value ? single.value : other.value, "velocity")
    })

    Tree.System("Data/MatchOfAnotherQuery", { queries: { wide: Wide, narrow: Narrow, same: Same } }, ({ queries }) => {
      const wide = queries.wide.single()
      const narrow = queries.narrow.single()
      if (!wide.ok || !narrow.ok) return
      // The wide query proves everything the narrow one selects, and its match still fails at runtime in the narrow one.
      // @ts-expect-error this match came from another query: resolve the entity through this query first, with queries.x.get(match), and pass the match that returns
      queries.narrow.read(wide.value, "position")
      // @ts-expect-error this match came from another query: resolve the entity through this query first, with queries.x.get(match)
      queries.narrow.write(wide.value, "position", { x: 9, y: 9 })
      // @ts-expect-error this match came from another query: resolve the entity through this query first, with queries.x.get(match)
      queries.narrow.update(wide.value, "position", (p) => p)
      // @ts-expect-error this match came from another query: resolve the entity through this query first, with queries.x.get(match)
      queries.narrow.updateRaw(wide.value, "position", (p) => p)
      // @ts-expect-error this match came from another query: resolve the entity through this query first, with queries.x.get(match)
      queries.wide.read(narrow.value, "position")
      // @ts-expect-error this match came from another query: resolve the entity through this query first, with queries.x.get(match)
      queries.wide.transition(narrow.value, "phase", { from: "idle", to: "moving", data: { speed: 5 } })
      // @ts-expect-error this match came from another query: resolve the entity through this query first, with queries.x.get(match)
      queries.wide.update(narrow.value, "phase", { state: "moving", data: (m: { readonly speed: number }) => m })
      expect(nudge).type.not.toBeCallableWith(wide.value)
      expect(nudge).type.toBeCallableWith(narrow.value)
      // Not caught: two queries with the same spec are one type, so the compiler cannot tell their matches
      // apart. The runtime does, and throws when the match is used.
      queries.same.read(narrow.value, "position")
    })

    Tree.System("Data/MatchMaybeAbsent", { queries: { narrow: Narrow } }, ({ queries }) => {
      const optional = queries.narrow.singleOptional()
      if (!optional.ok) return
      // @ts-expect-error this match can be undefined: singleOptional() holds undefined when no entity matches, so check `value !== undefined` before using it
      queries.narrow.read(optional.value, "position")
      // @ts-expect-error this match can be undefined: singleOptional() holds undefined when no entity matches
      queries.narrow.write(optional.value, "position", { x: 0, y: 0 })
      if (optional.value !== undefined) queries.narrow.read(optional.value, "position")
      const id: number = 1
      // @ts-expect-error pass a match this query handed out (get(id), single(), singleOptional(), children(...), descendants(...))
      queries.narrow.read(id, "position")
    })
  })

  it("gives columns no length and no iteration: count is the only length", () => {
    Game.System("Data/NoLength", { queries: { movers: Movers, healths: Healths } }, ({ queries }) => {
      for (const { count, entities, position, velocity, box, phase } of queries.movers.each()) {
        // A column is the chunk's storage, longer than the batch: its length would count dead rows.
        expect(entities).type.not.toHaveProperty("length")
        expect(position.x).type.not.toHaveProperty("length")
        expect(velocity.x).type.not.toHaveProperty("length")
        expect(box).type.not.toHaveProperty("length")
        expect(phase).type.not.toHaveProperty("length")
        // @ts-expect-error Property 'length' does not exist on type 'ReadonlyColumn<
        entities.length
        // @ts-expect-error Property 'length' does not exist on type 'WritableColumn<number>'
        position.x.length
        // @ts-expect-error Property 'length' does not exist on type 'ReadonlyColumn<number>'
        velocity.x.length
        // @ts-expect-error Property 'length' does not exist on type 'EntityStateBatchSlot<
        phase.length
        // @ts-expect-error Property 'length' is missing in type 'ReadonlyColumn<
        Array.from(entities)
        // @ts-expect-error Property 'length' is missing in type 'ReadonlyColumn<number>'
        Array.from(velocity.x)
        // @ts-expect-error must have a '[Symbol.iterator]()' method that returns an iterator
        for (const id of entities) void id
        // @ts-expect-error must have a '[Symbol.iterator]()' method that returns an iterator
        void [...position.x]
        // Copying out: a loop to count, or rows().
        const ids: Array<number> = []
        for (let i = 0; i < count; i++) ids.push(entities[i]!)
        expect(queries.movers.rows()[0]!.id).type.toBe<EntityId<typeof Game.schema, typeof Root>>()
      }
      for (const { health } of queries.healths.each()) {
        expect(health).type.not.toHaveProperty("length")
      }
    })
  })

  // Helpers a game writes and unit-tests: one that only reads, two that write.
  const total = (column: ReadonlyColumn<number>, count: number): number => {
    let sum = 0
    for (let i = 0; i < count; i++) sum += column[i]!
    return sum
  }
  const damp = (column: WritableColumn<number>, count: number): void => {
    for (let i = 0; i < count; i++) column[i] = column[i]! * 0.5
  }
  const integrate = (
    position: StructWriteColumns<{ x: number; y: number }>,
    velocity: StructReadColumns<{ x: number; y: number }>,
    count: number
  ): void => {
    const { x: px, y: py } = position
    const { x: vx, y: vy } = velocity
    for (let i = 0; i < count; i++) {
      px[i]! += vx[i]!
      py[i]! += vy[i]!
    }
  }

  it("keeps the canonical loop, column aliases, and helpers over columns", () => {
    Game.System("Data/Canonical", { queries: { movers: Movers, healths: Healths } }, ({ queries }) => {
      for (const { count, position, velocity, box } of queries.movers.each()) {
        const { x: px, y: py } = position
        const vx = velocity.x
        expect(px).type.toBe<WritableColumn<number>>()
        expect(vx).type.toBe<ReadonlyColumn<number>>()
        for (let i = 0; i < count; i++) {
          px[i]! += vx[i]!
          py[i] = py[i]! + velocity.y[i]!
          position.x[i]! += 1
          box[i] = { x: box[i]!.x + 1, y: 0 }
        }
        // A helper that only reads takes read columns and write columns.
        expect(total).type.toBeCallableWith(vx, count)
        expect(total).type.toBeCallableWith(px, count)
        // A helper that writes takes write columns.
        expect(damp).type.toBeCallableWith(px, count)
        expect(integrate).type.toBeCallableWith(position, velocity, count)
        expect(integrate).type.toBeCallableWith(position, position, count)
        // A write column goes where a read column is expected.
        const readX: ReadonlyColumn<number> = position.x
        const readPosition: StructReadColumns<{ x: number; y: number }> = position
        void [readX, readPosition]
      }
      for (const { count, health } of queries.healths.each()) {
        expect(total).type.toBeCallableWith(health, count)
      }
    })
  })

  it("rejects a read-only column where a writable column is expected, naming the fix", () => {
    Game.System("Data/ReadIsNotWrite", { queries: { movers: Movers, healths: Healths } }, ({ queries }) => {
      for (const { count, entities, velocity, phase, freePhase } of queries.movers.each()) {
        // The write would land with no change tracking and no rollback.
        // @ts-expect-error this column is read-only: write a component through the column of a Game.Query.write(...) slot, and move an entity state with transition(...) or setRaw(...)
        const alias: WritableColumn<number> = velocity.x
        // @ts-expect-error this column is read-only: write a component through the column of a Game.Query.write(...) slot
        damp(velocity.x, count)
        // @ts-expect-error this column is read-only: write a component through the column of a Game.Query.write(...) slot
        integrate(velocity, velocity, count)
        // @ts-expect-error this column is read-only: write a component through the column of a Game.Query.write(...) slot
        const ids: WritableColumn<number> = entities
        // An entity state slot is written through its methods, which check the transition graph.
        // @ts-expect-error move an entity state with transition(...) or setRaw(...)
        const states: WritableColumn<{ readonly _tag: "idle" } | { readonly _tag: "moving"; readonly speed: number }> = phase
        // @ts-expect-error move an entity state with transition(...) or setRaw(...)
        const free: WritableColumn<{ readonly _tag: "a" } | { readonly _tag: "b"; readonly n: number }> = freePhase
        void [alias, ids, states, free]
        expect(damp).type.not.toBeCallableWith(velocity.x, count)
        // @ts-expect-error Index signature in type 'EntityStateBatchSlot<
        phase[0] = { _tag: "idle" }
      }
      for (const { count, health, position } of queries.healths.each()) {
        // @ts-expect-error this column is read-only: write a component through the column of a Game.Query.write(...) slot
        damp(health, count)
        // @ts-expect-error this column is read-only: write a component through the column of a Game.Query.write(...) slot
        integrate(position, position, count)
      }
      // Not caught: TypeScript ignores `readonly` when it compares index signatures, so a mutable index type
      // written by hand takes a read column. Type a helper's columns with WritableColumn, which carries the mark.
      for (const { velocity } of queries.movers.each()) {
        const loose: { [index: number]: number } = velocity.x
        void loose
      }
    })
  })

  it("takes plain arrays and typed arrays as columns, for a unit test of a helper", () => {
    expect(total).type.toBeCallableWith([1, 2, 3], 3)
    expect(total).type.toBeCallableWith(new Float64Array(3), 3)
    expect(damp).type.toBeCallableWith([1, 2, 3], 3)
    expect(damp).type.toBeCallableWith(new Float64Array(3), 3)
    expect(integrate).type.toBeCallableWith({ x: [0], y: [0] }, { x: [1], y: [1] }, 1)
    expect(integrate).type.toBeCallableWith({ x: new Float64Array(1), y: new Float64Array(1) }, { x: [1], y: [1] }, 1)
  })

  it("exposes EntityStateBatchSlot methods with transition graph enforcement", () => {
    Game.System("Data/EntityStateBatch", { queries: { movers: Movers } }, ({ queries }) => {
      for (const { count, phase, freePhase } of queries.movers.each()) {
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

    // A column, alone or inside plain data, is live: the host could read dead rows from it, or write the world.
    const spec = { queries: { h: ReadHealths } }
    // @ts-expect-error return plain data (such as entity ids or queries.x.rows()) from Game.Inspector, never live query batches, matches, or cells
    WithCounter.Inspector("Data/BadFieldColumn", spec, ({ queries }) => queries.h.each()[0]!.position.x)
    // @ts-expect-error return plain data (such as entity ids or queries.x.rows()) from Game.Inspector
    WithCounter.Inspector("Data/BadStructColumns", spec, ({ queries }) => queries.h.each()[0]!.position)
    // @ts-expect-error return plain data (such as entity ids or queries.x.rows()) from Game.Inspector
    WithCounter.Inspector("Data/BadEntities", spec, ({ queries }) => queries.h.each()[0]!.entities)
    // @ts-expect-error return plain data (such as entity ids or queries.x.rows()) from Game.Inspector
    WithCounter.Inspector("Data/BadScalarColumn", spec, ({ queries }) => queries.h.each()[0]?.health)
    // @ts-expect-error return plain data (such as entity ids or queries.x.rows()) from Game.Inspector
    WithCounter.Inspector("Data/BadMapped", spec, ({ queries }) => queries.h.each().map((batch) => ({ xs: batch.position.x })))
    // @ts-expect-error return plain data (such as entity ids or queries.x.rows()) from Game.Inspector
    WithCounter.Inspector("Data/BadMappedEntities", spec, ({ queries }) => queries.h.each().map((batch) => ({ count: batch.count, ids: batch.entities })))
    // @ts-expect-error return plain data (such as entity ids or queries.x.rows()) from Game.Inspector
    WithCounter.Inspector("Data/BadRecordOfColumns", spec, ({ queries }): Record<string, ReadonlyColumn<number> | undefined> => ({ xs: queries.h.each()[0]?.position.x }))
    expect<CheckedInspectorReturn<ReadonlyColumn<number>>>().type.toHaveProperty("__fixInspector__")
    expect<CheckedInspectorReturn<WritableColumn<number>>>().type.toHaveProperty("__fixInspector__")
    expect<CheckedInspectorReturn<StructReadColumns<{ x: number }>>>().type.toHaveProperty("__fixInspector__")
    expect<CheckedInspectorReturn<ReadonlyArray<{ readonly xs: ReadonlyColumn<number> }>>>().type.toHaveProperty("__fixInspector__")

    // Plain data stays plain, whatever its shape: arrays, typed arrays, records, maps, and data shaped like a batch.
    expect(WithCounter.Inspector("Data/OkNumbers", spec, ({ queries }) => {
      const xs: Array<number> = []
      for (const { count, position } of queries.h.each()) for (let i = 0; i < count; i++) xs.push(position.x[i]!)
      return xs
    })).type.not.toRaiseError()
    expect(WithCounter.Inspector("Data/OkTyped", spec, ({ queries }) => new Float64Array(queries.h.count()))).type.not.toRaiseError()
    expect(WithCounter.Inspector("Data/OkInts", spec, () => ({ ids: new Int32Array(4), grid: new Uint8Array(16) }))).type.not.toRaiseError()
    expect(WithCounter.Inspector("Data/OkNested", spec, () => [[1, 2], [3, 4]])).type.not.toRaiseError()
    expect(WithCounter.Inspector("Data/OkTuple", spec, () => [1, "a"] as const)).type.not.toRaiseError()
    expect(WithCounter.Inspector("Data/OkStrings", spec, (): ReadonlyArray<string> => ["a"])).type.not.toRaiseError()
    expect(WithCounter.Inspector("Data/OkIndexed", spec, (): Record<number, string> => ({ 1: "a" }))).type.not.toRaiseError()
    expect(WithCounter.Inspector("Data/OkRecord", spec, (): Record<string, "Up" | "Down"> => ({ a: "Up" }))).type.not.toRaiseError()
    expect(WithCounter.Inspector("Data/OkFromEntries", spec, () => Object.fromEntries([["a", 1]]))).type.not.toRaiseError()
    expect(WithCounter.Inspector("Data/OkRecordOfArrays", spec, (): { readonly [name: string]: ReadonlyArray<number> } => ({ a: [1] }))).type.not.toRaiseError()
    expect(WithCounter.Inspector("Data/OkMap", spec, () => new Map<number, ReadonlyArray<number>>())).type.not.toRaiseError()
    expect(WithCounter.Inspector("Data/OkBatchShaped", spec, ({ queries }) => {
      const entities: Array<number> = []
      for (const batch of queries.h.each()) for (let i = 0; i < batch.count; i++) entities.push(batch.entities[i]!)
      return { count: entities.length, entities }
    })).type.not.toRaiseError()
    expect(WithCounter.Inspector("Data/OkValue", spec, ({ queries }) => queries.h.each()[0]?.health[0])).type.not.toRaiseError()
    expect<CheckedInspectorReturn<ReadonlyArray<number>>>().type.toBe<unknown>()
    expect<CheckedInspectorReturn<Float64Array>>().type.toBe<unknown>()
    expect<CheckedInspectorReturn<Record<string, number>>>().type.toBe<unknown>()
    expect<CheckedInspectorReturn<{ readonly count: number; readonly entities: ReadonlyArray<number> }>>().type.toBe<unknown>()

    type StateBatchSlot = EntityStateBatchSlot<{ readonly a: {} }, { readonly a: readonly [] }>
    expect<CheckedInspectorReturn<StateBatchSlot>>().type.toHaveProperty("__fixInspector__")
    expect<CheckedInspectorReturn<QueryBatch<typeof WithCounter.schema, typeof ReadHealths>>>().type.toHaveProperty("__fixInspector__")
    expect<CheckedInspectorReturn<QueryMatch<typeof WithCounter.schema, typeof ReadHealths>>>().type.toBe<unknown>()
    expect<CheckedInspectorReturn<ReadCell<number>>>().type.toHaveProperty("__fixInspector__")
    expect<CheckedInspectorReturn<number>>().type.toBe<unknown>()
  })
})
