import { describe, expect, it } from "vitest"
import { Descriptor, HostClock, Schema, Snapshot } from "@typeonce/ritmo"
import { z } from "zod"
import * as Codecs from "./codecs.ts"
import { worldOf } from "./saved.ts"

const Gold = Descriptor.ConstructedResource(Codecs.number)("Migrations/Gold")
const Root = Schema.defineRoot("Migrations")
const Game = Schema.bind(Schema.fragment({ resources: { Gold } }), Root)
const Coins = Game.Inspector("Migrations/Coins", { resources: { gold: Game.System.readResource(Gold) } }, ({ resources }) => resources.gold.get())

const saves = Snapshot.migrations(
  "0000000000000000",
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
    expect(worldOf(runtime.snapshot()).gameVersion).toBe(2)

    const fromOne = { ...old, gameVersion: 1, resources: { "Migrations/Gold": 4 } }
    expect(runtime.restore(fromOne)).toEqual({ ok: true, value: undefined })
    expect(runtime.inspect(Coins)).toBe(8)

    // A current save restores unchanged.
    const current = worldOf(runtime.snapshot())
    expect(runtime.restore(JSON.parse(JSON.stringify(current)))).toEqual({ ok: true, value: undefined })
    expect(runtime.inspect(Coins)).toBe(8)
  })

  it("rejects a save newer than the last step, and checks each step's output", () => {
    const runtime = unwrap(makeRuntime())
    expect(runtime.restore({ ...old, gameVersion: 3 })).toEqual({ ok: false, error: { _tag: "NewerGameVersion", gameVersion: 3, latest: 2 } })
    const broken = Game.Runtime.make({
      services: Game.Runtime.services(),
      resources: { Gold: 0 },
      saves: Snapshot.migrations("0000000000000000", Snapshot.migration(1, (save) => ({ ...save, entities: "none" as never })))
    })
    expect(unwrap(broken).restore(old)).toEqual({ ok: false, error: { _tag: "InvalidSnapshot", path: "$.entities" } })
  })

  it("throws when steps are not numbered 1, 2, 3, ... in order", () => {
    const steps: ReadonlyArray<Snapshot.Migration> = [Snapshot.migration(2, (save) => save)]
    expect(() => Snapshot.migrations("0000000000000000", ...(steps as unknown as [Snapshot.Migration<1>]))).toThrow("migration 2 is listed where migration 1 belongs")
  })

  it("detects saved schema shape changes via saveSchema fingerprint and save-schema-changed lint", () => {
    const RootV = Schema.defineRoot("Shape")
    const HeroV1 = Descriptor.ConstructedComponent(z.object({ hp: z.number() }))("Shape/Hero")
    const HeroV2 = Descriptor.ConstructedComponent(z.object({ hp: z.number(), mana: z.number() }))("Shape/Hero")
    const GameV1 = Schema.bind(Schema.fragment({ components: { Hero: HeroV1 } }), RootV)
    const GameV2 = Schema.bind(Schema.fragment({ components: { Hero: HeroV2 } }), RootV)

    const rt1 = GameV1.Runtime.make({ services: GameV1.Runtime.services(), debug: { hostClock: HostClock.test() } }).value
    const fp1 = rt1.debug.describe().saveSchema
    expect(fp1).toMatch(/^[0-9a-f]{16}$/)

    // Pinning v1 with its own fingerprint produces no save-schema-changed warning.
    const pinnedV1 = GameV1.Runtime.make({
      services: GameV1.Runtime.services(),
      saves: Snapshot.migrations(fp1 as "a1b2c3d4e5f60718"),
      debug: { hostClock: HostClock.test() }
    }).value
    expect(pinnedV1.debug.describe().lints.filter((l) => l.code === "save-schema-changed")).toEqual([])

    // Changing Hero's Zod shape without updating the fingerprint emits a save-schema-changed warning naming the new hash.
    const driftedV2 = GameV2.Runtime.make({
      services: GameV2.Runtime.services(),
      saves: Snapshot.migrations(fp1 as "a1b2c3d4e5f60718"),
      debug: { hostClock: HostClock.test() }
    }).value
    const desc2 = driftedV2.debug.describe()
    expect(desc2.saveSchema).not.toBe(fp1)
    const warning = desc2.lints.find((l) => l.code === "save-schema-changed")
    expect(warning).toMatchObject({ severity: "warning", code: "save-schema-changed", subject: desc2.saveSchema })
    expect(warning?.fix).toContain(desc2.saveSchema)
  })
})
