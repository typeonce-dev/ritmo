import { describe, expect, it } from "vitest"
import { Descriptor, Schema } from "@typeonce/ritmo"
import { CHUNK_CAP, makeWorld } from "@typeonce/ritmo/internal/world"

const Health = Descriptor.TransientComponent(0)("WorldPages/Health")
const Speed = Descriptor.TransientComponent(0)("WorldPages/Speed")
const Name = Descriptor.TransientComponent<string>()("WorldPages/Name")
const Armor = Descriptor.TransientComponent<{ readonly value: number }>()("WorldPages/Armor")
const Root = Schema.defineRoot("WorldPages")
const Game = Schema.bind(Schema.fragment({ components: { Health, Speed, Name, Armor } }), Root)

/** Total live chunks held across every archetype in `world`. */
const liveChunkCount = (world: ReturnType<typeof makeWorld>): number =>
  world.archetypes.reduce((total, arch) => total + arch.chunks.length, 0)

/** Verifies chunk ordering invariants: strictly ascending ids within and across chunks, and accurate directory locations. */
const assertChunkInvariants = (world: ReturnType<typeof makeWorld>): void => {
  for (const arch of world.archetypes) {
    let archCount = 0
    let prevMax = -1
    for (const chunk of arch.chunks) {
      expect(chunk.len).toBeGreaterThan(0)
      expect(chunk.len).toBeLessThanOrEqual(CHUNK_CAP)
      expect(chunk.len).toBeLessThanOrEqual(chunk.cap)
      for (let r = 0; r < chunk.len; r++) {
        const id = chunk.ids[r]!
        if (r === 0 && prevMax >= 0) expect(id).toBeGreaterThan(prevMax)
        if (r > 0) expect(id).toBeGreaterThan(chunk.ids[r - 1]!)
        expect(world.chunkOf(id)).toBe(chunk)
        expect(world.rowOf(id)).toBe(r)
      }
      prevMax = chunk.ids[chunk.len - 1]!
      archCount += chunk.len
    }
    expect(archCount).toBe(arch.entityCount)
  }
}

