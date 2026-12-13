/**
 * Correct code that reads how many batches a query has and means it: storage
 * statistics, a debug overlay, a fast path for one batch, one slot of scratch
 * for each batch, a test's claims. `no-batch-count-as-entity-count` reports
 * none of it.
 */
import { deepStrictEqual, ok, strictEqual } from "node:assert"
import * as assert from "node:assert/strict"

import { Alive, BatchCount, Fill, Game, LastBatchCount, Overlaps, Overlay, Resplit, Storage, Units, Walls } from "./game.ts"

/** Stores the number of batches under a name that says so, and tells the game when storage split or merged. */
export const TrackStorage = Game.System("Corpus/TrackStorage", {
  queries: { units: Units },
  resources: { batchCount: Game.System.writeResource(BatchCount), lastBatchCount: Game.System.writeResource(LastBatchCount) },
  events: { resplit: Game.System.writeEvent(Resplit) }
}, ({ queries, resources, events }) => {
  resources.batchCount.set(queries.units.each().length)
  const n = queries.units.each().length
  if (n !== resources.lastBatchCount.get()) {
    events.resplit.emit({ from: resources.lastBatchCount.get(), to: n })
    resources.lastBatchCount.set(n)
  }
})

/** The text of the debug overlay: the words beside each number say what it counts. */
export const DrawOverlay = Game.System("Corpus/DrawOverlay", {
  local: () => ({ overlay: "", lines: new Array<string>() }),
  queries: { units: Units, walls: Walls },
  resources: { overlay: Game.System.writeResource(Overlay) }
}, ({ queries, resources, local }) => {
  local.lines.length = 0
  local.lines.push("unit batches: " + queries.units.each().length)
  local.lines.push(`walls: ${queries.walls.count()} in ${queries.walls.each().length} batches`)
  local.overlay = "Chunks: " + (queries.units.each().length + queries.walls.each().length)
  resources.overlay.set(local.lines.join("\n") + "\n" + local.overlay)
})

/** A history of how storage was split, kept in fields named for it. */
export const RecordStorage = Game.System("Corpus/RecordStorage", {
  local: () => ({
    frame: 0,
    batchHistory: new Array<number>(),
    batchesByQuery: new Map<string, number>(),
    chunkCounts: new Array<number>(),
    batches: { units: 0, walls: 0 }
  }),
  queries: { units: Units, walls: Walls }
}, ({ queries, local }) => {
  const n = queries.units.each().length
  local.batchHistory.push(n)
  local.batchesByQuery.set("units", n)
  local.chunkCounts[local.frame] = n
  local.batches.units = n
  local.batches.walls = queries.walls.each().length
  local.frame += 1
})

/** Counts the living units; with one batch there is nothing to add up across batches. */
export const CountAlive = Game.System("Corpus/CountAlive", {
  queries: { units: Units },
  resources: { alive: Game.System.writeResource(Alive) }
}, ({ queries, resources }) => {
  const living = (count: number, health: { readonly [row: number]: number }): number => {
    let alive = 0
    for (let i = 0; i < count; i++) if (health[i]! > 0) alive++
    return alive
  }
  if (queries.units.each().length === 1) {
    const [only] = queries.units.each()
    if (only !== undefined) resources.alive.set(living(only.count, only.health))
    return
  }
  let alive = 0
  for (const { count, health } of queries.units.each()) alive += living(count, health)
  resources.alive.set(alive)
})

/** The ids of every unit in order: batches are each in order, so only more than one needs a sort. */
export const OrderUnits = Game.System("Corpus/OrderUnits", {
  local: () => ({ order: new Array<number>() }),
  queries: { units: Units }
}, ({ queries, local }) => {
  const needsMerge = queries.units.each().length > 1
  local.order.length = 0
  for (const { count, entities } of queries.units.each()) {
    for (let i = 0; i < count; i++) local.order.push(entities[i]!)
  }
  if (needsMerge) local.order.sort((a, b) => a - b)
})

/** Counts the walls wider than they are tall, by how the walls are stored. */
export const CountWideWalls = Game.System("Corpus/CountWideWalls", {
  queries: { walls: Walls },
  resources: { overlaps: Game.System.writeResource(Overlaps) }
}, ({ queries, resources }) => {
  switch (queries.walls.each().length) {
    case 0:
      resources.overlaps.set(0)
      return
    case 1: {
      const [walls] = queries.walls.each()
      let wide = 0
      for (let i = 0; walls !== undefined && i < walls.count; i++) if (walls.box[i]!.width > walls.box[i]!.height) wide++
      resources.overlaps.set(wide)
      return
    }
    default: {
      let wide = 0
      for (const { count, box } of queries.walls.each()) {
        for (let i = 0; i < count; i++) if (box[i]!.width > box[i]!.height) wide++
      }
      resources.overlaps.set(wide)
    }
  }
})

const makeScratch = (batchCount: number): Float64Array => new Float64Array(batchCount)

