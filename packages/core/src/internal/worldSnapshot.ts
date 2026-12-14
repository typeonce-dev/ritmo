/**
 * World snapshot/restore/iteration helpers, imported only by `Snapshot` and
 * `Debug` (`forEachLiveChunkRow`). A release game that does not use snapshots
 * never bundles `exportEntities`, `exportRelations`, `exportScopes`,
 * `replaceAll`, or `spawnEntityFlat`.
 */
import type * as Relation from "./modules/Relation.ts"
import type { Archetype, Chunk, ComponentDescriptor, TickLog, WorldHooks } from "./world.ts"
import { CHUNK_CAP, REPR_F64, appendLog, forgetLog } from "./world.ts"

/** Host access `worldSnapshot` needs from `world.ts`. */
export interface WorldSnapshotHost {
  readonly archetypes: ReadonlyArray<Archetype>
  readonly descriptors: ReadonlyArray<ComponentDescriptor>
  readonly relationDefinitions: ReadonlyArray<Relation.Relation.Any>
  readonly relationTargets: Map<symbol, Map<number, number>>
  readonly relatedSources: Map<symbol, Map<number, Array<number>>>
  readonly scopeMembers: Map<symbol, Set<number>>
  readonly scopeByEntity: Map<number, symbol>
  readonly removedLogs: Array<TickLog | undefined>
  readonly despawnedLog: TickLog
  readonly locChunkPages: Array<Int32Array | undefined>
  readonly locRowPages: Array<Int32Array | undefined>
  readonly locPageCounts: Array<number>
  readonly freeLocChunkPages: Array<Int32Array>
  readonly freeLocRowPages: Array<Int32Array>
  readonly sparseLoc: Map<number, { chunkId: number; row: number }>
  readonly chunksById: Array<Chunk | undefined>
  readonly freeChunkIds: Array<number>
  readonly retiredChunkIds: Map<number, number>
  readonly memberCounts: Array<number>
  readonly componentVersions: Array<number>
  readonly changedLogFrom: Array<number | undefined>
  readonly changedLogs: Array<TickLog | undefined>
  readonly scratchOrds: Array<number>
  readonly scratchVals: Array<unknown>
  readonly getLiveEntityCount: () => number
  readonly setLiveEntityCount: (v: number) => void
  readonly setDirtyRowChunkCount: (v: number) => void
  readonly getTick: () => number
  readonly bumpTimeline: () => void
  readonly bumpEntitiesVersion: () => void
  readonly bumpStructEpoch: () => void
  readonly getActiveRelations: () => number
  readonly setActiveRelations: (v: number) => void
  readonly setReplacedAt: (v: number) => void
  readonly getHooks: () => WorldHooks | undefined
  readonly getDroppedEdge: () => ((sourceId: number, relation: Relation.Relation.Any, targetId: number) => void) | undefined
  readonly setDroppedEdgeRaw: (fn: ((sourceId: number, relation: Relation.Relation.Any, targetId: number) => void) | undefined) => void
  readonly setRecording: (v: boolean) => void
  readonly readChunkValue: (chunk: Chunk, row: number, ordinal: number) => unknown
  readonly destroyEntity: (id: number) => void
  readonly pushF64: (buf: Float64Array) => void
  readonly bumpRelation: (key: symbol) => void
  readonly getOrCreateArchetype: (ords: ReadonlyArray<number>) => Archetype
  readonly insertRowSlot: (arch: Archetype, id: number) => { readonly chunk: Chunk; readonly row: number }
  readonly writeInitComponent: (chunk: Chunk, row: number, ord: number, value: unknown) => void
  readonly setAddedTick: (chunk: Chunk, localComp: number, row: number, t: number) => void
  readonly logForChanged: (ord: number) => TickLog
}

/** Collects all live chunks sorted by their minimum id and visits every entity in ascending id order. */
export const forEachLiveChunkRow = (
  host: WorldSnapshotHost,
  visit: (chunk: Chunk, row: number, id: number) => void
): void => {
  if (host.getLiveEntityCount() === 0) return
  const archetypes = host.archetypes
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
  host: WorldSnapshotHost,
  skip: (descriptor: ComponentDescriptor) => boolean
): Array<{ readonly id: number; readonly components: Record<string, unknown> }> => {
  const out: Array<{ readonly id: number; readonly components: Record<string, unknown> }> = []
  const descriptors = host.descriptors
  forEachLiveChunkRow(host, (chunk, row, id) => {
    const components: Record<string, unknown> = {}
    const ords = chunk.arch.ordinals
    for (let k = 0; k < ords.length; k++) {
      const ord = ords[k]!
      const desc = descriptors[ord]!
      if (!skip(desc)) components[desc.name] = host.readChunkValue(chunk, row, ord)
    }
    out.push({ id, components })
  })
  return out
}

