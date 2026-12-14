/**
 * The schema libraries games bring, as they ship: a plain schema of each
 * saves and loads as it is. A transforming schema saves through its
 * `"~encode"`: built from Zod's and Effect's own encoding by the helpers in
 * the skill's playbooks (copied in `libraries.ts` as games write them), and
 * written by hand as the reverse schema with Valibot and ArkType.
 */
import { describe, expect, it } from "vitest"
import { Command, Debug, Descriptor, HostClock, Inspector, Machine, Schema, Snapshot, Query } from "@typeonce/ritmo"
import { type } from "arktype"
import { Schema as S } from "effect"
import * as v from "valibot"
import { z } from "zod"
import { effectCodec, zodCodec } from "./libraries.ts"
import { worldOf } from "./saved.ts"

const ZodPlain = Descriptor.ConstructedResource(z.object({ x: z.number(), name: z.string() }))("Libraries/Zod")
const ValibotPlain = Descriptor.ConstructedResource(v.object({ x: v.number(), name: v.string() }))("Libraries/Valibot")
const ArkTypePlain = Descriptor.ConstructedResource(type({ x: "number", name: "string" }))("Libraries/ArkType")
const EffectPlain = Descriptor.ConstructedResource(effectCodec(S.Struct({ x: S.Finite, name: S.String })))("Libraries/Effect")
const ZodDate = Descriptor.ConstructedResource(zodCodec(z.codec(z.iso.datetime(), z.date(), {
  decode: (text) => new Date(text),
  encode: (date) => date.toISOString()
})))("Libraries/ZodDate")
const EffectMap = Descriptor.ConstructedResource(effectCodec(S.ReadonlyMap(S.String, S.Int)))("Libraries/EffectMap")
// Valibot and ArkType: the decode schema, and the reverse one written by hand as "~encode".
const ValibotDate = Descriptor.ConstructedResource({
  "~standard": v.pipe(v.string(), v.isoTimestamp(), v.transform((text) => new Date(text)))["~standard"],
  "~encode": v.pipe(v.date(), v.transform((date) => date.toISOString()))
})("Libraries/ValibotDate")
const ArkTypeDate = Descriptor.ConstructedResource({
  "~standard": type("string.date.iso").pipe((text) => new Date(text))["~standard"],
  "~encode": type("Date").pipe((date) => date.toISOString())
})("Libraries/ArkTypeDate")

const Root = Schema.defineRoot("Libraries")
const Game = Schema.bind(Schema.fragment({
  resources: { ZodPlain, ValibotPlain, ArkTypePlain, EffectPlain, ZodDate, EffectMap, ValibotDate, ArkTypeDate }
}), Root)
// A state's data from Zod as it is, beside a state without data.
const Mode = Machine.make(Game, "Libraries/Mode", { Idle: {}, Racing: z.object({ lap: z.number().int() }) })

/** Each resource's saved form, as a snapshot holds it. */
interface Saved {
  readonly "Libraries/Zod": Descriptor.Descriptor.Raw<typeof ZodPlain>
  readonly "Libraries/Valibot": Descriptor.Descriptor.Raw<typeof ValibotPlain>
  readonly "Libraries/ArkType": Descriptor.Descriptor.Raw<typeof ArkTypePlain>
  readonly "Libraries/Effect": Descriptor.Descriptor.Raw<typeof EffectPlain>
  readonly "Libraries/ZodDate": Descriptor.Descriptor.Raw<typeof ZodDate>
  readonly "Libraries/EffectMap": Descriptor.Descriptor.Raw<typeof EffectMap>
  readonly "Libraries/ValibotDate": Descriptor.Descriptor.Raw<typeof ValibotDate>
  readonly "Libraries/ArkTypeDate": Descriptor.Descriptor.Raw<typeof ArkTypeDate>
}

const saved: Saved = {
  "Libraries/Zod": { x: 1, name: "zod" },
  "Libraries/Valibot": { x: 2, name: "valibot" },
  "Libraries/ArkType": { x: 3, name: "arktype" },
  "Libraries/Effect": { x: 4, name: "effect" },
  "Libraries/ZodDate": "2026-10-25T08:00:00.000Z",
  "Libraries/EffectMap": [["coin", 3]],
  "Libraries/ValibotDate": "2026-10-25T08:00:00.000Z",
  "Libraries/ArkTypeDate": "2026-10-25T08:00:00.000Z"
}

const make = (raw: Saved, lap: number) => {
  const made = Game.Runtime.make({
    services: Game.Runtime.services(),
    resources: {
      ZodPlain: raw["Libraries/Zod"],
      ValibotPlain: raw["Libraries/Valibot"],
      ArkTypePlain: raw["Libraries/ArkType"],
      EffectPlain: raw["Libraries/Effect"],
      ZodDate: raw["Libraries/ZodDate"],
      EffectMap: raw["Libraries/EffectMap"],
      ValibotDate: raw["Libraries/ValibotDate"],
      ArkTypeDate: raw["Libraries/ArkTypeDate"]
    },
    machines: Game.Runtime.machines(Game.Runtime.machine(Mode, { _tag: "Racing", lap }))
  })
  if (!made.ok) throw new Error(`invalid fixture: ${JSON.stringify(made.error)}`)
  return made.value
}

