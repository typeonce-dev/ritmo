/**
 * World checkpoint/rewind implementation, imported only when `Checkpoint` is
 * used. A release game without rollback never bundles this module.
 */
import type {
  Archetype,
  Chunk,
  Grave,
  KeptArch,
  KeptChunkStruct,
  KeptChunkValues,
  KeptLog,
  TickLog,
  WorldMark,
  WorldRewind
} from "./world.ts"
import {
  REPR_F64,
  REPR_OBJ,
  addTo,
  appendLog,
  copyColumn,
  copyIds,
  differs,
  getAddedTick,
  getChangedTick,
  nextChunkCap
} from "./world.ts"

const EMPTY_KEPT_LOG: KeptLog = /*#__PURE__*/ Object.freeze({ base: 0, end: 0, droppedThrough: 0 })
const emptyArray: ReadonlyArray<never> = []
const emptyMap: ReadonlyMap<never, never> = /*#__PURE__*/ new Map<never, never>()
const emptySet: ReadonlySet<never> = /*#__PURE__*/ new Set<never>()

const truncateGrave = (grave: Grave, index: number): void => {
  grave.positions.length = index
  grave.ids.length = index
  grave.ticks.length = index
}

const graveIndexOf = (grave: Grave, position: number): number => {
  let low = 0
  let high = grave.positions.length
  while (low < high) {
    const middle = (low + high) >>> 1
    if (grave.positions[middle]! >= position) high = middle
    else low = middle + 1
  }
  return low
}

const keptLog = (log: TickLog): KeptLog => {
  const end = log.tailPos
  log.grave ??= { positions: [], ids: [], ticks: [], end }
  log.grave.end = end
  return { base: log.base, end, droppedThrough: log.droppedThrough }
}

const rewindLog = (log: TickLog, kept: KeptLog | undefined, collectAfter: boolean): ReadonlyArray<readonly [id: number, tick: number]> => {
  const grave = log.grave
  if (kept !== undefined && log.base === kept.base && log.tailPos === kept.end) {
    if (grave !== undefined) {
      truncateGrave(grave, graveIndexOf(grave, kept.base))
      grave.end = kept.end
    }
    log.droppedThrough = kept.droppedThrough
    return emptyArray
  }
  const after: Array<readonly [number, number]> = []
  const end = kept === undefined ? -1 : kept.end
  const ids: Array<number> = []
  const ticks: Array<number> = []
  if (grave !== undefined) {
    for (let index = 0; index < grave.ids.length; index++) {
      const position = grave.positions[index]!
      if (kept !== undefined && position >= kept.base && position < end) {
        ids.push(grave.ids[index]!)
        ticks.push(grave.ticks[index]!)
      } else if (collectAfter && position >= end) {
        after.push([grave.ids[index]!, grave.ticks[index]!])
      }
    }
  }
  const activeLen = log.tailPos - log.base
  let run = log.runHead
  const head = log.head
  for (let index = 0; index < activeLen; index++) {
    const position = log.base + index
    while (log.runEnds[run]! <= position) run++
    const t = log.runTicks[run]!
    if (position < end) {
      ids.push(log.ids[head + index]!)
      ticks.push(t)
    } else if (collectAfter) {
      after.push([log.ids[head + index]!, t])
    }
  }
  if (kept === undefined) {
    log.base = log.tailPos
    if (grave !== undefined) {
      truncateGrave(grave, 0)
      grave.end = log.base
    }
  } else {
    if (grave !== undefined) {
      truncateGrave(grave, graveIndexOf(grave, kept.base))
      grave.end = kept.end
    }
    log.base = kept.base
    log.droppedThrough = kept.droppedThrough
  }
  log.ids.length = 0
  log.head = 0
  log.runTicks.length = 0
  log.runEnds.length = 0
  log.runHead = 0
  log.tailPos = log.base
  for (let index = 0; index < ids.length; index++) {
    appendLog(log, ids[index]!, ticks[index]!)
  }
  return after
}

const releaseLog = (log: TickLog, kept: ReadonlyArray<KeptLog | undefined>, held: boolean): void => {
  const grave = log.grave
  if (grave === undefined) return
  if (!held) {
    log.grave = undefined
    return
  }
  let from = log.base
  let end = 0
  for (const entry of kept) {
    if (entry === undefined) continue
    from = Math.min(from, entry.base)
    end = Math.max(end, entry.end)
  }
  truncateGrave(grave, graveIndexOf(grave, end))
  grave.end = end
  const drop = graveIndexOf(grave, from)
  grave.positions.splice(0, drop)
  grave.ids.splice(0, drop)
  grave.ticks.splice(0, drop)
}

