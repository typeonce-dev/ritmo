import { describe, expect, it } from "vitest"
import { Debug, Descriptor, HostClock, Schema, Snapshot } from "@typeonce/ritmo"
import type { StandardSchema } from "@typeonce/ritmo/Descriptor"
import { z } from "zod"
import { zodCodec } from "./libraries.ts"

const textNumber = zodCodec(z.codec(z.string().regex(/^-?\d+$/), z.number().int(), {
  decode: (text) => Number(text),
  encode: (value) => String(value)
}))
const later: StandardSchema<number, number> = {
  "~standard": { version: 1, vendor: "test", validate: (raw) => Promise.resolve({ value: raw as number }) }
}

const Health = Descriptor.ConstructedComponent(z.number().int().min(0))("RoundTrip/Health")
const Coins = Descriptor.ConstructedComponent(textNumber)("RoundTrip/Coins")
const Body = Descriptor.ConstructedComponent({ x: z.number(), y: z.number().min(0) })("RoundTrip/Body")
const Slow = Descriptor.ConstructedComponent(later)("RoundTrip/Slow")
const Scratch = Descriptor.TransientComponent(0)("RoundTrip/Scratch")
const Best = Descriptor.ConstructedResource(textNumber)("RoundTrip/Best")
const Level = Descriptor.ConstructedResource(z.number().int().min(1))("RoundTrip/Level")
const Camera = Descriptor.TransientResource<number>()("RoundTrip/Camera")
const Root = Schema.defineRoot("RoundTrip")
const Game = Schema.bind(Schema.fragment({
  components: { Health, Coins, Body, Slow, Scratch },
  resources: { Best, Level, Camera }
}), Root)

const make = () => {
  const made = Game.Runtime.make({
    services: Game.Runtime.services(),
    resources: { Best: "3", Level: 1, Camera: 0 },
    debug: Debug.enable({ hostClock: HostClock.test() })
  })
  if (!made.ok) throw new Error("the runtime was not made")
  return made.value
}

describe("debug.saveRoundTrip", () => {
  it("accepts a value the save gives back", () => {
    const { debug } = make()
    expect(debug.saveRoundTrip("component", "RoundTrip/Health", 4)).toEqual({ ok: true, value: undefined })
    // The stored value of a schema with ~encode is its decoded form: validating 12 itself would reject it.
    expect(debug.saveRoundTrip("component", "RoundTrip/Coins", 12).ok).toBe(true)
    expect(debug.saveRoundTrip("component", "RoundTrip/Body", { x: -1, y: 0 }).ok).toBe(true)
    expect(debug.saveRoundTrip("resource", "RoundTrip/Best", 12).ok).toBe(true)
    expect(debug.saveRoundTrip("resource", "RoundTrip/Level", 2).ok).toBe(true)
  })

  it("names the step of the save that rejects a value, with the schema's issues", () => {
    const { debug } = make()
    expect(debug.saveRoundTrip("component", "RoundTrip/Health", -1.5)).toMatchObject({
      ok: false,
      error: { _tag: "Invalid", kind: "component", name: "RoundTrip/Health", error: { _tag: "SchemaIssues", issues: [{ message: "Invalid input: expected int, received number" }] } }
    })
    expect(debug.saveRoundTrip("component", "RoundTrip/Body", { x: 1, y: -1 })).toMatchObject({
      ok: false,
      error: { _tag: "Invalid", error: { issues: [{ path: ["y"] }] } }
    })
    // "12" is not a value of the schema: its ~encode refuses it, as snapshot() would.
    expect(debug.saveRoundTrip("component", "RoundTrip/Coins", "12")).toMatchObject({ ok: false, error: { _tag: "Unencodable", kind: "component", name: "RoundTrip/Coins" } })
    // The same for a resource: 1.5 is not the integer the schema decodes to.
    expect(debug.saveRoundTrip("resource", "RoundTrip/Best", 1.5)).toMatchObject({ ok: false, error: { _tag: "Unencodable", kind: "resource", name: "RoundTrip/Best" } })
    expect(debug.saveRoundTrip("resource", "RoundTrip/Level", 0)).toMatchObject({ ok: false, error: { _tag: "Invalid", kind: "resource", name: "RoundTrip/Level" } })
  })

  it("says when there is nothing to check or nothing was decided", () => {
    const { debug } = make()
    expect(debug.saveRoundTrip("component", "RoundTrip/Scratch", -1.5)).toEqual({ ok: false, error: { _tag: "NotSaved", kind: "component", name: "RoundTrip/Scratch" } })
    expect(debug.saveRoundTrip("resource", "RoundTrip/Camera", Number.NaN)).toEqual({ ok: false, error: { _tag: "NotSaved", kind: "resource", name: "RoundTrip/Camera" } })
    expect(debug.saveRoundTrip("component", "RoundTrip/Nope", 1)).toEqual({ ok: false, error: { _tag: "NotSaved", kind: "component", name: "RoundTrip/Nope" } })
    // A component's name is not a resource's.
    expect(debug.saveRoundTrip("resource", "RoundTrip/Health", 1)).toEqual({ ok: false, error: { _tag: "NotSaved", kind: "resource", name: "RoundTrip/Health" } })
    expect(debug.saveRoundTrip("component", "RoundTrip/Slow", 1)).toEqual({ ok: false, error: { _tag: "AsyncSchema", kind: "component", name: "RoundTrip/Slow" } })
  })

  it("changes nothing in the world", () => {
    const runtime = make()
    const before = Snapshot.checksum(runtime)
    runtime.debug.saveRoundTrip("resource", "RoundTrip/Level", 0)
    runtime.debug.saveRoundTrip("resource", "RoundTrip/Level", 9)
    expect(Snapshot.checksum(runtime)).toEqual(before)
  })
})