export const exportRelations = (
  host: WorldSnapshotHost
): Record<string, Array<readonly [number, ReadonlyArray<number>]>> => {
  const exported: Record<string, Array<readonly [number, ReadonlyArray<number>]>> = {}
  for (const relation of host.relationDefinitions) {
    const map = host.relatedSources.get(relation.key)
    exported[relation.name] = map === undefined || map.size === 0
      ? []
      : [...map.entries()]
          .sort(([left], [right]) => left - right)
          .map(([target, sources]) => [target, [...sources]] as const)
  }
  return exported
}

export const exportScopes = (host: WorldSnapshotHost): Array<readonly [symbol, ReadonlyArray<number>]> =>
  host.scopeMembers.size === 0
    ? []
    : [...host.scopeMembers]
        .sort(([left], [right]) => (left.description ?? "") < (right.description ?? "") ? -1 : (left.description ?? "") > (right.description ?? "") ? 1 : 0)
        .map(([key, members]) => [key, [...members].sort((left, right) => left - right)] as const)

export const replaceAll = (host: WorldSnapshotHost): void => {
  host.bumpTimeline()
  if (host.getHooks() !== undefined) {
    const listener = host.getDroppedEdge()
    host.setDroppedEdgeRaw(undefined)
    for (let i = 0; i < host.removedLogs.length; i++) if (host.removedLogs[i] !== undefined) forgetLog(host.removedLogs[i]!)
    forgetLog(host.despawnedLog)
    host.setRecording(false)
    const ids: Array<number> = []
    forEachLiveChunkRow(host, (_ch, _r, id) => ids.push(id))
    for (let i = 0; i < ids.length; i++) host.destroyEntity(ids[i]!)
    host.setRecording(true)
    host.setDroppedEdgeRaw(listener)
    host.setReplacedAt(host.getTick())
    return
  }
  for (let i = 0; i < host.removedLogs.length; i++) if (host.removedLogs[i] !== undefined) forgetLog(host.removedLogs[i]!)
  forgetLog(host.despawnedLog)
  const { locChunkPages, locRowPages, locPageCounts, freeLocChunkPages, freeLocRowPages, chunksById, archetypes, descriptors, memberCounts, componentVersions } = host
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
  host.sparseLoc.clear()
  host.setLiveEntityCount(0)
  for (let a = 0; a < archetypes.length; a++) {
    const arch = archetypes[a]!
    for (let c = 0; c < arch.chunks.length; c++) {
      const ch = arch.chunks[c]!
      ch.live = false
      ch.rowDirDirty = false
      ch.rowDirLookups = 0
      chunksById[ch.id] = undefined
      if (ch.ids instanceof Float64Array && ch.ids.length === CHUNK_CAP) host.pushF64(ch.ids)
      for (let k = 0; k < ch.cols.length; k++) {
        if (arch.colRepr[k] === REPR_F64) {
          const col = ch.cols[k] as Float64Array
          if (col.length === CHUNK_CAP) host.pushF64(col)
        }
      }
    }
    arch.chunks.length = 0
    arch.entityCount = 0
    arch.chunkEpoch += 1
  }
  host.setDirtyRowChunkCount(0)
  chunksById.length = 0
  host.freeChunkIds.length = 0
  host.retiredChunkIds.clear()
  for (let ord = 0; ord < descriptors.length; ord++) {
    memberCounts[ord] = 0
    componentVersions[ord] = componentVersions[ord]! + 1
  }
  host.bumpEntitiesVersion()
  host.bumpStructEpoch()
  if (host.getActiveRelations() > 0) {
    for (const key of host.relationTargets.keys()) host.bumpRelation(key)
    host.relationTargets.clear()
    host.relatedSources.clear()
    host.setActiveRelations(0)
  }
  if (host.scopeByEntity.size > 0) {
    host.scopeByEntity.clear()
    host.scopeMembers.clear()
  }
  host.setReplacedAt(host.getTick())
}

/** Zero-allocation entity spawn from flat `(ords, vals)` slices (used by `restore`). */
export const spawnEntityFlat = (
  host: WorldSnapshotHost,
  id: number,
  flatOrds: ReadonlyArray<number>,
  flatVals: ReadonlyArray<unknown>,
  start: number,
  end: number
): void => {
  const { scratchOrds, scratchVals, changedLogFrom, memberCounts, componentVersions, descriptors } = host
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
  const tick = host.getTick()
  const arch = host.getOrCreateArchetype(scratchOrds)
  const { chunk, row } = host.insertRowSlot(arch, id)
  for (let i = 0; i < count; i++) {
    const ord = scratchOrds[i]!
    host.writeInitComponent(chunk, row, ord, scratchVals[i])
    host.setAddedTick(chunk, i, row, tick)
    if (changedLogFrom[ord] !== undefined) {
      appendLog(host.logForChanged(ord), id, tick)
    }
    memberCounts[ord] = memberCounts[ord]! + 1
    componentVersions[ord] = componentVersions[ord]! + 1
  }
  host.bumpEntitiesVersion()
  const hooks = host.getHooks()
  if (hooks !== undefined) {
    const written: Record<string, unknown> = {}
    for (let i = 0; i < count; i++) {
      written[descriptors[scratchOrds[i]!]!.name] = scratchVals[i]
    }
    hooks.spawned(id, written)
  }
}