/** Host access `worldCheckpoints` needs from `world.ts`. */
export interface WorldCheckpointHost {
  readonly archetypes: ReadonlyArray<Archetype>
  readonly chunksById: Array<Chunk | undefined>
  readonly freeChunkIds: Array<number>
  readonly retiredChunkIds: Map<number, number>
  readonly spareArrCols: Array<Array<unknown>>
  readonly removedLogs: Array<TickLog | undefined>
  readonly despawnedLog: TickLog
  readonly memberCounts: Array<number>
  readonly componentVersions: Array<number>
  readonly relationTargets: Map<symbol, Map<number, number>>
  readonly relatedSources: Map<symbol, Map<number, Array<number>>>
  readonly scopeMembers: Map<symbol, Set<number>>
  readonly scopeByEntity: Map<number, symbol>
  readonly getAnyRemovedLog: () => boolean
  readonly getTick: () => number
  readonly incTick: () => number
  readonly getFrameStart: () => number
  readonly setFrameStart: (v: number) => void
  readonly getNextEntity: () => number
  readonly setNextEntity: (v: number) => void
  readonly bumpTimeline: () => void
  readonly bumpEntitiesVersion: () => void
  readonly bumpStructEpoch: () => void
  readonly getDirtyRowChunkCount: () => number
  readonly setDirtyRowChunkCount: (v: number) => void
  readonly getActiveRelations: () => number
  readonly setActiveRelations: (v: number) => void
  readonly getTransaction: () => number
  readonly getSparseCount: () => number
  readonly setNewestMark: (mark: WorldMark | undefined) => void
  readonly setController: (ctrl: WorldCheckpointController) => void
  readonly popF64: (cap: number) => Float64Array
  readonly pushF64: (buf: Float64Array) => void
  readonly replaySparseIntoBefore: (chunk: Chunk, c: number, copied: Float64Array | Array<unknown>) => void
  readonly clearLoc: (id: number) => void
  readonly setLoc: (id: number, chunkId: number, row: number) => void
  readonly chunkOf: (id: number) => Chunk | undefined
  readonly retireChunk: (ch: Chunk) => void
  readonly bumpRelation: (key: symbol) => void
}

/** Per-world checkpoint controller attached only when `Checkpoint` is used. */
export interface WorldCheckpointController {
  readonly keepChunkColumnValue: (chunk: Chunk, c: number, fromTx: boolean) => void
  readonly keepChunkValues: (chunk: Chunk, fromTx?: boolean) => void
  readonly keepArch: (arch: Archetype) => void
  readonly keepChunkStruct: (chunk: Chunk) => void
  readonly keepTarget: (key: symbol, sourceId: number) => void
  readonly keepSources: (key: symbol, targetId: number) => void
  readonly keepScope: (id: number, scopeKey: symbol) => void
  readonly takeMark: () => WorldMark
  readonly holdsMark: (mark: WorldMark) => boolean
  readonly rewindToMark: (mark: WorldMark, collectDiff?: boolean) => WorldRewind
  readonly releaseOldestMark: () => void
  readonly dropMarks: () => void
  readonly markCount: () => number
  readonly keptLifecycleEntries: () => number
}

