import { describe, expect, it } from "vitest"
import { Descriptor, HostClock, Schema, Snapshot } from "@typeonce/ritmo"
import type { StandardSchema } from "@typeonce/ritmo/Descriptor"
import { z } from "zod"
import * as Codecs from "./codecs.ts"
import { worldOf } from "./saved.ts"

const Gold = Descriptor.ConstructedResource(Codecs.number)("Migrations/Gold")
const Root = Schema.defineRoot("Migrations")
const Game = Schema.bind(Schema.fragment({ resources: { Gold } }), Root)
const Coins = Game.Inspector("Migrations/Coins", { resources: { gold: Game.System.readResource(Gold) } }, ({ resources }) => resources.gold.get())

const saves = Snapshot.migrations(
  "2222222222222222",
  // Version 1 renamed the resource.
  Snapshot.migration(1, (save) => {
    const { "Migrations/Coins": coins, ...rest } = save.resources
    return { ...save, resources: { ...rest, "Migrations/Gold": coins } }
  }),
  // Version 2 doubled every amount.
  Snapshot.migration(2, (save) => ({ ...save, resources: { ...save.resources, "Migrations/Gold": (save.resources["Migrations/Gold"] as number) * 2 } }))
)
const makeRuntime = () => Game.Runtime.make({ services: Game.Runtime.services(), resources: { Gold: 0 }, saves })
const unwrap = <T>(result: { readonly ok: true; readonly value: T } | { readonly ok: false }): T => {
  if (!result.ok) throw new Error("expected success")
  return result.value
}
const old = { version: 3, nextEntity: 1, entities: [], relations: {}, resources: { "Migrations/Coins": 5 }, machines: {}, scopes: {} }

