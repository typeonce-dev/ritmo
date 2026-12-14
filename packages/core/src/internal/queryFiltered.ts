/**
 * Opt-in filtered, relation, and staged batch query engine.
 *
 * Self-attached onto `QueryEngine` when a query uses `Query.added`,
 * `Query.changed`, `Query.anyOf`, or a `Descriptor.Relation`/`Hierarchy`.
 * Games using only direct queries never bundle this module or the world's
 * change-tracking / staged-write helpers.
 */
import * as Result from "../Result.ts"
import * as Cells from "./cells.ts"
import type * as Entity from "./modules/Entity.ts"
import * as Query from "./modules/Query.ts"
import type * as Relation from "./modules/Relation.ts"
import type { FilteredGroup, LifecycleFilterPlan, QueryEngineContext, QueryFilteredAttachFn, QueryFilteredEngine, QueryState, Reverts } from "./queries.ts"
import type { Archetype, Chunk, ColumnWatch, StagedWrite } from "./world.ts"
import {
  COMP_SCALAR,
  COMP_STRUCT,
  REPR_F64,
  TAG_COLUMN,
  addedSinceChunk as world_addedSinceChunk,
  changedCandidatesView as world_changedCandidatesView,
  changedSinceChunk as world_changedSinceChunk,
  chunkOf as world_chunkOf,
  entityIdOf as world_entityIdOf,
  flushStagedColumn as world_flushStagedColumn,
  flushStagedComponent as world_flushStagedComponent,
  flushStagedRow as world_flushStagedRow,
  getRow as world_getRow,
  isRunActive as world_isRunActive,
  nameAt as world_nameAt,
  ordinalOf as world_ordinalOf,
  refreshStagedRow as world_refreshStagedRow,
  registerStagedWrite as world_registerStagedWrite,
  saveGenericColumn as world_saveGenericColumn,
  trackChanges as world_trackChanges,
  writeChunkValueInTx as world_writeChunkValueInTx
} from "./world.ts"

const emptyBatches: ReadonlyArray<Record<string, unknown>> = /*#__PURE__*/ Object.freeze([])

const STAGED_SPARSE_ROWS = 16

const assigned = (before: unknown, after: unknown): boolean =>
  before !== after
    ? (before === before || after === after)
    : (typeof after === "number" && after === 0 && 1 / (before as number) !== 1 / after)

interface StagedWriteCopy {
  readonly buf: Array<unknown> | Float64Array
  readonly orig: Array<unknown> | Float64Array
}

interface StagedBatchSelf {
  _arch: Archetype
  _srcChunks: ReadonlyArray<Chunk>
  _srcRows: ReadonlyArray<number>
  _ids: ReadonlyArray<number>
  _serial: number
  _reuseRead: boolean
  _bufs: Array<unknown> | undefined
  _writes: Array<StagedWriteCopy | undefined> | undefined
  _structs: Array<unknown> | undefined
}

interface StagedStructSelf {
  _batch: StagedBatchSelf
  _startCol: number
}

const sortGroup = (
  arch: Archetype,
  chunks: Array<Chunk>,
  rows: Array<number>,
  ids: Array<number>
): FilteredGroup => {
  const order = ids.map((_, idx) => idx).sort((x, y) => ids[x]! - ids[y]!)
  const sc: Array<Chunk> = new Array(order.length)
  const sr: Array<number> = new Array(order.length)
  const si: Array<number> = new Array(order.length)
  for (let i = 0; i < order.length; i++) {
    const k = order[i]!
    sc[i] = chunks[k]!
    sr[i] = rows[k]!
    si[i] = ids[k]!
  }
  return { arch, chunks: sc, rows: sr, ids: si }
}

const finalizeArchBuckets = (
  archs: ReadonlyArray<Archetype>,
  byArch: Map<Archetype, { chunks: Array<Chunk>; rows: Array<number>; ids: Array<number> }>
): Array<FilteredGroup> => {
  const out: Array<FilteredGroup> = []
  for (let a = 0; a < archs.length; a++) {
    const arch = archs[a]!
    const group = byArch.get(arch)
    if (group === undefined) continue
    const gIds = group.ids
    let sorted = true
    for (let i = 1; i < gIds.length; i++) {
      if (gIds[i]! < gIds[i - 1]!) {
        sorted = false
        break
      }
    }
    out.push(sorted ? { arch, ...group } : sortGroup(arch, group.chunks, group.rows, gIds))
  }
  return out
}

const forgetCopies = (batch: { _bufs?: Array<unknown> | undefined; _reuseRead?: boolean }): void => {
  const bufs = batch._bufs
  if (bufs === undefined) return
  for (let b = 0; b < bufs.length; b++) bufs[b] = undefined
  batch._reuseRead = false
}

