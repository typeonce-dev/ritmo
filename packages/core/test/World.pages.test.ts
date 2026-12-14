import { describe, expect, it } from "vitest"
import { Descriptor, Schema } from "@typeonce/ritmo"
import {
  CHUNK_CAP,
  allocateEntity,
  chunkOf,
  destroyBatch,
  destroyEntity,
  entityIdOf,
  getRow,
  makeWorld,
  ordinalOf,
  spawnEntity,
  valueAt
} from "@typeonce/ritmo/internal/world"
import { attachWorldCheckpoints } from "@typeonce/ritmo/internal/worldCheckpoints"
import { forEachLiveChunkRow } from "@typeonce/ritmo/internal/worldSnapshot"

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
        expect(chunkOf(world, id)).toBe(chunk)
        expect(getRow(world, id)).toBe(r)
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
      for (const id of alive) destroyEntity(world, id)
      expect(liveChunkCount(world)).toBe(0)
      alive = []
      for (let index = 0; index < 1000; index++) {
        const id = allocateEntity(world)
        spawnEntity(world, id, [[Health, 1], [Speed, 2], [Name, "crowd"], [Armor, { value: 3 }]])
        alive.push(id)
      }
      assertChunkInvariants(world)
    }
    // 1,000 entities fit in a single chunk of CHUNK_CAP (1024).
    expect(liveChunkCount(world)).toBeLessThanOrEqual(2)
    expect(world.liveEntityCount).toBe(1000)
  })

  it("splits full chunks on mid-range insertions and preserves strict ascending id order and compaction", () => {
    const world = makeWorld(Game.schema, 64)
    const health = ordinalOf(world, Health)
    const name = ordinalOf(world, Name)

    // Fill one chunk completely with even ids: 2, 4, ..., 2 * CHUNK_CAP.
    for (let i = 1; i <= CHUNK_CAP; i++) {
      const id = i * 2
      spawnEntity(world, entityIdOf(id), [[Health, id], [Name, `e${id}`]])
    }
    expect(liveChunkCount(world)).toBe(1)
    assertChunkInvariants(world)

    // Insert odd ids right into the middle, forcing a chunk split.
    for (let i = 1; i <= 200; i++) {
      const id = i * 2 + 1
      spawnEntity(world, entityIdOf(id), [[Health, id * 10], [Name, `o${id}`]])
    }
    expect(liveChunkCount(world)).toBeGreaterThanOrEqual(2)
    expect(world.liveEntityCount).toBe(CHUNK_CAP + 200)
    assertChunkInvariants(world)

    // Verify every single value survived shifts and splits intact.
    for (let i = 1; i <= CHUNK_CAP; i++) {
      const id = i * 2
      expect(valueAt(world, id, health)).toBe(id)
      expect(valueAt(world, id, name)).toBe(`e${id}`)
    }
    for (let i = 1; i <= 200; i++) {
      const id = i * 2 + 1
      expect(valueAt(world, id, health)).toBe(id * 10)
      expect(valueAt(world, id, name)).toBe(`o${id}`)
    }

    // Remove the lower half and check compaction and empty-chunk removal.
    for (let i = 1; i <= CHUNK_CAP; i++) destroyEntity(world, i * 2)
    assertChunkInvariants(world)
    expect(world.liveEntityCount).toBe(200)
    for (let i = 1; i <= 200; i++) {
      const id = i * 2 + 1
      expect(valueAt(world, id, health)).toBe(id * 10)
      expect(valueAt(world, id, name)).toBe(`o${id}`)
    }
  })

  it("widens chunk id storage cleanly for sparse 53-bit entity ids", () => {
    const world = makeWorld(Game.schema, 64)
    const health = ordinalOf(world, Health)
    const low = 7
    const mid = 2 ** 31 + 5
    const high = 2 ** 48 + 99

    spawnEntity(world, entityIdOf(low), [[Health, 10]])
    expect(chunkOf(world, low)!.wideIds).toBe(false)

    // Inserting an id >= 2^31 widens the chunk's id buffer to Float64Array.
    spawnEntity(world, entityIdOf(high), [[Health, 30]])
    spawnEntity(world, entityIdOf(mid), [[Health, 20]])
    expect(chunkOf(world, low)!.wideIds).toBe(true)
    assertChunkInvariants(world)

    const visited: Array<readonly [number, number]> = []
    forEachLiveChunkRow(world, (_ch, _row, id) => {
      visited.push([id, valueAt(world, id, health) as number])
    })
    expect(visited).toEqual([[low, 10], [mid, 20], [high, 30]])

    destroyEntity(world, mid)
    destroyEntity(world, high)
    destroyEntity(world, low)
    expect(liveChunkCount(world)).toBe(0)
    expect(world.liveEntityCount).toBe(0)
  })

  it("restores retired chunks on rewind, over chunks created since for new ids", () => {
    const world = makeWorld(Game.schema, 64)
    const cp = attachWorldCheckpoints(world)
    const health = ordinalOf(world, Health)
    const first = [1, 2, 3].map((value) => {
      const id = allocateEntity(world)
      spawnEntity(world, id, [[Health, value]])
      return id
    })
    const originalChunk = chunkOf(world, first[0]!)
    const mark = cp.takeMark()
    for (const id of first) destroyEntity(world, id)
    expect(liveChunkCount(world)).toBe(0)

    // New ids in the same archetype allocate a fresh chunk.
    const later = [7, 8].map((value) => {
      const id = allocateEntity(world)
      spawnEntity(world, id, [[Health, value]])
      return id
    })
    expect(chunkOf(world, later[0]!)).not.toBe(originalChunk)

    cp.rewindToMark(mark)
    expect(chunkOf(world, first[0]!)).toBe(originalChunk)
    expect(first.map((id) => valueAt(world, id, health))).toEqual([1, 2, 3])
    expect(later.map((id) => chunkOf(world, id) !== undefined)).toEqual([false, false])
    assertChunkInvariants(world)

    // The rewound chunk takes removals and releases like any other.
    for (const id of first) destroyEntity(world, id)
    expect(liveChunkCount(world)).toBe(0)
  })

  it("releases chunks created after a mark on rewind", () => {
    const world = makeWorld(Game.schema, 64)
    const cp = attachWorldCheckpoints(world)
    const mark = cp.takeMark()
    spawnEntity(world, allocateEntity(world), [[Health, 1], [Name, "late"]])
    expect(liveChunkCount(world)).toBe(1)
    cp.rewindToMark(mark)
    expect(liveChunkCount(world)).toBe(0)
    expect(world.liveEntityCount).toBe(0)
  })

  it("serves accurate lookups and lazy repair after batch compaction dirties chunk row directories", () => {
    const world = makeWorld(Game.schema, 64)
    const cp = attachWorldCheckpoints(world)
    const health = ordinalOf(world, Health)
    const speed = ordinalOf(world, Speed)
    const ids: Array<number> = []
    for (let i = 0; i < 64; i++) {
      const id = allocateEntity(world)
      spawnEntity(world, id, [[Health, i * 10], [Speed, i]])
      ids.push(id)
    }
    const ch = chunkOf(world, ids[0]!)!
    expect(ch.rowDirDirty).toBe(false)

    // Batch-destroy every 4th entity so surviving rows shift left and mark rowDirDirty.
    const dead = ids.filter((_, idx) => idx % 4 === 0)
    const alive = ids.filter((_, idx) => idx % 4 !== 0)
    destroyBatch(world, dead, 0, dead.length)
    expect(ch.rowDirDirty).toBe(true)

    // First 4 entities (12 lookups < 16 threshold) stay in binary-search mode and return exact values & rows.
    for (let i = 0; i < 4; i++) {
      const id = alive[i]!
      const orig = ids.indexOf(id)
      expect(getRow(world, id)).toBe(i)
      expect(valueAt(world, id, health)).toBe(orig * 10)
      expect(valueAt(world, id, speed)).toBe(orig)
    }
    expect(ch.rowDirDirty).toBe(true)

    // Subsequent batch-destroy on the dirty chunk uses monotone binary search accurately.
    const dead2 = [alive[1]!, alive[7]!, alive[20]!]
    const alive2 = alive.filter((id) => !dead2.includes(id))
    const mark = cp.takeMark()
    destroyBatch(world, dead2, 0, dead2.length)
    expect(ch.rowDirDirty).toBe(true)
    expect(world.liveEntityCount).toBe(alive2.length)

    // Exceeding 16 random lookups triggers one-time lazy directory repair and clears rowDirDirty.
    for (let i = 0; i < alive2.length; i++) {
      const id = alive2[i]!
      expect(getRow(world, id)).toBe(i)
    }
    expect(ch.rowDirDirty).toBe(false)
    assertChunkInvariants(world)

    // Rewinding across a dirty-compacted chunk restores clean directory state.
    cp.rewindToMark(mark)
    expect(ch.rowDirDirty).toBe(false)
    expect(world.liveEntityCount).toBe(alive.length)
    assertChunkInvariants(world)
  })
})