describe("chunked ordered archetype storage", () => {
  it("reclaims emptied chunks: storage follows live entities, not total ids allocated", () => {
    const world = makeWorld(Game.schema, 64)
    // 1,000 entities alive throughout, replaced every tick: 6,000 ids allocated.
    let alive: Array<number> = []
    for (let tick = 0; tick < 6; tick++) {
      for (const id of alive) world.destroyEntity(id)
      expect(liveChunkCount(world)).toBe(0)
      alive = []
      for (let index = 0; index < 1000; index++) {
        const id = world.allocateEntity()
        world.spawnEntity(id, [[Health, 1], [Speed, 2], [Name, "crowd"], [Armor, { value: 3 }]])
        alive.push(id)
      }
      assertChunkInvariants(world)
    }
    // 1,000 entities fit in a single chunk of CHUNK_CAP (1024).
    expect(liveChunkCount(world)).toBeLessThanOrEqual(2)
    expect(world.recordCount()).toBe(1000)
  })

  it("splits full chunks on mid-range insertions and preserves strict ascending id order and compaction", () => {
    const world = makeWorld(Game.schema, 64)
    const health = world.ordinalOf(Health)
    const name = world.ordinalOf(Name)

    // Fill one chunk completely with even ids: 2, 4, ..., 2 * CHUNK_CAP.
    for (let i = 1; i <= CHUNK_CAP; i++) {
      const id = i * 2
      world.spawnEntity(world.entityIdOf(id), [[Health, id], [Name, `e${id}`]])
    }
    expect(liveChunkCount(world)).toBe(1)
    assertChunkInvariants(world)

    // Insert odd ids right into the middle, forcing a chunk split.
    for (let i = 1; i <= 200; i++) {
      const id = i * 2 + 1
      world.spawnEntity(world.entityIdOf(id), [[Health, id * 10], [Name, `o${id}`]])
    }
    expect(liveChunkCount(world)).toBeGreaterThanOrEqual(2)
    expect(world.recordCount()).toBe(CHUNK_CAP + 200)
    assertChunkInvariants(world)

    // Verify every single value survived shifts and splits intact.
    for (let i = 1; i <= CHUNK_CAP; i++) {
      const id = i * 2
      expect(world.valueAt(id, health)).toBe(id)
      expect(world.valueAt(id, name)).toBe(`e${id}`)
    }
    for (let i = 1; i <= 200; i++) {
      const id = i * 2 + 1
      expect(world.valueAt(id, health)).toBe(id * 10)
      expect(world.valueAt(id, name)).toBe(`o${id}`)
    }

    // Remove the lower half and check compaction and empty-chunk removal.
    for (let i = 1; i <= CHUNK_CAP; i++) world.destroyEntity(i * 2)
    assertChunkInvariants(world)
    expect(world.recordCount()).toBe(200)
    for (let i = 1; i <= 200; i++) {
      const id = i * 2 + 1
      expect(world.valueAt(id, health)).toBe(id * 10)
      expect(world.valueAt(id, name)).toBe(`o${id}`)
    }
  })

  it("widens chunk id storage cleanly for sparse 53-bit entity ids", () => {
    const world = makeWorld(Game.schema, 64)
    const health = world.ordinalOf(Health)
    const low = 7
    const mid = 2 ** 31 + 5
    const high = 2 ** 48 + 99

    world.spawnEntity(world.entityIdOf(low), [[Health, 10]])
    expect(world.chunkOf(low)!.wideIds).toBe(false)

    // Inserting an id >= 2^31 widens the chunk's id buffer to Float64Array.
    world.spawnEntity(world.entityIdOf(high), [[Health, 30]])
    world.spawnEntity(world.entityIdOf(mid), [[Health, 20]])
    expect(world.chunkOf(low)!.wideIds).toBe(true)
    assertChunkInvariants(world)

    const visited: Array<readonly [number, number]> = []
    world.forEachLiveChunkRow((_ch, _row, id) => {
      visited.push([id, world.valueAt(id, health) as number])
    })
    expect(visited).toEqual([[low, 10], [mid, 20], [high, 30]])

    world.destroyEntity(mid)
    world.destroyEntity(high)
    world.destroyEntity(low)
    expect(liveChunkCount(world)).toBe(0)
    expect(world.recordCount()).toBe(0)
  })

  it("restores retired chunks on rewind, over chunks created since for new ids", () => {
    const world = makeWorld(Game.schema, 64)
    const health = world.ordinalOf(Health)
    const first = [1, 2, 3].map((value) => {
      const id = world.allocateEntity()
      world.spawnEntity(id, [[Health, value]])
      return id
    })
    const originalChunk = world.chunkOf(first[0]!)
    const mark = world.takeMark()
    for (const id of first) world.destroyEntity(id)
    expect(liveChunkCount(world)).toBe(0)

    // New ids in the same archetype allocate a fresh chunk.
    const later = [7, 8].map((value) => {
      const id = world.allocateEntity()
      world.spawnEntity(id, [[Health, value]])
      return id
    })
    expect(world.chunkOf(later[0]!)).not.toBe(originalChunk)

    world.rewindToMark(mark)
    expect(world.chunkOf(first[0]!)).toBe(originalChunk)
    expect(first.map((id) => world.valueAt(id, health))).toEqual([1, 2, 3])
    expect(later.map((id) => world.hasRecord(id))).toEqual([false, false])
    assertChunkInvariants(world)

    // The rewound chunk takes removals and releases like any other.
    for (const id of first) world.destroyEntity(id)
    expect(liveChunkCount(world)).toBe(0)
  })

  it("releases chunks created after a mark on rewind", () => {
    const world = makeWorld(Game.schema, 64)
    const mark = world.takeMark()
    world.spawnEntity(world.allocateEntity(), [[Health, 1], [Name, "late"]])
    expect(liveChunkCount(world)).toBe(1)
    world.rewindToMark(mark)
    expect(liveChunkCount(world)).toBe(0)
    expect(world.recordCount()).toBe(0)
  })
})
