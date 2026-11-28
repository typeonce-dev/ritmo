import { Clock, Descriptor, HostClock, Schema } from "@typeonce/ritmo"
import type * as Schedule from "@typeonce/ritmo/Schedule"
import { Fuzz, type Replay } from "@typeonce/ritmo-devtools"
import type { Netcode } from "@typeonce/ritmo-netcode"
import { describe, expect, it } from "tstyche"
import { z } from "zod"

const step = Clock.hz(60)
const Time = Clock.resource("FuzzMut/Time", step)
const Unsaveable = Descriptor.Component<{ readonly x: number }>()("FuzzMut/Unsaveable")
const SavedPos = Descriptor.ConstructedComponent(z.object({ x: z.number() }))("FuzzMut/SavedPos")
const Root = Schema.defineRoot("FuzzMut")

const UnsaveableGame = Schema.bind(Schema.fragment({ components: { Unsaveable }, resources: { Time } }), Root)
const SavedGame = Schema.bind(Schema.fragment({ components: { SavedPos }, resources: { Time } }), Root)

const SeatInput = z.object({ dx: z.int() })
const SeatsSvc = Descriptor.Service<Netcode.Source<{ readonly dx: number }>>()("FuzzMut/Seats")
const PadSvc = Descriptor.Service<Schedule.Source<{ readonly x: number }>>()("FuzzMut/Pad")

const unsaveableSim = UnsaveableGame.Schedule(Clock.system(UnsaveableGame, { name: "FuzzMut/Adv1", resource: Time }))
const savedSim = SavedGame.Schedule(Clock.system(SavedGame, { name: "FuzzMut/Adv2", resource: Time }))

const makeUnsaveable = (_playback: Replay.Playback) => {
  const hostClock = HostClock.test()
  const made = UnsaveableGame.Runtime.make({
    services: UnsaveableGame.Runtime.services(),
    resources: { Time: Clock.start(step) },
    debug: { hostClock }
  })
  if (!made.ok) throw new Error("failed")
  return { runtime: made.value, schedules: { simulate: unsaveableSim }, hostClock }
}

const makeSaved = (_playback: Replay.Playback) => {
  const hostClock = HostClock.test()
  const made = SavedGame.Runtime.make({
    services: SavedGame.Runtime.services(),
    resources: { Time: Clock.start(step) },
    debug: { hostClock }
  })
  if (!made.ok) throw new Error("failed")
  return { runtime: made.value, schedules: { simulate: savedSim }, hostClock }
}

describe("Fuzz type-constraint coverage", () => {
  it("rejects non-encoding codecs in Fuzz.seats", () => {
    const transformOnly = z.string().transform((s) => ({ dx: s.length }))
    Fuzz.seats(SeatsSvc, {
      // @ts-expect-error give it a ~encode schema back to the saved form
      codec: transformOnly,
      count: 2,
      generate: () => ({ dx: 0 }),
      idle: { dx: 0 }
    })
  })

  it("rejects wrong generate, idle, and left values in Fuzz.seats", () => {
    const ok = Fuzz.seats(SeatsSvc, {
      codec: SeatInput,
      count: 2,
      generate: () => ({ dx: 1 }),
      idle: { dx: 0 },
      left: { dx: 0 }
    })
    expect(ok).type.toBe<Fuzz.Seats<"FuzzMut/Seats", { dx: number }>>()

    Fuzz.seats(SeatsSvc, {
      codec: SeatInput,
      count: 2,
      // @ts-expect-error Type 'string' is not assignable to type 'number'
      generate: () => ({ dx: "bad" }),
      idle: { dx: 0 }
    })
    Fuzz.seats(SeatsSvc, {
      codec: SeatInput,
      count: 2,
      generate: () => ({ dx: 0 }),
      // @ts-expect-error Type 'string' is not assignable to type 'number'
      idle: { dx: "bad" }
    })
    Fuzz.seats(SeatsSvc, {
      codec: SeatInput,
      count: 2,
      generate: () => ({ dx: 0 }),
      idle: { dx: 0 },
      // @ts-expect-error Type 'string' is not assignable to type 'number'
      left: { dx: "bad" }
    })
  })

  it("rejects unsaveable worlds when Fuzz.run uses network", () => {
    const seats = Fuzz.seats(SeatsSvc, {
      codec: SeatInput,
      count: 2,
      generate: () => ({ dx: 0 }),
      idle: { dx: 0 }
    })
    // @ts-expect-error FuzzMut/Unsaveable needs a schema
    Fuzz.run(makeUnsaveable, {
      schedule: "simulate",
      inputs: [seats],
      frames: 10,
      seed: 1,
      network: { seed: 1, latencyMS: 20, step }
    })
  })

  it("rejects an unknown setup schedule name in Fuzz.run", () => {
    const pad = Fuzz.input(PadSvc, {
      generate: () => ({ x: 0 }),
      neutral: { x: 0 }
    })
    Fuzz.run(makeSaved, {
      schedule: "simulate",
      // @ts-expect-error Type '"missing"' is not assignable to type '"simulate"'
      setup: "missing",
      inputs: [pad],
      frames: 10,
      seed: 1
    })
  })
})