export const attachQueryFiltered: QueryFilteredAttachFn = (ctx: QueryEngineContext): QueryFilteredEngine => {
  const { world, inv, tx, isDebug, archMatchesMask, refreshArchetypes, getArchSlotCols, getBatchFactory, recordResolved, readSlot, writeSlot, updateSlot } = ctx
  world.refreshStaged = world_refreshStagedRow

  const matchesRelations = (state: QueryState, id: number): boolean => {
    const rels = world.relations!
    for (let i = 0; i < state.withRelations.length; i++) {
      if (rels.target(state.withRelations[i]!, id) === undefined) return false
    }
    for (let i = 0; i < state.withoutRelations.length; i++) {
      if (rels.target(state.withoutRelations[i]!, id) !== undefined) return false
    }
    for (let i = 0; i < state.withRelated.length; i++) {
      if (rels.sourceIds(state.withRelated[i]!, id).length === 0) return false
    }
    for (let i = 0; i < state.withoutRelated.length; i++) {
      if (rels.sourceIds(state.withoutRelated[i]!, id).length > 0) return false
    }
    return true
  }

  const reverted = (reverts: Reverts, member: LifecycleFilterPlan, chunk: Chunk, id: number, ticked: boolean): boolean => {
    if (member.kind === "added" && reverts.seen.get(member.ordinal)?.has(id) === true) return false
    return ticked || (
      (member.kind === "added" ? reverts.added : reverts.changed).get(member.ordinal)?.has(id) === true
      && chunk.arch.ordToLocal[member.ordinal] !== -1
    )
  }

  const matchesFilters = (state: QueryState, chunk: Chunk, row: number, id: number, since: number, reverts: Reverts | undefined): boolean => {
    const filters = state.filters
    for (let f = 0; f < filters.length; f++) {
      const group = filters[f]!
      let matched = false
      for (let m = 0; m < group.length; m++) {
        const member = group[m]!
        matched = member.kind === "added"
          ? world_addedSinceChunk(world, chunk, row, member.ordinal, since)
          : world_changedSinceChunk(world, chunk, row, member.ordinal, since)
        if (reverts !== undefined) matched = reverted(reverts, member, chunk, id, matched)
        if (matched) break
      }
      if (!matched) return false
    }
    return true
  }

  const relatedOrNone = (relation: Relation.Relation.Any, id: number): ReadonlyArray<Entity.EntityId<any>> | undefined => {
    const ids = world.relations!.sourceIds(relation, id)
    return ids.length === 0 ? undefined : ids.map(world_entityIdOf)
  }

  class StagedWriteColumn implements StagedWrite {
    readonly batch: StagedBatchSelf
    readonly buf: Array<unknown> | Float64Array
    readonly orig: Array<unknown> | Float64Array
    readonly colIdx: number
    readonly ordinal: number
    readonly kind: number
    sparse = 0
    near = 0

    constructor(
      batch: StagedBatchSelf,
      buf: Array<unknown> | Float64Array,
      orig: Array<unknown> | Float64Array,
      colIdx: number,
      ordinal: number,
      kind: number
    ) {
      this.batch = batch
      this.buf = buf
      this.orig = orig
      this.colIdx = colIdx
      this.ordinal = ordinal
      this.kind = kind
    }

    writeRow(i: number, after: unknown): void {
      const ch = this.batch._srcChunks[i]!
      const row = this.batch._srcRows[i]!
      if (this.kind === COMP_SCALAR && (this.sparse < STAGED_SPARSE_ROWS || !tx.active)) {
        this.sparse += 1
        world_writeChunkValueInTx(world, ch, row, this.ordinal, after)
      } else {
        const colIdx = this.colIdx
        if (tx.active && ch.colSavedIn[colIdx] !== tx.id) world_saveGenericColumn(world, ch, colIdx)
        if (world.freezeValue !== undefined) world.freezeValue(after)
        ;(ch.cols[colIdx] as Array<unknown>)[row] = after
      }
      this.orig[i] = after
    }

    flush(): void {
      const count = this.batch._ids.length
      if (this.buf instanceof Float64Array) {
        const buf = this.buf
        const orig = this.orig as Float64Array
        for (let i = 0; i < count; i++) {
          const after = buf[i]!
          const before = orig[i]!
          if (before !== after ? (before === before || after === after) : (after === 0 && !Object.is(before, after))) {
            this.writeRow(i, after)
          }
        }
        return
      }
      const buf = this.buf
      const orig = this.orig
      for (let i = 0; i < count; i++) {
        const after = buf[i]
        if (assigned(orig[i], after)) this.writeRow(i, after)
      }
    }

    flushColumn(arch: Archetype, colIdx: number): void {
      if (this.colIdx === colIdx && this.batch._arch === arch) this.flush()
    }

    rowOf(id: number): number {
      const ids = this.batch._ids
      const near = this.near
      if (ids[near] === id) return near
      let hi = ids.length - 1
      if (near < hi && ids[near + 1] === id) return this.near = near + 1
      let lo = 0
      while (lo <= hi) {
        const mid = (lo + hi) >>> 1
        const at = ids[mid]!
        if (at < id) lo = mid + 1
        else if (at > id) hi = mid - 1
        else return this.near = mid
      }
      return -1
    }

    flushRow(id: number): void {
      const i = this.rowOf(id)
      if (i < 0) return
      const after = this.buf[i]
      if (assigned(this.orig[i], after)) this.writeRow(i, after)
    }

    refreshRow(id: number): void {
      const i = this.rowOf(id)
      if (i < 0) return
      const value = this.batch._srcChunks[i]!.cols[this.colIdx]![this.batch._srcRows[i]!]
      ;(this.buf as Array<unknown>)[i] = value
      ;(this.orig as Array<unknown>)[i] = value
    }

    reportPastCount(watch: ColumnWatch): void {
      const buf = this.buf
      const rows = this.batch._ids.length
      const end = buf.length
      if (end <= rows) return
      let written = 0
      let first = -1
      for (let i = rows; i < end; i++) {
        if (i in buf) {
          if (written === 0) first = i
          written += 1
        }
      }
      if (written > 0) watch.pastCount(this.ordinal, this.batch._arch.colFieldIdx[this.colIdx]!, first, rows, written)
    }
  }

  const getStagedFactory = (
    state: QueryState
  ): ((arch: Archetype, srcChunks: ReadonlyArray<Chunk>, srcRows: ReadonlyArray<number>, ids: ReadonlyArray<number>, serial: number, reuseRead: boolean) => Record<string, unknown>) => {
    if (state.stagedFactory !== undefined) return state.stagedFactory

    const proto: Record<string, unknown> = {}
    const firstName = state.firstSlotName
    let bufCount = 0
    let structCount = 0

    Object.defineProperty(proto, "count", {
      enumerable: true,
      get(this: StagedBatchSelf) {
        const ser = this._serial === 0 ? state.activeSerial : this._serial
        if (inv.serial !== ser && !world_isRunActive(world, ser)) Cells.staleRun(firstName)
        return this._ids.length
      }
    })
    Object.defineProperty(proto, "entities", {
      enumerable: true,
      get(this: StagedBatchSelf) {
        const ser = this._serial === 0 ? state.activeSerial : this._serial
        if (inv.serial !== ser && !world_isRunActive(world, ser)) Cells.staleRun(firstName)
        return this._ids
      }
    })

    const readPhysicalCol = (self: StagedBatchSelf, bufIdx: number, colIdx: number, ord: number): Array<unknown> | Float64Array => {
      let bufs = self._bufs
      if (bufs === undefined) self._bufs = bufs = new Array<unknown>(bufCount)
      let buf = bufs[bufIdx] as Array<unknown> | Float64Array | undefined
      if (buf === undefined) {
        if (world.stagedWrites.length > 0) world_flushStagedColumn(world, ord, self._arch, colIdx)
        const srcChunks = self._srcChunks
        const srcRows = self._srcRows
        const count = self._ids.length
        if (self._arch.colRepr[colIdx] === REPR_F64) {
          let backing = self._reuseRead ? state.stagedScratchReadBufs[bufIdx] : undefined
          if (!(backing instanceof Float64Array) || backing.length < count) {
            backing = new Float64Array(self._reuseRead ? Math.max(count, 64) : count)
            if (self._reuseRead) state.stagedScratchReadBufs[bufIdx] = backing
          }
          const f = backing.length === count ? backing : backing.subarray(0, count)
          for (let i = 0; i < count; i++) f[i] = srcChunks[i]!.cols[colIdx]![srcRows[i]!] as number
          buf = f
        } else {
          let a: Array<unknown>
          if (self._reuseRead) {
            const cached = state.stagedScratchReadBufs[bufIdx]
            if (Array.isArray(cached)) {
              a = cached
              a.length = count
            } else {
              a = new Array<unknown>(count)
              state.stagedScratchReadBufs[bufIdx] = a
            }
          } else {
            a = new Array<unknown>(count)
          }
          for (let i = 0; i < count; i++) a[i] = srcChunks[i]!.cols[colIdx]![srcRows[i]!]
          buf = a
        }
        bufs[bufIdx] = buf
      }
      return buf
    }

    const writePhysicalCol = (
      self: StagedBatchSelf,
      bufIdx: number,
      colIdx: number,
      ord: number,
      kind: number
    ): Array<unknown> | Float64Array => {
      let bufs = self._bufs
      if (bufs === undefined) self._bufs = bufs = new Array<unknown>(bufCount)
      let buf = bufs[bufIdx] as Array<unknown> | Float64Array | undefined
      if (buf === undefined) {
        let writes = self._writes
        if (writes === undefined) self._writes = writes = new Array<StagedWriteCopy | undefined>(bufCount)
        if (world.stagedWrites.length > 0) world_flushStagedColumn(world, ord, self._arch, colIdx)
        const srcChunks = self._srcChunks
        const srcRows = self._srcRows
        const count = self._ids.length
        const earlier = writes[bufIdx]
        let orig: Array<unknown> | Float64Array
        if (self._arch.colRepr[colIdx] === REPR_F64) {
          const fa = earlier === undefined ? new Float64Array(count) : earlier.buf as Float64Array
          const oa = earlier === undefined ? new Float64Array(count) : earlier.orig as Float64Array
          for (let i = 0; i < count; i++) {
            const v = srcChunks[i]!.cols[colIdx]![srcRows[i]!] as number
            fa[i] = v
            oa[i] = v
          }
          buf = fa
          orig = oa
        } else {
          const a = earlier === undefined ? new Array<unknown>(count) : earlier.buf as Array<unknown>
          const oa = earlier === undefined ? new Array<unknown>(count) : earlier.orig as Array<unknown>
          for (let i = 0; i < count; i++) {
            const v = srcChunks[i]!.cols[colIdx]![srcRows[i]!]
            a[i] = v
            oa[i] = v
          }
          buf = a
          orig = oa
        }
        bufs[bufIdx] = buf
        if (earlier === undefined) {
          const column = new StagedWriteColumn(self, buf, orig, colIdx, ord, kind)
          writes[bufIdx] = column
          world_registerStagedWrite(world, column)
        }
      }
      return buf
    }

    const slots = state.slots
    for (let s = 0; s < slots.length; s++) {
      const plan = slots[s]!
      const slotName = plan.slot
      if (plan.mode === "read" || plan.mode === "optional") {
        const ord = plan.ordinal
        const compName = world_nameAt(world, ord)
        if (plan.kind === COMP_SCALAR) {
          const bufIdx = bufCount++
          Object.defineProperty(proto, slotName, {
            enumerable: true,
            get(this: StagedBatchSelf) {
              if (inv.serial !== this._serial && !world_isRunActive(world, this._serial)) Cells.staleRun(compName)
              const startCol = this._arch.compStartCol[ord]!
              return startCol < 0 ? undefined : readPhysicalCol(this, bufIdx, startCol, ord)
            }
          })
        } else if (plan.kind === COMP_STRUCT) {
          const fields = plan.fields!
          const sProto: Record<string, unknown> = {}
          for (let f = 0; f < fields.length; f++) {
            const fieldOffset = f
            const bufIdx = bufCount++
            Object.defineProperty(sProto, fields[f]!, {
              enumerable: true,
              get(this: StagedStructSelf) {
                const b = this._batch
                if (inv.serial !== b._serial && !world_isRunActive(world, b._serial)) Cells.staleRun(compName)
                return readPhysicalCol(b, bufIdx, this._startCol + fieldOffset, ord)
              }
            })
          }
          const structIdx = structCount++
          Object.defineProperty(proto, slotName, {
            enumerable: true,
            get(this: StagedBatchSelf) {
              if (inv.serial !== this._serial && !world_isRunActive(world, this._serial)) Cells.staleRun(compName)
              const startCol = this._arch.compStartCol[ord]!
              if (startCol < 0) return undefined
              let structs = this._structs
              if (structs === undefined) this._structs = structs = new Array<unknown>(structCount)
              let obj = structs[structIdx] as StagedStructSelf | undefined
              if (obj === undefined) {
                obj = Object.create(sProto) as StagedStructSelf
                obj._batch = this
                obj._startCol = startCol
                structs[structIdx] = obj
              }
              return obj
            }
          })
        } else {
          Object.defineProperty(proto, slotName, {
            enumerable: true,
            get(this: StagedBatchSelf) {
              if (inv.serial !== this._serial && !world_isRunActive(world, this._serial)) Cells.staleRun(compName)
              return this._arch.compStartCol[ord] === -1 ? undefined : TAG_COLUMN
            }
          })
        }
      } else if (plan.mode === "write") {
        const ord = plan.ordinal
        const compName = world_nameAt(world, ord)
        if (plan.entityState !== undefined && plan.constructor !== undefined) {
          const bufIdx = bufCount++
          const ctor = plan.constructor
          const es = plan.entityState
          Object.defineProperty(proto, slotName, {
            enumerable: true,
            get(this: StagedBatchSelf) {
              if (inv.serial !== this._serial && !world_isRunActive(world, this._serial)) Cells.staleRun(compName)
              const startCol = this._arch.compStartCol[ord]!
              const buf = writePhysicalCol(this, bufIdx, startCol, ord, COMP_SCALAR) as Array<unknown>
              return es.runtime.bindStaged(buf, world, this._serial, ctor, es.plan, this._ids.length)
            }
          })
        } else if (plan.kind === COMP_SCALAR) {
          const bufIdx = bufCount++
          Object.defineProperty(proto, slotName, {
            enumerable: true,
            get(this: StagedBatchSelf) {
              if (inv.serial !== this._serial && !world_isRunActive(world, this._serial)) Cells.staleRun(compName)
              return writePhysicalCol(this, bufIdx, this._arch.compStartCol[ord]!, ord, COMP_SCALAR)
            }
          })
        } else if (plan.kind === COMP_STRUCT) {
          const fields = plan.fields!
          const sProto: Record<string, unknown> = {}
          for (let f = 0; f < fields.length; f++) {
            const fieldOffset = f
            const bufIdx = bufCount++
            Object.defineProperty(sProto, fields[f]!, {
              enumerable: true,
              get(this: StagedStructSelf) {
                const b = this._batch
                if (inv.serial !== b._serial && !world_isRunActive(world, b._serial)) Cells.staleRun(compName)
                return writePhysicalCol(b, bufIdx, this._startCol + fieldOffset, ord, COMP_STRUCT)
              }
            })
          }
          const structIdx = structCount++
          Object.defineProperty(proto, slotName, {
            enumerable: true,
            get(this: StagedBatchSelf) {
              if (inv.serial !== this._serial && !world_isRunActive(world, this._serial)) Cells.staleRun(compName)
              let structs = this._structs
              if (structs === undefined) this._structs = structs = new Array<unknown>(structCount)
              let obj = structs[structIdx] as StagedStructSelf | undefined
              if (obj === undefined) {
                obj = Object.create(sProto) as StagedStructSelf
                obj._batch = this
                obj._startCol = this._arch.compStartCol[ord]!
                structs[structIdx] = obj
              }
              return obj
            }
          })
        } else {
          Object.defineProperty(proto, slotName, {
            enumerable: true,
            get(this: StagedBatchSelf) {
              if (inv.serial !== this._serial && !world_isRunActive(world, this._serial)) Cells.staleRun(compName)
              return TAG_COLUMN
            }
          })
        }
      } else {
        const rel = plan.relation
        const relName = plan.mode === "readRelated" || plan.mode === "optionalRelated" ? rel.relatedName : rel.name
        const isTarget = plan.mode === "readRelation" || plan.mode === "optionalRelation"
        const bufIdx = bufCount++
        Object.defineProperty(proto, slotName, {
          enumerable: true,
          get(this: StagedBatchSelf) {
            const ser = this._serial === 0 ? state.activeSerial : this._serial
            if (inv.serial !== ser && !world_isRunActive(world, ser)) Cells.staleRun(relName)
            let bufs = this._bufs
            if (bufs === undefined) this._bufs = bufs = new Array<unknown>(bufCount)
            let relBuf = bufs[bufIdx] as Array<unknown> | undefined
            if (relBuf === undefined) {
              const ids = this._ids
              const count = ids.length
              relBuf = new Array<unknown>(count)
              if (isTarget) {
                for (let i = 0; i < count; i++) {
                  const t = world.relations!.target(rel, ids[i]!)
                  relBuf[i] = t === undefined ? undefined : world_entityIdOf(t)
                }
              } else {
                for (let i = 0; i < count; i++) relBuf[i] = relatedOrNone(rel, ids[i]!)
              }
              bufs[bufIdx] = relBuf
            }
            return relBuf
          }
        })
      }
    }

    const factory = (
      arch: Archetype,
      srcChunks: ReadonlyArray<Chunk>,
      srcRows: ReadonlyArray<number>,
      ids: ReadonlyArray<number>,
      serial: number,
      reuseRead: boolean
    ): Record<string, unknown> => {
      const batch = Object.create(proto) as StagedBatchSelf
      batch._arch = arch
      batch._srcChunks = srcChunks
      batch._srcRows = srcRows
      batch._ids = ids
      batch._serial = serial
      batch._reuseRead = reuseRead
      batch._bufs = undefined
      batch._writes = undefined
      batch._structs = undefined
      return batch as unknown as Record<string, unknown>
    }
    state.stagedFactory = factory
    return factory
  }

  /** Shared candidate-view inspection for single-group filters (both `each` and `count`). */
  const resolveCandidateViews = (
    group: ReadonlyArray<LifecycleFilterPlan>,
    archs: ReadonlyArray<Archetype>,
    since: number
  ): {
    readonly empty: boolean
    readonly singleView?: { readonly ids: ReadonlyArray<number>; readonly start: number; readonly end: number }
    readonly singleMember?: LifecycleFilterPlan
    readonly multiViews?: ReadonlyArray<{ readonly ids: ReadonlyArray<number>; readonly start: number; readonly end: number }>
  } | undefined => {
    let total = 0
    for (let a = 0; a < archs.length; a++) total += archs[a]!.entityCount
    if (group.length === 1) {
      const member = group[0]!
      const view = world_changedCandidatesView(world, member.ordinal, since)
      if (view === undefined) return undefined
      const candCount = view.end - view.start
      if (candCount === 0) return { empty: true }
      return candCount * 4 < total ? { empty: false, singleView: view, singleMember: member } : undefined
    }
    let candTotal = 0
    let nonEmptyCount = 0
    let singleNonEmptyIdx = -1
    const views: Array<{ readonly ids: ReadonlyArray<number>; readonly start: number; readonly end: number }> = new Array(group.length)
    for (let m = 0; m < group.length; m++) {
      const v = world_changedCandidatesView(world, group[m]!.ordinal, since)
      if (v === undefined) return undefined
      views[m] = v
      const cnt = v.end - v.start
      if (cnt > 0) {
        candTotal += cnt
        nonEmptyCount += 1
        singleNonEmptyIdx = m
      }
    }
    if (candTotal === 0) return { empty: true }
    if (candTotal * 4 >= total) return undefined
    if (nonEmptyCount === 1) {
      return { empty: false, singleView: views[singleNonEmptyIdx]!, singleMember: group[singleNonEmptyIdx]! }
    }
    return { empty: false, multiViews: views }
  }

  /** Visits unique candidate entities in a single view without allocating a `Set` while ids ascend. */
  const collectSingleViewCandidates = (
    state: QueryState,
    archs: ReadonlyArray<Archetype>,
    view: { readonly ids: ReadonlyArray<number>; readonly start: number; readonly end: number },
    isAdded: boolean,
    ord: number,
    since: number,
    checkAllFilters: boolean,
    useScratch: boolean
  ): Array<FilteredGroup> => {
    const vIds = view.ids
    const start = view.start
    const end = view.end
    let prevId = -1
    let seen: Set<number> | undefined
    if (archs.length === 1) {
      const onlyArch = archs[0]!
      const gChunks: Array<Chunk> = useScratch ? state.stagedScratchChunks : []
      const gRows: Array<number> = useScratch ? state.stagedScratchRows : []
      const gIds: Array<number> = useScratch ? state.stagedScratchIds : []
      if (useScratch) {
        gChunks.length = 0
        gRows.length = 0
        gIds.length = 0
      }
      let sorted = true
      let lastAdded = -1
      for (let i = start; i < end; i++) {
        const id = vIds[i]!
        if (id > prevId) {
          prevId = id
          if (seen !== undefined) seen.add(id)
        } else {
          if (seen === undefined) {
            seen = new Set<number>()
            for (let j = start; j < i; j++) seen.add(vIds[j]!)
          }
          if (seen.has(id)) continue
          seen.add(id)
        }
        const ch = world_chunkOf(world, id)
        if (ch === undefined || ch.arch !== onlyArch) continue
        const row = world_getRow(world, id)
        const pass = checkAllFilters
          ? matchesFilters(state, ch, row, id, since, undefined)
          : (isAdded ? world_addedSinceChunk(world, ch, row, ord, since) : world_changedSinceChunk(world, ch, row, ord, since))
        if (!pass) continue
        if (id < lastAdded) sorted = false
        lastAdded = id
        gChunks.push(ch)
        gRows.push(row)
        gIds.push(id)
      }
      if (gIds.length === 0) return []
      return [sorted ? { arch: onlyArch, chunks: gChunks, rows: gRows, ids: gIds } : sortGroup(onlyArch, gChunks, gRows, gIds)]
    }

    const byArch = new Map<Archetype, { chunks: Array<Chunk>; rows: Array<number>; ids: Array<number> }>()
    for (let i = start; i < end; i++) {
      const id = vIds[i]!
      if (id > prevId) {
        prevId = id
        if (seen !== undefined) seen.add(id)
      } else {
        if (seen === undefined) {
          seen = new Set<number>()
          for (let j = start; j < i; j++) seen.add(vIds[j]!)
        }
        if (seen.has(id)) continue
        seen.add(id)
      }
      const ch = world_chunkOf(world, id)
      if (ch === undefined || !archMatchesMask(state, ch.arch)) continue
      const row = world_getRow(world, id)
      const pass = checkAllFilters
        ? matchesFilters(state, ch, row, id, since, undefined)
        : (isAdded ? world_addedSinceChunk(world, ch, row, ord, since) : world_changedSinceChunk(world, ch, row, ord, since))
      if (!pass) continue
      let bucket = byArch.get(ch.arch)
      if (bucket === undefined) byArch.set(ch.arch, bucket = { chunks: [], rows: [], ids: [] })
      bucket.chunks.push(ch)
      bucket.rows.push(row)
      bucket.ids.push(id)
    }
    return byArch.size === 0 ? [] : finalizeArchBuckets(archs, byArch)
  }

  const collectFilteredByArch = (
    state: QueryState,
    since: number,
    reverts: Reverts | undefined,
    useScratch = false
  ): Array<FilteredGroup> => {
    refreshArchetypes(state)
    const archs = state.matchingArchetypes
    if (archs.length === 0) return []

    if (state.filters.length === 1 && reverts === undefined && !state.hasRelationFilters) {
      const group = state.filters[0]!
      const resolved = resolveCandidateViews(group, archs, since)
      if (resolved !== undefined) {
        if (resolved.empty) return []
        if (resolved.singleView !== undefined) {
          const member = resolved.singleMember!
          return collectSingleViewCandidates(state, archs, resolved.singleView, member.kind === "added", member.ordinal, since, group.length > 1, useScratch)
        }
        const byArch = new Map<Archetype, { chunks: Array<Chunk>; rows: Array<number>; ids: Array<number> }>()
        const seen = new Set<number>()
        for (let m = 0; m < resolved.multiViews!.length; m++) {
          const v = resolved.multiViews![m]!
          for (let i = v.start; i < v.end; i++) {
            const id = v.ids[i]!
            if (seen.has(id)) continue
            seen.add(id)
            const ch = world_chunkOf(world, id)
            if (ch === undefined || !archMatchesMask(state, ch.arch)) continue
            const row = world_getRow(world, id)
            if (!matchesFilters(state, ch, row, id, since, undefined)) continue
            let bucket = byArch.get(ch.arch)
            if (bucket === undefined) byArch.set(ch.arch, bucket = { chunks: [], rows: [], ids: [] })
            bucket.chunks.push(ch)
            bucket.rows.push(row)
            bucket.ids.push(id)
          }
        }
        return byArch.size === 0 ? [] : finalizeArchBuckets(archs, byArch)
      }
    }

    const out: Array<FilteredGroup> = []
    const hasFilters = state.filters.length > 0
    const hasRelFilters = state.hasRelationFilters
    const singleScratch = useScratch && archs.length === 1
    for (let a = 0; a < archs.length; a++) {
      const arch = archs[a]!
      if (arch.entityCount === 0) continue
      const chunks = arch.chunks
      let gChunks: Array<Chunk> | undefined
      let gRows: Array<number> | undefined
      let gIds: Array<number> | undefined
      if (singleScratch) {
        gChunks = state.stagedScratchChunks
        gRows = state.stagedScratchRows
        gIds = state.stagedScratchIds
        gChunks.length = 0
        gRows.length = 0
        gIds.length = 0
      }
      for (let ci = 0; ci < chunks.length; ci++) {
        const ch = chunks[ci]!
        const len = ch.len
        const cIds = ch.ids
        for (let r = 0; r < len; r++) {
          const id = cIds[r]!
          if (hasRelFilters && !matchesRelations(state, id)) continue
          if (hasFilters && !matchesFilters(state, ch, r, id, since, reverts)) continue
          if (gChunks === undefined) {
            gChunks = [ch]
            gRows = [r]
            gIds = [id]
          } else {
            gChunks.push(ch)
            gRows!.push(r)
            gIds!.push(id)
          }
        }
      }
      if (gChunks !== undefined && gChunks.length > 0) {
        out.push({ arch, chunks: gChunks, rows: gRows!, ids: gIds! })
      }
    }
    return out
  }

  const countFiltered = (state: QueryState, since: number, reverts: Reverts | undefined): number => {
    const archs = state.matchingArchetypes
    if (state.filters.length === 1 && reverts === undefined && !state.hasRelationFilters) {
      const group = state.filters[0]!
      const resolved = resolveCandidateViews(group, archs, since)
      if (resolved !== undefined) {
        if (resolved.empty) return 0
        if (resolved.singleView !== undefined) {
          const v = resolved.singleView
          const vIds = v.ids
          const member = resolved.singleMember!
          const isAdded = member.kind === "added"
          const ord = member.ordinal
          const checkAll = group.length > 1
          let prevId = -1
          let seen: Set<number> | undefined
          let matched = 0
          for (let i = v.start; i < v.end; i++) {
            const id = vIds[i]!
            if (id > prevId) {
              prevId = id
              if (seen !== undefined) seen.add(id)
            } else {
              if (seen === undefined) {
                seen = new Set<number>()
                for (let j = v.start; j < i; j++) seen.add(vIds[j]!)
              }
              if (seen.has(id)) continue
              seen.add(id)
            }
            const ch = world_chunkOf(world, id)
            if (ch === undefined || !archMatchesMask(state, ch.arch)) continue
            const row = world_getRow(world, id)
            const pass = checkAll
              ? matchesFilters(state, ch, row, id, since, undefined)
              : (isAdded ? world_addedSinceChunk(world, ch, row, ord, since) : world_changedSinceChunk(world, ch, row, ord, since))
            if (pass) matched += 1
          }
          return matched
        }
        const seen = new Set<number>()
        let matched = 0
        for (let m = 0; m < resolved.multiViews!.length; m++) {
          const v = resolved.multiViews![m]!
          for (let i = v.start; i < v.end; i++) {
            const id = v.ids[i]!
            if (seen.has(id)) continue
            seen.add(id)
            const ch = world_chunkOf(world, id)
            if (ch === undefined || !archMatchesMask(state, ch.arch)) continue
            if (matchesFilters(state, ch, world_getRow(world, id), id, since, undefined)) matched += 1
          }
        }
        return matched
      }
      if (group.length === 1) {
        const member = group[0]!
        const isAdded = member.kind === "added"
        const ord = member.ordinal
        let matched = 0
        for (let a = 0; a < archs.length; a++) {
          const arch = archs[a]!
          if (arch.entityCount === 0) continue
          const local = arch.ordToLocal[ord]!
          if (local < 0) continue
          const chunks = arch.chunks
          for (let ci = 0; ci < chunks.length; ci++) {
            const ch = chunks[ci]!
            const len = ch.len
            const ticks = isAdded ? ch.added[local] : (ch.changed[local] ?? ch.added[local])
            if (ticks === undefined) {
              if (ch.defaultAddedTick[local]! > since) matched += len
            } else {
              for (let r = 0; r < len; r++) if (ticks[r]! > since) matched += 1
            }
          }
        }
        return matched
      }
    }

    let matched = 0
    const hasFilters = state.filters.length > 0
    const hasRelFilters = state.hasRelationFilters
    for (let a = 0; a < archs.length; a++) {
      const arch = archs[a]!
      if (arch.entityCount === 0) continue
      const chunks = arch.chunks
      for (let ci = 0; ci < chunks.length; ci++) {
        const ch = chunks[ci]!
        const len = ch.len
        const cIds = ch.ids
        for (let r = 0; r < len; r++) {
          const id = cIds[r]!
          if (hasRelFilters && !matchesRelations(state, id)) continue
          if (hasFilters && !matchesFilters(state, ch, r, id, since, reverts)) continue
          matched += 1
        }
      }
    }
    return matched
  }

  const fastWhileStaged = (state: QueryState): boolean =>
    inv.depth === 1 && !isDebug && inv.serial !== 0 && state.resolvedSerial === inv.serial

  return {
    trackFilters(query) {
      const filters = query.filters
      for (let i = 0; i < filters.length; i++) {
        const filter = filters[i]!
        if (filter.kind === "anyOf") {
          for (let j = 0; j < filter.filters.length; j++) {
            world_trackChanges(world, world_ordinalOf(world, filter.filters[j]!.descriptor))
          }
        } else {
          world_trackChanges(world, world_ordinalOf(world, filter.descriptor))
        }
      }
    },
    matchesRelations,
    matchesFilters,
    relatedOrNone,
    collectFilteredByArch,
    eachFiltered(state, since, reverts, serial) {
      if (state.isPureRelation && inv.depth === 1) {
        const se = world.structEpoch
        const keys = state.relationKeys
        const seenVers = state.relSeenVersions
        let fresh = state.relBatches !== undefined && state.relSeenStructEpoch === se
        if (fresh) {
          for (let k = 0; k < keys.length; k++) {
            if (world.relations!.version(keys[k]!) !== seenVers[k]) {
              fresh = false
              break
            }
          }
        }
        if (!fresh) {
          const groups = collectFilteredByArch(state, since, reverts)
          if (groups.length === 0) {
            state.relBatches = emptyBatches as Array<Record<string, unknown>>
          } else {
            const stagedFactory = getStagedFactory(state)
            const batches = new Array<Record<string, unknown>>(groups.length)
            for (let i = 0; i < groups.length; i++) {
              const g = groups[i]!
              batches[i] = stagedFactory(g.arch, g.chunks, g.rows, g.ids, 0, false)
            }
            state.relBatches = batches
          }
          state.relSeenStructEpoch = se
          for (let k = 0; k < keys.length; k++) seenVers[k] = world.relations!.version(keys[k]!)
        }
        if (state.relBatches!.length === 0) return emptyBatches
        state.activeSerial = serial
        return state.relBatches!
      }

      const keeps = state.hasWriteSlots
      if (
        keeps
        && tx.active
        && state.stagedRunTx === tx.id
        && state.stagedRunSince === since
        && state.stagedRunReverts === reverts
      ) {
        const again = state.stagedRunResult
        for (let i = 0; i < again.length; i++) forgetCopies(again[i]!)
        return again
      }

      const canUseScratch = inv.depth === 1 && state.stagedScratchSerial !== serial
      if (canUseScratch) state.stagedScratchSerial = serial
      const groups = collectFilteredByArch(state, since, reverts, canUseScratch)
      if (groups.length === 0) return emptyBatches
      const batches = new Array<Record<string, unknown>>(groups.length)
      const reuseRead = canUseScratch && groups.length === 1
      let stagedFactory: ReturnType<typeof getStagedFactory> | undefined
      let directFactory: ReturnType<typeof getBatchFactory> | undefined
      for (let i = 0; i < groups.length; i++) {
        const g = groups[i]!
        const n = g.ids.length
        if (inv.depth === 1 && !state.hasRelationSlots && n > 0) {
          const firstCh = g.chunks[0]!
          if (n === firstCh.len && firstCh === g.chunks[n - 1]!) {
            let b = state.chunkBatchCache.get(firstCh)
            if (b === undefined) {
              directFactory ??= getBatchFactory(state)
              b = directFactory(firstCh, getArchSlotCols(state, g.arch), 0)
              state.chunkBatchCache.set(firstCh, b)
            }
            state.activeSerial = serial
            batches[i] = b
            continue
          }
        }
        stagedFactory ??= getStagedFactory(state)
        batches[i] = stagedFactory(g.arch, g.chunks, g.rows, g.ids, serial, reuseRead)
      }
      if (keeps) {
        state.stagedRunTx = tx.id
        state.stagedRunSince = since
        state.stagedRunReverts = reverts
        state.stagedRunResult = batches
      }
      return batches
    },
    countFiltered,
    singleFiltered(state, since, reverts, serial) {
      const groups = collectFilteredByArch(state, since, reverts)
      let total = 0
      for (let i = 0; i < groups.length; i++) total += groups[i]!.ids.length
      if (total === 0) return Result.failure(Query.noEntitiesError())
      if (total > 1) return Result.failure(Query.multipleEntitiesError(total))
      const eid = world_entityIdOf(groups[0]!.ids[0]!)
      recordResolved(state, eid, serial)
      return Result.success(eid)
    },
    flushStagedSlots(state) {
      const ordinals = state.slotOrdinals
      for (let i = 0; i < ordinals.length; i++) world_flushStagedComponent(world, ordinals[i]!)
    },
    flushStagedRow: (ordinal, id) => world_flushStagedRow(world, ordinal, id),
    refreshStagedRow: (ordinal, id) => world_refreshStagedRow(world, ordinal, id),
    stagedRead(state, id, slot, k0, ord0, p0Scalar, p0Opt, k1, ord1, p1Scalar, p1Opt) {
      if (fastWhileStaged(state)) {
        const first = slot === k0 && p0Scalar
        if (first || (slot === k1 && p1Scalar)) {
          const ord = first ? ord0 : ord1
          world_flushStagedRow(world, ord, id)
          const ch = world_chunkOf(world, id)
          if (ch !== undefined) {
            const colIdx = ch.arch.compStartCol[ord]!
            if (colIdx >= 0) return ch.cols[colIdx]![world_getRow(world, id)]
            if (first ? p0Opt : p1Opt) return undefined
          }
        }
      }
      return readSlot(state, id, slot)
    },
    stagedWrite(state, id, slot, value, k0, ord0, p0WriteScalar) {
      if (fastWhileStaged(state) && slot === k0 && p0WriteScalar) {
        const ch = world_chunkOf(world, id)
        if (ch !== undefined && ch.arch.ordToLocal[ord0] !== -1) {
          world_writeChunkValueInTx(world, ch, world_getRow(world, id), ord0, value)
          world_refreshStagedRow(world, ord0, id)
          return
        }
      }
      writeSlot(state, id, slot, value)
    },
    stagedUpdate(state, id, slot, fnOrChange, k0, ord0, p0WriteScalar) {
      if (fastWhileStaged(state) && slot === k0 && p0WriteScalar) {
        world_flushStagedRow(world, ord0, id)
        const ch = world_chunkOf(world, id)
        if (ch !== undefined) {
          const colIdx = ch.arch.compStartCol[ord0]!
          if (colIdx >= 0) {
            const row = world_getRow(world, id)
            const cur = ch.cols[colIdx]![row]
            const next = (fnOrChange as (v: unknown) => unknown)(cur)
            world_writeChunkValueInTx(world, ch, row, ord0, next)
            world_refreshStagedRow(world, ord0, id)
            return undefined
          }
        }
      }
      return updateSlot(state, id, slot, fnOrChange)
    }
  }
}
