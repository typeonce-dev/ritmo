import { Clock, Descriptor, Entity, Result, Schema } from "@typeonce/ritmo"
import * as Codecs from "../test/codecs.ts"
import type { Handle } from "@typeonce/ritmo/Entity"
import { type } from "arktype"
import { Schema as S } from "effect"
import { describe, expect, it } from "tstyche"
import * as v from "valibot"
import { z } from "zod"
import { effectCodec, zodCodec } from "../test/libraries.ts"

describe("Result", () => {
  it("keeps value and error types through narrowing, match, and all", () => {
    const parsed = Result.success(1) as Result.Result<number, "NaN">
    if (parsed.ok) expect(parsed.value).type.toBe<number>()
    else expect(parsed.error).type.toBe<"NaN">()
    expect(Result.match(parsed, { onSuccess: (value) => value > 0, onFailure: (error) => error })).type.toBe<boolean | "NaN">()

    const name = Result.success("a") as Result.Result<string, "Empty">
    expect(Result.all([parsed, name])).type.toBe<Result.Result<readonly [number, string], "NaN" | "Empty">>()
    expect(Result.all({ parsed, name })).type.toBe<Result.Result<{ readonly parsed: number; readonly name: string }, "NaN" | "Empty">>()
  })
})

describe("Codecs", () => {
  const Root = Schema.defineRoot("Values")
  const Health = Descriptor.TransientComponent(0)("Values/Health")

  it("infers the decoded type of each test codec", () => {
    expect(Codecs.literal("idle", "run")).type.toBe<Codecs.TestCodec<"idle" | "run">>()
    expect(Codecs.nullable(Codecs.number)).type.toBe<Codecs.TestCodec<number | null>>()
    expect(Codecs.array(Codecs.string)).type.toBe<Codecs.TestCodec<ReadonlyArray<string>>>()
    expect(Codecs.struct({ level: Codecs.integer, tags: Codecs.array(Codecs.string) })).type.toBe<
      Codecs.TestCodec<{ readonly level: number; readonly tags: ReadonlyArray<string> }>
    >()
    expect(Codecs.handle(Root, Health)).type.toBe<Codecs.TestCodec<Handle<typeof Root, typeof Health>>>()
  })

  it("makes constructed descriptors whose values follow the schema and raw input its saved form", () => {
    const Stats = Descriptor.ConstructedComponent(Codecs.struct({ level: Codecs.integer }))("Values/Stats")
    expect<Descriptor.Descriptor.Value<typeof Stats>>().type.toBe<{ readonly level: number }>()
    expect<Descriptor.Descriptor.Raw<typeof Stats>>().type.toBe<{ readonly level: number }>()
    expect<Descriptor.Descriptor.ConstructionError<typeof Stats>>().type.toBe<Descriptor.SchemaIssues>()

    const Inventory = Descriptor.ConstructedResource(Codecs.map(Codecs.integer))("Values/Inventory")
    expect<Descriptor.Descriptor.Value<typeof Inventory>>().type.toBe<ReadonlyMap<string, number>>()
    expect<Descriptor.Descriptor.Raw<typeof Inventory>>().type.toBe<ReadonlyArray<readonly [string, number]>>()
  })

  it("rejects schemas Ritmo cannot save with", () => {
    const parsed = {} as Descriptor.StandardSchema<string, number>
    // @ts-expect-error give it a ~encode schema back to the saved form
    Descriptor.ConstructedComponent(parsed)
    const backwards = { ...parsed, "~encode": {} as Descriptor.StandardSchema<number, boolean> }
    // @ts-expect-error its ~encode does not return the saved form the schema decodes
    Descriptor.ConstructedComponent(backwards)
    const dated = {} as Descriptor.StandardSchema<Date, Date>
    // @ts-expect-error the saved form of this schema is not plain data
    Descriptor.ConstructedResource(dated)
    const constructor = { result: (raw: unknown) => Result.success(raw) }
    // @ts-expect-error Property '"~standard"' is missing
    Descriptor.ConstructedComponent(constructor)
    const roundTrip = { ...parsed, "~encode": {} as Descriptor.StandardSchema<number, string> }
    expect(Descriptor.ConstructedComponent(roundTrip)("Values/Parsed")).type.toBe<
      Descriptor.ConstructedDescriptor<"component", "Values/Parsed", number, string, Descriptor.SchemaIssues>
    >()
  })

  it("rejects test codecs that cannot be built", () => {
    // @ts-expect-error Expected at least 1 arguments, but got 0
    Codecs.literal()
    // @ts-expect-error Type 'number' is not assignable to type 'TestCodec<any>'
    Codecs.struct({ level: 1 })
  })
})