const Read = Game.Inspector("Libraries/Read", {
  resources: {
    zod: Game.System.readResource(ZodPlain),
    valibot: Game.System.readResource(ValibotPlain),
    arktype: Game.System.readResource(ArkTypePlain),
    effect: Game.System.readResource(EffectPlain),
    date: Game.System.readResource(ZodDate),
    map: Game.System.readResource(EffectMap),
    valibotDate: Game.System.readResource(ValibotDate),
    arktypeDate: Game.System.readResource(ArkTypeDate)
  },
  machines: { mode: Game.System.machine(Mode) }
}, ({ resources, machines }) => ({
  zod: resources.zod.get(),
  valibot: resources.valibot.get(),
  arktype: resources.arktype.get(),
  effect: resources.effect.get(),
  date: resources.date.get(),
  map: resources.map.get(),
  valibotDate: resources.valibotDate.get(),
  arktypeDate: resources.arktypeDate.get(),
  mode: machines.mode.get()
}))

describe("schema libraries", () => {
  it("decodes each library's schema, and saves and loads every value through JSON", () => {
    const runtime = make(saved, 2)
    const values = Inspector.run(runtime, Read)
    expect(values.date).toEqual(new Date("2026-10-25T08:00:00.000Z"))
    expect(values.map).toEqual(new Map([["coin", 3]]))
    expect([values.valibotDate, values.arktypeDate]).toEqual([values.date, values.date])

    const world = worldOf(Snapshot.save(runtime))
    expect(world.resources).toEqual(saved)

    const other = make({
      ...saved,
      "Libraries/Zod": { x: 9, name: "other" },
      "Libraries/ZodDate": "2000-01-01T00:00:00.000Z",
      "Libraries/EffectMap": [],
      "Libraries/ValibotDate": "2000-01-01T00:00:00.000Z",
      "Libraries/ArkTypeDate": "2000-01-01T00:00:00.000Z"
    }, 7)
    expect(Snapshot.restore(other, JSON.parse(JSON.stringify(world)))).toEqual({ ok: true, value: undefined })
    expect(Inspector.run(other, Read)).toEqual(values)
    expect(Inspector.run(other, Read).mode).toEqual({ _tag: "Racing", lap: 2 })
  })

  it("rejects raw values with each library's own issues", () => {
    for (const [name, raw] of [
      ["Libraries/Zod", { x: "one", name: "zod" }],
      ["Libraries/Valibot", { x: 2 }],
      ["Libraries/ArkType", { x: 3, name: 3 }],
      ["Libraries/Effect", { x: Number.NaN, name: "effect" }],
      ["Libraries/ZodDate", "yesterday"],
      ["Libraries/ValibotDate", "yesterday"],
      ["Libraries/ArkTypeDate", "yesterday"]
    ] as const) {
      const world = worldOf(Snapshot.save(make(saved, 1)))
      const restored = Snapshot.restore(make(saved, 1), JSON.parse(JSON.stringify({ ...world, resources: { ...world.resources, [name]: raw } })))
      expect(restored.ok, name).toBe(false)
      expect(JSON.stringify(restored), name).toContain(name)
    }
  })
})