export const attachWorldCheckpoints = (host: WorldCheckpointHost): WorldCheckpointController => {
  const marks: Array<WorldMark> = []
  let newestMark: WorldMark | undefined
  let markCount = 0
  const spareValueMaps: Array<Map<Chunk, KeptChunkValues>> = []
  const spareKeptValues: Array<KeptChunkValues> = []

  const setNewest = (mark: WorldMark | undefined): void => {
    newestMark = mark
    host.setNewestMark(mark)
  }

  const reclaimChunkIds = (): void => {
    if (host.retiredChunkIds.size === 0) return
    const oldest = marks[0]?.id ?? Infinity
    for (const [id, retiredAt] of host.retiredChunkIds) {
      if (retiredAt < oldest) {
        host.retiredChunkIds.delete(id)
        host.freeChunkIds.push(id)
      }
    }
  }

  const releaseKeptEntry = (kept: KeptChunkValues): void => {
    const cols = kept.cols
    const reprs = kept.reprs
    for (let c = 0; c < cols.length; c++) {
      const col = cols[c]
      if (col === undefined) continue
      cols[c] = undefined
      if (col instanceof Float64Array) {
        host.pushF64(col)
      } else if (reprs[c] === REPR_OBJ && host.spareArrCols.length < 16) {
        col.length = 0
        host.spareArrCols.push(col)
      }
    }
    const ch = kept.changed
    for (let k = 0; k < ch.length; k++) ch[k] = undefined
    if (spareKeptValues.length < 16) spareKeptValues.push(kept)
  }

  const releaseKeptValuesPool = (mark: WorldMark): void => {
    if (mark.singleKept !== undefined) {
      releaseKeptEntry(mark.singleKept)
      mark.singleKept = undefined
      mark.singleChunk = undefined
    }
    const map = mark.valueChunks
    if (map === undefined) return
    for (const kept of map.values()) releaseKeptEntry(kept)
    if (spareValueMaps.length < 8) {
      map.clear()
      spareValueMaps.push(map)
    }
    mark.valueChunks = undefined
  }

  const allocKeptValues = (arch: Archetype): KeptChunkValues => {
    for (let i = spareKeptValues.length - 1; i >= 0; i--) {
      const k = spareKeptValues[i]!
      if (k.cols.length === arch.colCount && k.changed.length === arch.ordinals.length) {
        spareKeptValues.splice(i, 1)
        k.reprs = arch.colRepr
        return k
      }
    }
    return {
      cols: new Array(arch.colCount),
      reprs: arch.colRepr,
      changed: new Array(arch.ordinals.length)
    }
  }

  const allocPooledCopy = (src: Float64Array | Array<unknown>, repr: number, len: number, cap: number): Float64Array | Array<unknown> => {
    if (repr === REPR_F64) {
      const dst = host.popF64(cap)
      const s = src as Float64Array
      if (s.length <= cap) dst.set(s)
      else dst.set(s.subarray(0, len))
      return dst
    }
    const reuse = repr === REPR_OBJ && host.spareArrCols.length > 0 ? host.spareArrCols.pop()! : undefined
    return copyColumn(src, repr, len, cap, reuse)
  }

  const keepChunkColumnValue = (chunk: Chunk, c: number, fromTx: boolean): void => {
    const mark = newestMark
    if (mark === undefined || chunk.structKeptIn === mark.id) return
    const arch = chunk.arch
    let entry: KeptChunkValues | undefined
    if (mark.valueChunks === undefined) {
      if (mark.singleChunk === undefined) {
        entry = allocKeptValues(arch)
        mark.singleChunk = chunk
        mark.singleKept = entry
        chunk.valueKeptIn = mark.id
      } else if (mark.singleChunk === chunk) {
        entry = mark.singleKept!
      } else {
        const map = spareValueMaps.length > 0 ? spareValueMaps.pop()! : new Map<Chunk, KeptChunkValues>()
        map.set(mark.singleChunk, mark.singleKept!)
        mark.singleChunk = undefined
        mark.singleKept = undefined
        entry = allocKeptValues(arch)
        map.set(chunk, entry)
        mark.valueChunks = map
        chunk.valueKeptIn = mark.id
      }
    } else {
      const map = mark.valueChunks
      entry = map.get(chunk)
      if (entry === undefined) {
        entry = allocKeptValues(arch)
        map.set(chunk, entry)
        chunk.valueKeptIn = mark.id
      }
    }
    if (entry.cols[c] !== undefined) return
    const tx = host.getTransaction()
    const repr = arch.colRepr[c]!
    if (fromTx && chunk.colSavedIn[c] === tx && chunk.before[c] !== undefined) {
      entry.cols[c] = chunk.before[c]!
      chunk.before[c] = undefined
    } else {
      const copied = allocPooledCopy(chunk.cols[c]!, repr, chunk.len, chunk.cap)
      if (fromTx && chunk.colSavedIn[c] !== tx && host.getSparseCount() > 0) {
        host.replaySparseIntoBefore(chunk, c, copied)
      }
      entry.cols[c] = copied
    }
    const localComp = arch.colLocalComp[c]!
    if (entry.changed[localComp] === undefined) {
      const chArr = chunk.changed[localComp]
      entry.changed[localComp] = chArr === undefined ? null : chArr.slice()
    }
  }

  const keepChunkValues = (chunk: Chunk, fromTx = false): void => {
    const mark = newestMark
    if (mark === undefined || chunk.structKeptIn === mark.id) return
    for (let c = 0; c < chunk.arch.colCount; c++) {
      keepChunkColumnValue(chunk, c, fromTx)
    }
  }

  const keepArch = (arch: Archetype): void => {
    const mark = newestMark
    if (mark === undefined) return
    let map = mark.archs
    if (map === undefined) mark.archs = map = new Map()
    if (!map.has(arch)) {
      map.set(arch, { chunks: arch.chunks.slice(), entityCount: arch.entityCount })
    }
  }

  const keepChunkStruct = (chunk: Chunk): void => {
    const mark = newestMark
    if (mark === undefined) return
    keepArch(chunk.arch)
    if (chunk.structKeptIn === mark.id) return
    chunk.structKeptIn = mark.id
    const arch = chunk.arch
    const len = chunk.len
    const cap = chunk.cap
    let existingVal: KeptChunkValues | undefined
    if (mark.singleChunk === chunk) {
      existingVal = mark.singleKept
      mark.singleChunk = undefined
      mark.singleKept = undefined
    } else if (mark.valueChunks !== undefined) {
      existingVal = mark.valueChunks.get(chunk)
      if (existingVal !== undefined) mark.valueChunks.delete(chunk)
    }
    const colsCopy = new Array<Float64Array | Array<unknown>>(arch.colCount)
    const reprsCopy = arch.colRepr
    const chCopy = new Array<Float64Array | undefined>(arch.ordinals.length)
    for (let c = 0; c < arch.colCount; c++) {
      const saved = existingVal?.cols[c]
      if (saved !== undefined) {
        colsCopy[c] = saved
      } else {
        colsCopy[c] = copyColumn(chunk.cols[c]!, arch.colRepr[c]!, len, cap)
      }
    }
    for (let k = 0; k < arch.ordinals.length; k++) {
      const savedCh = existingVal?.changed[k]
      if (savedCh !== undefined) {
        chCopy[k] = savedCh === null ? undefined : savedCh
      } else {
        const ch = chunk.changed[k]
        chCopy[k] = ch === undefined ? undefined : ch.slice()
      }
    }
    const addedCopy = new Array<Float64Array | undefined>(arch.ordinals.length)
    for (let k = 0; k < arch.ordinals.length; k++) {
      const ad = chunk.added[k]
      if (ad !== undefined) {
        chunk.addedShared[k] = 1
        addedCopy[k] = ad
      }
    }
    let map = mark.structChunks
    if (map === undefined) mark.structChunks = map = new Map()
    map.set(chunk, {
      len,
      ids: copyIds(chunk.ids, chunk.wideIds, len, cap),
      wideIds: chunk.wideIds,
      cols: colsCopy,
      reprs: reprsCopy,
      defaultAddedTick: chunk.defaultAddedTick.slice(),
      added: addedCopy,
      changed: chCopy
    })
  }

  const keepTarget = (key: symbol, sourceId: number): void => {
    const mark = newestMark
    if (mark === undefined) return
    let targetsMap = mark.targets
    if (targetsMap === undefined) mark.targets = targetsMap = new Map()
    let kept = targetsMap.get(key)
    if (kept === undefined) targetsMap.set(key, kept = new Map())
    if (!kept.has(sourceId)) kept.set(sourceId, host.relationTargets.get(key)?.get(sourceId))
  }

  const keepSources = (key: symbol, targetId: number): void => {
    const mark = newestMark
    if (mark === undefined) return
    let sourcesMap = mark.sources
    if (sourcesMap === undefined) mark.sources = sourcesMap = new Map()
    let kept = sourcesMap.get(key)
    if (kept === undefined) sourcesMap.set(key, kept = new Map())
    if (!kept.has(targetId)) kept.set(targetId, host.relatedSources.get(key)?.get(targetId)?.slice())
  }

  const keepScope = (id: number, scopeKey: symbol): void => {
    const mark = newestMark
    if (mark === undefined) return
    let entityScopesMap = mark.entityScopes
    if (entityScopesMap === undefined) mark.entityScopes = entityScopesMap = new Map()
    if (!entityScopesMap.has(id)) entityScopesMap.set(id, host.scopeByEntity.get(id))
    let scopesMap = mark.scopes
    if (scopesMap === undefined) mark.scopes = scopesMap = new Map()
    if (!scopesMap.has(scopeKey)) {
      const members = host.scopeMembers.get(scopeKey)
      scopesMap.set(scopeKey, members === undefined ? undefined : new Set(members))
    }
  }

  const takeMark = (): WorldMark => {
    const tick = host.incTick()
    markCount += 1
    let keptRemoved: Array<KeptLog | undefined> | undefined
    if (host.getAnyRemovedLog()) {
      keptRemoved = new Array<KeptLog | undefined>(host.removedLogs.length)
      for (let i = 0; i < host.removedLogs.length; i++) {
        const log = host.removedLogs[i]
        keptRemoved[i] = log === undefined ? undefined : keptLog(log)
      }
    }
    const despawnedLog = host.despawnedLog
    const mark: WorldMark = {
      id: markCount,
      tick,
      frameStart: host.getFrameStart(),
      nextEntity: host.getNextEntity(),
      singleChunk: undefined,
      singleKept: undefined,
      valueChunks: undefined,
      structChunks: undefined,
      archs: undefined,
      targets: undefined,
      sources: undefined,
      scopes: undefined,
      entityScopes: undefined,
      removedLogs: keptRemoved,
      despawnedLog: despawnedLog.tailPos === 0 && despawnedLog.droppedThrough === 0 ? EMPTY_KEPT_LOG : keptLog(despawnedLog)
    }
    marks.push(mark)
    setNewest(mark)
    return mark
  }

  const holdsMark = (mark: WorldMark): boolean => marks.includes(mark)

  const releaseLogs = (): void => {
    const held = marks.length > 0
    if (host.getAnyRemovedLog()) {
      for (let ordinal = 0; ordinal < host.removedLogs.length; ordinal++) {
        const log = host.removedLogs[ordinal]
        if (log !== undefined && (!held || log.grave !== undefined)) {
          releaseLog(log, marks.map((mark) => mark.removedLogs?.[ordinal]), held)
        }
      }
    }
    if (host.despawnedLog.grave !== undefined) {
      releaseLog(host.despawnedLog, marks.map((mark) => mark.despawnedLog), held)
    }
  }

  const releaseOldestMark = (): void => {
    const evicted = marks.shift()
    if (evicted !== undefined) releaseKeptValuesPool(evicted)
    if (marks.length === 0) setNewest(undefined)
    releaseLogs()
    reclaimChunkIds()
  }

  const dropMarks = (): void => {
    for (let i = 0; i < marks.length; i++) releaseKeptValuesPool(marks[i]!)
    marks.length = 0
    setNewest(undefined)
    releaseLogs()
    reclaimChunkIds()
  }

  const restoreKeptChunkValuesDirect = (ch: Chunk, kept: KeptChunkValues): void => {
    const len = ch.len
    const cap = ch.cap
    const cols = kept.cols
    const archReprs = ch.arch.colRepr
    for (let c = 0; c < cols.length; c++) {
      const keptCol = cols[c]
      if (keptCol === undefined) continue
      const curRepr = archReprs[c]!
      if (curRepr === REPR_F64) {
        const dst = ch.cols[c] as Float64Array
        if (keptCol instanceof Float64Array && keptCol.length === dst.length) {
          ch.cols[c] = keptCol
          cols[c] = dst
        } else {
          ch.cols[c] = copyColumn(keptCol, REPR_F64, len, cap, dst)
        }
      } else if (!(keptCol instanceof Float64Array)) {
        const old = ch.cols[c]!
        ch.cols[c] = keptCol
        cols[c] = old
      } else {
        ch.cols[c] = copyColumn(keptCol, curRepr, len, cap, ch.cols[c])
      }
      ch.colSavedIn[c] = 0
    }
    const chArr = kept.changed
    for (let k = 0; k < chArr.length; k++) {
      const saved = chArr[k]
      if (saved !== undefined) ch.changed[k] = saved === null ? undefined : saved.slice()
    }
    ch.valueKeptIn = 0
  }

  const rewindToMark = (mark: WorldMark, collectDiff = true): WorldRewind => {
    host.bumpTimeline()
    const index = marks.indexOf(mark)

    if (
      !collectDiff
      && index === marks.length - 1
      && mark.archs === undefined
      && mark.structChunks === undefined
      && mark.targets === undefined
      && mark.sources === undefined
      && mark.scopes === undefined
      && mark.entityScopes === undefined
    ) {
      if (mark.singleChunk !== undefined) {
        restoreKeptChunkValuesDirect(mark.singleChunk, mark.singleKept!)
      } else if (mark.valueChunks !== undefined) {
        for (const [ch, kept] of mark.valueChunks) restoreKeptChunkValuesDirect(ch, kept)
      }
      host.setNextEntity(mark.nextEntity)
      host.setFrameStart(mark.frameStart)
      if (host.getAnyRemovedLog()) {
        for (let ordinal = 0; ordinal < host.removedLogs.length; ordinal++) {
          const log = host.removedLogs[ordinal]
          if (log !== undefined) rewindLog(log, mark.removedLogs?.[ordinal], false)
        }
      }
      rewindLog(host.despawnedLog, mark.despawnedLog, false)
      releaseKeptValuesPool(mark)
      setNewest(mark)
      if (host.retiredChunkIds.size > 0) reclaimChunkIds()
      return {
        tick: mark.tick,
        written: emptyMap,
        back: emptyMap,
        gone: emptyMap,
        despawned: emptySet,
        removedAfter: emptyArray,
        despawnedAfter: emptyArray
      }
    }

    let mergedArchs: Map<Archetype, KeptArch> | undefined
    let mergedStructs: Map<Chunk, KeptChunkStruct> | undefined
    let mergedValues: Map<Chunk, KeptChunkValues> | undefined
    let targets: Map<symbol, Map<number, number | undefined>> | undefined
    let sources: Map<symbol, Map<number, ReadonlyArray<number> | undefined>> | undefined
    let scopes: Map<symbol, ReadonlySet<number> | undefined> | undefined
    let entityScopes: Map<number, symbol | undefined> | undefined

    const mergeValueEntry = (ch: Chunk, kept: KeptChunkValues): void => {
      mergedValues ??= new Map()
      const prev = mergedValues.get(ch)
      if (prev === undefined) {
        mergedValues.set(ch, {
          cols: kept.cols.slice(),
          reprs: kept.reprs.slice(),
          changed: kept.changed.slice()
        })
      } else {
        for (let c = 0; c < kept.cols.length; c++) {
          if (kept.cols[c] !== undefined) {
            prev.cols[c] = kept.cols[c]
            prev.reprs[c] = kept.reprs[c]!
          }
        }
        for (let k = 0; k < kept.changed.length; k++) {
          if (kept.changed[k] !== undefined) prev.changed[k] = kept.changed[k]
        }
      }
    }

    for (let at = marks.length - 1; at >= index; at--) {
      const held = marks[at]!
      if (held.archs !== undefined) {
        mergedArchs ??= new Map()
        for (const [arch, kept] of held.archs) mergedArchs.set(arch, kept)
      }
      if (held.structChunks !== undefined) {
        mergedStructs ??= new Map()
        for (const [ch, kept] of held.structChunks) mergedStructs.set(ch, kept)
      }
      if (held.singleChunk !== undefined) {
        mergeValueEntry(held.singleChunk, held.singleKept!)
      } else if (held.valueChunks !== undefined) {
        for (const [ch, kept] of held.valueChunks) mergeValueEntry(ch, kept)
      }
      if (held.targets !== undefined) {
        targets ??= new Map()
        for (const [key, entries] of held.targets) {
          let into = targets.get(key)
          if (into === undefined) targets.set(key, into = new Map())
          for (const [id, target] of entries) into.set(id, target)
        }
      }
      if (held.sources !== undefined) {
        sources ??= new Map()
        for (const [key, entries] of held.sources) {
          let into = sources.get(key)
          if (into === undefined) sources.set(key, into = new Map())
          for (const [id, list] of entries) into.set(id, list)
        }
      }
      if (held.scopes !== undefined) {
        scopes ??= new Map()
        for (const [key, members] of held.scopes) scopes.set(key, members)
      }
      if (held.entityScopes !== undefined) {
        entityScopes ??= new Map()
        for (const [id, key] of held.entityScopes) entityScopes.set(id, key)
      }
    }

    const structMarkId = new Map<Chunk, number>()
    const valueMarkId = new Map<Chunk, number>()
    if (mergedStructs !== undefined || mergedValues !== undefined) {
      for (let at = marks.length - 1; at >= index; at--) {
        const held = marks[at]!
        if (held.structChunks !== undefined) {
          for (const ch of held.structChunks.keys()) structMarkId.set(ch, held.id)
        }
        if (held.singleChunk !== undefined) {
          valueMarkId.set(held.singleChunk, held.id)
        } else if (held.valueChunks !== undefined) {
          for (const ch of held.valueChunks.keys()) valueMarkId.set(ch, held.id)
        }
      }
    }

    type PreEntity = { readonly ords: Map<number, readonly [added: number, changed: number]> }
    let preEntities: Map<number, PreEntity> | undefined
    const affectedIds = collectDiff ? new Set<number>() : undefined
    if (collectDiff) {
      preEntities = new Map()
      const recordChunkPre = (ch: Chunk): void => {
        const ords = ch.arch.ordinals
        for (let r = 0; r < ch.len; r++) {
          const id = ch.ids[r]!
          affectedIds!.add(id)
          if (preEntities!.has(id)) continue
          const m = new Map<number, readonly [number, number]>()
          for (let k = 0; k < ords.length; k++) {
            m.set(ords[k]!, [getAddedTick(ch, k, r), getChangedTick(ch, k, r)])
          }
          preEntities!.set(id, { ords: m })
        }
      }
      if (mergedArchs !== undefined) {
        for (const arch of mergedArchs.keys()) {
          for (let c = 0; c < arch.chunks.length; c++) recordChunkPre(arch.chunks[c]!)
        }
      }
      if (mergedStructs !== undefined) {
        for (const ch of mergedStructs.keys()) recordChunkPre(ch)
      }
      if (mergedValues !== undefined) {
        for (const ch of mergedValues.keys()) recordChunkPre(ch)
      }
    }

    if (mergedArchs !== undefined) {
      for (const arch of mergedArchs.keys()) {
        for (let ci = 0; ci < arch.chunks.length; ci++) {
          const ch = arch.chunks[ci]!
          for (let r = 0; r < ch.len; r++) host.clearLoc(ch.ids[r]!)
        }
      }
      if (mergedStructs !== undefined) {
        for (const [ch, kept] of mergedStructs) {
          const cap = nextChunkCap(kept.len)
          ch.len = kept.len
          ch.cap = cap
          ch.wideIds = kept.wideIds
          ch.ids = copyIds(kept.ids, kept.wideIds, kept.len, cap)
          for (let c = 0; c < kept.cols.length; c++) {
            ch.cols[c] = copyColumn(kept.cols[c]!, ch.arch.colRepr[c]!, kept.len, cap)
            ch.before[c] = undefined
            ch.colSavedIn[c] = 0
          }
          ch.defaultAddedTick.set(kept.defaultAddedTick)
          for (let k = 0; k < kept.added.length; k++) {
            ch.added[k] = kept.added[k]
            ch.addedShared[k] = index > 0 && kept.added[k] !== undefined ? 1 : 0
            ch.changed[k] = kept.changed[k] === undefined ? undefined : kept.changed[k]!.slice()
          }
          ch.structKeptIn = 0
          ch.valueKeptIn = 0
          ch.structVersion += 1
          ch.live = true
          host.chunksById[ch.id] = ch
          host.retiredChunkIds.delete(ch.id)
        }
      }
      const touchedOrds = new Set<number>()
      let dirtyRowChunkCount = host.getDirtyRowChunkCount()
      for (const [arch, kept] of mergedArchs) {
        const keptSet = new Set(kept.chunks)
        for (let ci = 0; ci < arch.chunks.length; ci++) {
          const ch = arch.chunks[ci]!
          if (!keptSet.has(ch)) host.retireChunk(ch)
        }
        arch.chunks = kept.chunks.slice()
        arch.entityCount = kept.entityCount
        arch.chunkEpoch += 1
        for (let ci = 0; ci < arch.chunks.length; ci++) {
          const ch = arch.chunks[ci]!
          ch.live = true
          if (ch.rowDirDirty) {
            ch.rowDirDirty = false
            ch.rowDirLookups = 0
            dirtyRowChunkCount -= 1
          }
          host.chunksById[ch.id] = ch
          host.retiredChunkIds.delete(ch.id)
          for (let r = 0; r < ch.len; r++) {
            host.setLoc(ch.ids[r]!, ch.id, r)
          }
        }
        for (let k = 0; k < arch.ordinals.length; k++) touchedOrds.add(arch.ordinals[k]!)
      }
      host.setDirtyRowChunkCount(dirtyRowChunkCount)
      for (const ord of touchedOrds) {
        let total = 0
        for (let a = 0; a < host.archetypes.length; a++) {
          const arch = host.archetypes[a]!
          if (arch.ordToLocal[ord] !== -1) total += arch.entityCount
        }
        host.memberCounts[ord] = total
        host.componentVersions[ord] = host.componentVersions[ord]! + 1
      }
      host.bumpEntitiesVersion()
      host.bumpStructEpoch()
    }

    const diffWritten: Array<readonly [ord: number, id: number]> | undefined = collectDiff ? [] : undefined
    if (mergedValues !== undefined) {
      for (const [ch, kept] of mergedValues) {
        const sId = structMarkId.get(ch)
        const vId = valueMarkId.get(ch)!
        if (sId !== undefined && sId <= vId) continue
        const len = ch.len
        const cap = ch.cap
        for (let c = 0; c < kept.cols.length; c++) {
          const keptCol = kept.cols[c]
          if (keptCol === undefined) continue
          if (diffWritten !== undefined) {
            const curCol = ch.cols[c]!
            const ord = ch.arch.colOrdinal[c]!
            const ids = ch.ids
            for (let r = 0; r < len; r++) {
              if (differs(curCol[r], keptCol[r])) diffWritten.push([ord, ids[r]!])
            }
          }
          const repr = ch.arch.colRepr[c]!
          ch.cols[c] = copyColumn(keptCol, repr, len, cap, ch.cols[c])
          ch.colSavedIn[c] = 0
        }
        for (let k = 0; k < kept.changed.length; k++) {
          const saved = kept.changed[k]
          if (saved !== undefined) ch.changed[k] = saved === null ? undefined : saved.slice()
        }
        ch.valueKeptIn = 0
      }
    }

    if (targets !== undefined) {
      let activeRelations = host.getActiveRelations()
      for (const [key, entries] of targets) {
        let live = host.relationTargets.get(key)
        for (const [id, target] of entries) {
          const had = live?.has(id) === true
          if (target === undefined) {
            if (had) {
              live!.delete(id)
              activeRelations -= 1
            }
          } else {
            if (live === undefined) host.relationTargets.set(key, live = new Map())
            if (!had) activeRelations += 1
            live.set(id, target)
          }
        }
        host.bumpRelation(key)
      }
      host.setActiveRelations(activeRelations)
    }
    if (sources !== undefined) {
      for (const [key, entries] of sources) {
        let live = host.relatedSources.get(key)
        for (const [id, list] of entries) {
          if (list === undefined) live?.delete(id)
          else {
            if (live === undefined) host.relatedSources.set(key, live = new Map())
            live.set(id, list as Array<number>)
          }
        }
        host.bumpRelation(key)
      }
    }
    if (scopes !== undefined) {
      for (const [key, list] of scopes) {
        if (list === undefined) host.scopeMembers.delete(key)
        else host.scopeMembers.set(key, list as Set<number>)
      }
    }
    if (entityScopes !== undefined) {
      for (const [id, key] of entityScopes) {
        if (key === undefined) host.scopeByEntity.delete(id)
        else host.scopeByEntity.set(id, key)
      }
    }

    host.setNextEntity(mark.nextEntity)
    host.setFrameStart(mark.frameStart)

    const removedAfter: Array<readonly [number, number, number]> = []
    if (host.getAnyRemovedLog()) {
      for (let ordinal = 0; ordinal < host.removedLogs.length; ordinal++) {
        const log = host.removedLogs[ordinal]
        if (log === undefined) continue
        const entries = rewindLog(log, mark.removedLogs?.[ordinal], collectDiff)
        if (collectDiff) {
          for (let i = 0; i < entries.length; i++) {
            const entry = entries[i]!
            removedAfter.push([ordinal, entry[0], entry[1]])
          }
        }
      }
    }
    const despawnedAfter = rewindLog(host.despawnedLog, mark.despawnedLog, collectDiff)

    let written: Map<number, Set<number>> | undefined
    let back: Map<number, Set<number>> | undefined
    let gone: Map<number, Map<number, number>> | undefined
    let despawned: Set<number> | undefined
    if (collectDiff) {
      written = new Map()
      back = new Map()
      gone = new Map()
      despawned = new Set()
      if (diffWritten !== undefined) {
        for (let i = 0; i < diffWritten.length; i++) {
          const entry = diffWritten[i]!
          addTo(written, entry[0], entry[1])
        }
      }
      if (mergedArchs !== undefined) {
        for (const arch of mergedArchs.keys()) {
          for (let ci = 0; ci < arch.chunks.length; ci++) {
            const ch = arch.chunks[ci]!
            for (let r = 0; r < ch.len; r++) affectedIds!.add(ch.ids[r]!)
          }
        }
      }
      const markTick = mark.tick
      for (const id of affectedIds!) {
        const pre = preEntities!.get(id)
        const postChunk = host.chunkOf(id)
        if (postChunk === undefined) {
          if (pre !== undefined) {
            despawned.add(id)
            for (const [ord, [addedAt, changedAt]] of pre.ords) {
              if (changedAt > markTick) addTo(written, ord, id)
              let gMap = gone.get(ord)
              if (gMap === undefined) gone.set(ord, gMap = new Map())
              gMap.set(id, addedAt)
            }
          }
          continue
        }
        const postOrds = postChunk.arch.ordinals
        if (pre !== undefined) {
          for (const [ord, [addedAt, changedAt]] of pre.ords) {
            if (changedAt > markTick) addTo(written, ord, id)
            if (postChunk.arch.ordToLocal[ord] === -1) {
              let gMap = gone.get(ord)
              if (gMap === undefined) gone.set(ord, gMap = new Map())
              gMap.set(id, addedAt)
            }
          }
        }
        for (let k = 0; k < postOrds.length; k++) {
          const ord = postOrds[k]!
          if (pre === undefined || !pre.ords.has(ord)) {
            addTo(back, ord, id)
          }
        }
      }
    }

    for (let at = index; at < marks.length; at++) releaseKeptValuesPool(marks[at]!)
    marks.length = index + 1
    mark.structChunks = undefined
    mark.archs = undefined
    mark.targets = undefined
    mark.sources = undefined
    mark.scopes = undefined
    mark.entityScopes = undefined
    setNewest(mark)
    releaseLogs()
    if (host.retiredChunkIds.size > 0) reclaimChunkIds()

    if (!collectDiff) {
      return {
        tick: mark.tick,
        written: emptyMap,
        back: emptyMap,
        gone: emptyMap,
        despawned: emptySet,
        removedAfter: emptyArray,
        despawnedAfter: emptyArray
      }
    }
    return { tick: mark.tick, written: written!, back: back!, gone: gone!, despawned: despawned!, removedAfter, despawnedAfter }
  }

  const controller: WorldCheckpointController = {
    keepChunkColumnValue,
    keepChunkValues,
    keepArch,
    keepChunkStruct,
    keepTarget,
    keepSources,
    keepScope,
    takeMark,
    holdsMark,
    rewindToMark,
    releaseOldestMark,
    dropMarks,
    markCount: () => marks.length,
    keptLifecycleEntries: () =>
      host.removedLogs.reduce((count, log) => count + (log?.grave?.positions.length ?? 0), host.despawnedLog.grave?.positions.length ?? 0)
  }
  host.setController(controller)
  return controller
}