describe("Descriptor values", () => {
  it("infers the descriptor of a typed value, numeric sample, and struct", () => {
    const Health = Descriptor.TransientComponent(0)("Values/TypedHealth")
    expect(Health).type.toBe<Descriptor.TransientDescriptor<"component", "Values/TypedHealth", number>>()
    // @ts-expect-error pass 0 for a numeric transient component
    Descriptor.TransientComponent<number>()("Values/BadNumeric")
    const Velocity = Descriptor.TransientComponent({ x: 0, y: 0 })("Values/Velocity")
    expect(Velocity).type.toBe<Descriptor.StructDescriptor & Descriptor.TransientDescriptor<"component", "Values/Velocity", { readonly x: number; readonly y: number }>>()
    expect(Descriptor.TransientResource<unknown>()("Values/Blob")).type.toBe<Descriptor.TransientDescriptor<"resource", "Values/Blob", unknown>>()
  })

  it("rejects any and never as a value", () => {
    // @ts-expect-error a component value cannot be `any`
    Descriptor.TransientComponent<any>()("Values/Anything")
    // @ts-expect-error a component value cannot be `never`
    Descriptor.TransientComponent<never>()("Values/Gone")
    // @ts-expect-error a component value cannot be `any`
    Descriptor.TransientComponent<any>()("Values/AnyTrail")
    // @ts-expect-error a resource value cannot be `any`
    Descriptor.TransientResource<any>()("Values/AnyScore")
    // @ts-expect-error a resource value cannot be `never`
    Descriptor.TransientResource<never>()("Values/NoTime")
    // @ts-expect-error an event value cannot be `any`
    Descriptor.Event<any>()("Values/AnyHit")
    // @ts-expect-error a service value cannot be `any`
    Descriptor.Service<any>()("Values/AnyLogger")
  })
})

