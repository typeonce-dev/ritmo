import { describe, expect, it } from "vitest"
import { Schema as EffectSchema } from "effect"
import { z } from "zod"
import { Clock, Debug, Descriptor, Entity, HostClock, Schema } from "@typeonce/ritmo"

/** Exact helper from `packages/core/skills/ritmo/references/effect.md`. */
const effectCodec = <S extends EffectSchema.Top & { readonly DecodingServices: never; readonly EncodingServices: never }>(schema: S) => {
  const json = EffectSchema.toCodecJson(schema)
  return {
    "~standard": EffectSchema.toStandardJSONSchemaV1(EffectSchema.toStandardSchemaV1(json))["~standard"],
    "~encode": EffectSchema.toStandardSchemaV1(EffectSchema.flip(json))
  }
}

const step = Clock.hz(60)
const Root = Schema.defineRoot("Holes")

/** The `save-schema-unconstrained` lints of a game whose only saved component is `Saved`. */
const unconstrained = (Saved: Descriptor.ConstructedDescriptor<"component", "Holes/Saved", any, any, any>) => {
  const Game = Schema.bind(Schema.fragment({ components: { Saved } }), Root)
  const description = Game.Runtime.make({ services: Game.Runtime.services(), debug: Debug.enable({ hostClock: HostClock.test() }) }).value.debug.describe()
  const lints = description.lints.filter((lint) => lint.code === "save-schema-unconstrained")
  return { lints, saveSchema: description.saveSchema, codes: description.lints.map((lint) => lint.code) }
}

describe("save-schema-unconstrained", () => {
  it("names each Schema.declare field of an Effect struct, and gives the Effect form", () => {
    const Weapon = EffectSchema.Struct({
      ready: EffectSchema.declare(Clock.isDeadline(step)),
      target: EffectSchema.NullOr(EffectSchema.declare(Entity.isHandle(Root))),
      ammo: EffectSchema.Int
    })
    const { lints, saveSchema, codes } = unconstrained(Descriptor.ConstructedComponent(effectCodec(Weapon))("Holes/Saved"))
    expect(lints.map((lint) => lint.message)).toEqual([
      expect.stringContaining(`saved component "Holes/Saved" describes field "ready" as any value`),
      expect.stringContaining(`saved component "Holes/Saved" describes field "target" as any value`)
    ])
    expect(lints[0]!.severity).toBe("warning")
    expect(lints[0]!.subject).toBe("Holes/Saved")
    expect(lints[0]!.fix).toContain("give ready in Holes/Saved a schema of its saved shape")
    expect(lints[0]!.fix).toContain("Schema.refine(Clock.isDeadline(step))")
    // No fingerprint is printed while a part of it is blind, so nothing asks to pin one.
    expect(saveSchema).toBeUndefined()
    expect(codes).not.toContain("save-schema-unpinned")
  })

  // Fields are listed in key order: the fingerprint sorts keys before it hashes.
  it("follows Effect $refs, arrays, records, and unions", () => {
    const Inner = EffectSchema.Struct({ at: EffectSchema.declare(Clock.isDeadline(step)) }).annotate({ identifier: "Inner" })
    const Saved = EffectSchema.Struct({
      inner: Inner,
      list: EffectSchema.Array(EffectSchema.declare(Entity.isHandle(Root))),
      byName: EffectSchema.Record(EffectSchema.String, EffectSchema.declare(Clock.isDeadline(step))),
      either: EffectSchema.Union([EffectSchema.Finite, EffectSchema.declare(Entity.isHandle(Root))])
    })
    const { lints } = unconstrained(Descriptor.ConstructedComponent(effectCodec(Saved))("Holes/Saved"))
    expect(lints.map((lint) => lint.message.match(/field "([^"]+)"/)?.[1])).toEqual(["byName.*", "either", "inner.at", "list[]"])
  })

  it("names z.custom and unknown-refined fields of a Zod object, and gives the Zod form", () => {
    const isDeadline = Clock.isDeadline(step)
    const Saved = z.object({
      ready: z.custom<Clock.Deadline>((value) => isDeadline(value)),
      refined: z.unknown().refine(isDeadline),
      bag: z.record(z.string(), z.unknown().refine(isDeadline)),
      items: z.array(z.custom<Clock.Deadline>((value) => isDeadline(value))),
      ammo: z.int().min(0)
    })
    const { lints } = unconstrained(Descriptor.ConstructedComponent(Saved)("Holes/Saved"))
    expect(lints.map((lint) => lint.message.match(/field "([^"]+)"/)?.[1])).toEqual(["bag.*", "items[]", "ready", "refined"])
    expect(lints[2]!.fix).toContain(`z.int().min(0).refine(Clock.isDeadline(step)).meta({ description: "ritmo/Clock.Deadline" })`)
  })

  it("names the whole value when the schema itself admits anything", () => {
    const { lints } = unconstrained(Descriptor.ConstructedComponent(effectCodec(EffectSchema.declare(Clock.isDeadline(step))))("Holes/Saved"))
    expect(lints.map((lint) => lint.message)).toEqual([expect.stringContaining("describes its whole value as any value")])
    expect(lints[0]!.fix).toContain("give Holes/Saved a schema of its saved shape")
  })

  it("reads empty objects, struct extras, and tuples as constrained", () => {
    const zodSaved = z.object({ empty: z.object({}), pair: z.tuple([z.number(), z.string()]), list: z.array(z.int()) })
    expect(unconstrained(Descriptor.ConstructedComponent(zodSaved)("Holes/Saved")).lints).toEqual([])
    const effectSaved = EffectSchema.Struct({
      empty: EffectSchema.Struct({}),
      pair: EffectSchema.Tuple([EffectSchema.Number, EffectSchema.String]),
      scores: EffectSchema.Record(EffectSchema.String, EffectSchema.Int),
      ready: EffectSchema.Int.pipe(
        EffectSchema.check(EffectSchema.isGreaterThanOrEqualTo(0)),
        EffectSchema.annotate({ description: "ritmo/Clock.Deadline" }),
        EffectSchema.refine(Clock.isDeadline(step))
      )
    })
    const { lints, saveSchema } = unconstrained(Descriptor.ConstructedComponent(effectCodec(effectSaved))("Holes/Saved"))
    expect(lints).toEqual([])
    expect(saveSchema).toMatch(/^[0-9a-f]{16}$/)
  })

  it("checks entity states and machine states with data", () => {
    const Mode = Descriptor.EntityState("Holes/Mode", {
      Idle: {},
      Dashing: z.object({ until: z.unknown().refine(Clock.isDeadline(step)) })
    })
    const Game = Schema.bind(Schema.fragment({ components: { Mode } }), Root)
    const lints = Game.Runtime.make({ services: Game.Runtime.services(), debug: Debug.enable({ hostClock: HostClock.test() }) }).value.debug.describe().lints.filter((lint) => lint.code === "save-schema-unconstrained")
    expect(lints.map((lint) => lint.message)).toEqual([expect.stringContaining(`saved component "Holes/Mode.Dashing" describes field "until"`)])
  })
})
