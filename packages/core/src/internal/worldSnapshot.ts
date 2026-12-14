/**
 * World snapshot/restore/iteration helpers, imported only by `Snapshot` and
 * `Debug` (`forEachLiveChunkRow`). A release game that does not use snapshots
 * never bundles `exportEntities`, `exportRelations`, `exportScopes`,
 * `replaceAll`, or `spawnEntityFlat`.
 */
import type { Chunk, ComponentDescriptor, WorldState } from "./world.ts"
import { CHUNK_CAP, REPR_F64, bumpRelation, destroyEntity, forgetLog, pushF64, readChunkValue, spawnSorted } from "./world.ts"

/** Collects all live chunks sorted by their minimum id and visits every entity in ascending id order. */
export const forEachLiveChunkRow = (
  w: WorldState,
  visit: (chunk: Chunk, row: number, id: number) => void
): void => {
  if (w.liveEntityCount === 0) return
  const archetypes = w.archetypes
  const liveChunks: Array<Chunk> = []
  for (let a = 0; a < archetypes.length; a++) {
    const chs = archetypes[a]!.chunks
    for (let c = 0; c < chs.length; c++) {
      if (chs[c]!.len > 0) liveChunks.push(chs[c]!)
    }
  }
  if (liveChunks.length === 0) return
  if (liveChunks.length === 1) {
    const ch = liveChunks[0]!
    for (let r = 0; r < ch.len; r++) visit(ch, r, ch.ids[r]!)
    return
  }
  liveChunks.sort((a, b) => a.ids[0]! - b.ids[0]!)
  let overlapping = false
  for (let i = 1; i < liveChunks.length; i++) {
    const prev = liveChunks[i - 1]!
    if (prev.ids[prev.len - 1]! >= liveChunks[i]!.ids[0]!) {
      overlapping = true
      break
    }
  }
  if (!overlapping) {
    for (let i = 0; i < liveChunks.length; i++) {
      const ch = liveChunks[i]!
      for (let r = 0; r < ch.len; r++) visit(ch, r, ch.ids[r]!)
    }
    return
  }
  const cursors = new Int32Array(liveChunks.length)
  while (true) {
    let bestIdx = -1
    let bestId = Infinity
    for (let i = 0; i < liveChunks.length; i++) {
      const ch = liveChunks[i]!
      const cur = cursors[i]!
      if (cur < ch.len) {
        const id = ch.ids[cur]!
        if (id < bestId) {
          bestId = id
          bestIdx = i
        }
      }
    }
    if (bestIdx === -1) break
    const ch = liveChunks[bestIdx]!
    const row = cursors[bestIdx]!
    cursors[bestIdx] = row + 1
    visit(ch, row, bestId)
  }
}

export const exportEntities = (
  w: WorldState,
  skip: (descriptor: ComponentDescriptor) => boolean
): Array<{ readonly id: number; readonly components: Record<string, unknown> }> => {
  const out: Array<{ readonly id: number; readonly components: Record<string, unknown> }> = []
  const descriptors = w.descriptors
  forEachLiveChunkRow(w, (chunk, row, id) => {
    const components: Record<string, unknown> = {}
    const ords = chunk.arch.ordinals
    for (let k = 0; k < ords.length; k++) {
      const ord = ords[k]!
      const desc = descriptors[ord]!
      if (!skip(desc)) components[desc.name] = readChunkValue(w, chunk, row, ord)
    }
    out.push({ id, components })
  })
  return out
}

export const exportRelations = (
  w: WorldState
): Record<string, Array<readonly [number, ReadonlyArray<number>]>> => {
  const exported: Record<string, Array<readonly [number, ReadonlyArray<number>]>> = {}
  for (const relation of w.relationDefinitions) {
    const map = w.relatedSources.get(relation.key)
    exported[relation.name] = map === undefined || map.size === 0
      ? []
      : [...map.entries()]
          .sort(([left], [right]) => left - right)
          .map(([target, sources]) => [target, [...sources]] as const)
  }
  return exported
}

export const exportScopes = (w: WorldState): Array<readonly [symbol, ReadonlyArray<number>]> =>
  w.scopeMembers.size === 0
    ? []
    : [...w.scopeMembers]
        .sort(([left], [right]) => (left.description ?? "") < (right.description ?? "") ? -1 : (left.description ?? "") > (right.description ?? "") ? 1 : 0)
        .map(([key, members]) => [key, [...members].sort((left, right) => left - right)] as const)

