import { describe, expect, it } from "vitest"
import { Clock, Descriptor, Schema, Snapshot } from "@typeonce/ritmo"
import { z } from "zod"

describe("cast-free game helpers (Stage 1B)", () => {
  it("Clock.hzRaw validates dynamic rates as a Result without casts", () => {
    const dynamicRate: number = 120
    const step = Clock.hzRaw(dynamicRate)
    expect(step.ok).toBe(true)
    if (step.ok) {
      expect(step.value.hz).toBe(120)
      expect(step.value.dt).toBe(1 / 120)
    }
    expect(Clock.hzRaw(0)).toEqual({ ok: false, error: { _tag: "InvalidHz", hz: 0 } })
    expect(Clock.hzRaw(-60)).toEqual({ ok: false, error: { _tag: "InvalidHz", hz: -60 } })
    expect(Clock.hzRaw(59.5)).toEqual({ ok: false, error: { _tag: "InvalidHz", hz: 59.5 } })
  })

  it("Snapshot.resource and Snapshot.components decode typed values from WorldSnapshot without casts", () => {
    const Pos = Descriptor.ConstructedComponent(z.object({ x: z.number(), y: z.number() }))("Workarounds/Pos")
    const Gold = Descriptor.ConstructedResource(z.number())("Workarounds/Gold")
    const Missing = Descriptor.ConstructedResource(z.number())("Workarounds/Missing")
    const Root = Schema.defineRoot("Workarounds")
    const Game = Schema.bind(Schema.fragment({ components: { Pos }, resources: { Gold, Missing } }), Root)
    const Spawn = Game.System("Workarounds/Spawn", { commands: Game.System.commands(Game.System.spawns(Pos)) }, ({ commands }) => {
      commands.spawn(Game.Command.spawn([Pos, { x: 3, y: 4 }]))
    })
    const made = Game.Runtime.make({ services: Game.Runtime.services(), resources: { Gold: 42 } })
    expect(made.ok).toBe(true)
    if (!made.ok) return
    const runtime = made.value
    const ran = runtime.tick(Game.Schedule(Spawn, Game.Schedule.applyDeferred()))
    expect(ran.ok).toBe(true)
    const saved = Snapshot.save(runtime)
    expect(saved.ok).toBe(true)
    if (!saved.ok) return

    const gold = Snapshot.resource(saved.value, Gold)
    expect(gold).toEqual({ ok: true, value: 42 })
    expect(Snapshot.resource(saved.value, Missing)).toEqual({ ok: true, value: undefined })

    const positions = Snapshot.components(saved.value, Pos)
    expect(positions.ok).toBe(true)
    if (positions.ok) {
      expect(positions.value).toHaveLength(1)
      expect(positions.value[0]?.value).toEqual({ x: 3, y: 4 })
    }

    // Corrupt snapshot data fails with typed SchemaIssues instead of throwing or returning bad types.
    const corrupted: Snapshot.WorldSnapshot = {
      ...saved.value,
      resources: { "Workarounds/Gold": "not-a-number" }
    }
    expect(Snapshot.resource(corrupted, Gold).ok).toBe(false)
  })
})
