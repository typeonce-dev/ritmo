import { describe, expect, it } from "vitest"
import { Schema as EffectSchema } from "effect"
import { z } from "zod"
import { Clock, Descriptor, Entity, HostClock, Random, Schema, Snapshot } from "@typeonce/ritmo"
import type { StandardSchema } from "@typeonce/ritmo/Descriptor"

/** Exact helper from `packages/core/skills/ritmo/references/effect.md`. */
const effectCodec = <S extends EffectSchema.Top & { readonly DecodingServices: never; readonly EncodingServices: never }>(schema: S) => {
  const json = EffectSchema.toCodecJson(schema)
  return {
    "~standard": EffectSchema.toStandardJSONSchemaV1(EffectSchema.toStandardSchemaV1(json))["~standard"],
    "~encode": EffectSchema.toStandardSchemaV1(EffectSchema.flip(json))
  }
}

/** Exact helper from `packages/core/skills/ritmo/references/zod.md`. */
const zodCodec = <Z extends z.ZodType>(schema: Z) => {
  const encode: StandardSchema<z.output<Z>, z.input<Z>> = {
    "~standard": {
      version: 1,
      vendor: "zod",
      validate: (value) => {
        const encoded = schema.safeEncode(value as z.output<Z>)
        return encoded.success ? { value: encoded.data } : { issues: encoded.error.issues }
      }
    }
  }
  return { "~standard": schema["~standard"], "~encode": encode }
}