export const replaceAll = (w: WorldState): void => {
  w.timeline += 1
  if (w.hooks !== undefined) {
    const listener = w.droppedEdge
    w.droppedEdge = undefined
    for (let i = 0; i < w.removedLogs.length; i++) if (w.removedLogs[i] !== undefined) forgetLog(w.removedLogs[i]!)
    forgetLog(w.despawnedLog)
    w.recording = false
    const ids: Array<number> = []
    forEachLiveChunkRow(w, (_ch, _r, id) => ids.push(id))
    for (let i = 0; i < ids.length; i++) destroyEntity(w, ids[i]!)
    w.recording = true
    w.droppedEdge = listener
    w.replacedAt = w.tick
    return
  }
  for (let i = 0; i < w.removedLogs.length; i++) if (w.removedLogs[i] !== undefined) forgetLog(w.removedLogs[i]!)
  forgetLog(w.despawnedLog)
  const { locChunkPages, locRowPages, locPageCounts, freeLocChunkPages, freeLocRowPages, chunksById, archetypes, descriptors, memberCounts, componentVersions } = w
  for (let p = 0; p < locChunkPages.length; p++) {
    const cPage = locChunkPages[p]
    const rPage = locRowPages[p]
    if (cPage !== undefined && freeLocChunkPages.length < 64) {
      cPage.fill(-1)
      freeLocChunkPages.push(cPage)
    }
    if (rPage !== undefined && freeLocRowPages.length < 64) {
      freeLocRowPages.push(rPage)
    }
    locChunkPages[p] = undefined
    locRowPages[p] = undefined
    locPageCounts[p] = 0
  }
  locChunkPages.length = 0
  locRowPages.length = 0
  locPageCounts.length = 0
  w.sparseLoc.clear()
  w.liveEntityCount = 0
  for (let a = 0; a < archetypes.length; a++) {
    const arch = archetypes[a]!
    for (let c = 0; c < arch.chunks.length; c++) {
      const ch = arch.chunks[c]!
      ch.live = false
      ch.rowDirDirty = false
      ch.rowDirLookups = 0
      chunksById[ch.id] = undefined
      if (ch.ids instanceof Float64Array && ch.ids.length === CHUNK_CAP) pushF64(w, ch.ids)
      for (let k = 0; k < ch.cols.length; k++) {
        if (arch.colRepr[k] === REPR_F64) {
          const col = ch.cols[k] as Float64Array
          if (col.length === CHUNK_CAP) pushF64(w, col)
        }
      }
    }
    arch.chunks.length = 0
    arch.entityCount = 0
    arch.chunkEpoch += 1
  }
  w.dirtyRowChunkCount = 0
  chunksById.length = 0
  w.freeChunkIds.length = 0
  w.retiredChunkIds.clear()
  for (let ord = 0; ord < descriptors.length; ord++) {
    memberCounts[ord] = 0
    componentVersions[ord] = componentVersions[ord]! + 1
  }
  w.entitiesVersion += 1
  w.structEpoch += 1
  if (w.activeRelations > 0) {
    for (const key of w.relationTargets.keys()) bumpRelation(w, key)
    w.relationTargets.clear()
    w.relatedSources.clear()
    w.activeRelations = 0
  }
  if (w.scopeByEntity.size > 0) {
    w.scopeByEntity.clear()
    w.scopeMembers.clear()
  }
  w.replacedAt = w.tick
}

/** Zero-allocation entity spawn from flat `(ords, vals)` slices (used by `restore`). */
export const spawnEntityFlat = (
  w: WorldState,
  id: number,
  flatOrds: ReadonlyArray<number>,
  flatVals: ReadonlyArray<unknown>,
  start: number,
  end: number
): void => {
  const { scratchOrds, scratchVals } = w
  const count = end - start
  scratchOrds.length = count
  scratchVals.length = count
  let sorted = true
  for (let i = 0; i < count; i++) {
    const ord = flatOrds[start + i]!
    if (i > 0 && ord <= scratchOrds[i - 1]!) sorted = false
    scratchOrds[i] = ord
    scratchVals[i] = flatVals[start + i]
  }
  if (!sorted) {
    for (let i = 1; i < count; i++) {
      const ord = scratchOrds[i]!
      const val = scratchVals[i]
      let j = i - 1
      while (j >= 0 && scratchOrds[j]! > ord) {
        scratchOrds[j + 1] = scratchOrds[j]!
        scratchVals[j + 1] = scratchVals[j]
        j -= 1
      }
      scratchOrds[j + 1] = ord
      scratchVals[j + 1] = val
    }
  }
  spawnSorted(w, id)
}