describe("a schema that is a function, as every ArkType type is", () => {
  // Ritmo told a schema from a record of fields, and a state with data from one without, by asking for an object:
  // an ArkType type as a component's single schema threw at its declaration, and as a state's data it was taken
  // for a state without data, so the data was dropped.
  const Speed = Descriptor.ConstructedComponent(type("number"))("Functions/Speed")
  const Label = Descriptor.ConstructedComponent(type({ x: "number", name: "string" }))("Functions/Label")
  const Door = Descriptor.EntityState("Functions/Door", { open: {}, locked: type({ key: "number" }) })
  const FunctionsRoot = Schema.defineRoot("Functions")
  const Functions = Schema.bind(Schema.fragment({ components: { Speed, Label, Door } }), FunctionsRoot)
  const Lap = Machine.make(Functions, "Functions/Lap", { Idle: {}, Racing: type({ lap: "number" }) })
  const Things = Functions.Query({
    selection: { speed: Functions.Query.read(Speed), label: Functions.Query.read(Label), door: Functions.Query.read(Door) }
  })
  const Doors = Functions.Query({ selection: { door: Functions.Query.write(Door) } })
  const Seed = Functions.System("Functions/Seed", { commands: Command.allow(Command.spawns(Speed, Label, Door)) }, ({ commands }) => {
    commands.spawn(Functions.Command.spawn([Speed, 3], [Label, { x: 1, name: "one" }], [Door, { _tag: "locked", key: 7 }]))
    commands.spawn(Functions.Command.spawn([Speed, 4], [Label, { x: 2, name: "two" }], [Door, { _tag: "open" }]))
  })
  const Look = Functions.Inspector("Functions/Look", { queries: { things: Things }, machines: { lap: Functions.System.machine(Lap) } }, ({ queries, machines }) => ({
    rows: Query.rows(queries.things).map((row) => row.values),
    lap: machines.lap.get()
  }))
  const makeFunctions = (lap: number) => {
    const made = Functions.Runtime.make({
      services: Functions.Runtime.services(),
      machines: Functions.Runtime.machines(Functions.Runtime.machine(Lap, { _tag: "Racing", lap }))
    })
    return made.value
  }
  const seeded = () => {
    const runtime = makeFunctions(2)
    expect(runtime.tick(Functions.Schedule(Seed, Functions.Schedule.applyDeferred())).ok).toBe(true)
    return runtime
  }
  const expected = {
    rows: [
      { speed: 3, label: { x: 1, name: "one" }, door: { _tag: "locked", key: 7 } },
      { speed: 4, label: { x: 2, name: "two" }, door: { _tag: "open" } }
    ],
    lap: { _tag: "Racing", lap: 2 }
  }

  it("is a component's single schema and a state's data, and saves and loads through JSON", () => {
    const runtime = seeded()
    expect(Inspector.run(runtime, Look)).toEqual(expected)
    const world = worldOf(Snapshot.save(runtime))
    expect(world.entities.map((entity) => entity.components)).toEqual([
      { "Functions/Speed": 3, "Functions/Label": { x: 1, name: "one" }, "Functions/Door": { _tag: "locked", key: 7 } },
      { "Functions/Speed": 4, "Functions/Label": { x: 2, name: "two" }, "Functions/Door": { _tag: "open" } }
    ])
    const other = makeFunctions(9)
    expect(Snapshot.restore(other, JSON.parse(JSON.stringify(world)))).toEqual({ ok: true, value: undefined })
    expect(Inspector.run(other, Look)).toEqual(expected)
  })

  it("is described in the save schema, as the same game with Zod schemas is", () => {
    const saveLints = (description: { readonly lints: ReadonlyArray<{ readonly code: string }> }) =>
      description.lints.map((lint) => lint.code).filter((code) => code.startsWith("save-schema"))
    const ArkGame = Schema.bind(Schema.fragment({
      components: {
        Fast: Descriptor.ConstructedComponent(type("number"))("Described/Speed"),
        Gate: Descriptor.EntityState("Described/Door", { open: {}, locked: type({ key: "number" }) })
      }
    }), Schema.defineRoot("Described"))
    const ZodGame = Schema.bind(Schema.fragment({
      components: {
        Fast: Descriptor.ConstructedComponent(z.number())("Described/Speed"),
        Gate: Descriptor.EntityState("Described/Door", { open: {}, locked: z.object({ key: z.number() }) })
      }
    }), Schema.defineRoot("Described"))
    const arktype = ArkGame.Runtime.make({ services: ArkGame.Runtime.services(), debug: Debug.enable({ hostClock: HostClock.test() }) }).value.debug.describe()
    const zod = ZodGame.Runtime.make({ services: ZodGame.Runtime.services(), debug: Debug.enable({ hostClock: HostClock.test() }) }).value.debug.describe()
    // Both describe their data: neither is listed as a schema the save cannot describe.
    expect(arktype.saveSchema).toMatch(/^[0-9a-f]{16}$/)
    expect(saveLints(arktype)).toEqual(saveLints(zod))
    expect(saveLints(arktype)).not.toContain("save-schema-undescribable")
  })

  it("validates a state's data: a raw write and a save with data the schema refuses are rejected", () => {
    const runtime = seeded()
    const written: Array<boolean> = []
    const Lock = Functions.System("Functions/Lock", { queries: { doors: Doors } }, ({ queries }) => {
      for (const { count, door } of queries.doors.each()) {
        for (let row = 0; row < count; row++) {
          written.push(door.setRaw(row, { _tag: "locked", key: "seven" } as never).ok)
          written.push(door.setRaw(row, { _tag: "locked", key: 8 }).ok)
        }
      }
    })
    expect(runtime.tick(Functions.Schedule(Lock)).ok).toBe(true)
    expect(written).toEqual([false, true, false, true])
    expect(Inspector.run(runtime, Look).rows.map((row) => row.door)).toEqual([{ _tag: "locked", key: 8 }, { _tag: "locked", key: 8 }])

    const world = worldOf(Snapshot.save(seeded()))
    const broken = {
      ...world,
      entities: world.entities.map((entity) => ({ ...entity, components: { ...entity.components, "Functions/Door": { _tag: "locked", key: "seven" } } }))
    }
    expect(Snapshot.restore(makeFunctions(1), JSON.parse(JSON.stringify(broken))).ok).toBe(false)
  })
})