/** The largest batch and the unit in the middle of storage, from one slot of scratch for each batch. */
export const MeasureStorage = Game.System("Corpus/MeasureStorage", {
  queries: { units: Units },
  resources: { storage: Game.System.writeResource(Storage), alive: Game.System.writeResource(Alive) }
}, ({ queries, resources }) => {
  // Where each batch starts in a flat list of every unit: one entry for each batch, and one for the end.
  const offsets = new Uint32Array(queries.units.each().length + 1)
  const sums = makeScratch(queries.units.each().length)
  let k = 0
  for (const { count, health } of queries.units.each()) {
    offsets[k + 1] = offsets[k]! + count
    for (let i = 0; i < count; i++) sums[k] = sums[k]! + health[i]!
    k++
  }
  let largest = 0
  for (let at = 0; at < k; at++) largest = Math.max(largest, offsets[at + 1]! - offsets[at]!)
  const { length: batchCount } = queries.units.each()
  const average = batchCount === 0 ? 0 : offsets[k]! / batchCount
  resources.storage.set({ batches: batchCount, entities: offsets[k]!, largest, average })

  // The batch in the middle of storage.
  const mid = Math.floor(queries.units.each().length / 2)
  const middle = queries.units.each()[mid]
  if (middle !== undefined) resources.alive.set(middle.count)
})

/** Scratch buffers, one for each batch, grown when storage splits and kept across frames. */
export const FillBuffers = Game.System("Corpus/FillBuffers", {
  local: () => ({ buffers: new Array<Float32Array>(), sums: new Float64Array(0) }),
  queries: { units: Units }
}, ({ queries, local }) => {
  while (local.buffers.length < queries.units.each().length) local.buffers.push(new Float32Array(4096))
  for (let k = local.buffers.length; k < queries.units.each().length; k++) local.buffers.push(new Float32Array(4096))
  if (queries.units.each().length !== local.sums.length) local.sums = new Float64Array(queries.units.each().length)
  let k = 0
  for (const { count, health } of queries.units.each()) {
    const buffer = local.buffers[k]!
    let sum = 0
    for (let i = 0; i < count; i++) {
      buffer[i] = health[i]!
      sum += health[i]!
    }
    local.sums[k] = sum
    k++
  }
})

/** Work too heavy to do for every unit at once: one batch each frame in turn, then a quarter of storage. */
export const SliceWork = Game.System("Corpus/SliceWork", {
  local: () => ({ cursor: 0, next: 0, progress: "" }),
  queries: { units: Units },
  resources: { alive: Game.System.writeResource(Alive) }
}, ({ queries, resources, local }) => {
  if (queries.units.each().length === 0) return
  local.cursor = (local.cursor + 1) % queries.units.each().length
  const batch = queries.units.each()[local.cursor]
  local.progress = `${local.cursor + 1}/${queries.units.each().length}`
  if (batch !== undefined) resources.alive.set(batch.count)

  const perFrame = Math.ceil(queries.units.each().length / 4)
  for (let k = local.next; k < local.next + perFrame; k++) {
    const turn = queries.units.each()[k % queries.units.each().length]
    if (turn !== undefined) resources.alive.update((alive) => alive + turn.count)
  }
  local.next += perFrame
})

/** How full storage is. The code counts the entities beside the batches, so it tells the two numbers apart. */
export const MeasureFill = Game.System("Corpus/MeasureFill", {
  queries: { units: Units },
  resources: { fill: Game.System.writeResource(Fill) }
}, ({ queries, resources }) => {
  if (queries.units.each().length * 4096 < queries.units.count()) throw new Error("more units than storage holds")
  const fill = queries.units.count() / Math.max(1, queries.units.each().length * 4096)
  resources.fill.set(fill)
  queries.units.each().forEach((_, k) => {
    if (k === 0) resources.fill.set((k + 1) / queries.units.each().length)
  })
})

/** What the debug panel reads: named for batches, so every number in it is one. */
export const ReadBatches = Game.Inspector("Debug/Batches", { queries: { units: Units, walls: Walls } }, ({ queries }) => ({
  units: queries.units.each().length,
  walls: queries.walls.each().length
}))

export const ReadChunkUse = Game.Inspector("Debug/ChunkUse", { queries: { units: Units } }, ({ queries }) => {
  const used = queries.units.each().length
  const entities = queries.units.count()
  return { used, perChunk: used === 0 ? 0 : entities / used }
})

/** A test's claims about how a world of 5000 units and 3 walls is stored, under each name `node:assert` gives them. */
export const CheckStorage = Game.Inspector("Corpus/CheckStorage", { queries: { units: Units, walls: Walls } }, ({ queries }) => {
  strictEqual(queries.units.each().length, 2)
  deepStrictEqual([queries.walls.each().length], [1])
  ok(queries.units.each().length < queries.units.count())
  assert.strictEqual(queries.walls.each().length, 1)
  assert.notEqual(queries.units.each().length, queries.units.count())
  assert.ok(queries.units.each().length >= 2)
  return queries.units.count()
})