describe("save migrations", () => {
  it("runs every step after the save's game version, in order, then validates", () => {
    const runtime = unwrap(makeRuntime())
    expect(runtime.restore(old)).toEqual({ ok: true, value: undefined })
    expect(runtime.inspect(Coins)).toBe(10)
    const snap = worldOf(runtime.snapshot())
    expect(snap.gameVersion).toBe(2)
    expect(snap.schema).toBe("2222222222222222")

    // Older saves (even with a historic schema stamp) migrate and load cleanly.
    const fromOne = { ...old, gameVersion: 1, schema: "1111111111111111", resources: { "Migrations/Gold": 4 } }
    expect(runtime.restore(fromOne)).toEqual({ ok: true, value: undefined })
    expect(runtime.inspect(Coins)).toBe(8)

    // A latest-version save with no schema stamp loads as before.
    const unstampedLatest = { ...old, gameVersion: 2, resources: { "Migrations/Gold": 7 } }
    expect(runtime.restore(unstampedLatest)).toEqual({ ok: true, value: undefined })
    expect(runtime.inspect(Coins)).toBe(7)

    // A current save restores unchanged.
    const current = worldOf(runtime.snapshot())
    expect(runtime.restore(JSON.parse(JSON.stringify(current)))).toEqual({ ok: true, value: undefined })
    expect(runtime.inspect(Coins)).toBe(7)
  })

  it("rejects a save newer than the last step, checks each step's output, and catches mismatched latest fingerprints", () => {
    const runtime = unwrap(makeRuntime())
    expect(runtime.restore({ ...old, gameVersion: 3 })).toEqual({ ok: false, error: { _tag: "NewerGameVersion", gameVersion: 3, latest: 2 } })
    const broken = Game.Runtime.make({
      services: Game.Runtime.services(),
      resources: { Gold: 0 },
      saves: Snapshot.migrations("1111111111111111", Snapshot.migration(1, (save) => ({ ...save, entities: "none" as never })))
    })
    expect(unwrap(broken).restore(old)).toEqual({ ok: false, error: { _tag: "InvalidSnapshot", path: "$.entities" } })

    // A save at the latest gameVersion whose schema stamp differs fails with SaveSchemaMismatch.
    const v1Save = { ...old, gameVersion: 1, schema: "1111111111111111", resources: { "Migrations/Gold": 4 } }
    const pasted = unwrap(Game.Runtime.make({
      services: Game.Runtime.services(),
      resources: { Gold: 0 },
      saves: Snapshot.migrations("9999999999999999", Snapshot.migration(1, (save) => save))
    }))
    expect(pasted.restore(v1Save)).toEqual({
      ok: false,
      error: { _tag: "SaveSchemaMismatch", gameVersion: 1, expected: "9999999999999999", actual: "1111111111111111" }
    })
  })

  it("throws when steps are not numbered 1, 2, 3, ... in order", () => {
    const steps: ReadonlyArray<Snapshot.Migration> = [Snapshot.migration(2, (save) => save)]
    expect(() => Snapshot.migrations("2222222222222222", ...(steps as unknown as [Snapshot.Migration<1>]))).toThrow("migration 2 is listed where migration 1 belongs")
  })

  it("closes all three saved-shape gaps: current fingerprint, unpinned saved state, and undescribable schemas", () => {
    const RootV = Schema.defineRoot("Shape")
    const HeroV1 = Descriptor.ConstructedComponent(z.object({ hp: z.number() }))("Shape/Hero")
    const HeroV2 = Descriptor.ConstructedComponent(z.object({ hp: z.number(), mana: z.number() }))("Shape/Hero")
    const GameV1 = Schema.bind(Schema.fragment({ components: { Hero: HeroV1 } }), RootV)
    const GameV2 = Schema.bind(Schema.fragment({ components: { Hero: HeroV2 } }), RootV)

    // Gap 2: saved state with no Snapshot.migrations fails lint with save-schema-unpinned.
    const unpinned = GameV1.Runtime.make({ services: GameV1.Runtime.services(), debug: { hostClock: HostClock.test() } }).value
    const desc1 = unpinned.debug.describe()
    const fp1 = desc1.saveSchema
    expect(fp1).toMatch(/^[0-9a-f]{16}$/)
    expect(desc1.lints.find((l) => l.code === "save-schema-unpinned")).toMatchObject({
      severity: "warning",
      code: "save-schema-unpinned",
      subject: fp1
    })

    // Migrations written the way 0.27 took them do not compile, but the lint still runs them:
    // a step where the fingerprint goes pins nothing, so the lint asks for the fingerprint, not for another step.
    const olderForm = (Snapshot.migrations as unknown as (...steps: ReadonlyArray<Snapshot.Migration>) => Snapshot.Migrations)(Snapshot.migration(1, (save) => save))
    const upgrading = GameV1.Runtime.make({ services: GameV1.Runtime.services(), saves: olderForm, debug: { hostClock: HostClock.test() } }).value
    expect(upgrading.debug.describe().lints.filter((l) => l.code.startsWith("save-schema-")).map((l) => [l.code, l.subject])).toEqual([["save-schema-unpinned", fp1]])

    // Pinning v1 with its own fingerprint clears save-schema-unpinned and save-schema-changed.
    const pinnedV1 = GameV1.Runtime.make({
      services: GameV1.Runtime.services(),
      saves: Snapshot.migrations(fp1 as "a1b2c3d4e5f60718"),
      debug: { hostClock: HostClock.test() }
    }).value
    expect(pinnedV1.debug.describe().lints.filter((l) => l.code.startsWith("save-schema-"))).toEqual([])

    // Gap 1: changing Hero's Zod shape without adding migration step 1 emits save-schema-changed naming step 1 and new hash.
    const driftedV2 = GameV2.Runtime.make({
      services: GameV2.Runtime.services(),
      saves: Snapshot.migrations(fp1 as "a1b2c3d4e5f60718"),
      debug: { hostClock: HostClock.test() }
    }).value
    const desc2 = driftedV2.debug.describe()
    expect(desc2.saveSchema).toBeDefined()
    expect(desc2.saveSchema).not.toBe(fp1)
    const warning = desc2.lints.find((l) => l.code === "save-schema-changed")
    expect(warning).toMatchObject({ severity: "warning", code: "save-schema-changed", subject: `1:${desc2.saveSchema}` })
    expect(warning?.fix).toContain(`Snapshot.migration(1, (save) => ...)`)
    expect(warning?.fix).toContain(`Snapshot.migrations("${desc2.saveSchema}"`)

    // Adding step 1 and pinning the new fingerprint clears the warning.
    const migratedV2 = GameV2.Runtime.make({
      services: GameV2.Runtime.services(),
      saves: Snapshot.migrations(
        desc2.saveSchema as "b2c3d4e5f6071829",
        Snapshot.migration(1, (s) => s)
      ),
      debug: { hostClock: HostClock.test() }
    }).value
    expect(migratedV2.debug.describe().lints.filter((l) => l.code.startsWith("save-schema-"))).toEqual([])

    // Gap 3: a schema without ~standard.jsonSchema.input fails loudly with save-schema-undescribable.
    const opaqueCodec: StandardSchema<{ hp: number }, { hp: number }> = {
      "~standard": {
        version: 1,
        vendor: "opaque-lib",
        validate: (v) => ({ value: v as { hp: number } })
      }
    }
    const OpaqueHero = Descriptor.ConstructedComponent(opaqueCodec)("Shape/OpaqueHero")
    const OpaqueGame = Schema.bind(Schema.fragment({ components: { OpaqueHero } }), Schema.defineRoot("Opaque"))
    const opaqueRt = OpaqueGame.Runtime.make({ services: OpaqueGame.Runtime.services(), debug: { hostClock: HostClock.test() } }).value
    const opaqueDesc = opaqueRt.debug.describe()
    expect(opaqueDesc.saveSchema).toBeUndefined()
    const undescribable = opaqueDesc.lints.find((l) => l.code === "save-schema-undescribable")
    expect(undescribable).toMatchObject({
      severity: "warning",
      code: "save-schema-undescribable",
      subject: "Shape/OpaqueHero"
    })
    expect(undescribable?.fix).toContain("toStandardJSONSchemaV1")
  })
})
