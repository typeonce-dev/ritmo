/**
 * A release runtime makes nothing for the `write-past-count` and
 * `non-number-written` lints.
 *
 * Both are found by a column watch the runtime hands its world. This pins
 * that only a debug runtime hands one over: `World.column-watch.test.ts` then
 * shows that a world with no watch notes and calls nothing, and
 * `Runtime.past-count.test.ts` that the same stray writes leave the same
 * world on both.
 */
import { describe, expect, it, vi } from "vitest"
import { Debug, Descriptor, HostClock, Schema } from "@typeonce/ritmo"

const made = vi.hoisted(() => ({ worlds: [] as Array<ReadonlyArray<unknown>> }))

vi.mock("../src/internal/world.ts", async (original) => {
  const actual = await original<typeof import("../src/internal/world.ts")>()
  return {
    ...actual,
    makeWorld: (...args: Parameters<typeof actual.makeWorld>) => {
      made.worlds.push(args)
      return actual.makeWorld(...args)
    }
  }
})

const Hp = Descriptor.TransientComponent(0)("WatchRelease/Hp")
const Root = Schema.defineRoot("WatchRelease")
const Game = Schema.bind(Schema.fragment({ components: { Hp } }), Root)

describe("the column watch a runtime hands its world", () => {
  it("is none for a release runtime, and one for a debug runtime", () => {
    made.worlds.length = 0
    expect(Game.Runtime.make({ services: Game.Runtime.services() }).ok).toBe(true)
    expect(made.worlds).toHaveLength(1)
    // makeWorld(schema, lifecycleCapacity, debugConfig)
    expect(made.worlds[0]![2]).toBeUndefined()

    expect(Game.Runtime.make({ services: Game.Runtime.services(), debug: Debug.enable({ hostClock: HostClock.test() }) }).ok).toBe(true)
    expect(made.worlds).toHaveLength(2)
    expect(made.worlds[1]![2]).toMatchObject({
      freezesValues: true,
      columnWatch: { pastCount: expect.any(Function), nonNumber: expect.any(Function) }
    })
  })
})