describe("Save schema fingerprinting of Ritmo-owned schemas and reference helpers", () => {
  it("describes every Ritmo-owned schema (Clock.resource, Random.codec, Tag, NumericRecord, EntityState) without save-schema-undescribable", () => {
    const makeDesc = (hz: 60 | 30) => {
      const step = hz === 60 ? Clock.hz(60) : Clock.hz(30)
      const Time = Clock.resource("Owned/Time", step)
      const Rng = Descriptor.ConstructedResource(Random.codec)("Owned/Rng")
      const Hero = Descriptor.Tag("Owned/Hero")
      const Pos = Descriptor.NumericRecord("Owned/Pos", ["x", "y"])
      const Mode = Descriptor.EntityState("Owned/Mode", {
        Idle: {},
        Dashing: z.object({ ticks: z.int().min(0) })
      })
      const Label = Descriptor.ConstructedComponent(z.object({ text: z.string() }))("Owned/Label")
      const Root = Schema.defineRoot("Owned")
      const Game = Schema.bind(
        Schema.fragment({
          components: { Hero, Pos, Mode, Label },
          resources: { Time, Rng }
        }),
        Root
      )
      const made = Game.Runtime.make({
        services: Game.Runtime.services(),
        resources: { Time: Clock.start(step), Rng: Random.seed(1) },
        debug: { hostClock: HostClock.test() }
      })
      if (!made.ok) throw new Error(JSON.stringify(made.error))
      return made.value.debug.describe()
    }

    const d60 = makeDesc(60)
    const d30 = makeDesc(30)
    expect(d60.saveSchema).toMatch(/^[0-9a-f]{16}$/)
    expect(d30.saveSchema).toMatch(/^[0-9a-f]{16}$/)
    expect(d60.saveSchema).not.toBe(d30.saveSchema)
    expect(d60.lints.filter((l) => l.code === "save-schema-undescribable")).toEqual([])
    expect(d60.lints.filter((l) => l.code === "use-numeric-record")).toEqual([])
  })

  it("produces describable codecs from the shipped Effect reference helper and tracks guard-refined Ritmo types", () => {
    const step = Clock.hz(60)
    const Root = Schema.defineRoot("EffRef")
    const Deadline = EffectSchema.Int.pipe(
      EffectSchema.check(EffectSchema.isGreaterThanOrEqualTo(0)),
      EffectSchema.annotate({ description: "ritmo/Clock.Deadline" }),
      EffectSchema.refine(Clock.isDeadline(step))
    )
    const Target = EffectSchema.Int.pipe(
      EffectSchema.check(EffectSchema.isGreaterThanOrEqualTo(1)),
      EffectSchema.annotate({ description: "ritmo/Entity.Handle" }),
      EffectSchema.refine(Entity.isHandle(Root))
    )
    const PlainInt = EffectSchema.Int.pipe(EffectSchema.check(EffectSchema.isGreaterThanOrEqualTo(0)))

    const makeFingerprint = (Weapon: Descriptor.ConstructedDescriptor<"component", "EffRef/Weapon", any, any, any>) => {
      const Time = Clock.resource("EffRef/Time", step)
      const Stock = Descriptor.ConstructedResource(effectCodec(EffectSchema.ReadonlyMap(EffectSchema.String, EffectSchema.Int)))("EffRef/Stock")
      const Born = Descriptor.ConstructedResource(effectCodec(EffectSchema.Date))("EffRef/Born")
      const Game = Schema.bind(Schema.fragment({ components: { Weapon }, resources: { Time, Stock, Born } }), Root)
      const made = Game.Runtime.make({
        services: Game.Runtime.services(),
        resources: { Time: Clock.start(step), Stock: [], Born: "1970-01-01T00:00:00.000Z" },
        debug: { hostClock: HostClock.test() }
      })
      if (!made.ok) throw new Error(JSON.stringify(made.error))
      const desc = made.value.debug.describe()
      expect(desc.lints.filter((l) => l.code === "save-schema-undescribable")).toEqual([])
      expect(desc.saveSchema).toMatch(/^[0-9a-f]{16}$/)
      return desc.saveSchema!
    }

    const fpDeadline = makeFingerprint(Descriptor.ConstructedComponent(effectCodec(EffectSchema.Struct({ ready: EffectSchema.NullOr(Deadline) })))("EffRef/Weapon"))
    const fpPlainInt = makeFingerprint(Descriptor.ConstructedComponent(effectCodec(EffectSchema.Struct({ ready: EffectSchema.NullOr(PlainInt) })))("EffRef/Weapon"))
    const fpHandle = makeFingerprint(Descriptor.ConstructedComponent(effectCodec(EffectSchema.Struct({ ready: EffectSchema.NullOr(Target) })))("EffRef/Weapon"))
    expect(fpDeadline).not.toBe(fpPlainInt)
    expect(fpDeadline).not.toBe(fpHandle)
    expect(fpHandle).not.toBe(fpPlainInt)
  })

  it("produces describable codecs from the shipped Zod reference helper and tracks guard-refined Ritmo types", () => {
    const step = Clock.hz(60)
    const Root = Schema.defineRoot("ZodRef")
    const BornCodec = zodCodec(z.codec(z.iso.datetime(), z.date(), {
      decode: (text) => new Date(text),
      encode: (date) => date.toISOString()
    }))
    const Deadline = z.int().min(0).refine(Clock.isDeadline(step)).meta({ description: "ritmo/Clock.Deadline" })
    const Target = z.int().min(1).refine(Entity.isHandle(Root)).meta({ description: "ritmo/Entity.Handle" })
    const PlainInt = z.int().min(0)

    const makeFingerprint = (Weapon: Descriptor.ConstructedDescriptor<"component", "ZodRef/Weapon", any, any, any>) => {
      const Time = Clock.resource("ZodRef/Time", step)
      const Born = Descriptor.ConstructedResource(BornCodec)("ZodRef/Born")
      const Game = Schema.bind(Schema.fragment({ components: { Weapon }, resources: { Time, Born } }), Root)
      const made = Game.Runtime.make({
        services: Game.Runtime.services(),
        resources: { Time: Clock.start(step), Born: "1970-01-01T00:00:00.000Z" },
        debug: { hostClock: HostClock.test() }
      })
      if (!made.ok) throw new Error(JSON.stringify(made.error))
      const desc = made.value.debug.describe()
      expect(desc.lints.filter((l) => l.code === "save-schema-undescribable")).toEqual([])
      expect(desc.saveSchema).toMatch(/^[0-9a-f]{16}$/)
      return desc.saveSchema!
    }

    const fpDeadline = makeFingerprint(Descriptor.ConstructedComponent(z.object({ ready: Deadline.nullable() }))("ZodRef/Weapon"))
    const fpPlainInt = makeFingerprint(Descriptor.ConstructedComponent(z.object({ ready: PlainInt.nullable() }))("ZodRef/Weapon"))
    const fpHandle = makeFingerprint(Descriptor.ConstructedComponent(z.object({ ready: Target.nullable() }))("ZodRef/Weapon"))
    expect(fpDeadline).not.toBe(fpPlainInt)
    expect(fpDeadline).not.toBe(fpHandle)
    expect(fpHandle).not.toBe(fpPlainInt)

    // Pinning the printed fingerprint clears every save-schema warning.
    const Time = Clock.resource("ZodRef/Time", step)
    const Born = Descriptor.ConstructedResource(BornCodec)("ZodRef/Born")
    const Weapon = Descriptor.ConstructedComponent(z.object({ ready: Deadline.nullable() }))("ZodRef/Weapon")
    const Game = Schema.bind(Schema.fragment({ components: { Weapon }, resources: { Time, Born } }), Root)
    const pinned = Game.Runtime.make({
      services: Game.Runtime.services(),
      resources: { Time: Clock.start(step), Born: "1970-01-01T00:00:00.000Z" },
      saves: Snapshot.migrations(fpDeadline as "a1b2c3d4e5f60718"),
      debug: { hostClock: HostClock.test() }
    })
    if (!pinned.ok) throw new Error(JSON.stringify(pinned.error))
    expect(pinned.value.debug.describe().lints.filter((l) => l.code.startsWith("save-schema-"))).toEqual([])
  })
})
