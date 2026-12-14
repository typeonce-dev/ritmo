import { describe, expect, it } from "vitest"
import { Descriptor, Schema } from "@typeonce/ritmo"
import * as Streams from "@typeonce/ritmo/internal/streams"
import { keptStream, markStream, releaseStream, rewindStream } from "@typeonce/ritmo/internal/streamsCheckpoints"
import { advanceFrame, advanceTick, allocateEntity, destroyEntity, makeWorld, spawnEntity } from "@typeonce/ritmo/internal/world"
import { attachWorldCheckpoints } from "@typeonce/ritmo/internal/worldCheckpoints"
import { attachWorldLifecycle } from "@typeonce/ritmo/internal/worldLifecycle"

/**
 * What a held checkpoint keeps of the message and despawn logs after they
 * drop it. A rewind brings back only what the log held when a checkpoint was
 * taken, so one checkpoint held for long (a level retry, an undo) keeps no
 * more than that, however much is published after it.
 */

const Pos = Descriptor.TransientComponent(0)("Graves/Pos")
const Root = Schema.defineRoot("Graves")
const Game = Schema.bind(Schema.fragment({ components: { Pos } }), Root)
const Hit = Symbol("Graves/Hit")

describe("a held checkpoint keeps of the message log", () => {
  /** A log with no reader that drops every batch but the newest: one batch per tick. */
  const publish = (streams: Streams.Streams<number>, from: number, to: number): void => {
    for (let tick = from; tick < to; tick++) {
      streams.append(Hit, tick, [tick])
      streams.trim(tick - 1)
    }
  }

  it("only the batches published before it", () => {
    const streams = Streams.make<number>(1024)
    publish(streams, 1, 4)
    const mark = markStream(streams)
    publish(streams, 4, 50)
    expect(keptStream(streams, Hit)).toBe(1)
    rewindStream(streams, mark, 3)
    expect(streams.since(Hit, 0)).toEqual([3])
    expect(keptStream(streams, Hit)).toBe(0)
  })

  it("the batches published up to the newest one, for the oldest one", () => {
    const streams = Streams.make<number>(1024)
    publish(streams, 1, 4)
    const older = markStream(streams)
    publish(streams, 4, 10)
    markStream(streams)
    publish(streams, 10, 50)
    // Ticks 3 and 9, in the log when the older and the newer were taken.
    expect(keptStream(streams, Hit)).toBe(2)
    // With the newer one released, tick 9 is past the newest held.
    releaseStream(streams, [older])
    expect(keptStream(streams, Hit)).toBe(1)
    rewindStream(streams, older, 3)
    expect(streams.since(Hit, 0)).toEqual([3])
  })

  it("brings back every batch a rewind to the newer one needs, after an older one", () => {
    const streams = Streams.make<number>(1024)
    publish(streams, 1, 4)
    markStream(streams)
    publish(streams, 4, 10)
    const newer = markStream(streams)
    publish(streams, 10, 50)
    rewindStream(streams, newer, 9)
    expect(streams.since(Hit, 0)).toEqual([9])
  })
})

describe("a held checkpoint keeps of the despawn log", () => {
  it("only the records made before it", () => {
    const world = makeWorld(Game.schema, 1024)
    const lifecycle = attachWorldLifecycle(world)
    const cp = attachWorldCheckpoints(world)
    /** One frame with no reader: despawns one entity, and drops all but the newest record. */
    const despawnOne = (): number => {
      advanceTick(world)
      const id = allocateEntity(world)
      spawnEntity(world, id, [])
      destroyEntity(world, id)
      advanceFrame(world)
      return id
    }
    despawnOne()
    despawnOne()
    const before = despawnOne()
    const mark = cp.takeMark()
    for (let frame = 0; frame < 50; frame++) despawnOne()
    expect(cp.keptLifecycleEntries()).toBe(1)
    cp.rewindToMark(mark)
    expect(lifecycle.despawnedSince(0)).toEqual([before])
    expect(cp.keptLifecycleEntries()).toBe(0)
  })
})