describe("schema libraries", () => {
  it("takes Zod, Valibot, and ArkType schemas as they are, and Effect's through the playbook's codec", () => {
    expect(Descriptor.ConstructedComponent(z.object({ x: z.number() }))("Values/Zod")).type.toBe<
      Descriptor.ConstructedDescriptor<"component", "Values/Zod", { x: number }, { x: number }, Descriptor.SchemaIssues>
    >()
    expect(Descriptor.ConstructedComponent(v.object({ x: v.number() }))("Values/Valibot")).type.toBe<
      Descriptor.ConstructedDescriptor<"component", "Values/Valibot", { x: number }, { x: number }, Descriptor.SchemaIssues>
    >()
    expect(Descriptor.ConstructedComponent(type({ x: "number" }))("Values/ArkType")).type.toBe<
      Descriptor.ConstructedDescriptor<"component", "Values/ArkType", { x: number }, { x: number }, Descriptor.SchemaIssues>
    >()
    const Effect = Descriptor.ConstructedComponent(effectCodec(S.Struct({ x: S.Finite })))("Values/Effect")
    expect<Descriptor.Descriptor.Value<typeof Effect>>().type.toBe<{ readonly x: number }>()
  })

  it("takes an ArkType type, which is a function, as a single value and as a state's data", () => {
    expect(Descriptor.ConstructedComponent(type("number"))("Values/ArkNumber")).type.toBe<
      Descriptor.ConstructedDescriptor<"component", "Values/ArkNumber", number, number, Descriptor.SchemaIssues>
    >()
    const Door = Descriptor.EntityState("Values/ArkDoor", { open: {}, locked: type({ key: "number" }) })
    expect<Descriptor.Descriptor.Value<typeof Door>>().type.toBe<{ readonly _tag: "open" } | { readonly _tag: "locked"; readonly key: number }>()
  })

  it("saves a transforming Zod or Effect schema through the playbook's codec, and names the fix without it", () => {
    const date = z.codec(z.iso.datetime(), z.date(), { decode: (text) => new Date(text), encode: (at) => at.toISOString() })
    expect(Descriptor.ConstructedResource(zodCodec(date))("Values/ZodDate")).type.toBe<
      Descriptor.ConstructedDescriptor<"resource", "Values/ZodDate", Date, string, Descriptor.SchemaIssues>
    >()
    // @ts-expect-error give it a ~encode schema back to the saved form
    Descriptor.ConstructedResource(date)
    // @ts-expect-error the saved form of this schema is not plain data
    Descriptor.ConstructedResource(z.date())
    const EffectMap = Descriptor.ConstructedResource(effectCodec(S.ReadonlyMap(S.String, S.Int)))("Values/EffectMap")
    expect<Descriptor.Descriptor.Value<typeof EffectMap>>().type.toBe<ReadonlyMap<string, number>>()
  })

  it("saves a transforming Valibot or ArkType schema through a hand-written ~encode, and names the fix without it", () => {
    const decode = v.pipe(v.string(), v.isoTimestamp(), v.transform((text) => new Date(text)))
    const ValibotDate = Descriptor.ConstructedResource({
      "~standard": decode["~standard"],
      "~encode": v.pipe(v.date(), v.transform((date) => date.toISOString()))
    })("Values/ValibotDate")
    expect<Descriptor.Descriptor.Value<typeof ValibotDate>>().type.toBe<Date>()
    expect<Descriptor.Descriptor.Raw<typeof ValibotDate>>().type.toBe<string>()
    // @ts-expect-error give it a ~encode schema back to the saved form
    Descriptor.ConstructedResource(decode)
    const ArkTypeDate = Descriptor.ConstructedResource({
      "~standard": type("string.date.iso").pipe((text) => new Date(text))["~standard"],
      "~encode": type("Date").pipe((date) => date.toISOString())
    })("Values/ArkTypeDate")
    expect<Descriptor.Descriptor.Value<typeof ArkTypeDate>>().type.toBe<Date>()
    const backwards = { "~standard": decode["~standard"], "~encode": v.pipe(v.date(), v.transform((date) => date.getTime())) }
    // @ts-expect-error its ~encode does not return the saved form the schema decodes
    Descriptor.ConstructedResource(backwards)
  })

  it("stores a handle through the forms the skill names, each narrowing to the guard's type", () => {
    const Root = Schema.defineRoot("Values")
    const isHandle = Entity.isHandle(Root)
    type Handle = Entity.Handle<typeof Root>
    const zod = Descriptor.ConstructedComponent(z.object({ target: z.unknown().refine(isHandle) }))("Values/ZodTarget")
    expect<Descriptor.Descriptor.Value<typeof zod>["target"]>().type.toBe<Handle>()
    // @ts-expect-error this schema decodes to unknown (such as z.custom(guard)
    Descriptor.ConstructedComponent(z.custom(isHandle))
    // @ts-expect-error this schema decodes to unknown (such as z.custom(guard)
    Descriptor.ConstructedComponent(z.object({ target: z.custom(isHandle) }))
    const valibot = Descriptor.ConstructedComponent(v.object({ target: v.pipe(v.unknown(), v.guard(isHandle)) }))("Values/ValibotTarget")
    expect<Descriptor.Descriptor.Value<typeof valibot>["target"]>().type.toBe<Handle>()
    const arktype = Descriptor.ConstructedComponent(type({ target: type("unknown").narrow(isHandle) }))("Values/ArkTypeTarget")
    expect<Descriptor.Descriptor.Value<typeof arktype>["target"]>().type.toBe<Handle>()
    const effect = Descriptor.ConstructedComponent(effectCodec(S.Struct({ target: S.declare(isHandle) })))("Values/EffectTarget")
    expect<Descriptor.Descriptor.Value<typeof effect>["target"]>().type.toBe<Handle>()
  })

  it("stores a deadline through the forms the skill names, each narrowing to the guard's rate", () => {
    const isDeadline = Clock.isDeadline(Clock.hz(60))
    type Ready = Clock.Deadline<60> | null
    const zod = Descriptor.ConstructedComponent(z.object({ ready: z.unknown().refine(isDeadline).nullable() }))("Values/ZodReady")
    expect<Descriptor.Descriptor.Value<typeof zod>["ready"]>().type.toBe<Ready>()
    const valibot = Descriptor.ConstructedComponent(v.object({ ready: v.nullable(v.pipe(v.unknown(), v.guard(isDeadline))) }))("Values/ValibotReady")
    expect<Descriptor.Descriptor.Value<typeof valibot>["ready"]>().type.toBe<Ready>()
    const arktype = Descriptor.ConstructedComponent(type({ ready: type("unknown").narrow(isDeadline).or("null") }))("Values/ArkTypeReady")
    expect<Descriptor.Descriptor.Value<typeof arktype>["ready"]>().type.toBe<Ready>()
    const effect = Descriptor.ConstructedComponent(effectCodec(S.Struct({ ready: S.NullOr(S.declare(isDeadline)) })))("Values/EffectReady")
    expect<Descriptor.Descriptor.Value<typeof effect>["ready"]>().type.toBe<Ready>()
  })
})
